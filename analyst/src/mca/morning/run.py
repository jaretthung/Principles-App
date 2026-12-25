"""One morning edition: `mca morning --date D --send` (cli.py). A dry run (no --send) is dry_run below.

Before anything is sent:
  - migration 20261209001600 must be applied (store.has_morning_tables), or nothing is written ("blocked");
  - a close must be saved within pack.BASIS_LOOKBACK trading days, or nothing is written ("none");
  - a withheld edition is never replaced by a run, --force included (it is the owner's or the planner's hold);
  - a model edition for the date is kept unless --force; a code edition is retried. A model edition is never
    replaced by code's: a --force run that would end in code's edition (a switch, a guard, the lock, a failure)
    keeps the stored one;
  - MCA_MORNING=off writes code's edition (reason morning_off, which a stop below uses too), and MCA_WRITER not "on"
    writes it with reason writer_off: both free, nothing sent;
  - no stop may stand (stop.py: an earlier edition, of any date, that went wrong and that no person has cleared):
    otherwise code writes it, free, with reason morning_off, and the usage entry's error names the stops. --force and
    --second-paid do not pass it. A record that cannot be read stops the run ("blocked");
  - the high estimate must pass cost.plan (the cap per edition after lowering the searches, the morning's month
    ceiling, the shared month guard), or code writes it (reason guard). A month total that cannot be read stops the
    run ("blocked"): nothing is reserved, written or sent. Code's edition is not written for it, as none of the
    stored reasons (migration 1600) would say it truthfully;
  - the reservation is inserted at the high estimate (store.record_morning_usage). The insert is the lock for one
    paid edition per date (migration 1600's morning_one_paid): when it is held, nothing is sent, a stored model
    edition is kept and otherwise code writes it (reason guard). Only --second-paid passes the lock; --force
    does not.

Then: research (RESEARCH_MODEL, web search), the page reads (read.py; no page with running text ends the run before
the write call is paid for), the write call (WRITE_MODEL; a draft with problems gets one rewrite with them listed, and
the second draft's problems are removed sentence by sentence; a first draft whose only problems are its sources' gists
gets no rewrite: those gists are not printed), the independent check (remove-only), the render, and
contract.check. No page read, nothing left (no story), a render that fails the contract, or a call that fails: code
writes it (reason failed, or unreachable when the model could not be reached), and the usage entry's error says which.
Each step prints its counts (runlog.step). The pages' text lives in memory for the run alone.

The reservation is closed before the edition is saved: 'settled' at what the calls cost, or 'released' when no
call's stream ever opened (which frees the date for a retry). A settled run holds the date for good, even at $0
settled by hand. A run that dies before closing it leaves the reservation counting at its high estimate. The settled
row says whether this run stops the next paid one (`stop`, a list of reasons; stop.py).

A call whose stream opened but whose final message never came (a connection reset mid-stream, an error event) may
have been billed, and its cost is not known: the run then leaves the reservation open (it counts at its high
estimate and holds the date), still saves code's edition, and reports an error that needs a person, who closes the
reservation by the runbook below.

The save itself keeps the two rules a run checks at its start (store.save_morning): a withheld edition, or a model
edition about to be replaced by code's, stored while the run was in its calls is kept, and the run says so.

Runbook: closing a reservation a run left open (it died mid-call). Insert one morning_usage row naming it, with
the same date and gen: 'settled' with what the provider's console shows was billed and "stop": ["died"] in its entry,
or 'released' (cost 0) only when nothing was billed, which frees the date. Never update or delete a row (a trigger
refuses it). Until it is closed, no date gets a paid edition. After 'settled' the stop stands until it is cleared.
"""

from __future__ import annotations

import copy
import json
import os
import re
import time
from collections import Counter
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pandas as pd

from ..brief import nightly
from ..brief import send as S
from ..brief.writer import check_stripped
from ..store import MorningLockHeld
from . import check as K
from . import contract as C
from . import cost, fresh, pack, pages, read, render, request, runlog, stop
from . import draft as D
from .runlog import render_hash

SWITCH = "MCA_MORNING"


def enabled(env=None) -> bool:
    """On unless the repository variable MCA_MORNING is "off" (the kill switch; default on, the planner's (5))."""
    return (env if env is not None else os.environ).get(SWITCH, "").strip().lower() != "off"


