"""What one morning edition would cost, before anything is sent, and whether it may be sent.

The method and the prices are brief/cost.py's (PRICES, WEB_SEARCH_PER_1000, CACHE_WRITE, TOOL_SYSTEM_TOKENS, read
2026-11-29), imported, not copied; the sizes are the morning's own guesses until the first dry run measures them
(ASSUMPTIONS). The calls: research (RESEARCH_MODEL, web search), up to READ_PAGES page reads (pages.READ_MODEL), write
(WRITE_MODEL, no tools, up to two attempts), and the independent check (CHECK_MODEL).

Guards (the planner, 2026-12-08), all on the high estimate and all before the reservation:
  - MORNING_CAP_USD per edition, its own constant beside the nightly's DAILY_CAP_USD; over it, the searches are
    lowered (to SEARCH_FLOOR) until it fits, else code writes the edition (reason guard);
  - MORNING_MONTH_USD: this UTC month's morning spend plus the high estimate;
  - the shared MONTHLY_GUARD_USD: every run's spend this month (store.total_month_spend, which counts the
    morning's) plus the high estimate.
"""

from __future__ import annotations

from typing import Any

from ..brief.cost import (
    CACHE_WRITE,
    MONTHLY_GUARD_USD,
    PRICES,
    TOOL_SYSTEM_TOKENS,
    WEB_SEARCH_PER_1000,
)
from ..brief.verify import MODEL as CHECK_MODEL

RESEARCH_MODEL = "claude-sonnet-5-5"   # the planner's Q8: research on Sonnet 5.5
WRITE_MODEL = "claude-opus-5-5"        # and the write call on Opus 5.5; the check stays on Haiku (verify.MODEL)
MORNING_CAP_USD = 1.50                 # per edition, at the high estimate
MORNING_MONTH_USD = 35.00              # the morning's own ceiling a UTC month, inside MONTHLY_GUARD_USD
MORNING_SEARCHES = 8                   # max_uses of the research call's web search
SEARCH_FLOOR = 6                       # searches are lowered to fit the cap, never below this
CHECK_MAX_TOKENS = 4000
CHECK_CHARS = 180_000                  # characters of passages in the check's one call (check.items): with the rest of
                                       # its text under 100,000 tokens, where the model's price rises fivefold
WRITE_ATTEMPTS = 2
READ_PAGES = 8                         # pages read through the web fetch tool (pages.py), one call each
READ_TRIES = 6                         # times a page may count as input in its call, at the high end: the documentation
                                       # does not say how often a forced call repeats. max_tokens bounds each try's
                                       # reply, not the call's: one wrote 343 with 256 allowed (the probe, 2026-12-25)
# The reading model's rates for a call whose prompt is over LONG_PROMPT tokens (platform.claude.com, the pricing page,
# read 2026-12-25). brief/cost.py prices prompts under it: no other call comes near, but a PDF read as a page can.
LONG_PROMPT = 100_000
LONG_READ = {"input": 0.50, "output": 2.50, "cache_read": 0.05}
READ_OWN_TOKENS = 800                  # a page call's own text: the tool, the system words and the address

ASSUMPTIONS: dict[str, dict[str, Any]] = {
    "chars_per_token": {"low": 4.0, "high": 2.6, "why": "as brief/cost.py"},
    "searches": {"low": SEARCH_FLOOR, "high": "the request's max_uses"},
    "tokens_per_search": {"low": 2000, "high": 8000, "why": "as brief/cost.py"},
    "rereads": {"low": "results read once", "high": "as brief/cost.py: the context re-read after each search"},
    "research_output": {"low": 3000, "high": 12000, "why": "thinking plus the notes"},
    "notes_into_write": {"low": 2500, "high": 8000, "why": "the research notes as the write call reads them"},
    "write_output": {"low": 1500, "high": 3500, "why": "a morning draft as JSON"},
    "write_thinking": {"low": 2000, "high": 16000, "why": "adaptive thinking"},
    "write_attempts": {"low": 1, "high": WRITE_ATTEMPTS, "why": "high: one rewrite"},
    "pages_into_write": {"low": 5 * 1000, "high": READ_PAGES * 1700,
                         "why": "each read page's excerpt (passages.EXCERPT_CHARS), address and title"},
    "check_input": {"low": 8000, "high": 77_000, "why": "each sentence and its passages; high: CHECK_CHARS, the rest"},
    "check_output": {"low": 300, "high": CHECK_MAX_TOKENS, "why": "high: the call's max_tokens"},
}


