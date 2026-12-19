"""The nightly writer: one brief for each day the daily job saves, by the model when it can, by code when not.

`mca write DATE --nightly` runs after the day is saved (daily.yml). It is off
unless the repository variable MCA_WRITER equals "on" (SWITCH); off, it sends
nothing and exits 0, so merging the code changes nothing until the owner turns
it on.
With MCA_EXPLAINERS also "on" (EXPLAINERS_SWITCH), a day whose pack has an
event explainer is written as brief-draft/5, or as /4 when /5 would pass the
stops (send.plan_requests); off, /4 exactly as before.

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
- a day with no cards gets the template (writer.template_draft): no model; it names each release that day.
  With MCA_RELEASE_DAY "on" (release_day.SWITCH), a day with no cards whose release calls for it
  (release_day.release_day_trigger) is written by the model from the pack alone (plan 5), as below;
- otherwise the model writes it (send.run). When the spending guard stops the
  run, the model's drafts fail the checks, or the model cannot be reached,
  code writes it instead, labelled with the reason. When the month's spend
  cannot be read (store.total_month_spend raises: a missing grant, say), nothing
  is reserved and no client is made: code writes it ("guard_unread", cost $0),
  the run exits 1, and the next entry tries again, as after "unreachable". After MAX_PAID_PER_DAY
  paid nightly attempts for the day, nothing more is sent: code writes it
  (reason "guard") and the run exits 1.

Each run's usage entry (usage_entry) is appended to the row's list first, on
its own (store.record_usage), and the brief is rendered, validated and saved
after: a save that fails after a paid call still leaves its cost recorded
(action "unsaved"), and a failure after research was paid records what was
spent (send.SendError). Before the first paid call, the run reserves the
plan's high estimate in an entry of its own (reservation_entry); if that cannot
be written, nothing is sent (action "blocked", exit 1). The entry written after
the run settles the reservation; one never settled (a run that died mid-call)
counts as spent at the reserved amount. The month-to-date guard and the per-day
cap both read the entries through store.effective_usage; the month guard reads
store.total_month_spend, which adds past-case and episode research (their own
usage entries, and the research tables' cost where a table holds more). After
MAX_PAID_PER_DAY paid attempts, a day repaired later still needs a by-hand
--force run for a model brief. A brief written by code carries `written_by: "code"` and
its `fallback_reason` in the draft and the render; a model draft is stored
with `written_by: "model"` (the validator rejects either field in the model's
own reply), and its sources must be among the research step's search results.
"""

from __future__ import annotations

import os
import time
import uuid
from typing import Any

import pandas as pd

from ..store import effective_usage
from . import facts as facts_mod
from . import release_day, writer

SWITCH = "MCA_WRITER"
EXPLAINERS_SWITCH = "MCA_EXPLAINERS"   # "on": brief-draft/5 with the day's event explainers; off: /4 as before
REASONS = {
    "incomplete": "the day's data is not complete, so the model was not asked",
    "guard": "the spending guard stopped the model run",
    "failed": "the model's drafts did not pass the checks",
    "unreachable": "the model could not be reached",
    "guard_unread": "the month's spend could not be read",
}
# Code's brief for these reasons is not kept: the next nightly entry tries the model again.
RETRIED = ("unreachable", "guard_unread")
NOT_RESEARCHED = "This brief was written by code, so no cause was looked for."
# Paid nightly attempts for one day before code writes the brief instead ("guard") and the run turns red: bounds a
# save that fails after every paid call, a failure after research every entry, and anything else that repeats.
MAX_PAID_PER_DAY = 2


def explainers_enabled(env=None) -> bool:
    """The repository variable MCA_EXPLAINERS is "on" (daily.yml's writer step and manual.yml's write pass it)."""
    return (env if env is not None else os.environ).get(EXPLAINERS_SWITCH, "").strip().lower() == "on"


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


# Why each refused draft was refused, kept with the run's usage entry and printed by the write step (the planner,
# 2026-12-03: a night that fell back must be diagnosable). Bounded: checks per attempt, characters per detail.
MAX_REFUSED = 20
DETAIL_MAX = 300


