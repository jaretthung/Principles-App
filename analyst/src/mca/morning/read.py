"""The step between research and write: the found pages are read, one call each, and kept in memory for the run.

The search results reach code encrypted, and searches the model runs from its own code bring no citations back (the
probe of 2026-12-25: 18 results, none). So code takes the addresses the searches found, reads the pages itself
(pages.py), and from here on a page's own words are the only source text: what the writer is shown, what a figure or
a quotation must stand in, and what the independent check reads (passages.py).

Which pages: those the notes name first; then the ones that can show what happened after the cut, then the undated,
then older ones; and among equals a site's second page only after every site's first. A page that is refused, broken
off or empty is not asked for again. A page's words are never stored and never logged: a row is counts and outcomes.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from ..brief import send as S
from ..brief.validate import match_searched, norm_url
from . import cost, pages
from .passages import Page

MAX_ASKED = 24      # addresses whose type is asked for, so that a morning of refusals ends
_TYPED = re.compile(r"https?://[^\s<>\"'\])}]+", re.IGNORECASE)


@dataclass(frozen=True)
class Copy:
    """A read page and whether this copy of it can show what happened after the cut (pages.current)."""

    page: Page
    current: bool


def _named(text: str, searched: set[str]) -> list[str]:
    hits = [match_searched(t.rstrip(".,;:"), searched) for t in _TYPED.findall(text or "")]
    return [u for u in dict.fromkeys(hits) if u]


def candidates(notes: str, searches: list[dict], rank: Callable[[str], int] = lambda u: 0
               ) -> tuple[list[tuple[str, str, bool]], int]:
    """([(the page's address as match_searched gives it, the address to ask for, named in the notes)], how many found
    pages may not be asked for), in the module docstring's order. `rank`: 0 for a page dated after the cut, more for
    an undated and an older one."""
    urls = [r["url"] for s in searches for r in s.get("results") or [] if isinstance(r.get("url"), str) and r["url"]]
    same: dict[str, list[str]] = {}
    for u in dict.fromkeys(urls):
        same.setdefault(norm_url(u, fold_case=False), []).append(u)
    found = {min(v): next((u for u in v if pages.readable_address(u)), None) for v in same.values()}
    named = _named(notes, set(urls))
    ok = [u for u in dict.fromkeys([*named, *found]) if found[u]]
    seen: Counter = Counter()
    key = {}
    for u in ok:
        group = (u not in named, rank(u))
        key[u] = (*group, seen[group, pages.host(u)])
        seen[group, pages.host(u)] += 1
    return [(u, found[u], u in named) for u in sorted(ok, key=key.get)], len(found) - len(ok)


def notes_about(notes: str, url: str, searched: set[str]) -> str:
    """The paragraphs of the notes that name the page, or all of them when none does."""
    own = [p for p in re.split(r"\n\s*\n", notes or "") if url in _named(p, searched)]
    return "\n\n".join(own) or notes or ""


def _one(client, url: str, forced: bool, ledger: list, at) -> tuple[dict, dict | None, bool]:
    """(the page's row, pages.outcome's reading, whether the next call may be forced). A request the API refuses
    costs nothing: when the forced one is refused, the same page is asked for once without forcing, and so are the
    rest. `client` counts the streams it opened (run.Counted)."""
    for force in ([True, False] if forced else [False]):
        opened = client.opened
        try:
            msg = S._stream(client, pages.read_body(url, force))
        except Exception as e:  # noqa: BLE001 - one page never stops the run
            if client.opened > opened:
                return {"outcome": "read broke off", "error": type(e).__name__}, None, forced
            if getattr(e, "status_code", None) == 400:
                if force:
                    forced = False
                    continue
                return {"outcome": "request refused by the API", "error": type(e).__name__}, None, forced
            return {"outcome": "request failed", "error": type(e).__name__}, None, forced
        ledger.append(cost.long_read(S._call_record(msg, "read")))
        got = pages.outcome(msg, at())
        n, first = pages.prose(got["text"])
        u = ledger[-1]["usage"]
        return {"outcome": got["outcome"], "error": got["error"], "forced": force, "characters": len(got["text"]),
                "long_sentences": n, "first_three_begin": first, "hours_since_retrieval": got["hours"],
                "stop_reason": msg.stop_reason, "result_blocks": sum(
                    1 for b in msg.content if getattr(b, "type", None) == "web_fetch_tool_result"),
                "input_tokens": cost.prompt_tokens(u), "output_tokens": u.get("output_tokens")}, got, forced
    raise AssertionError("unreachable")   # the unforced try always returns


def read(client, found: list[tuple[str, str, bool]], ledger: list, at, cut, say: Callable[[str, dict], None],
         check=pages.type_check) -> tuple[list[dict], dict[str, Copy]]:
    """(a row of counts for each address asked about, the copies by the page's address). At most cost.READ_PAGES calls.
    `at()` is the time now; `say(name, counts)` logs each row as it comes."""
    rows: list[dict] = []
    copies: dict[str, Copy] = {}
    forced, asked = True, 0
    for url, address, named in found[:MAX_ASKED]:
        if asked == cost.READ_PAGES:
            break
        kind = check(address)
        row: dict[str, Any] = {"public_body": pages.public_body(address), "named_in_notes": named,
                               "says": kind["type"], "status": kind["status"], "requests": kind["asked"]}
        if kind["ok"]:
            asked += 1
            got, page, forced = _one(client, address, forced, ledger, at)
            row.update(got)
            if got["outcome"] == "read":
                copies[url] = Copy(Page(page["text"]), pages.current(page["retrieved_at"], cut))
                row.update({"running_text": copies[url].page.has_prose, "copy_after_the_cut": copies[url].current})
        else:
            row["outcome"] = NOT_ASKED
        rows.append(row)
        say(f"page {len(rows)}", row)
        if (row.get("input_tokens") or 0) > pages.LONG_INPUT:
            say("stopped", {"after_page": len(rows), "why": "a call read more than a page of text can hold"})
            break
    return rows, copies


MIN_READABLE = 3        # fewer than this, or under half of those tried: `too_few`
NOT_ASKED = "type not confirmed"        # the outcome of an address the tool was never asked for


def counts(rows: list[dict], searches: list[dict], found: int, named: int) -> dict:
    """The step in numbers. Pages and queries are DISTINCT ones: the model can run the same search twice (the probe
    did, after its first program failed), so results and searches say less than they seem to. `too_few` is the
    planner's stop rule: no further paid edition until a person has looked."""
    tried = sum(1 for r in rows if r["outcome"] != NOT_ASKED)
    readable = sum(1 for r in rows if r.get("running_text"))
    return {"queries": len({" ".join(str(s["query"]).lower().split()) for s in searches if s.get("query")}),
            "searches": len(searches), "pages_found": found, "named_in_notes": named, "asked_about": len(rows),
            "tried": tried,
            "read": sum(1 for r in rows if r["outcome"] == "read"),
            "readable": readable, "too_few": readable < MIN_READABLE or 2 * readable < tried,
            "copies_from_before_the_cut": sum(1 for r in rows if r.get("copy_after_the_cut") is False),
            "not_read": dict(Counter(r["outcome"] + (f": {r['error']}" if r.get("error") else "")
                                     for r in rows if r["outcome"] != "read"))}
