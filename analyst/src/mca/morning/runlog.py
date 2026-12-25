"""The facts a person reads in the job's log before a paid morning edition, as one line of JSON.

The dry run's files are only in the run's artifact, which not every reader can open. run.py prints the same line in
a dry run and in a paid run, there before the reservation: the close the edition rests on, the closure, the agenda's
day, the month's spend, what is stored for the date, the leads as counts, and each request's size, hash and
code-written instructions. What the log already shows (the switches, the estimate, the plan) is not repeated.

Two rules:
  - feed text is never printed: leads are counts, and the requests' pack, leads and notes blocks are given by size
    and hash only (the pack block carries names from the stored calendar);
  - no line can start a GitHub workflow command or hold a line break the code did not write. The runner
    (actions/runner, ActionCommand.cs) reads "::name::" at the start of a line, blanks before it allowed, and
    "##[name]" anywhere in one. So every line starts with fixed words, `plain` escapes everything but printable
    ASCII, and "##[" never appears.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

PREFIX = "morning facts: "
STEP = "morning run"        # begins each line of counts a paid run prints after its calls (`step`)


def plain(x: Any) -> str:
    """`x` on one line of printable ASCII: any other character as JSON writes it (\\uXXXX), and "##[" broken. For
    text already in JSON it changes nothing the JSON says."""
    s = "".join(c if " " <= c <= "~" else "\\u007f" if c == "\x7f" else json.dumps(c)[1:-1] for c in str(x))
    return s.replace("##[", "#\\u0023[")


def lock(usage: list[dict]) -> str:
    """Whether a paid run (not a second_paid one) would meet the date's lock, from its morning_usage rows, by
    migration 1600's rule: one reservation for each generation, and a released one starts the next. "free", "open"
    (held by a reservation no row closes) or "settled"."""
    by_id = {r["id"]: r for r in usage}
    released = [r for r in usage if r["kind"] == "released" and not by_id[r["reservation"]]["second_paid"]]
    held = [r for r in usage if r["kind"] == "reserved" and not r["second_paid"] and r["gen"] == len(released)]
    if not held:
        return "free"
    return "settled" if any(r["kind"] == "settled" and r["reservation"] == held[0]["id"] for r in usage) else "open"


def render_hash(r: dict | None) -> str | None:
    if not r:
        return None
    return "sha256:" + hashlib.sha256(json.dumps(r, sort_keys=True, separators=(",", ":"),
                                                 ensure_ascii=False, default=str).encode()).hexdigest()


def _size(text: str) -> dict:
    b = text.encode("utf-8", "surrogatepass")   # a feed's title can hold half a character; a log line never stops a run
    return {"bytes": len(b), "sha256": hashlib.sha256(b).hexdigest()}


def _request(body: dict, data: tuple[str, ...]) -> dict:
    """A request's size and hash (its JSON with sorted keys, UTF-8), its data blocks' (`data` names them), and the
    text of its instructions: the system block and the closing one, both the code's own."""
    [system] = body["system"]
    *blocks, closing = body["messages"][0]["content"]
    return {"model": body["model"], **_size(json.dumps(body, sort_keys=True, ensure_ascii=False)),
            **{name: _size(b["text"]) for name, b in zip(data, blocks, strict=True)},
            "instructions": [system["text"], closing["text"]]}


def facts(mp: dict, state: dict | None, month: float, morning: float, leads: list, feeds: dict | None,
          research: dict, write: dict) -> dict:
    """`state`: store.morning_state, None when the morning tables are missing (a paid run would be blocked).
    `feeds`: leads.fetch's counts; a feed that failed is null, one with no key is absent."""
    ed = (state or {}).get("edition")
    return {
        "date": mp["date"], "basis_date": mp["basis_date"], "note": mp["markets"]["note"],
        "holiday_name": (mp["closed"] or {}).get("holiday_name"),
        "agenda_day": mp["agenda"]["day"], "agenda_is_today": mp["agenda"]["is_today"],
        "month_usd": {"mornings": round(morning, 4), "everything": round(month, 4)},
        "tables": state is not None,
        "edition": {"status": ed["status"], "written_by": ed["written_by"]} if ed else None,
        "lock": lock(state["usage"]) if state is not None else None,
        "leads": {"used": len(leads), "feeds": feeds or {}},
        "requests": {"research": _request(research, ("pack", "leads")),
                     "write": _request(write, ("pack", "notes", "pages"))},
    }


def line(f: dict) -> str:
    return PREFIX + plain(json.dumps(f))


def step(name: str, x: dict) -> str:
    """One line of counts from a paid run: outcomes, numbers and the draft's own paths, never an address, a title, a
    query or a page's words. The page reads are the caller's to keep so (read.py)."""
    return f"{STEP} {name}: " + plain(json.dumps(x))


def quiet(_: str) -> None:
    """run.py's default `say`; the cli passes print."""