def _check(rule: str, where: str, detail: str) -> dict:
    """One failed check, each field on one line (no line break, so a quoted sentence or a model-typed id cannot start
    a log line of its own: a "::command::" reads only at the start of a line, and each printed line starts with text
    code wrote), with "##[" broken to "## [" (the runner reads its older "##[command]" form anywhere in a line), and
    cut: the detail to DETAIL_MAX characters."""
    def line(x, n):
        one = " ".join(str(x).split()).replace("##[", "## [")   # the runner's older ##[command] form, read anywhere
        return one if len(one) <= n else one[:n - 1] + "…"

    return {"rule": line(rule, 60), "where": line(where, 120), "detail": line(detail, DETAIL_MAX)}


def _capped(attempt: int, step: str, checks: list[dict]) -> dict:
    return {"attempt": attempt, "step": step, "errors": checks[:MAX_REFUSED], "more": max(0, len(checks) - MAX_REFUSED)}


def refused(result: dict | None) -> list[dict]:
    """For a sent run, each refused draft and why: per write attempt with problems, the checks it failed as the
    checks wrote them (rule, where, detail): the schema's stripped constraints (rule "schema"), the validator's
    errors, or, for a reply that was no draft at all, the reason (rule "reply": declined, or not JSON); then the
    independent check's errors (step "verify") when it failed a brief the validator passed. No draft text beyond
    what a check's own detail quotes. [] when nothing was refused."""
    if not result or not result.get("sent"):
        return []
    out = []
    attempts = result["write"]["attempts"]
    for n, rec in enumerate(attempts, 1):
        if not rec.get("problems"):
            continue
        checks = [_check("schema", w, d) for w, _, d in (p.partition(": ") for p in rec.get("stripped") or [])]
        if rec.get("validator") is not None:
            checks += [_check(e["rule"], e["where"], e["detail"]) for e in rec["validator"]["errors"]]
        else:
            checks += [_check("reply", "$", p) for p in rec["problems"]]
        out.append(_capped(n, "write", checks))
    verified = result["write"].get("verify_errors") or []
    if verified:
        out.append(_capped(len(attempts), "verify", [_check(e["rule"], e["where"], e["detail"]) for e in verified]))
    return out


def refused_lines(entry: dict | None) -> list[str]:
    """The write step's log lines for a usage entry's `refused`: one per refused attempt, then one per check."""
    L = []
    for r in (entry or {}).get("refused") or []:
        L.append(f"attempt {r['attempt']} refused by the {'independent check' if r['step'] == 'verify' else 'checks'}: "
                 f"{len(r['errors']) + r['more']} failed")
        L += [f"  {e['rule']} at {e['where']}: {e['detail']}" for e in r["errors"]]
        if r["more"]:
            L.append(f"  and {r['more']} more")
    return L


def unpassed_lines(out: dict | None) -> list[str]:
    """The write step's log lines when the brief code wrote did not pass the checks (the planner, 2026-12-19): one
    line, then one per failed check, bounded and cut as refused_lines is. [] for a brief that passed, one the model
    wrote, or a run that saved nothing."""
    if not out or out.get("action") != "code" or out.get("ok") is not False:
        return []
    checks = [_check(e.get("rule", ""), e.get("where", ""), e.get("detail", ""))
              for e in (out.get("validator") or {}).get("errors") or []]
    capped = _capped(0, "code", checks)
    L = [f"the brief code wrote failed the checks: {len(checks)} failed"]
    L += [f"  {e['rule']} at {e['where']}: {e['detail']}" for e in capped["errors"]]
    if capped["more"]:
        L.append(f"  and {capped['more']} more")
    return L


def usage_entry(written_by: str, now, result: dict | None = None, reason: str | None = None,
                error: str | None = None, run: str = "nightly", partial=None, finished=None) -> dict:
    """One writer run, as stored in briefs.usage: which run (nightly, manual), who wrote it and, when the model
    was called, what it cost. `at` is when the run started; `finished` (stored as finished_at) when the model's
    last call returned, which is what decides whether a brief was written before the next open.
    `partial`: a send.SendError, for a run that failed after paying for calls."""
    e: dict[str, Any] = {"at": pd.Timestamp(now).isoformat(), "run": run, "written_by": written_by,
                         "fallback_reason": reason, "cost_usd": 0.0}
    if finished is not None:
        e["finished_at"] = pd.Timestamp(finished).isoformat()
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
            from .send import calls_of

            calls = calls_of(result)
            e["served_models"] = result.get("served_models")
            e["cost_usd"] = result.get("spent_usd", 0.0)
            e["attempts"] = len(result["write"]["attempts"])
            e["refused"] = refused(result)
            e["searches"] = len(result["research"]["searches"])
            e["steps"] = _steps(calls)
        else:
            e["plan"] = result.get("plan")
    return e


