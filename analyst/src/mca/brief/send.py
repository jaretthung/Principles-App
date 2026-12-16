"""Send the writer's two calls for one day, and record everything that came back.

The only module with a model call. It takes a client (anthropic.Anthropic, or a
fake in tests) and the request bodies writer.build_requests made, so what is
sent is exactly what the dry run shows:

1. count_tokens for the research call (when asked), then the research call with
   the web-search tool, resumed on `pause_turn` up to MAX_RESUMES times, each resume
   with max_uses less the searches already billed (none once they reach it);
2. the write call with step 1's notes in place of the placeholder (counted
   first, when asked); its reply is parsed, checked for the stripped schema
   constraints, rendered and validated. A rejected draft gets one more attempt
   with the errors and the rejected draft after the cached prefix
   (MAX_WRITE_ATTEMPTS in all).

Guards, before anything is sent: the day has cards (a day with none takes the
template and no call), cost.plan allows it (the daily cap and the monthly
guard at the high estimate), and the caller has checked the switch and the key
(cli.cmd_write). Nothing here saves to the database; the result is a dict for
the artifact and the job summary (`summary`).

The key is the client's: this module never reads, prints or stores it.
"""

from __future__ import annotations

import copy
import json
import re
from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo

from . import cost, verify, writer
from . import release_day as release_day_mod
from .render import render
from .validate import validate

MAX_RESUMES = 3          # pause_turn resumes of the research turn
MAX_WRITE_ATTEMPTS = 2   # the first draft, and one rewrite after the validator rejects it
NEW_YORK = ZoneInfo("America/New_York")


class SendError(RuntimeError):
    """A failure after the run started sending: `calls` holds every call already made (each paid), and
    `spent_usd` their cost, so the caller can record what was spent."""

    def __init__(self, message: str, calls: list[dict], searches: list[dict] | None = None):
        super().__init__(message)
        self.calls = calls
        self.searches = searches or []
        self.spent_usd = round(sum(c["spend"]["total_usd"] for c in calls), 6)


def _dump(x: Any) -> Any:
    if hasattr(x, "model_dump"):
        return x.model_dump(mode="json", exclude_none=True)
    if isinstance(x, list):
        return [_dump(v) for v in x]
    return x


def _stream(client, body: dict):
    """One streamed call; the final message. The refusal-fallback beta goes with `fallbacks`."""
    kw = {k: v for k, v in body.items() if k != "stream"}
    betas = {"betas": [writer.FALLBACK_BETA]} if "fallbacks" in kw else {}
    with client.beta.messages.stream(**kw, **betas) as s:
        return s.get_final_message()


def _count(client, body: dict) -> dict:
    """count_tokens for `body`; an error is recorded, not raised (the count is a measurement, not a gate)."""
    ct = writer.count_tokens_request(body)["body"]
    try:
        r = client.messages.count_tokens(**ct)
        return {"input_tokens": r.input_tokens}
    except Exception as e:  # noqa: BLE001 - any failure to count is recorded and the run goes on
        return {"error": f"{type(e).__name__}: {str(e)[:300]}"}


def _call_record(msg, step: str) -> dict:
    usage = _dump(msg.usage) or {}
    return {"step": step, "model": msg.model, "stop_reason": msg.stop_reason, "usage": usage,
            "spend": cost.spend(usage, msg.model)}


def _searches(blocks: list) -> list[dict]:
    """Each search made and what it returned: query, then url, title and page age of each result."""
    out, by_id = [], {}
    for b in blocks:
        t = getattr(b, "type", None)
        if t == "server_tool_use" and getattr(b, "name", "") == "web_search":
            rec = {"query": (getattr(b, "input", None) or {}).get("query"), "results": []}
            by_id[b.id] = rec
            out.append(rec)
        elif t == "web_search_tool_result":
            rec = by_id.get(getattr(b, "tool_use_id", None))
            if rec is None:
                rec = {"query": None, "results": []}
                out.append(rec)
            content = getattr(b, "content", None)
            if isinstance(content, list):
                rec["results"] = [{"url": getattr(r, "url", None), "title": getattr(r, "title", None),
                                   "page_age": getattr(r, "page_age", None)} for r in content]
            else:
                rec["error"] = getattr(content, "error_code", None) or str(_dump(content))[:200]
    return out


_MONTHS = {m: i for i, m in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov",
                                       "dec"), 1)}