def _chars(body: dict) -> tuple[int, int]:
    """(all characters, cached characters) of a request body's system and messages."""
    total = cached = 0
    for blk in body.get("system") or []:
        n = len(blk.get("text") or "")
        total += n
        cached += n if blk.get("cache_control") else 0
    for m in body.get("messages") or []:
        content = m.get("content")
        for blk in content if isinstance(content, list) else [{"text": content or ""}]:
            n = len(blk.get("text") or "")
            total += n
            cached += n if blk.get("cache_control") else 0
    total += len(str(((body.get("output_config") or {}).get("format") or {}).get("schema") or ""))
    return total, cached


def _pages_usd(case: str) -> float:
    """The page reads. High: every page at the tool's limit and a tenth over (the limit is approximate), READ_TRIES
    times over, each try with a whole reply. Low: five ordinary pages, each counted once."""
    from .pages import CONTENT_TOKENS, READ_MAX_TOKENS, READ_MODEL

    n, tokens, tries, reply = {"low": (5, 2500, 1, 50),
                               "high": (READ_PAGES, CONTENT_TOKENS * 1.1, READ_TRIES, READ_MAX_TOKENS)}[case]
    p = PRICES[READ_MODEL]
    return n * tries * ((tokens + READ_OWN_TOKENS) * p["input"] + reply * p["output"]) / 1e6


def estimate(research: dict, write: dict, searches: int | None = None) -> dict:
    """Low and high cost of one edition from the two request bodies (request.research_body, request.write_body)."""
    A = ASSUMPTIONS
    cap = searches if searches is not None else next(
        (t["max_uses"] for t in research.get("tools") or [] if t.get("name") == "web_search"), MORNING_SEARCHES)
    r_chars, _ = _chars(research)
    w_chars, w_cached = _chars(write)
    rp, wp, cp = PRICES[RESEARCH_MODEL], PRICES[WRITE_MODEL], PRICES[CHECK_MODEL]
    out = {}
    for case in ("low", "high"):
        cpt = A["chars_per_token"][case]
        s = min(A["searches"]["low"], cap) if case == "low" else cap
        r = A["tokens_per_search"][case]
        base = r_chars / cpt + TOOL_SYSTEM_TOKENS
        first = base + s * r
        if case == "low":
            research_in, reread = first, 0.0
        else:
            reread = sum(base + i * r for i in range(s + 1)) - first
            research_in = 2 * first
        notes = A["notes_into_write"][case] + A["pages_into_write"][case]
        write_in = w_chars / cpt + notes
        prefix = w_cached / cpt + notes
        k = A["write_attempts"][case]
        write_out = (A["write_output"][case] + A["write_thinking"][case]) * k
        usd = {
            "research_input": research_in * rp["input"] / 1e6 + reread * rp["cache_read"] / 1e6,
            "research_output": A["research_output"][case] * rp["output"] / 1e6,
            "web_search": s * WEB_SEARCH_PER_1000 / 1000,
            "write_input": (write_in - prefix) * k * wp["input"] / 1e6,
            "write_cache": (prefix * CACHE_WRITE * wp["input"] + prefix * (k - 1) * wp["cache_read"]) / 1e6,
            "write_output": write_out * wp["output"] / 1e6,
            "pages": _pages_usd(case),
            "check": (A["check_input"][case] * cp["input"] + A["check_output"][case] * cp["output"]) / 1e6,
        }
        usd["total"] = sum(usd.values())
        out[case] = {"searches": s, "usd": {k2: round(v, 4) for k2, v in usd.items()}}
    return {"max_uses": cap, "sizes_chars": {"research": r_chars, "write": w_chars, "write_cached": w_cached}, **out}


