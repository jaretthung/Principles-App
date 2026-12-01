"""Past-case research (step c): the cause of a past move, looked up once, later, with hindsight.

`mca cases DATE --nightly` runs after the night's brief (daily.yml). It is off unless the repository
variable MCA_CASES equals "on" (SWITCH); off, it sends nothing and exits 0. It also needs migration
20261130000700 (the case_studies table); without it, nothing is sent.

For the day's stored pack, each past case on a card (past_cases.items) that has no case_studies row yet is a
candidate, in card order. Each is researched by two calls, as the brief is: a research call with the web
search tool (max_uses MAX_SEARCHES: a limit per turn, which searches run from code can pass), then a call
that turns the notes into one JSON record in CASE_SCHEMA (structured output and citations cannot share a
call). The model is given the ticker, the date,
the day's move and the stored event that day, and never what happened after: the outcome is code's.

Spending, before each case:
- slots: min(MAX_SLOTS, floor((DAILY_CAP - the day's brief and case spending) / one case's high estimate));
- month: month-to-date (store.total_month_spend: briefs' usage, these runs, and the research tables) plus
  one case's high estimate must stay within MONTH_LIMIT_USD, below the $90 guard, keeping the rest for briefs;
- reserve before paying: a usage entry (run "cases") reserving the case's high estimate is written to the
  day's briefs row before the first call; the entry written after the calls settles it. Never settled, it
  counts as spent at the reserved amount (store.effective_usage);
- a case with MAX_PAID_PER_CASE paid attempts (ever, not per month) is not sent again;
- no case is researched while the day's brief is not kept (a later entry may still retry the brief).
- after each case: if its settled cost passed its high estimate, no further case that night (a ::warning::
  in the run log); the day and month stops use settled spend, so an overrun is bounded to one case.

A researched case is stored whatever its checks found (paid once, kept), with the validator's result: the
page reads it from the table and shows a cause only from a record that passed (attach_research is that rule;
it is never applied to a saved pack, whose hash would change). Nothing here reads or names the
cause counts (causes.py), and causes.py never reads case_studies.
"""

from __future__ import annotations

import copy
import json
import math
import os
import re
import uuid
from datetime import date, timedelta
from typing import Any

import pandas as pd

from .brief import cost, writer
from .brief.schema import CAUSE_TYPES, GIST_MAX, VIA
from .brief.validate import COPY_RUN, FIGURE, copies
from .stats.past_cases import LABEL

SWITCH = "MCA_CASES"
VERSION = "case/1"
MODEL = writer.MODEL
MAX_SEARCHES = 3
MAX_SLOTS = 6
MONTH_LIMIT_USD = 60.00          # cases run only while month-to-date stays within this (the planner, 2026-11-30)
MAX_PAID_PER_CASE = 2
MAX_RESUMES = 1                  # research calls per case: 1 + this (a paused turn resumed once), not the brief's
WRITE_ATTEMPTS = 2
RESEARCH_MAX_TOKENS, WRITE_MAX_TOKENS = 8000, 6000
BEFORE, AFTER = 1, 3             # a reported cause needs a source published from day-1 to day+3
RESEARCHED = "researched later, with hindsight"
FAILED = "researched, did not pass the checks"
WITHDRAWN = "researched, then withdrawn as wrong"
NOT_RESEARCHED = "not researched yet"
BASIS = ("reported", "inferred", "unexplained")

CASE_RESEARCH_SYSTEM = """\
You research the cause of one past stock market move, long after it happened.

You are given a ticker, its name, a trading day, how much it moved that day (and its benchmark), and any \
scheduled event stored for that day. Search for reporting that explains the move: company releases and \
filings, agency statements, established news organisations. Look for what became public the day before or \
on the day; reporting published within three days after can confirm it.

You are not told what happened next, and must not look for it or mention it: the record is about that one \
day's cause.

Write plain notes. For each source give its url, title and publisher exactly as the page gives them, when it \
was published as the page states it (never a search result's page age), and in one or two sentences, in your \
own words, what it says about the cause. If nothing explains the move, write "no cause found"; that is a \
valid finding. Never repeat a query; stay within the search budget."""

