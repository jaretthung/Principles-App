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

Standard library only: the workflow runs this before installing the package.
    python3 src/mca/gate.py        (reads GITHUB_EVENT_NAME, SCHEDULE, RUN_DATE; writes GITHUB_OUTPUT)
"""

from __future__ import annotations

import os
import re
import sys
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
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


def decide(now: datetime, event: str, schedule: str | None = None, run_date: str | None = None) -> Decision:
    """`now` in any zone; `event`: the GitHub event name; `schedule`: the cron entry of a scheduled run."""
    run_date = (run_date or "").strip() or None
    if run_date is not None:
        if not _DATE.fullmatch(run_date):
            raise ValueError(f"date must be YYYY-MM-DD, not {run_date!r}")
        date.fromisoformat(run_date)  # a real calendar date (2026-11-31 is refused)
    hour = now.astimezone(NEW_YORK).hour
    scheduled = event == "schedule"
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
        message = (f"New York hour is {hour:02d}: the final entry started after midnight, too late to score "
                   "yesterday as tonight's run. The watchdog step says whether yesterday was saved complete.")
    elif scheduled:
        message = (f"New York hour is {hour:02d}, outside {FIRST_HOUR}-{LAST_HOUR}; "
                   "a later schedule entry covers today.")
    else:
        message = f"Event {event!r} does not run the daily close."
    day = (run_date or now.astimezone(NEW_YORK).date().isoformat()) if go else ""
    return Decision(go, final, args if go else [], message, ["--late-final"] if late else [], day)


def main(env=os.environ, now: datetime | None = None, out=sys.stdout) -> int:
    d = decide(now or datetime.now(UTC), env.get("GITHUB_EVENT_NAME", ""), env.get("SCHEDULE"), env.get("RUN_DATE"))
    print(d.message, file=out)
    lines = [f"go={'true' if d.go else 'false'}", f"args={' '.join(d.args)}", f"watch_args={' '.join(d.watch_args)}",
             f"day={d.day}"]
    path = env.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a") as f:
            f.write("\n".join(lines) + "\n")
    else:
        print("\n".join(lines), file=out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
