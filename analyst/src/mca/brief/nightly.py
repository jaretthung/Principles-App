"""The nightly writer: one brief for each day the daily job saves, by the model when it can, by code when not.

`mca write DATE --nightly` runs after the day is saved (daily.yml). It is off
unless the repository variable MCA_WRITER equals "on" (SWITCH); off, it sends
nothing and exits 0, so merging the code changes nothing until the owner turns
it on.

Before anything is sent, the store must be able to keep the brief and its
cost: migration 20261129000400 applied and the day's pack_hash stored, or
nothing is sent (action "blocked"). For the day's stored pack:

- a brief already written for this pack (its render is there, and a nightly
  usage entry says who wrote it) is kept, unless --force, or unless code wrote
  it because the model could not be reached: the next entry tries the model
  again. save_day clears the render when the pack changes, so a repaired day
  is written again;
- a day saved incomplete gets a brief written by code (fallback_draft), and
  the model is not asked;
- a day with no cards gets the template (writer.template_draft): no model;
- otherwise the model writes it (send.run). When the spending guard stops the
  run, the model's drafts fail the checks, or the model cannot be reached,
  code writes it instead, labelled with the reason. After MAX_PAID_PER_DAY
  paid nightly attempts for the day, nothing more is sent: code writes it
  (reason "guard") and the run exits 1.

Each run's usage entry (usage_entry) is appended to the row's list first, on
its own (store.record_usage), and the brief is rendered, validated and saved
after: a save that fails after a paid call still leaves its cost recorded
(action "unsaved"), and a failure after research was paid records what was
spent (send.SendError). The month-to-date guard sums the entries' cost
(store.month_spend). A brief written by code carries `written_by: "code"` and
its `fallback_reason` in the draft and the render; a model draft is stored
with `written_by: "model"` (the validator rejects either field in the model's
own reply), and its sources must be among the research step's search results.
"""

from __future__ import annotations

import os
from typing import Any

import pandas as pd

from . import facts as facts_mod
from . import writer

SWITCH = "MCA_WRITER"
REASONS = {
    "incomplete": "the day's data is not complete, so the model was not asked",
    "guard": "the spending guard stopped the model run",
    "failed": "the model's drafts did not pass the checks",
    "unreachable": "the model could not be reached",
}
NOT_RESEARCHED = "This brief was written by code, so no cause was looked for."
# Paid nightly attempts for one day before code writes the brief instead ("guard") and the run turns red: bounds a
# save that fails after every paid call, a failure after research every entry, and anything else that repeats.
MAX_PAID_PER_DAY = 2


def enabled(env=None) -> bool:
    return (env if env is not None else os.environ).get(SWITCH, "").strip() == "on"


def fallback_draft(pack: dict, reason: str) -> dict:
    """The brief written by code alone, for a day with cards the model did not write: each card's lead facts,
    no cause, and the reason in the summary. It renders and validates like any draft."""
    from .sample import card_text

    if reason not in REASONS:
        raise ValueError(f"unknown fallback reason {reason!r}")
    if not pack.get("cards"):
        d = writer.template_draft(pack)
        return {**d, "written_by": "code", "fallback_reason": reason}
    have = {f.name for f in facts_mod.available(pack)}
    spy = "{{fact:pack.glance.SPY.move}}. " if "pack.glance.SPY.move" in have else ""
    cards = []
    for c in pack["cards"]:
        t = card_text(c, pack)
        cards.append({**t, "reported": "", "reading": NOT_RESEARCHED, "basis": "unexplained",
                      "cause_type": "none_found", "channel": "", "channel_sourced": False, "via": [],
                      "relation_to_day": "no_day_driver"})
    return {"version": writer.VERSION, "date": pack["date"],
            "headline": "{{fact:pack.verdict}}.",
            "summary": spy + f"This brief was written by code because {REASONS[reason]}.",
            "day_cause": writer.unresearched_day_cause(),
            "cards": cards,
            "watch_next": "{{fact:pack.next}}." if "pack.next" in have else "",
            "sources": [], "written_by": "code", "fallback_reason": reason}


def _steps(calls: list[dict]) -> list[dict]:
    return [{"step": c["step"], "model": c["model"], "stop_reason": c.get("stop_reason"),
             "input": c["usage"].get("input_tokens"),
             "cache_write": c["usage"].get("cache_creation_input_tokens"),
             "cache_read": c["usage"].get("cache_read_input_tokens"),
             "output": c["usage"].get("output_tokens"),
             "searches": ((c["usage"].get("server_tool_use") or {}).get("web_search_requests")),
             "usd": c["spend"]["total_usd"]} for c in calls]


def usage_entry(written_by: str, now, result: dict | None = None, reason: str | None = None,
                error: str | None = None, run: str = "nightly", partial=None) -> dict:
    """One writer run, as stored in briefs.usage: which run (nightly, manual), who wrote it and, when the model
    was called, what it cost. `partial`: a send.SendError, for a run that failed after paying for calls."""
    e: dict[str, Any] = {"at": pd.Timestamp(now).isoformat(), "run": run, "written_by": written_by,
                         "fallback_reason": reason, "cost_usd": 0.0}
    if error:
        e["error"] = error[:300]
    if partial is not None and getattr(partial, "calls", None):
        e["cost_usd"] = partial.spent_usd
        e["served_models"] = sorted({c["model"] for c in partial.calls})
        e["searches"] = len(partial.searches)
        e["steps"] = _steps(partial.calls)
    if result:
        e["model_requested"] = result.get("model")
        e["estimate_usd"] = result.get("estimate")
        if result.get("sent"):
            calls = result["research"]["turns"] + result["write"]["attempts"]
            e["served_models"] = result.get("served_models")
            e["cost_usd"] = result.get("spent_usd", 0.0)
            e["attempts"] = len(result["write"]["attempts"])
            e["searches"] = len(result["research"]["searches"])
            e["steps"] = _steps(calls)
        else:
            e["plan"] = result.get("plan")
    return e