CASE_WRITE_SYSTEM = """\
You turn research notes about one past market move into one JSON record, in the schema given.

- basis: "reported" only when a source in the notes states the cause; "inferred" when the sources are \
consistent with a cause none states; "unexplained" when nothing explains it.
- reported: what the sources say caused it, citing them as [N], N counting from 1 in `sources`. Empty unless \
the basis is "reported".
- reading: your own reading, shown as "not confirmed by a source": why one explanation fits better, or what \
the research did not find.
- cause_type: the kind of the main cause; none_found when, and only when, the basis is "unexplained".
- via: the market paths the cause took, as data; may be empty.
- sources: only sources from the notes, with url, title and publisher exactly as given there, `published` \
as the notes give it (an ISO date, or empty), and a gist: one sentence of at most 200 characters, in your \
own words, saying what the source reports. Never quote a source in a gist.

No figures in reported, reading or a gist: no percentages, prices, dollar amounts or basis points. Code shows \
the move. Never say what happened after the day."""

CASE_SCHEMA: dict[str, Any] = {
    "$id": VERSION,
    "type": "object",
    "additionalProperties": False,
    "required": ["ticker", "date", "basis", "reported", "reading", "cause_type", "via", "sources"],
    "properties": {
        "ticker": {"type": "string"},
        "date": {"type": "string"},
        "basis": {"type": "string", "enum": list(BASIS)},
        "reported": {"type": "string"},
        "reading": {"type": "string"},
        "cause_type": {"type": "string", "enum": list(CAUSE_TYPES)},
        "via": {"type": "array", "items": {"type": "string", "enum": list(VIA)}},
        "sources": {"type": "array", "items": {
            "type": "object", "additionalProperties": False,
            "required": ["url", "title", "publisher", "published", "gist"],
            "properties": {"url": {"type": "string"}, "title": {"type": "string"}, "publisher": {"type": "string"},
                           "published": {"type": "string"}, "gist": {"type": "string"}}}},
    },
}


def enabled(env=None) -> bool:
    return (env if env is not None else os.environ).get(SWITCH, "").strip() == "on"


def key(ticker: str, day) -> tuple[str, str]:
    return str(ticker), str(pd.Timestamp(day).date())


# --------------------------------------------------------------------------------------- what to research

def pending(pack: dict, done: set[tuple[str, str]]) -> list[dict]:
    """The pack's past cases with no stored research, in card order, each once."""
    out, seen = [], set(done)
    for card in pack.get("cards") or []:
        for item in (card.get("past_cases") or {}).get("items") or []:
            k = key(item["ticker"], item["date"])
            if k not in seen:
                seen.add(k)
                out.append(item)
    return out


def case_input(item: dict, name: str | None = None) -> dict:
    """What the model is told about a case: the day and its move, never what followed (no outcome, no window)."""
    m = item.get("move") or {}
    pct = lambda v: None if v is None else round(float(v) * 100, 2)
    ev = item.get("event")
    return {"ticker": item["ticker"], "name": name, "date": item["date"],
            "move": {"return_pct": pct(m.get("return")), "usual_daily_swings": None if m.get("z") is None
                     else round(float(m["z"]), 1), "benchmark": m.get("benchmark"),
                     "benchmark_return_pct": pct(m.get("benchmark_return")),
                     "whole_market_moved": bool(item.get("market_day"))},
            "stored_event": {k: ev.get(k) for k in ("event_key", "name", "date", "time_et")} if ev else None}


def requests(case: dict, model: str = MODEL) -> dict:
    """The two request bodies for one case; the write call's notes are a placeholder until research returns."""
    text = "Past move to research:\n" + json.dumps(case, ensure_ascii=False)
    research = {
        "model": model, "max_tokens": RESEARCH_MAX_TOKENS, "stream": True, "thinking": {"type": "adaptive"},
        "output_config": {"effort": "medium"},
        "system": [{"type": "text", "text": CASE_RESEARCH_SYSTEM}],
        "tools": [{"type": writer.WEB_SEARCH_TOOL, "name": "web_search", "max_uses": MAX_SEARCHES}],
        "messages": [{"role": "user", "content": [
            {"type": "text", "text": text, "cache_control": writer.CACHE},
            {"type": "text", "text": f"Research the cause of this move with at most {MAX_SEARCHES} searches."}]}],
        "fallbacks": "default",
    }
    write = {
        "model": model, "max_tokens": WRITE_MAX_TOKENS, "stream": True, "thinking": {"type": "adaptive"},
        "output_config": {"effort": "medium",
                          "format": {"type": "json_schema", "schema": writer.api_schema(CASE_SCHEMA)}},
        "system": [{"type": "text", "text": CASE_WRITE_SYSTEM}],
        "messages": [{"role": "user", "content": [
            {"type": "text", "text": text},
            {"type": "text", "text": "Research notes:\n\n" + writer.RESEARCH_NOTES, "cache_control": writer.CACHE},
            {"type": "text", "text": f"Write the record ({VERSION}) for {case['ticker']} on {case['date']}."}]}],
        "fallbacks": "default",
    }
    return {"research": research, "write": write}


