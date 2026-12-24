"""Should this Daily close run do the work, and with which arguments? (the workflow's gate)

GitHub schedules in UTC and often starts runs late, so .github/workflows/daily.yml
has three entries an hour apart ("15 22", "15 23" and "15 0" UTC), which cover
both daylight-saving offsets. An earlier entry goes ahead only when it starts
between 18:00 and 21:59 in New York (a later entry covers the day otherwise).
The "15 0" entry is the last of the evening and is never gated out for being
late: it goes ahead whenever the New York date is still the scored day
(through 23:59), and starting after midnight it does nothing and passes
--late-final to the watchdog, which turns the run red if that day is not saved
complete. A run by hand always goes ahead. The last entry and a run by hand
pass --final (an incomplete day then says nothing retries). A scheduled run
skips a day already saved complete. Every run, gated out or not, ends with
`mca watchdog` (the previous trading day must be saved complete); a fourth
entry, Saturday 12:15 UTC, does only that, so a missed Friday shows red on
Saturday morning.

Catch-up: GitHub has started entries more than 12 hours late (2026-11-30's ran
the next morning). Each entry's due time is the latest moment at or before the
start that its cron string names, and its day D is the New York date of that
moment. An entry that starts after its window (an earlier entry after 21:59 on
D, or any entry after D in New York) but before 18:00 New York time the next
day runs D: `--date D --skip-if-saved`, plus `--final` for the 00:15 entry only.
It outputs catchup=true, and the workflow then does nothing more (no brief, no
cases) when D was already saved complete. Past that cutoff the rules above
apply unchanged.

Standard library only: the workflow runs this before installing the package.
    python3 src/mca/gate.py        (reads GITHUB_EVENT_NAME, SCHEDULE, RUN_DATE; writes GITHUB_OUTPUT)
"""

from __future__ import annotations

import os
import re
import sys
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

NEW_YORK = ZoneInfo("America/New_York")
ENTRIES = ("15 22 * * 1-5", "15 23 * * 1-5", "15 0 * * 2-6")
LAST_ENTRY = ENTRIES[-1]
# Saturday morning: no work, only the watchdog, so a Friday that no entry saved complete turns red the next
# morning rather than on Monday evening.
WATCH_ENTRY = "15 12 * * 6"
FIRST_HOUR, LAST_HOUR = 18, 21
_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


@dataclass
class Decision:
    go: bool
    final: bool
    args: list[str] = field(default_factory=list)   # for `mca`
    message: str = ""
    watch_args: list[str] = field(default_factory=list)   # for `mca watchdog`
    day: str = ""             # the day the run scores, YYYY-MM-DD (for the writer step); empty when not going
    catchup: bool = False     # a late entry running its due day D; nothing more is done if D was saved already


def due(now: datetime, schedule: str) -> datetime:
    """The latest moment at or before `now` that the cron string `schedule` names ("M H * * DOW", DOW a range
    or list in cron's 0 = Sunday numbering), in UTC."""
    minute, hour, _, _, dow = schedule.split()
    days = set()
    for part in dow.split(","):
        a, _, b = part.partition("-")
        days.update(range(int(a), int(b or a) + 1))
    days = {d % 7 for d in days}
    t = now.astimezone(UTC).replace(hour=int(hour), minute=int(minute), second=0, microsecond=0)
    for back in range(8):
        c = t - timedelta(days=back)
        if c <= now and (c.isoweekday() % 7) in days:
            return c
    raise ValueError(f"no due time for {schedule!r} in the week before {now.isoformat()}")


def catch_up(now: datetime, schedule: str) -> Decision | None:
    """A late start of one of the evening entries, before 18:00 New York time the day after its due day: run
    that day. None when the entry is not late or is past the cutoff (the usual rules then apply)."""
    if schedule not in ENTRIES:
        return None
    d = due(now, schedule).astimezone(NEW_YORK).date()
    ny = now.astimezone(NEW_YORK)
    late = ny.date() > d or (schedule != LAST_ENTRY and ny.hour > LAST_HOUR)
    cutoff = datetime.combine(d + timedelta(days=1), time(FIRST_HOUR), NEW_YORK)
    if not late or now >= cutoff:
        return None
    final = schedule == LAST_ENTRY
    args = ["run", "--reports", "reports", "--date", d.isoformat(), "--skip-if-saved", *(["--final"] if final else [])]
    hours = (now - due(now, schedule)).total_seconds() / 3600
    message = (f"The {schedule!r} entry for {d} started {hours:.1f} hours late (New York {ny:%Y-%m-%d %H:%M}), "
               f"before 18:00 the next day: catching up {d} ({' '.join(args)}). A day already saved complete is "
               "left as it is, with nothing more done.")
    return Decision(True, final, args, message, [], d.isoformat(), True)