def reservation_entry(now, head: dict, rid: str) -> dict:
    """Spend reserved at the plan's high estimate before the first paid call, in its own transaction. The
    entry written after the run settles it (`settles` = rid); unsettled, it counts as spent (store.effective_usage)."""
    high = float((head.get("estimate") or {}).get("high") or 0.0)
    return {"at": pd.Timestamp(now).isoformat(), "run": "nightly", "written_by": "reserved", "reservation": rid,
            "cost_usd": round(high, 6), "estimate_usd": head.get("estimate"), "model_requested": head.get("model")}


SAVED = ("code", "template", "model")   # run's actions that store a brief


def forced_line(day: str, before: dict | None, out: dict) -> str | None:
    """The run log's line when --force replaced a stored brief (the planner, 2026-12-05: a named, by-hand exception
    to plan 2's refusal: it replaces words, never numbers; the pack and its hash are never touched). None when no
    brief was stored before or none was stored now. `before` is brief_state as it was before the run."""
    if out.get("action") not in SAVED or not before or not before.get("rendered"):
        return None
    runs = [u for u in before.get("usage") or [] if not u.get("reservation") and u.get("written_by") != "reserved"]
    last = runs[-1] if runs else {}
    by = {"model": "the model", "code": "code"}.get(last.get("written_by"), "a writer not recorded")
    return (f"{day}: brief replaced by hand with --force; pack and hash unchanged; previous brief written "
            f"{last.get('at') or 'at a time not recorded'} by {by}")


def _keep(state: dict | None) -> dict | None:
    """The last nightly entry, when the stored brief for this pack is kept: a model brief, or code's for any
    reason but those in RETRIED (the next entry tries the model again). Reservations are not runs: a run that
    died after reserving is judged by the entry before it."""
    if not state or not state["rendered"]:
        return None
    nightly = [u for u in state["usage"] if u.get("run", "nightly") == "nightly" and not u.get("reservation")]
    if not nightly or nightly[-1].get("fallback_reason") in RETRIED:
        return None
    return nightly[-1]