def page_date(page_age: Any) -> str | None:
    """A search result's page age as an ISO date, when it is a date ("November 24, 2026", "24 Nov 2026",
    "2026-11-24T..."); None for a relative age ("5 days ago") or anything else."""
    if not isinstance(page_age, str):
        return None
    t = page_age.strip()
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", t)
    if m:
        y, mo, d = map(int, m.groups())
    else:
        m = (re.match(r"^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b", t)
             or re.match(r"^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})\b", t))
        if not m:
            return None
        a, b, y = m.groups()
        mon, d = (a, b) if a[0].isalpha() else (b, a)
        if mon.lower() not in _MONTHS:
            return None
        mo, d, y = _MONTHS[mon.lower()], int(d), int(y)
    try:
        return date(y, mo, d).isoformat()
    except ValueError:
        return None


def source_dates(searches: list[dict]) -> dict[str, str | None]:
    """url -> the date its search result gave (None when it gave only a relative age, or none)."""
    out: dict[str, str | None] = {}
    for s in searches:
        for r in s.get("results") or []:
            if r.get("url"):
                out[r["url"]] = out.get(r["url"]) or page_date(r.get("page_age"))
    return out


def searched_urls(searches: list[dict]) -> set[str]:
    """Every URL the searches returned: the only pages a draft may cite."""
    return {r["url"] for s in searches for r in s.get("results") or [] if r.get("url")}


def copy_searched_urls(draft: dict, searched: set[str]) -> tuple[dict, list[dict]]:
    """Each source's URL replaced by the searched URL it matches (validate.match_searched: no scheme, "www.",
    tracking parameters or trailing slash; the path's case only when that names one page), so the stored URL
    is one the search returned, copied by code. A source matching none is left as typed, and the validator
    rejects it. Returns the draft and the swaps."""
    from .validate import match_searched

    swaps, sources = [], []
    for src in draft.get("sources") or []:
        if isinstance(src, dict) and isinstance(src.get("url"), str):
            hit = match_searched(src["url"], searched)
            if hit is not None and hit != src["url"]:
                swaps.append({"typed": src["url"], "searched": hit})
                src = {**src, "url": hit}
        sources.append(src)
    return ({**draft, "sources": sources} if swaps else draft), swaps


def billed_searches(usage: dict) -> int:
    """Searches one call was billed for (usage.server_tool_use.web_search_requests)."""
    return int(((usage or {}).get("server_tool_use") or {}).get("web_search_requests") or 0)


def _max_uses(body: dict) -> int | None:
    return next((t["max_uses"] for t in body.get("tools") or [] if t.get("name") == "web_search"
                 and isinstance(t.get("max_uses"), int)), None)


def _with_max_uses(body: dict, n: int) -> dict:
    return {**body, "tools": [{**t, "max_uses": n} if t.get("name") == "web_search" else t
                              for t in body.get("tools") or []]}


def research(client, body: dict, count_tokens: bool = True, ledger: list | None = None) -> dict:
    """Step 1: the notes (the joined text blocks of every turn), the searches, and each turn's usage. Each call
    made is also appended to `ledger` as soon as it returns. A paused turn is resumed (up to MAX_RESUMES times)
    with max_uses lowered by the searches already billed, and not resumed once they reach the request's
    max_uses, so the calls together are held to it (cost.ASSUMPTIONS["searches"])."""
    out: dict[str, Any] = {"count_tokens": _count(client, body) if count_tokens else None, "turns": []}
    messages = copy.deepcopy(body["messages"])
    blocks: list = []
    cap, billed = _max_uses(body), 0
    for i in range(1 + MAX_RESUMES):
        req = {**body, "messages": messages}
        if i and cap is not None:
            req = _with_max_uses(req, cap - billed)
        msg = _stream(client, req)
        out["turns"].append(_call_record(msg, "research"))
        if ledger is not None:
            ledger.append(out["turns"][-1])
        blocks += list(msg.content)
        billed += billed_searches(out["turns"][-1]["usage"])
        if msg.stop_reason != "pause_turn":
            break
        if cap is not None and billed >= cap:
            out["budget_stop"] = f"{billed} searches billed of max_uses {cap}: the paused turn is not resumed"
            break
        messages = [*messages, {"role": "assistant", "content": msg.content}]
    out["stop_reason"] = out["turns"][-1]["stop_reason"]
    out["searches_billed"] = billed
    out["notes"] = "\n\n".join(b.text for b in blocks if getattr(b, "type", None) == "text" and b.text.strip())
    out["searches"] = _searches(blocks)
    out["passages"] = cited_passages(blocks)
    return out