class _Opened:
    """One stream's context manager, counting the stream once it opened (the API accepted the request)."""

    def __init__(self, cm, on_open):
        self._cm, self._on_open = cm, on_open

    def __enter__(self):
        s = self._cm.__enter__()
        self._on_open()
        return s

    def __exit__(self, *exc):
        return self._cm.__exit__(*exc)


class Counted:
    """The API client as send._stream uses it (client.beta.messages.stream), counting every call whose stream
    opened. A call that opened and never reached the ledger may have been billed for an unknown amount."""

    def __init__(self, client):
        self.client, self.opened = client, 0
        self.beta = SimpleNamespace(messages=SimpleNamespace(stream=self._stream))
        self.messages = getattr(client, "messages", None)

    def _count(self) -> None:
        self.opened += 1

    def _stream(self, **kw):
        return _Opened(self.client.beta.messages.stream(**kw), self._count)


def search_results(searches: list[dict]) -> dict[str, dict]:
    """searched url -> {title, page_ages}: each URL the searches returned, with every page_age it came with."""
    out: dict[str, dict] = {}
    for s in searches or []:
        for r in s.get("results") or []:
            u = r.get("url")
            if not isinstance(u, str) or not u:
                continue
            e = out.setdefault(u, {"title": r.get("title"), "page_ages": []})
            e["title"] = e["title"] or r.get("title")
            if r.get("page_age") is not None and r["page_age"] not in e["page_ages"]:
                e["page_ages"].append(r["page_age"])
    return out


def context(mp: dict, research: dict, started, leads: list[dict] | None) -> dict:
    """What draft.validate and draft.sources_info read. `pages` (the read copies, by address) and `shown` (every text
    the write call was given that came from the web) are filled by the read step."""
    return {"results": search_results(research.get("searches") or []), "pages": {}, "shown": [],
            "started": pd.Timestamp(started), "leads": leads or [], "written_at": mp["written_at"],
            "cut": mp["cut"], "gap": fresh.DAY_ONLY_MIN_GAP, "agenda": mp["agenda"], "rows": mp["markets"]["rows"],
            "principles": mp["principles"]}


# A sentence's path, or a story's own fields: what draft.remove takes away.
_SENTENCE = re.compile(r"^(opener|quick_hits)\[\d+\]$|^stories\[\d+\]\.(what_happened|why|reading)\[\d+\]$")
_STORY = re.compile(r"^stories\[(\d+)\]")
_GIST = re.compile(r"^sources\[\d+\]\.gist$")
_OVER = re.compile(r"^(\d+) items, more than (\d+)$")


def _at(path: str) -> str:
    return path.removeprefix("$.")


def _get(d: Any, at: str) -> Any:
    for part in re.findall(r"[^.\[\]]+|\[\d+\]", at):
        d = d[int(part[1:-1])] if part.startswith("[") else d.get(part) if isinstance(d, dict) else None
    return d


def stripped_errors(d: dict, problems: list[str]) -> tuple[list[dict], str | None]:
    """writer.check_stripped's problems (the bounds the API's schema drops) as draft.remove's errors: a sentence,
    a story, or each item past a list's maximum. A problem they cannot place makes the draft unusable (the
    second value says which)."""
    out: list[dict] = []
    for p in problems:
        path, _, detail = p.partition(": ")
        at = _at(path)
        over = _OVER.match(detail)
        lists = at in ("opener", "quick_hits", "stories") or bool(
            _STORY.match(at) and re.fullmatch(r"stories\[\d+\]\.(what_happened|why|reading)", at))
        if over and lists:
            out += [{"at": f"{at}[{i}]", "rule": "schema", "detail": detail}
                    for i in range(int(over.group(2)), int(over.group(1)))]
        elif _SENTENCE.match(at):
            out.append({"at": at, "rule": "schema", "detail": detail})
        elif m := _STORY.match(at):
            out.append({"at": f"stories[{m.group(1)}]", "rule": "schema", "detail": detail})
        elif _GIST.match(at):
            continue    # draft.gist_problems says it too, and _write does not print it
        elif (m := re.match(r"^sources\[(\d+)\]", at)) and isinstance(_get(d, f"sources[{m.group(1)}]"), dict):
            n = _get(d, f"sources[{m.group(1)}]").get("n")
            out += [{"at": a, "rule": "refused_source", "detail": f"cites source {n}: {detail}"}
                    for a, _f, t in D._slots(d) if isinstance(t, str) and n in D.cites(t)]
        elif "fewer than" in detail and at in ("opener", "stories"):
            continue    # an empty opener is printed as none; no story left is code's edition (failed)
        else:
            return [], p
    return out, None


