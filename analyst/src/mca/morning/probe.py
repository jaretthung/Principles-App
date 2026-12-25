"""The morning probe: one paid look at what the research call and the page reads give back, as counts and shapes.

No edition, no write call, no check. It exists because the morning's check was fed by citations nobody had seen in a
real reply (the 2026-12-25 edition: every sentence not_stated). It sends the morning's own research request with
SEARCHES searches, then reads up to cost.READ_PAGES of the pages it found (pages.py), and prints:
  - each block of the research reply as its shape: field names, block types, and the length of every text;
  - for each page: whether a public body's, what it says it serves, whether the tool could read it, and how much.
Never an address, a title, a query, a note or a page's words: `shape` turns every text into its length.

Booked like an edition, in morning_usage: a reservation at the high estimate, then what it spent, so the month's limits
count it. The reservation takes its date's one paid edition, so the date must be one with no trading: no edition is
due then. The switches MCA_MORNING and MCA_WRITER hold it as they hold an edition.
"""

from __future__ import annotations

import json
import re
import time
from collections import Counter
from typing import Any

import pandas as pd

from .. import clock
from ..brief import nightly
from ..brief import send as S
from ..brief.validate import match_searched, norm_url
from ..store import MorningLockHeld
from . import cost, pack, pages, request, runlog
from .run import Counted, enabled, spent, usage_entry

SEARCHES = 2
RESEARCH_MAX_TOKENS = 8000
CAP_USD = 0.25              # what the owner approved for one press (2026-12-25)
MIN_TRIED = 4               # fewer pages tried with the tool: the result is inconclusive
PDF_NOTE = ("not in the high estimate: a site that says HTML to this check and serves the tool a PDF, which could cost "
            "up to $0.50; reading stops after such a page")

_WORD = re.compile(r"^[a-z][a-z0-9_]{0,59}$")
_TYPED = re.compile(r"https?://[^\s<>\"'\])}]+", re.IGNORECASE)