def estimate(reqs: dict, model: str = MODEL) -> dict:
    """Low and high cost of one case, on cost.py's assumptions (characters per token, tokens per search).

    Low: one research call, one search, short replies, one write. High: research_one's real bounds, every call
    using its whole max_tokens: 1 + MAX_RESUMES research calls, each re-reading the request, every search result
    and the earlier calls' output at the full input rate (no cache discount assumed), then WRITE_ATTEMPTS writes,
    each with the notes (a research call's whole output) and, after the first, the rejected record."""
    A, p = cost.ASSUMPTIONS, cost.PRICES[model]
    chars = lambda b: len(json.dumps([b["system"], b["messages"]], ensure_ascii=False))
    out = {}
    for case in ("low", "high"):
        cpt = A["chars_per_token"][case]
        base = chars(reqs["research"]) / cpt + cost.TOOL_SYSTEM_TOKENS
        write_base = chars(reqs["write"]) / cpt
        if case == "low":
            n, calls, r_out, notes, writes, w_out = 1, 1, 1500, 800, 1, 800
        else:
            n, calls, r_out, notes = MAX_SEARCHES, 1 + MAX_RESUMES, RESEARCH_MAX_TOKENS, RESEARCH_MAX_TOKENS * (1 + MAX_RESUMES)
            writes, w_out = WRITE_ATTEMPTS, WRITE_MAX_TOKENS
        searched = n * A["tokens_per_search"][case]
        research_in = sum(base + searched + i * r_out for i in range(calls))
        write_in = sum(write_base + notes + (w_out if i else 0) for i in range(writes))
        usd = ((research_in + write_in) * p["input"] + (calls * r_out + writes * w_out) * p["output"]) / 1e6 \
            + n * cost.WEB_SEARCH_PER_1000 / 1000
        out[case] = round(usd, 4)
    return out


def slots(day_spent: float, case_high: float, done_today: int = 0) -> int:
    """How many cases may still be sent today: min(MAX_SLOTS, floor((DAILY_CAP - day_spent) / case_high))."""
    if case_high <= 0:
        return 0
    free = math.floor(max(0.0, cost.DAILY_CAP_USD - day_spent) / case_high + 1e-9)
    return max(0, min(MAX_SLOTS - done_today, free))


# ----------------------------------------------------------------------------------------------- checks

def _iso(s: str | None) -> date | None:
    try:
        return date.fromisoformat((s or "")[:10])
    except ValueError:
        return None