def cited_passages(blocks: list) -> list[dict]:
    """Every citation in the research turns as {url, text}: the page it came from (a web search result
    location's url, or None) and its cited text. A gist must not copy any text (validate.copies); a quote is
    checked against its own source's passages only (validate.passages_for)."""
    return [{"url": getattr(c, "url", None), "text": c.cited_text}
            for b in blocks for c in (getattr(b, "citations", None) or []) if getattr(c, "cited_text", None)]


def _retry_text(draft: Any, problems: list[str]) -> str:
    return ("Your previous draft (below) was rejected. Fix every problem listed and write the whole draft "
            "again, in the same schema.\n\nProblems:\n" + "\n".join(f"- {p}" for p in problems) +
            "\n\nRejected draft:\n" + (json.dumps(draft, ensure_ascii=False) if not isinstance(draft, str) else draft))


def write(client, pack: dict, body: dict, notes: str, count_tokens: bool = True, instruments=None,
          dates: dict[str, str | None] | None = None, searched: set[str] | None = None,
          ledger: list | None = None, gist: bool = False, passages: list | None = None,
          explainers: bool = False, release_day: list[dict] | None = None) -> dict:
    """Step 2: up to MAX_WRITE_ATTEMPTS drafts, each parsed, checked, rendered and validated. `dates`: each
    searched url's date from the search results (source_dates), shown on the rendered sources. `searched`:
    the URLs the searches returned (a source must be one). Each call is appended to `ledger` as it returns.
    `explainers`: brief-draft/5 (implies the gist); a consensus is checked against `passages`.
    `release_day` (plan 5, release_day.release_day_trigger's events): the reply is the release-day schema's fields,
    made into the stored brief-draft/5 draft by code (release_day.draft) before it is rendered and validated; no
    verifier runs (there is no sourced claim to check), so the gate's untied findings fail the draft, as when the
    verifier did not run."""
    explainers = writer.use_explainers(pack, explainers) or bool(release_day)
    gist = gist or explainers
    version = writer.VERSION_EXPLAINERS if explainers else writer.VERSION_GIST if gist else None
    body = copy.deepcopy(body)
    content = body["messages"][0]["content"]
    for blk in content:
        blk["text"] = blk["text"].replace(writer.RESEARCH_NOTES, notes or "(the research step returned no notes)")
    base = list(content)
    pinned = (writer.release_day_schema(pack, writer.release_explainer_ids(pack, release_day)) if release_day
              else writer.draft_schema(pack, gist, explainers))
    out: dict[str, Any] = {"count_tokens": _count(client, body) if count_tokens else None, "attempts": []}
    for _ in range(MAX_WRITE_ATTEMPTS):
        msg = _stream(client, body)
        rec = _call_record(msg, "write")
        if ledger is not None:
            ledger.append(rec)
        problems: list[str] = []
        draft: Any = None
        if msg.stop_reason == "refusal":
            problems.append("the model declined (stop_reason refusal), and no fallback model wrote it")
        else:
            text = next((b.text for b in msg.content if getattr(b, "type", None) == "text"), "")
            try:
                draft = json.loads(text)
            except json.JSONDecodeError as e:
                problems.append(f"the reply is not JSON ({e}); stop_reason {msg.stop_reason}")
                draft = text
        if isinstance(draft, dict):
            if searched is not None:
                draft, rec["sources_copied"] = copy_searched_urls(draft, searched)
            stripped = writer.check_stripped(draft, pinned)
            if release_day:
                rec["reply"] = draft
                draft = release_day_mod.draft(draft, release_day)
            r = render({**draft, "version": version} if version else draft, pack, source_dates=dates or {})
            v = validate(draft, pack, r, instruments=instruments, searched_urls=searched, model_draft=True,
                         gist=gist, passages=passages)
            problems += stripped + [f"{e['where']}: {e['rule']}: {e['detail']}" for e in v["errors"]]
            if release_day:
                problems += [f"{e['where']}: {e['rule']}: {e['detail']}" for e in v.get("outside_untied") or []]
            rec.update({"draft": draft, "stripped": stripped, "validator": v, "rendered": r.to_dict(),
                        "text": r.text()})
        else:
            rec["draft"] = draft
        rec["problems"] = problems
        out["attempts"].append(rec)
        if not problems:
            break
        retry = {**body["messages"][0], "content": [*base, {"type": "text", "text": _retry_text(draft, problems)}]}
        body = {**body, "messages": [retry]}
    last = out["attempts"][-1]
    out["ok"] = not last["problems"]
    if explainers and out["ok"] and not release_day:
        # The independent check (verify.py): one call; it can only remove claims and withhold explainers.
        payload = verify.items(last["draft"], pack, last["rendered"], last["validator"].get("sourced"), passages)
        out["verify"] = verify.run(client, payload, _stream, lambda m: _call_record(m, "verify"))
        if out["verify"]["call"] is not None and ledger is not None:
            ledger.append(out["verify"]["call"])
        # F1: text outside the explainers that the check flags, or that relied on a claim it dropped, fails the
        # brief, which falls back as for any failed validation (never shown).
        applied = verify.apply(last["validator"], out["verify"], pack,
                               [e.get("event") for e in last["rendered"].get("explainers") or []])
        if not applied["ok"]:
            out["ok"] = False
            failed = [e for e in applied["errors"] if e["rule"] == "outside_unverified"]
            out["verify_problems"] = [f"{e['where']}: {e['rule']}: {e['detail']}" for e in failed]
            out["verify_errors"] = [{k: e[k] for k in ("rule", "where", "detail")} for e in failed]
    return out