def _removable(e: dict) -> bool:
    return bool(_SENTENCE.match(e["at"]) or re.fullmatch(r"stories\[\d+\](\.(headline|channel|why_state))?", e["at"]))


def reduce(d: dict, ctx: dict, sch: dict, errors: list[dict]) -> tuple[dict | None, list[dict], list[dict]]:
    """The draft with every problem removed, then checked again until nothing is left to remove (at most three
    rounds). Returns (draft or None, removed, what still fails)."""
    removed: list[dict] = []
    for _ in range(3):
        d, r = D.remove(d, errors)
        removed += r
        mapped, bad = stripped_errors(d, check_stripped(d, sch))
        if bad:
            return None, removed, [{"at": "$", "rule": "schema", "detail": bad}]
        errors = [e for e in D.validate(d, ctx) + mapped if _removable(e) or e["at"] == "$"]
        if not errors:
            return d, removed, []
        if any(e["at"] == "$" for e in errors):
            break
    return None, removed, errors


_RANK = {"fresh": 0, "ambiguous": 1, "before": 2}


def _read(client, research: dict, ctx: dict, ledger: list, at, say, check) -> tuple[dict, list[dict], str | None]:
    """The read step: (its counts, the pages the writer is shown, why the run stops here or None). Fills ctx's `pages`
    and `shown`."""
    notes, searches = research.get("notes") or "", research.get("searches") or []
    found, unasked = read.candidates(notes, searches, lambda u: _RANK[D.when(u, ctx)["status"]])
    rows, ctx["pages"] = read.read(client, found, ledger, at, ctx["cut"], lambda n, x: say(runlog.step(n, x)), check)
    n = read.counts(rows, searches, len(found) + unasked, sum(1 for *_, named in found if named))
    say(runlog.step("pages", n))
    shown = [{"url": u, "title": (ctx["results"].get(u) or {}).get("title"),
              "published": request.PUBLISHED[D.when(u, ctx)["status"]],
              "text": c.page.excerpt(read.notes_about(notes, u, set(ctx["results"])))}
             for u, c in ctx["pages"].items() if c.page.has_prose]
    if not shown:
        return n, [], (f"no page with running text could be read ({n['pages_found']} found, {n['tried']} tried, "
                       f"{n['read']} read): the write call was not made")
    ctx["shown"] = [*(p["text"] for p in shown), *([notes] if notes else [])]
    return n, shown, None


def _write(client, mp: dict, body: dict, notes: str, shown: list[dict], ctx: dict, ledger: list) -> dict:
    """Up to cost.WRITE_ATTEMPTS drafts: the first draft's problems go back once, listed, unless they are its gists'
    alone; the last usable draft's problems are removed, and its bad gists are null. Returns {attempts, draft (after
    removals) or None, removed, problems}."""
    body = copy.deepcopy(body)
    content = body["messages"][0]["content"]
    fill = {request.NOTES: notes or "(the research step returned no notes)", request.PAGES: request.pages_block(shown)}
    for blk in content:         # one placeholder a block: neither text can fill the other's
        for mark, text in fill.items():
            if mark in blk["text"]:
                blk["text"] = blk["text"].replace(mark, text)
                break
    base = list(content)
    sch = D.schema(mp)
    attempts: list[dict] = []
    for _ in range(cost.WRITE_ATTEMPTS):
        msg = S._stream(client, body)
        rec = S._call_record(msg, "write")
        ledger.append(rec)
        problems: list[str] = []
        d: Any = None
        if msg.stop_reason == "refusal":
            problems.append("the model declined (stop_reason refusal), and no fallback model wrote it")
        else:
            text = next((b.text for b in msg.content if getattr(b, "type", None) == "text"), "")
            try:
                d = json.loads(text)
            except json.JSONDecodeError as e:
                problems.append(f"the reply is not JSON ({e}); stop_reason {msg.stop_reason}")
                d = text
        errors: list[dict] = []
        stripped: list[str] = []
        if isinstance(d, dict):
            stripped = check_stripped(d, sch)
            errors = D.validate(d, ctx)
            problems += stripped + [f"{e['at']}: {e['rule']}: {e['detail']}" for e in errors]
        elif d is not None and not problems:
            problems.append("the reply is not an object")
        gists = isinstance(d, dict) and bool(problems) and all(e["rule"] == "gist" for e in errors) and all(
            _GIST.match(_at(p.partition(": ")[0])) for p in stripped)
        attempts.append({"call": rec, "draft": d, "stripped": stripped, "errors": errors, "problems": problems,
                         "only_gists": gists})
        if not problems or gists:
            break
        body = {**body, "messages": [{**body["messages"][0],
                                      "content": [*base, {"type": "text", "text": S._retry_text(d, problems)}]}]}
    for a in reversed(attempts):
        if not isinstance(a["draft"], dict):
            continue
        mapped, bad = stripped_errors(a["draft"], a["stripped"])
        if bad:
            continue
        kept, removed, left = reduce(a["draft"], ctx, sch, a["errors"] + mapped)
        if kept is not None:
            kept = D.hide_gists(kept, {kept["sources"][i].get("n") for i in D.gist_problems(kept, ctx)})
        return {"attempts": attempts, "draft": kept, "removed": removed, "problems": left}
    return {"attempts": attempts, "draft": None, "removed": [], "problems": attempts[-1]["problems"]}