def validate(rec: Any, case: dict, searched: set[str], dates: dict[str, str | None],
             passages: list[str]) -> dict:
    """Checks on one record. Returns ok, errors, and per source: its url as searched, the date code confirms
    (from the search results, else the record's), and `later` (published after day+AFTER)."""
    from .brief.validate import match_searched

    errors: list[str] = []
    if not isinstance(rec, dict):
        return {"ok": False, "errors": ["the reply is not a JSON object"], "sources": []}
    for f in CASE_SCHEMA["required"]:
        if f not in rec:
            errors.append(f"missing {f}")
    if errors:
        return {"ok": False, "errors": errors, "sources": []}
    if (rec["ticker"], rec["date"]) != (case["ticker"], case["date"]):
        errors.append(f"the record is for {rec['ticker']} {rec['date']}, not {case['ticker']} {case['date']}")
    basis, ct = rec["basis"], rec["cause_type"]
    if basis not in BASIS or ct not in CAUSE_TYPES:
        errors.append(f"unknown basis {basis!r} or cause_type {ct!r}")
    if (basis == "unexplained") != (ct == "none_found"):
        errors.append("cause_type none_found goes with basis unexplained, and only with it")
    if any(v not in VIA for v in rec["via"] or []):
        errors.append(f"unknown via in {rec['via']}")
    for f in ("reported", "reading"):
        if FIGURE.search(rec.get(f) or ""):
            errors.append(f"{f} gives a figure; code shows the move")
    day = _iso(case["date"])
    srcs, cited = [], {int(n) for n in re.findall(r"\[(\d+)\]", rec.get("reported") or "")}
    for i, s in enumerate(rec["sources"] or [], 1):
        url = match_searched(s.get("url"), searched)
        when = _iso(dates.get(url)) if url else None
        when = when or _iso(s.get("published"))
        later = bool(when and day and when > day + timedelta(days=AFTER))
        early = bool(when and day and when < day - timedelta(days=BEFORE))
        srcs.append({**s, "url": url or s.get("url"), "date": when.isoformat() if when else None,
                     "date_from": "search results" if url and dates.get(url) else ("the record" if when else None),
                     "later": later, "in_window": bool(when) and not later and not early})
        if url is None:
            errors.append(f"source {i} is not among the search results: {s.get('url')}")
        g = s.get("gist") or ""
        if not g.strip() or len(g) > GIST_MAX:
            errors.append(f"source {i}'s gist must be one sentence of at most {GIST_MAX} characters")
        if FIGURE.search(g):
            errors.append(f"source {i}'s gist gives a figure")
        if copies(g, passages):
            errors.append(f"source {i}'s gist copies {COPY_RUN}+ words from the cited text")
    if any(n < 1 or n > len(srcs) for n in cited):
        errors.append("reported cites a source that is not listed")
    if basis == "reported":
        if not (rec.get("reported") or "").strip() or not cited:
            errors.append("a reported cause needs text citing its sources as [N]")
        elif not any(srcs[n - 1]["in_window"] for n in cited if 1 <= n <= len(srcs)):
            errors.append(f"a reported cause needs a cited source published from day-{BEFORE} to day+{AFTER}")
    elif (rec.get("reported") or "").strip():
        errors.append("reported must be empty unless the basis is reported")
    counts = {"in_window": sum(s["in_window"] for s in srcs), "later": sum(s["later"] for s in srcs),
              "undated": sum(s["date"] is None for s in srcs)}
    return {"ok": not errors, "errors": errors, "sources": srcs, "counts": counts}


# ---------------------------------------------------------------------------------------------- calling

def _passages(blocks: list) -> list[str]:
    """The cited text of every citation in the research turns: what a gist must not copy."""
    out = []
    for b in blocks:
        for c in getattr(b, "citations", None) or []:
            t = getattr(c, "cited_text", None)
            if t:
                out.append(t)
    return out


def research_one(client, case: dict, model: str = MODEL) -> dict:
    """The two calls for one case. Every call is in `calls` as soon as it returns; an exception carries them
    (send.SendError) so the caller records what was paid."""
    from .brief import send

    reqs = requests(case, model)
    ledger: list[dict] = []
    try:
        body = reqs["research"]
        messages, blocks = copy.deepcopy(body["messages"]), []
        for _ in range(1 + MAX_RESUMES):
            msg = send._stream(client, {**body, "messages": messages})
            ledger.append(send._call_record(msg, "research"))
            blocks += list(msg.content)
            if msg.stop_reason != "pause_turn":
                break
            messages = [*messages, {"role": "assistant", "content": msg.content}]
        notes = "\n\n".join(b.text for b in blocks if getattr(b, "type", None) == "text" and b.text.strip())
        searches = send._searches(blocks)
        searched, dates, passages = send.searched_urls(searches), send.source_dates(searches), _passages(blocks)
        wbody = copy.deepcopy(reqs["write"])
        for blk in wbody["messages"][0]["content"]:
            blk["text"] = blk["text"].replace(writer.RESEARCH_NOTES, notes or "(no notes)")
        base = list(wbody["messages"][0]["content"])
        rec, v = None, {"ok": False, "errors": ["not written"], "sources": []}
        for _ in range(WRITE_ATTEMPTS):
            msg = send._stream(client, wbody)
            ledger.append(send._call_record(msg, "write"))
            text = next((b.text for b in msg.content if getattr(b, "type", None) == "text"), "")
            try:
                rec = json.loads(text)
            except json.JSONDecodeError as e:
                rec = None
                v = {"ok": False, "errors": [f"the reply is not JSON ({e})"], "sources": []}
            else:
                v = validate(rec, case, searched, dates, passages)
            if v["ok"]:
                break
            retry = ("Your record (below) was rejected. Fix every problem and write it again.\n\nProblems:\n"
                     + "\n".join(f"- {p}" for p in v["errors"]) + "\n\nRejected record:\n" + text)
            wbody = {**wbody, "messages": [{**wbody["messages"][0],
                                             "content": [*base, {"type": "text", "text": retry}]}]}
    except Exception as e:
        raise send.SendError(f"{type(e).__name__}: {e}", ledger) from e
    return {"record": rec, "validator": v, "calls": ledger, "searches": searches,
            "spent_usd": round(sum(c["spend"]["total_usd"] for c in ledger), 6),
            "served_models": sorted({c["model"] for c in ledger})}