def calls_of(result: dict) -> list[dict]:
    """Every paid call of a sent run, in order: research turns, write attempts, the verifier's call."""
    v = (result.get("write") or {}).get("verify") or {}
    return result["research"]["turns"] + result["write"]["attempts"] + ([v["call"]] if v.get("call") else [])


class ReserveError(RuntimeError):
    """The spend could not be reserved before the first paid call: nothing was sent."""


def plan_requests(pack: dict, month_to_date_usd: float, model: str = writer.MODEL, gist: bool = False,
                  explainers: bool = False, count_tokens: bool = False,
                  day_spent_usd: float = 0.0, release_day: list[dict] | None = None) -> tuple[dict, dict, dict]:
    """(request, estimate, plan) for the day. With `explainers` (MCA_EXPLAINERS) and an explainer in the pack,
    brief-draft/5 is planned first; when its high estimate would pass the daily cap or the monthly guard, the
    /4 request is planned instead, so the day still gets its brief, without explainers. `request["explainers_plan"]`
    says which and why. `release_day` (a day with no cards, release_day.release_day_trigger's events): the
    release-day brief's one call, whatever `explainers` says (plan 5: it does not need MCA_EXPLAINERS). It has no /4
    fallback: when its high estimate passes a stop, the plan says no and the day keeps the template (nightly)."""
    if release_day and not pack.get("cards"):
        req = writer.build_requests(pack, count_tokens=count_tokens, model=model, release_day=release_day)
        req["explainers_plan"] = {"asked": bool(explainers), "possible": True, "used": True,
                                  "why": "the release-day brief (no card)"}
        return req, cost.estimate(req, model), cost.plan(req, model, month_to_date_usd, day_spent_usd=day_spent_usd)
    asked = writer.use_explainers(pack, explainers)
    req = writer.build_requests(pack, count_tokens=count_tokens, model=model, gist=gist, explainers=asked)
    est, pl = cost.estimate(req, model), cost.plan(req, model, month_to_date_usd, day_spent_usd=day_spent_usd)
    why = None
    if asked and req["calls"] and not pl["send"]:
        why = ("explainers left out: " + (pl["note"] or "over the stops").removeprefix("No brief written: ")
               + " The brief is written without them (brief-draft/4).")
        req = writer.build_requests(pack, count_tokens=count_tokens, model=model, gist=True)
        est, pl = cost.estimate(req, model), cost.plan(req, model, month_to_date_usd, day_spent_usd=day_spent_usd)
    req["explainers_plan"] = {"asked": bool(explainers), "possible": asked, "used": bool(req.get("explainers")),
                              "why": why if why else None if asked or not explainers else
                              "no event explainer passed code's checks today"}
    return req, est, pl