def _sentences(d: dict | None) -> int:
    return sum(1 for _, field, _ in D._slots(d or {}) if field in ("opener", "what_happened", "why", "quick_hit"))


def _draft(client, mp: dict, body: dict, research: dict, shown: list[dict], ctx: dict, ledger: list, result: dict,
           say) -> tuple[dict | None, list[dict], str | None]:
    """The write calls and the independent check: (the draft after every removal, the removals, why code writes the
    edition instead or None)."""
    w = _write(client, mp, body, research.get("notes") or "", shown, ctx, ledger)
    result["write"] = {"attempts": len(w["attempts"]), "problems": w["problems"][:20]}
    for i, a in enumerate(w["attempts"], 1):
        say(runlog.step(f"draft {i}", {
            "stop_reason": a["call"]["stop_reason"], "sentences": _sentences(a["draft"]) if isinstance(a["draft"], dict)
            else None, "problems": len(a["problems"]), "by_rule": dict(Counter(e["rule"] for e in a["errors"])),
            "only_gists": a["only_gists"]}))
    draft, removed = w["draft"], w["removed"]
    if draft is None or not draft.get("stories"):
        return draft, removed, ("no usable draft" if draft is None else "no story was left after code's removals")
    chk = K.run(client, draft, D.sources_info(draft, ctx), S._stream,
                lambda m: cost.long_read(S._call_record(m, "check")))
    if chk["call"] is not None:
        ledger.append(chk["call"])
    result["check"] = {k: chk.get(k) for k in ("ok", "error", "verdicts")}
    for c in chk["counts"]:
        say(runlog.step("checked", c))
    result["gists"] = K.gist_counts(chk["gists"])
    say(runlog.step("gists", {**result["gists"], "rewrite_spared": w["attempts"][-1]["only_gists"],
                              "by_source": {str(n): why for n, why in chk["gists"].items()}}))
    draft = D.hide_gists(draft, {n for n, why in chk["gists"].items() if why != "supported"})
    draft, gone = D.remove(draft, chk["errors"], "check: ")
    last = next(a["draft"] for a in reversed(w["attempts"]) if isinstance(a["draft"], dict))
    result["sentences"] = {"written": _sentences(last), "printed": _sentences(draft)}
    say(runlog.step("sentences", {**result["sentences"], "check_answered": chk["ok"]}))
    left = None if draft["stories"] else "no story was left after the independent check"
    return draft, removed + gone, f"{left}: {chk['error']}"[:400] if left and chk["error"] else left


def usage_entry(now, written_by: str, reason: str | None, ledger: list | None = None, **kw) -> dict:
    """One run's record in morning_usage.entry: who wrote it, why code did, and each call's cost."""
    e: dict[str, Any] = {"run": "morning", "at": pd.Timestamp(now).isoformat(), "written_by": written_by,
                         "reason": reason, "cost_usd": spent(ledger)}
    if ledger:
        e["served_models"] = sorted({c["model"] for c in ledger})
        e["steps"] = nightly._steps(ledger)
    e.update({k: v for k, v in kw.items() if v is not None})
    return e