def row(case: dict, res: dict, model: str, now) -> dict:
    """The case_studies row for one researched case."""
    rec = res["record"] if isinstance(res["record"], dict) else {}
    v = res["validator"]
    research = {k: rec.get(k) for k in ("basis", "reported", "reading", "cause_type", "via")}
    return {"ticker": case["ticker"], "day": case["date"], "research": research,
            "sources": v.get("sources") or [], "model": ",".join(res["served_models"]) or model,
            "usage": {"steps": [{"step": c["step"], "model": c["model"], "usage": c["usage"],
                                 "usd": c["spend"]["total_usd"]} for c in res["calls"]],
                      "searches": len(res["searches"])},
            "cost_usd": res["spent_usd"],
            "validator": {k: v.get(k) for k in ("ok", "errors", "counts")},
            "research_version": VERSION, "researched_at": pd.Timestamp(now).isoformat()}


# ------------------------------------------------------------------------------------------ the nightly run

def _entries(state: dict | None) -> list[dict]:
    from .store import effective_usage

    return effective_usage((state or {}).get("usage"))


def _day_spent(state: dict | None) -> float:
    """What the day's row has spent or holds reserved: the brief's runs and these. The brief's own high
    estimate counts when larger than what it spent, as the slots rule asks."""
    entries = _entries(state)
    spent = sum(float(e.get("cost_usd") or 0) for e in entries)
    highs = [float((e.get("estimate_usd") or {}).get("high") or 0) for e in entries
             if e.get("run", "nightly") == "nightly" and isinstance(e.get("estimate_usd"), dict)]
    brief = sum(float(e.get("cost_usd") or 0) for e in entries if e.get("run", "nightly") == "nightly")
    return round(spent - brief + max([brief, *highs]), 6)


def _paid_ever(store) -> dict[tuple[str, str], int]:
    """Paid attempts per case over every stored day, not only this month: MAX_PAID_PER_CASE is for life."""
    out: dict[tuple[str, str], int] = {}
    for e in store.research_ledger(all_time=True):
        if e.get("run") == "cases" and float(e.get("cost_usd") or 0) > 0 and e.get("case"):
            k = tuple(e["case"])
            out[k] = out.get(k, 0) + 1
    return out