def run(client, pack: dict, month_to_date_usd: float = 0.0, count_tokens: bool = True, instruments=None,
        model: str = writer.MODEL, reserve=None, gist: bool = False, explainers: bool = False,
        day_spent_usd: float = 0.0, pack_hash: str | None = None, release_day: list[dict] | None = None) -> dict:
    """The day's two calls and everything recorded. Refuses (sends nothing) on a day with no cards or when
    cost.plan says no. `reserve(head)`, when given, is called once the plan says send and before the first
    paid call (head carries the estimate); if it raises, nothing is sent and ReserveError is raised.
    `explainers`: brief-draft/5 when the pack has one and it fits the stops (plan_requests). `day_spent_usd`: what
    earlier runs for the day spent, checked with this run's high estimate against the daily cap. `pack_hash`: the
    hash stored with the pack, recorded as it is (one hash per day: the planner, 2026-12-03); None when the pack
    sent is not a stored one. It is never recomputed here, and the request bodies never carry it. `release_day`
    (plan 5): on a day with no cards, the release-day brief: no research step, one write call."""
    req, est, pl = plan_requests(pack, month_to_date_usd, model, gist, explainers, count_tokens, day_spent_usd,
                                 release_day)
    head = {"date": pack["date"], "model": model, "pack_hash": pack_hash, "cards": len(pack.get("cards") or []),
            "search_cap": req.get("search_cap"), "version": req["version"],
            **({"release_day": req["release_day"]} if req.get("release_day") else {}),
            "explainers_plan": req["explainers_plan"],
            "estimate": {k: est[k]["usd"]["total"] for k in ("low", "high")} if req["calls"] else None,
            "plan": pl, "sent": False}
    if not req["calls"]:
        return {**head, "note": "no cards: the template draft, no model call", "template": req["template"]}
    if not pl["send"]:
        return {**head, "note": pl["note"]}
    if reserve is not None:
        try:
            reserve(head)
        except Exception as e:
            raise ReserveError(f"{type(e).__name__}: {e}") from e
    ledger: list[dict] = []
    res: dict = {}
    try:
        if req.get("release_day"):
            # No research step (plan 5): the write call reads the pack alone, and no source can be listed.
            res = {"notes": "", "searches": [], "turns": [], "passages": []}
            wr = write(client, pack, req["calls"][0]["body"], "", count_tokens, instruments, {}, None,
                       ledger=ledger, gist=True, passages=[], explainers=True, release_day=req["release_day"])
        else:
            res = research(client, req["calls"][0]["body"], count_tokens, ledger=ledger)
            wr = write(client, pack, req["calls"][1]["body"], res["notes"], count_tokens, instruments,
                       source_dates(res["searches"]), searched_urls(res["searches"]), ledger=ledger, gist=gist,
                       passages=res.get("passages"), explainers=bool(req.get("explainers")))
    except Exception as e:
        # What was already paid is not lost: the caller records e.spent_usd.
        raise SendError(f"{type(e).__name__}: {e}", ledger, res.get("searches")) from e
    calls = calls_of({"research": res, "write": wr})
    spent = round(sum(c["spend"]["total_usd"] for c in calls), 6)
    return {**head, "sent": True, "research": res, "write": wr, "ok": wr["ok"], "spent_usd": spent,
            "served_models": sorted({c["model"] for c in calls})}


# --- the report a person reads ------------------------------------------------------------------------------

def _same_day(at: str | None, day: str) -> bool | None:
    if not at:
        return None
    try:
        t = datetime.fromisoformat(at)
    except ValueError:
        return at[:10] == day if len(at) >= 10 else None
    return (t.astimezone(NEW_YORK).date().isoformat() if t.tzinfo else t.date().isoformat()) == day


