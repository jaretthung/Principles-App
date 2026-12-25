"""The stop: after an edition that went wrong, code pays for no other until a person has looked (the planner's ruling,
2026-12-25). Every stop not yet cleared counts, of any date, not only the newest run's.

A stop is {date, reason, source}. Where each reason comes from:
  - too_few, sentences_gone, fell_to_code: the run says them itself, in its settled row's entry (`stop`, [] for none):
    too few pages read (read.counts), over half the sentences gone between the last draft and the page, or a run that
    paid and still ended in code's edition;
  - died: said the same way by the person who closes a reservation a run left open (the README's runbook);
  - unsaid: a settled row whose `stop` is missing or not a list of the reasons above. Only a reservation that carries
    `stop_rule` asks for the field; rows from before this rule have none, and stop nothing;
  - open: a reservation no row closes. Only closing it ends this one;
  - withheld: a stored model edition that is withheld, whoever withheld it.
`source` is the settled (or open) row's id, or the withheld edition's render hash.

A person clears a date's stops with `mca morning --clear-stop DATE`: one free 'code' row naming exactly the stops it
found ({"run": "clear-stop", "clears": [{reason, source}, ...]}). A stop found later is another one. The probe
(entry.run "probe") neither sets a stop nor meets one."""

from __future__ import annotations

from typing import Any

import pandas as pd

from .runlog import render_hash

RULE = 1                # a reservation's entry carries stop_rule: its settled row must say `stop`
SAID = ("too_few", "sentences_gone", "fell_to_code", "died")
CLEAR = "clear-stop"


def of_run(written_by: str, pages: dict | None, sentences: dict | None) -> list[str]:
    """What a run that paid says in its settled row. `sentences`: {written, printed}, of the last draft and the page."""
    out = []
    if (pages or {}).get("too_few"):
        out.append("too_few")
    if written_by != "model":
        out.append("fell_to_code")
    elif 2 * sentences["printed"] < sentences["written"]:
        out.append("sentences_gone")
    return out


def _said(entry: dict, marked: bool) -> list[str]:
    if "stop" not in entry:
        return ["unsaid"] if marked else []
    s = entry["stop"]
    if not isinstance(s, list) or any(x not in SAID for x in s):
        return ["unsaid"]
    return list(dict.fromkeys(s))


def _cleared(rows: list[dict]) -> set[tuple]:
    """What the clearing rows name. A row that is not in the form `clear` writes clears nothing."""
    out: set[tuple] = set()
    for r in rows:
        if r["kind"] != "code" or r["entry"].get("run") != CLEAR:
            continue
        named = r["entry"].get("clears")
        if isinstance(named, list) and all(isinstance(x, dict) and isinstance(x.get("reason"), str)
                                           and isinstance(x.get("source"), str) for x in named):
            out |= {(r["date"], x["reason"], x["source"]) for x in named}
    return out


def standing(store) -> list[dict]:
    """Every stop not yet cleared, oldest date first. Raises when the rows cannot be read: a caller must take that as
    stopped."""
    rows = store.morning_rows()
    closed = {r["reservation"]: r for r in rows if r["kind"] in ("settled", "released")}
    out = []
    for r in rows:
        if r["kind"] != "reserved" or r["entry"].get("run") == "probe":
            continue
        c = closed.get(r["id"])
        if c is None:
            out.append({"date": r["date"], "reason": "open", "source": r["id"]})
        elif c["kind"] == "settled":
            out += [{"date": r["date"], "reason": x, "source": c["id"]}
                    for x in _said(c["entry"], "stop_rule" in r["entry"])]
    out += [{"date": e["date"], "reason": "withheld", "source": render_hash(e["render"])}
            for e in store.withheld_mornings() if e["written_by"] == "model"]
    done = _cleared(rows)
    return sorted((s for s in out if s["reason"] == "open" or (s["date"], s["reason"], s["source"]) not in done),
                  key=lambda s: s["date"])


def why(store) -> str | None:
    """Why no edition may be paid for now, in one line, or None. Raises as `standing` does."""
    found = standing(store)
    if not found:
        return None
    return ("stopped: " + ", ".join(f"{s['date']} {s['reason']}" for s in found)
            + ": no paid edition until a person has looked and cleared each date (mca morning --clear-stop DATE)")


def clear(store, day, now=None) -> dict[str, Any]:
    """Clear the date's stops: {ok, note, clears}. One row, naming what was found; nothing is written when there is
    nothing to clear, or while a reservation of the date is open."""
    day = pd.Timestamp(day).date().isoformat()
    now = pd.Timestamp(now) if now is not None else pd.Timestamp.now(tz="UTC")
    found = [s for s in standing(store) if s["date"] == day]
    if not found:
        return {"ok": False, "clears": [], "note": "no stop stands on this date: nothing written"}
    if opened := [s["source"] for s in found if s["reason"] == "open"]:
        return {"ok": False, "clears": [], "note": f"a reservation is open ({', '.join(opened)}): close it first (the "
                                                   "README's morning runbook). Nothing written"}
    named = [{"reason": s["reason"], "source": s["source"]} for s in found]
    store.record_morning_usage({"date": day, "at": now, "kind": "code", "cost_usd": 0,
                                "entry": {"run": CLEAR, "at": now.isoformat(), "clears": named}})
    left = [s for s in standing(store) if s["date"] == day]
    return {"ok": not left, "clears": named,
            "note": "cleared" if not left else f"still stopped: {', '.join(s['reason'] for s in left)}"}