def run(store, day: str, client_factory, now=None, model: str = MODEL, names: dict | None = None) -> dict:
    """Research the day's pending past cases within the slots and the month limit (see the module docstring)."""
    from .brief import send

    now = pd.Timestamp(now) if now is not None else pd.Timestamp.now(tz="UTC")
    if not store.has_case_table():
        return {"date": day, "action": "blocked", "ok": False, "done": [],
                "note": "migration 20261130000700 is not applied (case_studies): nothing sent"}
    pack = store.load_pack(day)
    if not pack:
        return {"date": day, "action": "none", "ok": True, "done": [], "note": "the day is not saved"}
    from .brief import nightly

    if nightly._keep(store.brief_state(day)) is None:
        # A brief not kept yet may still be retried by a later entry (up to two paid briefs a day): research
        # waits, so the day's cap holds whatever that retry spends.
        return {"date": day, "action": "none", "ok": True, "done": [],
                "note": "the day's brief is not kept yet: no case researched (a retry could still spend)"}
    todo = pending(pack, store.cases_done())
    if not todo:
        return {"date": day, "action": "none", "ok": True, "done": [], "note": "no past case left to research"}
    paid = _paid_ever(store)
    done, skipped = [], []
    for item in todo:
        k = key(item["ticker"], item["date"])
        case = case_input(item, (names or {}).get(item["ticker"]))
        high = estimate(requests(case, model), model)["high"]
        state = store.brief_state(day)
        today = sum(1 for e in _entries(state) if e.get("run") == "cases" and not e.get("reservation"))
        if slots(_day_spent(state), high, today) < 1:
            skipped.append({"case": k, "why": f"no slot left today under the ${cost.DAILY_CAP_USD:.2f} day"})
            break
        mtd = store.total_month_spend(now)
        if mtd + high > MONTH_LIMIT_USD:
            skipped.append({"case": k, "why": f"${mtd:.2f} spent this month plus ${high:.2f} would pass "
                                              f"the ${MONTH_LIMIT_USD:.0f} limit for cases"})
            break
        if paid.get(k, 0) >= MAX_PAID_PER_CASE:
            skipped.append({"case": k, "why": f"{paid[k]} paid attempts already (at most {MAX_PAID_PER_CASE}, ever)"})
            continue
        rid = uuid.uuid4().hex
        base = {"run": "cases", "case": list(k), "model_requested": model, "estimate_usd": {"high": high}}
        try:
            store.record_usage(day, {**base, "at": now.isoformat(), "written_by": "reserved", "reservation": rid,
                                     "cost_usd": high})
        except Exception as e:  # noqa: BLE001 - nothing is sent without a reservation
            return {"date": day, "action": "blocked", "ok": False, "done": done, "skipped": skipped,
                    "error": f"{type(e).__name__}: {e}"[:300],
                    "note": "the spend could not be reserved before the first paid call: nothing more sent"}
        try:
            res = research_one(client_factory(), case, model)
        except Exception as e:  # noqa: BLE001 - record what was paid, then stop for the night
            spent = e.spent_usd if isinstance(e, send.SendError) else 0.0
            store.record_usage(day, {**base, "at": now.isoformat(), "written_by": "model",
                                     "settles": rid, "cost_usd": spent, "error": str(e)[:300]})
            return {"date": day, "action": "unreachable", "ok": False, "done": done, "skipped": skipped,
                    "error": str(e)[:300]}
        entry = {**base, "at": now.isoformat(), "written_by": "model", "settles": rid,
                 "cost_usd": res["spent_usd"], "served_models": res["served_models"], "ok": res["validator"]["ok"]}
        try:
            store.save_case(row(case, res, model, now))
        except Exception as e:  # noqa: BLE001 - the cost is still recorded below
            entry["error"] = f"saving the case: {type(e).__name__}: {e}"[:300]
        store.record_usage(day, entry)
        paid[k] = paid.get(k, 0) + 1
        done.append({"case": k, "ok": res["validator"]["ok"], "cost_usd": res["spent_usd"],
                     "errors": res["validator"]["errors"][:5], "saved": "error" not in entry})
        if res["spent_usd"] > high:
            # max_uses is a turn limit that searches run from code (dynamic filtering) can pass, so the high
            # is not a hard bound. The day and month stops use settled spend; this stops at the first overrun.
            overrun = {"case": k, "spent_usd": res["spent_usd"], "high_usd": high}
            return {"date": day, "action": "researched", "ok": all(d["saved"] for d in done), "done": done,
                    "skipped": skipped, "overrun": overrun,
                    "note": f"{k[0]} {k[1]} cost ${res['spent_usd']:.4f}, over its high estimate "
                            f"${high:.4f}: no further case tonight"}
    return {"date": day, "action": "researched" if done else "none", "ok": all(d["saved"] for d in done),
            "done": done, "skipped": skipped}


# ------------------------------------------------------------------------------------------- the page

def attach_research(cards: list[dict], research: dict[tuple[str, str], dict]) -> None:
    """Put stored research on the cards' past cases: a record that passed its checks as `cause`, with
    cause_status RESEARCHED; one that did not, cause null and cause_status FAILED; one marked superseded
    (migration 20261201001000), cause null and cause_status WITHDRAWN, whatever its checks found."""
    for card in cards:
        for item in (card.get("past_cases") or {}).get("items") or []:
            r = research.get(key(item["ticker"], item["date"]))
            if not r:
                continue
            if r.get("superseded_at"):
                item["cause"], item["cause_status"] = None, WITHDRAWN
            elif (r.get("validator") or {}).get("ok"):
                item["cause"] = {**(r.get("research") or {}), "label": LABEL,
                                 "sources": [{k: s.get(k) for k in ("url", "title", "publisher", "date", "gist",
                                                                    "later")} for s in r.get("sources") or []],
                                 "researched_at": str(r.get("researched_at"))[:10],
                                 "research_version": r.get("research_version")}
                item["cause_status"] = RESEARCHED
            else:
                item["cause"], item["cause_status"] = None, FAILED
