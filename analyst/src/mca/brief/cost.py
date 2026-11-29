"""What one day's brief would cost, from the dry-run request sizes. No model is called.

Every figure is a range with its assumptions named, because three things are
unknown until the first real call: how many tokens the text is (counting
needs an API key, so tokens are estimated from characters), how many searches
the research step makes and how much text each brings back, and how much the
model thinks and writes. `ASSUMPTIONS` holds each low and high value; change
them there, not in the arithmetic.

Prices: the published Claude API price page, read 2026-11-29
(https://platform.claude.com/docs/en/about-claude/pricing). Standard rates,
no batch discount, global routing (no data-residency multiplier).
"""

from __future__ import annotations

from typing import Any

PRICES_READ = "2026-11-29"
PRICES = {  # USD per million tokens
    "claude-opus-5-5": {"input": 4.0, "output": 20.0, "cache_read": 0.20},
    "claude-sonnet-5-5": {"input": 2.0, "output": 10.0, "cache_read": 0.10},
}
WEB_SEARCH_PER_1000 = 10.0   # USD; a search that errors is not billed
TOOL_SYSTEM_TOKENS = 286     # added by the API when a request carries tools (both candidates)
TRADING_DAYS = {"month": 21, "year": 252}

ASSUMPTIONS: dict[str, dict[str, Any]] = {
    "chars_per_token": {"low": 4.0, "high": 2.6,
                        "why": "the pack is compact JSON, dense in digits and keys; the current tokenizer gives "
                               "about 30% more tokens than the older one. Low cost = more characters per token."},
    "searches": {"low": "one per card", "high": "the request's max_uses",
                 "why": "the research step may stop early; it cannot search more than max_uses"},
    "tokens_per_search": {"low": 2000, "high": 8000,
                          "why": "search-result text kept in context after dynamic filtering"},
    "rereads": {"low": "results read once", "high": "the whole context re-read after every search",
                "why": "results count as input again while the model keeps searching within the turn; "
                       "low assumes the server's own caching makes the re-reads cheap"},
    "research_output": {"low": 2000, "high": 12000, "why": "thinking plus the notes"},
    "notes_into_write": {"low": 1500, "high": 6000, "why": "step 1's notes as step 2 reads them"},
    "write_output_per_card": {"low": 350, "high": 700, "why": "one card's prose and references, as JSON"},
    "write_output_fixed": {"low": 600, "high": 1200, "why": "headline, summary, watch-next, sources"},
    "write_thinking": {"low": 2000, "high": 16000, "why": "adaptive thinking at the request's effort"},
    "write_attempts": {"low": 1, "high": 2,
                       "why": "high: one rewrite after the validator rejects the first draft"},
}


def estimate(request: dict, model: str) -> dict:
    """Low and high cost of one day for `model`, from a dry-run request file (writer.build_requests)."""
    A = ASSUMPTIONS
    sz = request["sizes"]
    n_cards = len(request["schema_pinned"]["properties"]["cards"]["items"]["properties"]["id"].get("enum", []))
    max_uses = request["calls"][0]["body"]["tools"][0]["max_uses"]
    p = PRICES[model]
    out = {}
    for case in ("low", "high"):
        cpt = A["chars_per_token"][case]
        tok = {step: sz[step]["total"] / cpt for step in sz}
        searches = n_cards if case == "low" else max_uses
        r = A["tokens_per_search"][case]
        base = tok["research"] + TOOL_SYSTEM_TOKENS
        if case == "low":
            research_in = base + searches * r
        else:  # the turn resumes after each search with everything so far
            research_in = sum(base + i * r for i in range(searches + 1))
        research_out = A["research_output"][case]
        write_in = tok["write"] + A["notes_into_write"][case]
        write_out = (A["write_output_fixed"][case] + n_cards * A["write_output_per_card"][case]
                     + A["write_thinking"][case])
        k = A["write_attempts"][case]
        write_in, write_out = write_in * k, write_out * k
        tokens_in, tokens_out = research_in + write_in, research_out + write_out
        usd = {
            "input": tokens_in * p["input"] / 1e6,
            "output": tokens_out * p["output"] / 1e6,
            "web_search": searches * WEB_SEARCH_PER_1000 / 1000,
        }
        usd["total"] = sum(usd.values())
        out[case] = {"tokens_in": round(tokens_in), "tokens_out": round(tokens_out), "searches": searches,
                     "usd": {k2: round(v, 4) for k2, v in usd.items()},
                     "per_month": round(usd["total"] * TRADING_DAYS["month"], 2),
                     "per_year": round(usd["total"] * TRADING_DAYS["year"], 2)}
    return {"date": request["date"], "model": model, "cards": n_cards, "max_uses": max_uses,
            "sizes_chars": {s: sz[s]["total"] for s in sz}, **out}


def report(requests: list[dict], models=tuple(PRICES)) -> dict:
    rows = [estimate(r, m) for r in requests for m in models]
    return {"prices_read": PRICES_READ, "prices": PRICES, "web_search_per_1000": WEB_SEARCH_PER_1000,
            "assumptions": ASSUMPTIONS, "rows": rows}


def render(rep: dict) -> str:
    lines = [f"WRITER COST PER DAY (estimate; prices read {rep['prices_read']}; no model was called)", ""]
    lines.append(f"{'date':<11} {'model':<18} {'cards':>5} {'chars r/w':>15}  {'low':>8}  {'high':>8}  "
                 f"{'month (21 days)':>17}  {'year (252)':>17}")
    for r in rep["rows"]:
        lo, hi = r["low"], r["high"]
        lines.append(f"{r['date']:<11} {r['model']:<18} {r['cards']:>5} "
                     f"{r['sizes_chars']['research']:>7}/{r['sizes_chars']['write']:<7}  "
                     f"${lo['usd']['total']:>7.3f}  ${hi['usd']['total']:>7.3f}  "
                     f"${lo['per_month']:>7.2f}-{hi['per_month']:<8.2f}  ${lo['per_year']:>7.2f}-{hi['per_year']:<8.2f}")
    lines += ["", "ASSUMPTIONS (low / high)"]
    for k, v in rep["assumptions"].items():
        lines.append(f"  {k}: {v['low']} / {v['high']}: {v['why']}")
    lines += ["", ("Standard rates; no batch discount, no caching credit, no data-residency multiplier. "
                   "A refusal fallback, if one runs, bills at the fallback model's rates.")]
    return "\n".join(lines)