def spent(ledger: list | None) -> float:
    return round(sum(float(c["spend"]["total_usd"]) for c in ledger or []), 6)


def _save(store, mp: dict, r: dict, d: dict | None, out: dict) -> dict:
    bad = C.check(r)
    if bad:
        return {**out, "action": "unsaved", "ok": False, "error": f"the edition fails the contract: {bad[:3]}"}
    try:
        saved = store.save_morning(mp["date"], r, d, mp["basis_date"], mp["basis_pack_hash"])
    except Exception as e:  # noqa: BLE001 - the spend is recorded already; the failure is reported
        return {**out, "action": "unsaved", "ok": False, "error": f"saving: {type(e).__name__}: {e}"[:400]}
    if not saved:
        return {**out, "action": "kept", "ok": False,
                "note": "while this run was in its calls the stored edition became withheld, or a model edition "
                        "that code's never replaces: the stored edition is kept"}
    return out


# The stored reason of the edition code writes while a stop stands. Its sentence is the true one of migration 1600's
# five: the paid briefing is off until a person clears the stop. No spending limit was reached.
STOPPED = "morning_off"


def _kept(out: dict, reason: str, why: str | None = None) -> dict:
    """A stored model edition is never replaced by code's: the run that would have written code's keeps it."""
    return {**out, "action": "kept", "ok": True,
            "note": f"code would write it ({reason}{': ' + why if why else ''}), and a model edition is never "
                    "replaced by code's: the stored model edition is kept"}


def _code(store, mp: dict, reason: str, now, out: dict, model_stored: bool = False, **kw) -> dict:
    """Code's edition, saved after its free 'code' row in morning_usage; nothing at all when a model edition is
    stored (_kept)."""
    if model_stored:
        return _kept(out, reason, kw.get("error"))
    r = render.code_edition(mp, reason)
    entry = usage_entry(now, "code", reason, **kw)
    try:
        store.record_morning_usage({"date": mp["date"], "at": now, "kind": "code", "cost_usd": 0, "entry": entry})
    except Exception as e:  # noqa: BLE001 - nothing was sent; the edition is still written
        out = {**out, "error": f"recording usage: {type(e).__name__}: {e}"[:400]}
    return _save(store, mp, r, None, {**out, "action": "code", "reason": reason, "ok": True, "usage": entry})