def plan(high_usd: float, month_total_usd: float, morning_month_usd: float) -> dict:
    """Whether the edition may be sent at its high estimate (see the module docstring). Not sent: code writes it,
    reason guard, and `note` says which limit."""
    if high_usd > MORNING_CAP_USD:
        return {"send": False, "high_usd": high_usd,
                "note": f"the high estimate ${high_usd:.2f} is over the ${MORNING_CAP_USD:.2f} cap per edition"}
    if morning_month_usd + high_usd > MORNING_MONTH_USD:
        return {"send": False, "high_usd": high_usd,
                "note": f"${morning_month_usd:.2f} spent on morning editions this month plus the high estimate "
                        f"${high_usd:.2f} would pass the ${MORNING_MONTH_USD:.0f} morning ceiling"}
    if month_total_usd + high_usd > MONTHLY_GUARD_USD:
        return {"send": False, "high_usd": high_usd,
                "note": f"${month_total_usd:.2f} spent this month plus the high estimate ${high_usd:.2f} would pass "
                        f"the ${MONTHLY_GUARD_USD:.0f} monthly guard"}
    return {"send": True, "high_usd": high_usd, "note": None}


def fit_searches(research: dict, write: dict) -> tuple[int, dict]:
    """(max_uses, estimate): the research call's search cap lowered from its own until the high estimate fits
    MORNING_CAP_USD, never below SEARCH_FLOOR (the planner: the first lever). At the floor the estimate is returned
    as it is, and plan refuses it if it is still over."""
    cap = next((t["max_uses"] for t in research.get("tools") or [] if t.get("name") == "web_search"),
               MORNING_SEARCHES)
    for s in range(cap, SEARCH_FLOOR - 1, -1):
        est = estimate(research, write, s)
        if est["high"]["usd"]["total"] <= MORNING_CAP_USD:
            return s, est
    return SEARCH_FLOOR, estimate(research, write, SEARCH_FLOOR)


def prompt_tokens(usage: dict) -> int:
    """Every input token of one call: fresh, written to the cache and read from it."""
    return sum(int(usage.get(k) or 0)
               for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))


def long_read(record: dict) -> dict:
    """A page call's record (send._call_record), priced at LONG_READ when its prompt was over LONG_PROMPT."""
    u, spend = record["usage"], record["spend"]
    if prompt_tokens(u) <= LONG_PROMPT:
        return record
    usd = {"input": (u.get("input_tokens") or 0) * LONG_READ["input"] / 1e6,
           "cache_write": (u.get("cache_creation_input_tokens") or 0) * LONG_READ["input"] * CACHE_WRITE / 1e6,
           "cache_read": (u.get("cache_read_input_tokens") or 0) * LONG_READ["cache_read"] / 1e6,
           "output": (u.get("output_tokens") or 0) * LONG_READ["output"] / 1e6}
    return {**record, "spend": {**spend, "usd": {**spend["usd"], **{k: round(v, 6) for k, v in usd.items()}},
                                "total_usd": round(sum(usd.values()), 6)}}


def probe_estimate(body: dict) -> dict:
    """Low and high cost of the probe (probe.py) from its research request: that one call, then READ_PAGES pages.
    High: the call's whole max_tokens. Low: a short answer. The pages as _pages_usd counts them."""
    cap = next(t["max_uses"] for t in body["tools"] if t.get("name") == "web_search")
    both = estimate(body, {}, cap)
    rp = PRICES[RESEARCH_MODEL]
    out = {}
    for case in ("low", "high"):
        usd = {
            "research_input": both[case]["usd"]["research_input"], "web_search": both[case]["usd"]["web_search"],
            "research_output": (body["max_tokens"] if case == "high" else 2000) * rp["output"] / 1e6,
            "pages": _pages_usd(case),
        }
        out[case] = {**{k: round(v, 4) for k, v in usd.items()}, "total": round(sum(usd.values()), 4)}
    return out