def shape(x: Any, words: bool = True) -> Any:
    """`x` with every value replaced by its kind: a text by its length, a number by "number". Only a block's type,
    name and error_code stay as words, and never inside a tool's input, which the model writes."""
    if hasattr(x, "model_dump"):
        x = x.model_dump(mode="json", exclude_none=True)
    elif not isinstance(x, (dict, list, tuple, str, int, float, bool, type(None))):
        x = {k: v for k, v in vars(x).items() if v is not None}
    if isinstance(x, dict):
        return {(k if isinstance(k, str) and _WORD.match(k) else "other"):
                (v if words and k in ("type", "name", "error_code") and isinstance(v, str) and _WORD.match(v)
                 else shape(v, words and k != "input")) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [shape(v, words) for v in x]
    if isinstance(x, str):
        return f"text:{len(x)}"
    return "true/false" if isinstance(x, bool) else "null" if x is None else "number"


def research_body(mp: dict, leads: list[dict] | None) -> dict:
    """The morning's own research request, but for the number of searches and the room to answer."""
    return {**request.research_body(mp, leads, SEARCHES), "max_tokens": RESEARCH_MAX_TOKENS}


def candidates(notes: str, searches: list[dict]) -> tuple[list[tuple[str, bool]], int]:
    """([(address, named in the notes)], how many found pages may not be asked for). The searches' pages, those the
    notes name first, and a site's second page only after every site's first."""
    found: dict[str, str] = {}
    for s in searches:
        for r in s.get("results") or []:
            if isinstance(r.get("url"), str) and r["url"]:
                found.setdefault(norm_url(r["url"], fold_case=False), r["url"])
    urls = list(found.values())
    hits = [match_searched(t.rstrip(".,;:"), set(urls)) for t in _TYPED.findall(notes or "")]
    named = [u for u in dict.fromkeys(hits) if u]
    ok = [u for u in dict.fromkeys([*named, *urls]) if pages.readable_address(u)]
    seen: Counter = Counter()
    turn = {}
    for u in ok:
        turn[u] = seen[pages.host(u)]
        seen[pages.host(u)] += 1
    return [(u, u in named) for u in sorted(ok, key=turn.get)], len(urls) - len(ok)


def _line(name: str, x: Any) -> str:
    return f"morning probe {name}: " + runlog.plain(json.dumps(x))


def _read_one(client: Counted, url: str, forced: bool, ledger: list, at) -> tuple[dict, bool]:
    """(the page's record, whether the next call may be forced). A request the API refuses costs nothing: when the
    forced one is refused, the same page is asked for once without forcing, and so are the rest."""
    for force in ([True, False] if forced else [False]):
        opened = client.opened
        try:
            msg = S._stream(client, pages.read_body(url, force))
        except Exception as e:  # noqa: BLE001 - one page never stops the probe
            if client.opened > opened:
                return {"outcome": "read broke off", "error": type(e).__name__}, forced
            if getattr(e, "status_code", None) == 400:
                if force:
                    forced = False
                    continue
                return {"outcome": "request refused by the API", "error": type(e).__name__}, forced
            return {"outcome": "request failed", "error": type(e).__name__}, forced
        ledger.append(cost.long_read(S._call_record(msg, "read")))
        got = pages.outcome(msg, at())
        n, first = pages.prose(got["text"])
        u = ledger[-1]["usage"]
        return {"outcome": got["outcome"], "error": got["error"], "forced": force, "characters": len(got["text"]),
                "long_sentences": n, "first_three_begin": first, "hours_since_retrieval": got["hours"],
                "stop_reason": msg.stop_reason, "result_blocks": sum(
                    1 for b in msg.content if getattr(b, "type", None) == "web_fetch_tool_result"),
                "input_tokens": cost.prompt_tokens(u), "output_tokens": u.get("output_tokens")}, forced
    raise AssertionError("unreachable")   # the unforced try always returns


TRIED = ("read", "refused", "too short", "not text")


def verdict(rows: list[dict]) -> dict:
    """The reviewer's line for going on: of the pages tried with the tool, at least half readable, and at least two of
    those not a public body's. Readable: read, and with three long sentences in a row, since a cookie notice or the
    first lines of a paid article cannot support a sentence. A page whose type was not confirmed was not tried."""
    tried = [r for r in rows if r["outcome"] in TRIED]
    read = [r for r in tried if r["outcome"] == "read"]
    readable = [r for r in read if r["first_three_begin"] is not None]
    other = sum(1 for r in readable if not r["public_body"])
    line = "met" if 2 * len(readable) >= len(tried) and other >= 2 else "not met"
    if len(tried) < MIN_TRIED:
        line = "inconclusive"
    return {"tried": len(tried), "read": len(read), "readable_three_sentences_in_a_row": len(readable),
            "readable_not_public_bodies": other,
            "outcomes": dict(Counter(r["outcome"] for r in rows)), "line_for_the_page_reads": line}


def run(store, day, client_factory, *, send: bool = False, now=None, env=None, leads_fn=None, say=runlog.quiet,
        check=pages.type_check) -> dict:
    """`send` False: the checks, the estimate and the plan; nothing sent and nothing stored. `day` is the date the
    cost is booked under."""
    now = pd.Timestamp(now) if now is not None else pd.Timestamp.now(tz="UTC")
    day = pd.Timestamp(day).date().isoformat()
    out: dict[str, Any] = {"date": day, "ok": False}
    if clock.is_trading_day(day):
        return {**out, "action": "refused", "note": "a trading day: its one paid run is the edition's"}
    if not store.has_morning_tables():
        return {**out, "action": "refused", "note": "migration 20261209001600 is not applied (morning_usage)"}
    if runlog.lock(store.morning_state(day)["usage"]) != "free":
        return {**out, "action": "refused", "note": "the date already has a paid run"}
    off = "MCA_MORNING is off" if not enabled(env) else "MCA_WRITER is not on" if not nightly.enabled(env) else None
    if off and send:
        return {**out, "action": "refused", "note": off}
    try:
        mp = pack.build(store, day, now)
    except pack.NoBasis as e:
        return {**out, "action": "refused", "note": str(e)}
    body = research_body(mp, leads_fn(pd.Timestamp(mp["cut"]), now) if leads_fn else [])
    est = cost.probe_estimate(body)
    high = est["high"]["total"]
    try:
        plan = cost.plan(high, store.total_month_spend(now), store.morning_spend(now))
    except Exception as e:  # noqa: BLE001 - as run.run: a spend that cannot be read is never added to
        return {**out, "action": "refused", "error": type(e).__name__, "note": "the month's spend could not be read"}
    note = f"the high estimate ${high:.2f} is over the ${CAP_USD:.2f} approved" if high > CAP_USD else plan["note"]
    out.update({"estimate_usd": est, "searches": SEARCHES, "pages": cost.READ_PAGES})
    say(_line("estimate", {**est, "approved": CAP_USD, "note": PDF_NOTE}))
    if not send:
        why = note or off
        return {**out, "action": "dry_run", "ok": True,
                "note": f"nothing sent or stored; would {'not send: ' + why if why else 'send'}"}
    if note:
        return {**out, "action": "refused", "note": note}

    head = {"estimate_usd": {"low": est["low"]["total"], "high": high}, "searches": SEARCHES}
    try:
        rid = store.record_morning_usage({"date": day, "at": now, "kind": "reserved", "cost_usd": high,
                                          "entry": {"run": "probe", "at": now.isoformat(), **head}})
    except MorningLockHeld:
        return {**out, "action": "refused", "note": "the date already has a paid run"}
    except Exception as e:  # noqa: BLE001 - a spend that cannot be reserved is never paid for
        return {**out, "action": "refused", "error": type(e).__name__, "note": "the spend could not be reserved"}
    t0 = time.monotonic()

    def at() -> pd.Timestamp:
        return now + pd.Timedelta(seconds=time.monotonic() - t0)

    ledger: list[dict] = []
    rows: list[dict] = []
    client, error = None, None
    try:
        client = Counted(client_factory())
        # One call, never resumed: a paused turn's searches are enough to look at, and a resume would pass the estimate.
        msg = S._stream(client, body)
        ledger.append(S._call_record(msg, "research"))
        blocks = list(msg.content)
        searches, cited = S._searches(blocks), S.cited_passages(blocks)
        for i, b in enumerate(blocks):
            say(_line(f"block {i}", shape(b)))
        notes = "\n\n".join(b.text for b in blocks if getattr(b, "type", None) == "text")
        found, left_out = candidates(notes, searches)
        say(_line("research", {
            "stop_reason": msg.stop_reason, "searches": len(searches),
            "searches_billed": S.billed_searches(ledger[0]["usage"]),
            "called_by": dict(Counter(_caller(b) for b in blocks if getattr(b, "name", None) == "web_search")),
            "results": sum(len(s["results"]) for s in searches), "citations": len(cited),
            "cited_pages": len({c["url"] for c in cited if c["url"]}),
            "cited_characters": [len(c["text"]) for c in cited], "notes_characters": len(notes),
            "pages_found": len(found) + left_out, "pages_not_askable": left_out,
            "pages_named_in_notes": sum(1 for _, named in found if named)}))
        forced, asked = True, 0
        for url, named in found:
            if asked == cost.READ_PAGES:
                break
            kind = check(url)
            row = {"public_body": pages.public_body(url), "named_in_notes": named,
                   "says": kind["type"], "status": kind["status"], "requests": kind["asked"]}
            if kind["ok"]:
                asked += 1
                got, forced = _read_one(client, url, forced, ledger, at)
                row.update(got)
            else:
                row["outcome"] = "type not confirmed"
            rows.append(row)
            say(_line(f"page {len(rows)}", row))
            if (row.get("input_tokens") or 0) > pages.LONG_INPUT:
                say(_line("stopped", {"after_page": len(rows), "why": "a call read more than a page of text can hold"}))
                break
    except Exception as e:  # noqa: BLE001 - an API or network failure: what was spent is still booked
        error = type(e).__name__
    usd = spent(ledger)
    opened = client.opened if client is not None else 0
    summary = verdict(rows)
    entry = usage_entry(at(), "none", None, ledger, error=error, finished_at=at().isoformat(), pages=summary, **head)
    entry["run"] = "probe"
    if opened > len(ledger):
        out["error"] = (f"a reservation for {day} is open ({rid}): {opened - len(ledger)} call(s) opened a stream that "
                        "never finished, so what they cost is not known. It counts at its high estimate until a person "
                        "closes it from the provider's console bill (the README's morning runbook)")
    else:
        try:
            store.record_morning_usage({"date": day, "at": at(), "reservation": rid, "cost_usd": usd, "entry": entry,
                                        "kind": "settled" if usd > 0 or opened else "released"})
        except Exception as e:  # noqa: BLE001 - the reservation stays open and counts at its high estimate
            out["error"] = f"closing the reservation: {type(e).__name__}"
    say(_line("pages", summary))
    say(_line("cost", {"usd": usd, "high_estimate": high, "approved": CAP_USD, "over_approved": usd > CAP_USD,
                       "steps": entry.get("steps")}))
    if error:
        out["error"] = f"{error}" + (f"; {out['error']}" if out.get("error") else "")
    return {**out, "action": "probe", "ok": "error" not in out, "spent_usd": usd, "summary": summary, "rows": rows}


def _caller(b) -> str:
    c = getattr(b, "caller", None)
    t = c.get("type") if isinstance(c, dict) else getattr(c, "type", None)
    return t if isinstance(t, str) and _WORD.match(t) else "not given"