def run(store, day, client_factory, *, force: bool = False, second_paid: bool = False, now=None, env=None,
        leads_fn=None, say=runlog.quiet, feeds: dict | None = None, check=None) -> dict:
    """Write and save `day`'s edition (the module docstring). `client_factory()` makes the API client, called only
    once the reservation holds. `leads_fn(cut, now)` returns the leads (leads.fetch on the runner). `say` gets
    the facts to read (runlog.line) before the reservation and each step's counts after its calls; `feeds` is the
    counts dict leads_fn fills; `check(address)` asks what a page serves before it is read (pages.type_check)."""
    now = pd.Timestamp(now) if now is not None else pd.Timestamp.now(tz="UTC")
    day = pd.Timestamp(day).date().isoformat()
    out: dict[str, Any] = {"date": day}
    if not store.has_morning_tables():
        return {**out, "action": "blocked", "ok": False,
                "note": "migration 20261209001600 is not applied (morning_briefs, morning_usage): nothing written"}
    try:
        mp = pack.build(store, day, now)
    except pack.NoBasis as e:
        return {**out, "action": "none", "ok": False, "note": str(e)}
    state = store.morning_state(day)
    ed = state["edition"]
    if ed and ed["status"] == "withheld":
        return {**out, "action": "kept", "ok": True,
                "note": "the edition is withheld: a run never replaces it (--force included)"}
    if ed and ed["written_by"] == "model" and not force:
        return {**out, "action": "kept", "ok": True,
                "note": "a model edition is stored for this date; --force writes it again (one paid run a date)"}
    replaced = render_hash(ed["render"]) if ed else None
    model_stored = bool(ed and ed["written_by"] == "model")   # only with --force here
    if not enabled(env):
        return _code(store, mp, "morning_off", now, out, model_stored, replaced_render_hash=replaced)
    if not nightly.enabled(env):
        return _code(store, mp, "writer_off", now, out, model_stored, replaced_render_hash=replaced)
    try:
        stopped = stop.why(store)
    except Exception as e:  # noqa: BLE001 - fail closed: a stop nobody could read is not a clean record
        return {**out, "action": "blocked", "ok": False, "error": f"{type(e).__name__}: {e}"[:400],
                "note": "stopped: the record of earlier runs could not be read: nothing reserved, written or sent"}
    if stopped:
        say(runlog.plain(stopped))
        return _code(store, mp, STOPPED, now, out, model_stored, error=stopped, replaced_render_hash=replaced)

    leads = leads_fn(pd.Timestamp(mp["cut"]), now) if leads_fn else []
    research_b, write_b = request.research_body(mp, leads), request.write_body(mp)
    searches, est = cost.fit_searches(research_b, write_b)
    research_b = request.research_body(mp, leads, searches)
    high = est["high"]["usd"]["total"]
    try:
        month, morning = store.total_month_spend(now), store.morning_spend(now)
    except Exception as e:  # noqa: BLE001 - fail closed: a $0 here would let the run spend past the month's limit
        return {**out, "action": "blocked", "ok": False, "error": f"{type(e).__name__}: {e}"[:400],
                "note": "the month's spend could not be read: nothing reserved, written or sent"}
    plan = cost.plan(high, month, morning)
    head = {"estimate_usd": {"low": est["low"]["usd"]["total"], "high": high}, "searches": searches,
            "plan": plan, "leads": len(leads), "replaced_render_hash": replaced}
    out.update(head)
    say(runlog.line(runlog.facts(mp, state, month, morning, leads, feeds, research_b, write_b)))
    if not plan["send"]:
        return _code(store, mp, "guard", now, out, model_stored, error=plan["note"], **head)

    try:
        rid = store.record_morning_usage({"date": day, "at": now, "kind": "reserved", "cost_usd": high,
                                          "second_paid": second_paid,
                                          "entry": {"run": "morning", "at": now.isoformat(), "stop_rule": stop.RULE,
                                                    **head}})
    except MorningLockHeld:
        why = "a paid run already holds this date (one paid edition a date; only --second-paid passes)"
        return _code(store, mp, "guard", now, out, model_stored, error=why, **head)
    except Exception as e:  # noqa: BLE001 - a spend that cannot be reserved is never paid for
        return {**out, "action": "blocked", "ok": False, "error": f"{type(e).__name__}: {e}"[:400],
                "note": "the spend could not be reserved before the first paid call: nothing sent"}
    out["reservation"] = rid
    ledger: list[dict] = []
    result: dict[str, Any] = {}
    reason, draft, removed, error = None, None, [], None
    t0 = time.monotonic()

    def clock_now() -> pd.Timestamp:   # `now` plus the time the calls took (as nightly's finished())
        return now + pd.Timedelta(seconds=time.monotonic() - t0)

    client = None
    try:
        client = Counted(client_factory())
        started = clock_now()   # "N hours ago" page ages are read against the research call's start
        research = S.research(client, research_b, count_tokens=False, ledger=ledger)
        result["research"] = {k: research.get(k) for k in ("stop_reason", "searches_billed", "budget_stop")}
        ctx = context(mp, research, started, leads)
        result["pages"], shown, error = _read(client, research, ctx, ledger, clock_now, say,
                                               check or pages.type_check)
        if not error:
            draft, removed, error = _draft(client, mp, write_b, research, shown, ctx, ledger, result, say)
        if error:
            reason = "failed"
            say(runlog.step("stopped", {"why": error}))
    except Exception as e:  # noqa: BLE001 - an API or network failure: code writes it, the error is kept
        reason, error = "unreachable", f"{type(e).__name__}: {e}"[:400]
    r = None
    if reason is None:
        try:
            info = D.sources_info(draft, ctx)
            r = render.model_edition(mp, draft, info, removed)
            problems = r.pop("_segment_problems", None) or C.check(r)
        except Exception as e:  # noqa: BLE001 - a render that cannot be built is code's edition, reason failed
            problems = [f"rendering: {type(e).__name__}: {e}"]
        if problems:
            reason, error, r = "failed", f"the render fails the contract: {problems[:3]}"[:400], None
    cost_usd = spent(ledger)
    opened = client.opened if client is not None else 0
    unfinished = opened - len(ledger)
    entry = usage_entry(now, "model" if reason is None else "code", reason, ledger, error=error,
                        finished_at=clock_now().isoformat(), removed=len(removed),
                        searches_billed=result.get("research", {}).get("searches_billed"),
                        pages=result.get("pages"), gists=result.get("gists"), sentences=result.get("sentences"),
                        **head)
    if unfinished > 0:
        # A stream opened and its final message never came: it may have been billed, for an amount nobody here
        # knows. The reservation stays open (it counts at the high estimate and holds the date) for a person to
        # close from the provider's console bill (the runbook). An open reservation is itself a stop (stop.py).
        out["error"] = (f"a reservation for {day} is open ({rid}): {unfinished} call(s) opened a stream that never "
                        "finished, so what they cost is not known. Until it is closed it counts at its high estimate "
                        "and no date gets a paid edition. The README's morning runbook says how to close it from the "
                        "provider's console bill")
    else:
        kind = "settled" if cost_usd > 0 or opened else "released"
        if kind == "settled":
            entry["stop"] = stop.of_run(entry["written_by"], result.get("pages"), result.get("sentences"))
        try:
            store.record_morning_usage({"date": day, "at": clock_now(), "reservation": rid,
                                        "kind": kind, "cost_usd": cost_usd, "entry": entry})
        except Exception as e:  # noqa: BLE001 - the reservation stays open and counts at its high estimate
            out["error"] = f"closing the reservation: {type(e).__name__}: {e}"[:400]
    out.update({"spent_usd": cost_usd, "usage": entry, "result": result, "removed": removed})
    if reason is not None and model_stored:
        return {**_kept(out, reason, error), "ok": False}
    if reason is not None:
        return _save(store, mp, render.code_edition(mp, reason), None,
                     {**out, "action": "code", "reason": reason, "ok": True})
    return _save(store, mp, r, draft, {**out, "action": "model", "ok": True})


