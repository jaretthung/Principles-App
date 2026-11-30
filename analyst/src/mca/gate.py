"""Should this Daily close run do the work, and with which arguments? (the workflow's gate)

GitHub schedules in UTC and often starts runs late, so .github/workflows/daily.yml
has three entries an hour apart ("15 22", "15 23" and "15 0" UTC), which cover
both daylight-saving offsets. A scheduled run goes ahead only when it starts
between 18:00 and 21:59 in New York; a run by hand always goes ahead. The
"15 0" entry is the last of the evening, and a run by hand has none after it
either, so both pass --final (an incomplete day then says nothing retries).
A scheduled run skips a day already saved complete.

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
FIRST_HOUR, LAST_HOUR = 18, 21
_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


@dataclass
class Decision:
    go: bool
    final: bool
    args: list[str] = field(default_factory=list)   # for `mca`
    message: str = ""


def decide(now: datetime, event: str, schedule: str | None = None, run_date: str | None = None) -> Decision:
    """`now` in any zone; `event`: the GitHub event name; `schedule`: the cron entry of a scheduled run."""
    run_date = (run_date or "").strip() or None
    if run_date is not None:
        if not _DATE.fullmatch(run_date):
            raise ValueError(f"date must be YYYY-MM-DD, not {run_date!r}")
        date.fromisoformat(run_date)  # a real calendar date (2026-11-31 is refused)
    hour = now.astimezone(NEW_YORK).hour
    scheduled = event == "schedule"
    if scheduled:
        go = FIRST_HOUR <= hour <= LAST_HOUR
    else:
        go = event == "workflow_dispatch"
    final = not scheduled or schedule == LAST_ENTRY
    args = ["run", "--reports", "reports"]
    if run_date:
        args += ["--date", run_date]
    elif scheduled:
        args.append("--skip-if-saved")
    if final:
        args.append("--final")
    if go:
        message = f"New York hour {hour:02d}: running ({' '.join(args)})."
    elif scheduled:
        message = (f"New York hour is {hour:02d}, outside {FIRST_HOUR}-{LAST_HOUR}; "
                   "another schedule entry covers today.")
    else:
        message = f"Event {event!r} does not run the daily close."
    return Decision(go, final, args if go else [], message)


def main(env=os.environ, now: datetime | None = None, out=sys.stdout) -> int:
    d = decide(now or datetime.now(UTC), env.get("GITHUB_EVENT_NAME", ""), env.get("SCHEDULE"), env.get("RUN_DATE"))
    print(d.message, file=out)
    lines = [f"go={'true' if d.go else 'false'}", f"args={' '.join(d.args)}"]
    path = env.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a") as f:
            f.write("\n".join(lines) + "\n")
    else:
        print("\n".join(lines), file=out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