def decide(now: datetime, event: str, schedule: str | None = None, run_date: str | None = None) -> Decision:
    """`now` in any zone; `event`: the GitHub event name; `schedule`: the cron entry of a scheduled run."""
    run_date = (run_date or "").strip() or None
    if run_date is not None:
        if not _DATE.fullmatch(run_date):
            raise ValueError(f"date must be YYYY-MM-DD, not {run_date!r}")
        date.fromisoformat(run_date)  # a real calendar date (2026-11-31 is refused)
    hour = now.astimezone(NEW_YORK).hour
    scheduled = event == "schedule"
    if scheduled and run_date is None and (c := catch_up(now, schedule or "")) is not None:
        return c
    last = scheduled and schedule == LAST_ENTRY
    # The last entry fires at 00:15 UTC, 19:15 or 20:15 the evening before in New York; an hour before 18
    # means it started after midnight there, when the scored day is yesterday.
    late = last and hour < FIRST_HOUR
    watch_only = scheduled and schedule == WATCH_ENTRY
    if last:
        go = not late
    elif watch_only:
        go = False
    elif scheduled:
        go = FIRST_HOUR <= hour <= LAST_HOUR
    else:
        go = event == "workflow_dispatch"
    final = not scheduled or last
    args = ["run", "--reports", "reports"]
    if run_date:
        args += ["--date", run_date]
    elif scheduled:
        args.append("--skip-if-saved")
    if final:
        args.append("--final")
    if go:
        message = f"New York hour {hour:02d}: running ({' '.join(args)})."
    elif watch_only:
        message = "The Saturday entry does no work: the watchdog step checks the previous trading day."
    elif late:
        message = (f"New York hour is {hour:02d}: the final entry started after midnight, past 18:00 the day after "
                   f"its due day {_due_day(now, schedule)}, too late to catch it up. The watchdog step says "
                   "whether that day was saved complete.")
    elif scheduled and hour < FIRST_HOUR:
        message = (f"New York hour is {hour:02d}, before {FIRST_HOUR}:00; a later schedule entry covers today.")
    elif scheduled:
        message = (f"New York hour is {hour:02d}, after {LAST_HOUR}:59: this entry for {_due_day(now, schedule)} "
                   "started past 18:00 the day after, too late to catch it up. The watchdog step says whether "
                   "that day was saved complete.")
    else:
        message = f"Event {event!r} does not run the daily close."
    day = (run_date or now.astimezone(NEW_YORK).date().isoformat()) if go else ""
    return Decision(go, final, args if go else [], message, ["--late-final"] if late else [], day)


# The morning briefing (mca morning): a scheduled run goes only between 04:30 and 09:29 New York, so a schedule
# that arrives hours late does nothing; a run by hand always goes. morning.yml, which will call this, lands later
# in its own unit (the planner's (d)); manual.yml's `morning` option does not pass through a gate.
MORNING_FIRST, MORNING_LAST = time(4, 30), time(9, 29)


def decide_morning(now: datetime, event: str, run_date: str | None = None) -> Decision:
    """`now` in any zone; `event`: the GitHub event name. The edition's date is `run_date`, else New York's today."""
    run_date = (run_date or "").strip() or None
    if run_date is not None:
        if not _DATE.fullmatch(run_date):
            raise ValueError(f"date must be YYYY-MM-DD, not {run_date!r}")
        date.fromisoformat(run_date)
    ny = now.astimezone(NEW_YORK)
    at = ny.time().replace(second=0, microsecond=0)
    if event == "workflow_dispatch":
        go, message = True, "A run by hand: writing the morning edition."
    elif event == "schedule":
        go = MORNING_FIRST <= at <= MORNING_LAST
        message = (f"New York time {at:%H:%M}: writing the morning edition." if go else
                   f"New York time {at:%H:%M} is outside {MORNING_FIRST:%H:%M}-{MORNING_LAST:%H:%M}: a morning "
                   "edition is not written this late or this early, and nothing is done.")
    else:
        go, message = False, f"Event {event!r} does not write the morning edition."
    day = (run_date or ny.date().isoformat()) if go else ""
    args = ["morning", "--date", day, "--send"] if go else []
    return Decision(go, True, args, message, [], day)


def _due_day(now: datetime, schedule: str | None) -> str:
    try:
        return due(now, schedule or "").astimezone(NEW_YORK).date().isoformat()
    except ValueError:
        return "its due day"


def main(env=os.environ, now: datetime | None = None, out=sys.stdout) -> int:
    d = decide(now or datetime.now(UTC), env.get("GITHUB_EVENT_NAME", ""), env.get("SCHEDULE"), env.get("RUN_DATE"))
    print(d.message, file=out)
    lines = [f"go={'true' if d.go else 'false'}", f"args={' '.join(d.args)}", f"watch_args={' '.join(d.watch_args)}",
             f"day={d.day}", f"catchup={'true' if d.catchup else 'false'}"]
    path = env.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a") as f:
            f.write("\n".join(lines) + "\n")
    else:
        print("\n".join(lines), file=out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