def dry_run(store, day, out_dir, *, now=None, leads_fn=None, say=runlog.quiet, feeds: dict | None = None) -> dict:
    """Nothing sent and nothing written to the store: the two request bodies, the estimate and the plan, written
    to `out_dir` for reading (the planner reads the first one before any paid run). `say` and `feeds` as in run. A stop
    that stands is said first, and in the plan; the files are written all the same."""
    now = pd.Timestamp(now) if now is not None else pd.Timestamp.now(tz="UTC")
    mp = pack.build(store, day, now)
    tables = store.has_morning_tables()
    try:
        stopped = stop.why(store) if tables else None
    except Exception as e:  # noqa: BLE001 - as run: a record nobody could read is a stop
        stopped = f"stopped: the record of earlier runs could not be read ({type(e).__name__}: {e})"[:400]
    if stopped:
        say(runlog.plain(stopped))
    leads = leads_fn(pd.Timestamp(mp["cut"]), now) if leads_fn else []
    research_b, write_b = request.research_body(mp, leads), request.write_body(mp)
    searches, est = cost.fit_searches(research_b, write_b)
    research_b = request.research_body(mp, leads, searches)
    month, morning = store.total_month_spend(now), store.morning_spend(now) if tables else 0.0
    plan = cost.plan(est["high"]["usd"]["total"], month, morning)
    if stopped:
        plan = {**plan, "send": False, "note": stopped}
    state = store.morning_state(mp["date"]) if tables else None
    say(runlog.line(runlog.facts(mp, state, month, morning, leads, feeds, research_b, write_b)))
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    files = {"pack": mp, "research_request": research_b, "write_request": write_b,
             "estimate": {**est, "assumptions": cost.ASSUMPTIONS, "plan": plan, "leads": leads}}
    for name, body in files.items():
        (out / f"morning-{mp['date']}.{name}.json").write_text(json.dumps(body, indent=1, default=str))
    return {"date": mp["date"], "action": "dry_run", "ok": True, "searches": searches, "plan": plan,
            "estimate_usd": {"low": est["low"]["usd"]["total"], "high": est["high"]["usd"]["total"]},
            "files": sorted(str(out / f"morning-{mp['date']}.{n}.json") for n in files)}