def run(store, day: str, client_factory, force: bool = False, now=None, model: str = writer.MODEL,
        instruments=None, gist: bool | None = None, explainers: bool | None = None,
        release_day_on: bool | None = None) -> dict:
    """Write and save `day`'s brief (see the module docstring). `client_factory()` makes the API client, called
    only when the model is needed. Returns what happened: action (none, blocked, kept, code, template, model,
    unsaved), ok, the validator's findings, and the usage entry recorded."""
    from . import send

    # brief-draft/4 (each source's gist) whenever the writer runs; the past-case switch no longer decides it
    # (the reviewer, 2026-12-01: the writer step never saw MCA_CASES, so gists never turned on).
    gist = True if gist is None else gist
    explainers = explainers_enabled() if explainers is None else explainers
    release_day_on = release_day.enabled() if release_day_on is None else release_day_on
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
                "note": f"the day's pack has no stored pack_hash: run `mca analyse --date {day}`, which recomputes it "
                        "from stored data and, on a day stored complete, fills the hash only when the recomputed "
                        "pack is the same by value (otherwise it refuses and prints what differs); nothing sent"}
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
    # A day with no cards: the release-day brief when a release that day calls for one and MCA_RELEASE_DAY is on
    # (plan 5), else the template, which names the day's releases.
    release = release_day.release_day_trigger(pack) if release_day_on else []
    if not pack.get("cards") and not release:
        return _save(store, day, writer.template_draft(pack), "template", usage_entry("code", now))
    paid = [u for u in effective_usage((state or {}).get("usage"))
            if u.get("run", "nightly") == "nightly" and float(u.get("cost_usd") or 0) > 0]
    if len(paid) >= MAX_PAID_PER_DAY and not force:
        why = f"{len(paid)} paid nightly attempts for this day already: no more are sent (--force sends one)"
        return {**_save(store, day, fallback_draft(pack, "guard"), "code",
                        usage_entry("code", now, reason="guard", error=why)), "capped": True, "note": why}
    # Every run's spend for the day so far (unsettled reservations at their reserved amount): a second paid attempt
    # is checked against the daily cap with it, not on its own estimate alone.
    day_spent = round(sum(float(u.get("cost_usd") or 0) for u in effective_usage((state or {}).get("usage"))), 6)
    # The month guard's total, read before anything is reserved or a client made: one that cannot be read stops
    # the run (fail closed), where a $0 would let it spend past the month's limit.
    try:
        month_to_date = store.total_month_spend(now)
    except Exception as e:  # noqa: BLE001 - the store's error is kept in the entry; nothing was spent
        why = f"{type(e).__name__}: {e}"
        return {**_save(store, day, fallback_draft(pack, "guard_unread"), "code",
                        usage_entry("code", now, reason="guard_unread", error=why)), "error": why[:400]}
    # W1: reserve before paying. The reservation is written on its own before the first paid call; if it
    # cannot be written nothing is sent. Every entry after the run settles it.
    rid = uuid.uuid4().hex
    reserved: dict = {}

    def reserve(head: dict) -> None:
        entry = reservation_entry(now, head, rid)
        store.record_usage(day, entry)
        reserved.update(entry)

    def settle(entry: dict) -> dict:
        return {**entry, "settles": rid} if reserved else entry

    def done(out: dict) -> dict:
        return {**out, "reserved_usd": reserved["cost_usd"]} if reserved else out

    t0 = time.monotonic()

    def finished() -> pd.Timestamp:   # `now` plus the time the calls took (L1: `at` is only the start)
        return now + pd.Timedelta(seconds=time.monotonic() - t0)

    try:
        result = send.run(client_factory(), pack, month_to_date_usd=month_to_date,
                          instruments=instruments, model=model, reserve=reserve, gist=gist, explainers=explainers,
                          day_spent_usd=day_spent, pack_hash=store.stored_pack_hash(day), release_day=release or None)
    except send.ReserveError as e:
        return {"date": day, "action": "blocked", "ok": False, "error": str(e)[:400],
                "note": "the spend could not be reserved before the first paid call: nothing sent"}
    except Exception as e:  # noqa: BLE001 - an API or network failure: code writes the brief, the error is kept
        why = f"{type(e).__name__}: {e}" if not isinstance(e, send.SendError) else str(e)
        return done({**_save(store, day, fallback_draft(pack, "unreachable"), "code",
                             settle(usage_entry("code", now, reason="unreachable", error=why, finished=finished(),
                                                partial=e if isinstance(e, send.SendError) else None))),
                     "error": why})
    if not result["sent"]:
        return done({**_save(store, day, fallback_draft(pack, "guard"), "code",
                             settle(usage_entry("code", now, result, reason="guard", finished=finished()))),
                 "result": result})
    if not result["ok"]:
        return done({**_save(store, day, fallback_draft(pack, "failed"), "code",
                             settle(usage_entry("code", now, result, reason="failed", finished=finished()))),
                 "result": result})
    end = finished()
    draft = {k: v for k, v in result["write"]["attempts"][-1]["draft"].items() if k not in ("fallback_reason",)}
    draft["written_by"] = "model"
    if result.get("version") in (writer.VERSION_GIST, writer.VERSION_EXPLAINERS):
        draft["version"] = result["version"]
    elif gist:
        draft["version"] = writer.VERSION_GIST
    searches = result["research"]["searches"]
    out = _save(store, day, draft, "model", settle(usage_entry("model", now, result, finished=end)),
                source_dates=send.source_dates(searches), searched_urls=send.searched_urls(searches),
                **({"passages": result["research"].get("passages") or [], "verified": result["write"].get("verify")}
                   if draft.get("version") == writer.VERSION_EXPLAINERS else {}))
    return done({**out, "result": result})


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