def _keep(state: dict | None) -> dict | None:
    """The last nightly entry, when the stored brief for this pack is kept: a model brief, or code's for any
    reason but "unreachable" (the next entry tries the model again)."""
    if not state or not state["rendered"]:
        return None
    nightly = [u for u in state["usage"] if u.get("run", "nightly") == "nightly"]
    if not nightly or nightly[-1].get("fallback_reason") == "unreachable":
        return None
    return nightly[-1]


def run(store, day: str, client_factory, force: bool = False, now=None, model: str = writer.MODEL,
        instruments=None) -> dict:
    """Write and save `day`'s brief (see the module docstring). `client_factory()` makes the API client, called
    only when the model is needed. Returns what happened: action (none, blocked, kept, code, template, model,
    unsaved), ok, the validator's findings, and the usage entry recorded."""
    from . import send

    now = pd.Timestamp(now) if now is not None else pd.Timestamp.now(tz="UTC")
    status = store.day_status(day)
    if status is None:
        return {"date": day, "action": "none", "ok": False, "note": "the day is not saved: nothing to write"}
    # Before any call: a brief that cannot be stored, or spending that cannot be recorded, is never paid for.
    if not store.has_brief_columns():
        return {"date": day, "action": "blocked", "ok": False,
                "note": "migration 20261129000400 is not applied (briefs.draft, rendered, pack_hash, usage): "
                        "nothing sent"}
    if not store.stored_pack_hash(day):
        return {"date": day, "action": "blocked", "ok": False,
                "note": f"the day's pack has no stored pack_hash: re-save it (mca analyse --date {day}); nothing sent"}
    state = store.brief_state(day)
    last = _keep(state)
    if last is not None and not force:
        return {"date": day, "action": "kept", "ok": state["status"] == "validated",
                "note": f"a brief for this pack was written already (by {last.get('written_by')}, "
                        f"{state['status']}); --force writes it again"}
    pack = store.load_pack(day)
    if status != "complete":
        return _save(store, day, fallback_draft(pack, "incomplete"), "code",
                     usage_entry("code", now, reason="incomplete"))
    if not pack.get("cards"):
        return _save(store, day, writer.template_draft(pack), "template", usage_entry("code", now))
    paid = [u for u in (state or {}).get("usage") or []
            if u.get("run", "nightly") == "nightly" and float(u.get("cost_usd") or 0) > 0]
    if len(paid) >= MAX_PAID_PER_DAY and not force:
        why = f"{len(paid)} paid nightly attempts for this day already: no more are sent (--force sends one)"
        return {**_save(store, day, fallback_draft(pack, "guard"), "code",
                        usage_entry("code", now, reason="guard", error=why)), "capped": True, "note": why}
    try:
        result = send.run(client_factory(), pack, month_to_date_usd=store.month_spend(now),
                          instruments=instruments, model=model)
    except Exception as e:  # noqa: BLE001 - an API or network failure: code writes the brief, the error is kept
        why = f"{type(e).__name__}: {e}" if not isinstance(e, send.SendError) else str(e)
        return {**_save(store, day, fallback_draft(pack, "unreachable"), "code",
                        usage_entry("code", now, reason="unreachable", error=why,
                                    partial=e if isinstance(e, send.SendError) else None)), "error": why}
    if not result["sent"]:
        return {**_save(store, day, fallback_draft(pack, "guard"), "code",
                        usage_entry("code", now, result, reason="guard")), "result": result}
    if not result["ok"]:
        return {**_save(store, day, fallback_draft(pack, "failed"), "code",
                        usage_entry("code", now, result, reason="failed")), "result": result}
    draft = {k: v for k, v in result["write"]["attempts"][-1]["draft"].items() if k not in ("fallback_reason",)}
    draft["written_by"] = "model"
    searches = result["research"]["searches"]
    out = _save(store, day, draft, "model", usage_entry("model", now, result),
                source_dates=send.source_dates(searches), searched_urls=send.searched_urls(searches))
    return {**out, "result": result}


def _save(store, day, draft: dict, action: str, usage: dict, **kw) -> dict:
    """Record the usage entry on its own first, then render, validate and save the brief: a failure in the save
    (or in recording) is returned as action "unsaved" with the entry, never raised past a paid call."""
    try:
        store.record_usage(day, usage)
    except Exception as e:  # noqa: BLE001 - the entry still goes to the report file
        return {"date": day, "action": "unsaved", "ok": False, "usage": usage, "recorded": False,
                "error": f"recording usage: {type(e).__name__}: {e}"[:400], "meant": action}
    try:
        v = store.save_brief(day, draft, **kw)
    except Exception as e:  # noqa: BLE001
        return {"date": day, "action": "unsaved", "ok": False, "usage": usage, "recorded": True,
                "error": f"saving the brief: {type(e).__name__}: {e}"[:400], "meant": action}
    return {"date": day, "action": action, "ok": v["ok"], "validator": v, "usage": usage, "recorded": True}