def summary(result: dict) -> str:
    """Markdown for the job summary: the brief, each card's cause and sources, the first attempt's errors,
    and measured cost and tokens per step against the estimate."""
    d = result["date"]
    L = [f"# Writer run, {d}", "",
         f"Model asked: `{result['model']}`; cards: {result['cards']}; sent: {result['sent']}"]
    if result.get("pack_source"):
        L.append(f"Pack: {result['pack_source']}")
    if result.get("no_facts") is not None:
        L += ["", "## Card facts with no value today", ""]
        L += [f"- {x}" for v in result["no_facts"].values() for x in v] or ["- none"]
    if not result["sent"]:
        return "\n".join([*L, "", f"Nothing sent: {result.get('note')}", ""])
    final = result["write"]["attempts"][-1]
    L += [(f"Served by: {', '.join(result['served_models'])}; final draft valid: **{result['ok']}** "
           f"after {len(result['write']['attempts'])} attempt(s)"), "", "## The brief", "", "```",
          (final.get("text") or str(final.get("draft"))[:4000]).rstrip(), "```", ""]
    urls = {r["url"]: r for s in result["research"]["searches"] for r in s.get("results", [])}
    draft = final.get("draft") if isinstance(final.get("draft"), dict) else {}
    rendered = final.get("rendered") or {}
    sources = rendered.get("sources") or draft.get("sources") or []
    L += ["## The day's cause and each card's: as drafted", ""]
    day = draft.get("day_cause") if isinstance(draft.get("day_cause"), dict) else {}
    for c in [{"id": "day_cause", **day}, *(draft.get("cards") or [])]:
        ct = c.get("cause_time") or {}
        rel = f", relation_to_day `{c.get('relation_to_day')}`" if c.get("id") != "day_cause" else ""
        L.append(f"- **{c.get('id')}**, basis `{c.get('basis')}`, cause_type `{c.get('cause_type')}`{rel}, "
                 f"via {c.get('via') or []}")
        L.append(f"  - reported: {c.get('reported') or '(empty)'}")
        L.append(f"  - channel{' (sourced)' if c.get('channel_sourced') else ''}: {c.get('channel') or '(empty)'}")
        L.append(f"  - reading: {c.get('reading') or '(empty)'}")
        if ct:
            at = ct.get("at") or ct.get("event")
            L.append(f"  - cause_time: {at} ({ct.get('precision', 'event')}); same day as {d}: "
                     f"{_same_day(ct.get('at'), d) if ct.get('at') else 'scheduled event'}")
    if sources:
        L += ["", "Sources, numbered as rendered:"]
        for i, s in enumerate(sources, 1):
            age = (urls.get(s.get("url")) or {}).get("page_age")
            st = s.get("date_status", "not confirmed")
            when = (f"{s['date']}, {'date from the link' if st == 'from the link' else 'date confirmed'}"
                    if s.get("date") else "date not confirmed")
            L.append(f"{i}. {s.get('publisher')}, “{s.get('title')}”, {s.get('url')} ({when}; search page age: "
                     f"{age}; in the search results: {s.get('url') in urls})")
    first = result["write"]["attempts"][0]
    L += ["", "## Validator, first attempt", ""] + ([f"- {p}" for p in first["problems"]] or ["- none"])
    vf = result["write"].get("verify")
    if vf is not None:
        L += ["", f"## Independent check ({vf.get('model')})", ""]
        if not vf.get("ok"):
            L.append(f"- failed: {vf.get('error')}: every sourced claim dropped, every written explainer withheld")
        elif vf.get("note"):
            L.append(f"- {vf['note']}")
        else:
            for i, m in (vf.get("ids") or {}).items():
                ans = vf["claims"].get(i) if "key" in m else vf["paragraphs"].get(i)
                L.append(f"- {m['event']}.{m.get('key') or m.get('field')}: {ans if ans is not None else 'no answer'}")
    sc = result.get("search_cap") or {}
    if sc:
        L += ["", f"Search cap: {sc.get('used')} (formula {sc.get('formula')}"
                  + (f"; {sc['why']}" if sc.get("why") else "") + ")"]
    L += ["", "## Searches", ""]
    for s in result["research"]["searches"]:
        L.append(f"- {s.get('query')!r}: {len(s.get('results') or [])} results" +
                 (f", error {s['error']}" if s.get("error") else ""))
    L += ["", "## Cost and tokens", "",
          "| step | model | stop | input | cache write | cache read | output | searches | USD |",
          "|---|---|---|---|---|---|---|---|---|"]
    for c in calls_of(result):
        u = c["usage"]
        L.append(f"| {c['step']} | {c['model']} | {c['stop_reason']} | {u.get('input_tokens', 0):,} | "
                 f"{u.get('cache_creation_input_tokens') or 0:,} | {u.get('cache_read_input_tokens') or 0:,} | "
                 f"{u.get('output_tokens', 0):,} | {(u.get('server_tool_use') or {}).get('web_search_requests', 0)} | "
                 f"{c['spend']['total_usd']:.4f} |")
    est = result["estimate"] or {}
    cts = [(k, (result[k].get("count_tokens") or {})) for k in ("research", "write")]
    measured = (f"Measured: **${result['spent_usd']:.4f}**; estimated ${est.get('low', 0):.3f} to "
                f"${est.get('high', 0):.3f}.")
    counted = "count_tokens (input before sending): " + ", ".join(
        f"{k} {v.get('input_tokens', v.get('error'))}" for k, v in cts)
    L += ["", measured, counted, ""]
    return "\n".join(L)
