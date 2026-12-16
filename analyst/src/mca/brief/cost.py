"""What one day's brief would cost, from the dry-run request sizes. No model is called.

Every figure is a range with its assumptions named, because three things are
unknown until the first real call: how many tokens the text is (counting
needs an API key, so tokens are estimated from characters), how many searches
the research step makes and how much text each brings back, and how much the
model thinks and writes. `ASSUMPTIONS` holds each low and high value; change
them there, not in the arithmetic.

Prices: the published Claude API price page, read 2026-11-29
(https://platform.claude.com/docs/en/about-claude/pricing), global routing (no
data-residency multiplier). Batch halves the token prices, not the search fee.
Cache writes (5-minute) cost 1.25x input and reads the listed cache_read rate.

The budget (the owner's: $100 of API credit a month): a daily run may not pass
DAILY_CAP_USD at its high estimate, and no brief is written when month-to-date
spend plus today's high estimate would pass MONTHLY_GUARD_USD (`plan`). Both are
runaway protection, not cost targets (the owner, 2026-11-30: functionality first).
Recorded spend is priced at the rates of the model that actually served each
call (a refusal fallback may serve), and at the dearest known rates when that
model has no price here (`spend`). When a day's high estimate would pass the
daily cap, the writer lowers its search cap until it fits (writer._fit_searches)
rather than write no brief. Every run records the estimate beside the measured
cost (the run report and briefs.usage), so a drift between them shows.
"""

from __future__ import annotations

from typing import Any

PRICES_READ = "2026-11-29"
PRICES = {  # USD per million tokens
    "claude-opus-5-5": {"input": 4.0, "output": 20.0, "cache_read": 0.20},
    "claude-sonnet-5-5": {"input": 2.0, "output": 10.0, "cache_read": 0.10},
    # The independent check's model (verify.MODEL): platform.claude.com/docs/en/about-claude/pricing.md, read
    # 2026-12-01, the row for prompts up to 100,000 tokens (its prompts are a few thousand; over 100,000 the rates
    # are five times these).
    "claude-haiku-5-5": {"input": 0.10, "output": 0.50, "cache_read": 0.01},
}
WRITER_MODELS = ("claude-opus-5-5", "claude-sonnet-5-5")   # the brief's writer candidates (the tables)
WEB_SEARCH_PER_1000 = 10.0   # USD; a search that errors is not billed
CACHE_WRITE = 1.25           # x input, 5-minute entries
BATCH = 0.5                  # x token prices on the Message Batches API
DAILY_CAP_USD = 6.00   # the owner, 2026-11-30: an 8-card day must never fall back to the template for cost
MONTHLY_GUARD_USD = 90.00
# The owner's chat (migration 20261210001700). chat_constants() there holds the same numbers, and
# web/fixtures/prices.json carries them to the page; tests pin all three equal (mca.chat_fixtures).
CHAT_MODEL = "claude-sonnet-5-5"   # the chat and grade calls; a settle on any other model is refused
CHAT_MAX_TOKENS = 8000             # max_tokens of every chat request
CHAT_MAX_INPUT_TOKENS = 150_000    # no request above this many input tokens (the route stops it first)
CHAT_MAX_ROUNDS = 6                # requests a turn
CHAT_CALL_MAX_USD = 0.50           # the dearest request: chat_request_high(CHAT_MAX_INPUT_TOKENS) = $0.455
CHAT_DAY_USD = 2.00                # a New York day
CHAT_MONTH_USD = 20.00             # a UTC month, inside MONTHLY_GUARD_USD
CHAT_QUIZ_BUSY_SECONDS = 90        # quiz_ask waits this long for an open chat request
CHAT_ADVISORY_KEY = 1700           # the advisory lock chat reservations take (guard-lock: the jobs, later)


def chat_request_high(input_tokens: int, max_tokens: int = CHAT_MAX_TOKENS, model: str = CHAT_MODEL) -> float:
    """A chat request's upper bound, as the route estimates it for chat_reserve: every input token priced as a
    cache write, and max_tokens of output."""
    p = PRICES[model]
    return input_tokens * CACHE_WRITE * p["input"] / 1e6 + max_tokens * p["output"] / 1e6
TOOL_SYSTEM_TOKENS = 286     # added by the API when a request carries tools (both candidates)
TRADING_DAYS = {"month": 21, "year": 252}

ASSUMPTIONS: dict[str, dict[str, Any]] = {
    "chars_per_token": {"low": 4.0, "high": 2.6,
                        "why": "the pack is compact JSON, dense in digits and keys; the current tokenizer gives "
                               "about 30% more tokens than the older one. Low cost = more characters per token."},
    "searches": {"low": "one per card", "high": "the request's max_uses, for the whole research turn",
                 "why": "the research step may stop early. max_uses is a limit per call, so a turn resumed after "
                        "pause_turn could otherwise search up to max_uses again on each of its calls (four times "
                        "max_uses with MAX_RESUMES 3). send.research resumes with max_uses less the searches "
                        "already billed (usage.server_tool_use.web_search_requests) and does not resume once "
                        "they reach it, so the calls together stay within max_uses. What code cannot stop: the "
                        "web search tool page (platform.claude.com, read 2026-12-01) says searches Claude runs "
                        "from code execution (dynamic filtering) do not count against max_uses, so one call can "
                        "pass it; spend is settled from the searches billed, and the next paid run is checked "
                        "against the day's spend so far (plan)"},
    "tokens_per_search": {"low": 2000, "high": 8000,
                          "why": "search-result text kept in context after dynamic filtering"},
    "rereads": {"low": "results read once",
                "high": "the whole context re-read after every search, at the cache-read rate; each search's "
                        "results read fresh the first time, and the whole context once more fresh (a cache miss)",
                "why": "results count as input again while the model keeps searching within the turn; paid run 2 "
                       "(2025-04-04) measured those re-reads as cache reads (260,270 cache-read tokens against "
                       "105 fresh), so the high case prices them so, with the first reads and one miss as margin"},
    "research_output": {"low": 2000, "high": 12000, "why": "thinking plus the notes"},
    "notes_into_write": {"low": 1500, "high": 6000, "why": "step 1's notes as step 2 reads them"},
    "write_output_per_card": {"low": 350, "high": 700, "why": "one card's prose and references, as JSON"},
    "write_output_fixed": {"low": 600, "high": 1200, "why": "headline, summary, watch-next, sources"},
    "write_thinking": {"low": 2000, "high": 16000, "why": "adaptive thinking at the request's effort"},
    # brief-draft/5 (MCA_EXPLAINERS): each explainer adds research notes, notes read by the writer, and its entry.
    # Not yet measured: a paid /5 run replaces these guesses.
    "research_output_per_explainer": {"low": 300, "high": 1200, "why": "one explainer's research notes"},
    "notes_per_explainer": {"low": 250, "high": 1000, "why": "those notes as step 2 reads them"},
    "write_output_per_explainer": {"low": 250, "high": 600,
                                   "why": "what_happened, why_it_mattered, consensus/guidance/tone, as JSON"},
    # The independent check (verify.py), one call per brief-draft/5 brief: its instructions, each accepted claim's
    # sentences and each written paragraph in; one short answer per item out (max_tokens at the high end).
    "verify_input": {"low": 600, "high": 1000,
                     "why": "tokens per explainer (its claims' sentences and its two paragraphs), and the same again "
                            "once for the instructions"},
    "verify_outside_input": {"low": 800, "high": 2500,
                             "why": "tokens once per brief: the headline, summary, watch_next, the day's cause and "
                                    "each card's text, each with every event's reading (F1)"},
    "verify_output": {"low": 300, "high": "verify.MAX_TOKENS",
                      "why": "thinking plus one short answer per item; high: the call's max_tokens"},
    "write_attempts": {"low": 1, "high": 2,
                       "why": "high: one rewrite after the validator rejects the first draft"},
}


def estimate(request: dict, model: str, batch: bool = False) -> dict:
    """Low and high cost of one day for `model`, from a dry-run request file (writer.build_requests)."""
    A = ASSUMPTIONS
    if not request["calls"]:   # a day with no cards: the template, no model
        zero = {"tokens_in": 0, "tokens_out": 0, "searches": 0, "usd": {"total": 0.0}, "per_month": 0.0,
                "per_year": 0.0, "share_of_cap": 0.0}
        return {"date": request["date"], "model": model, "batch": batch, "cards": 0, "max_uses": 0,
                "sizes_chars": {}, "low": zero, "high": zero}
    if request.get("release_day"):
        return _estimate_release_day(request, model, batch)
    sz = request["sizes"]
    n_cards = len(request["schema_pinned"]["properties"]["cards"]["items"]["properties"]["id"].get("enum", []))
    n_ex = len(request.get("explainers") or [])
    max_uses = request["calls"][0]["body"]["tools"][0]["max_uses"]
    p = {k: v * (BATCH if batch and k != "web_search" else 1) for k, v in PRICES[model].items()}
    out = {}
    for case in ("low", "high"):
        cpt = A["chars_per_token"][case]
        tok = {step: sz[step]["total"] / cpt for step in sz}
        cached = {step: sz[step]["cached"] / cpt for step in sz}
        searches = n_cards + n_ex if case == "low" else max_uses
        r = A["tokens_per_search"][case]
        base = tok["research"] + TOOL_SYSTEM_TOKENS
        first = base + searches * r      # everything read once, fresh
        reread = 0.0
        if case == "low":
            research_in = first
        else:  # the turn resumes after each search with everything so far: re-reads from the cache, one miss
            reread = sum(base + i * r for i in range(searches + 1)) - first
            research_in = 2 * first
        research_out = A["research_output"][case] + n_ex * A["research_output_per_explainer"][case]
        notes = A["notes_into_write"][case] + n_ex * A["notes_per_explainer"][case]
        write_in = tok["write"] + notes
        write_out = (A["write_output_fixed"][case] + n_cards * A["write_output_per_card"][case]
                     + n_ex * A["write_output_per_explainer"][case] + A["write_thinking"][case])
        k = A["write_attempts"][case]
        # Attempt 1 writes the cached prefix (instructions, pack, facts, notes) at 1.25x; a rewrite reads it.
        prefix = cached["write"] + notes
        input_usd = (research_in + (write_in - prefix) * k) * p["input"] / 1e6 + reread * p["cache_read"] / 1e6
        cache_usd = (prefix * CACHE_WRITE * p["input"] + prefix * (k - 1) * p["cache_read"]) / 1e6
        tokens_in, tokens_out = research_in + reread + write_in * k, research_out + write_out * k
        usd = {
            "input": input_usd,
            "cache": cache_usd,
            "output": tokens_out * p["output"] / 1e6,
            "web_search": searches * WEB_SEARCH_PER_1000 / 1000,
        }
        if n_ex:
            from .verify import MAX_TOKENS, MODEL as VERIFY_MODEL

            vp = PRICES[VERIFY_MODEL]
            v_in = A["verify_input"][case] * (n_ex + 1) + A["verify_outside_input"][case]
            v_out = A["verify_output"]["low"] if case == "low" else MAX_TOKENS
            usd["verify"] = (v_in * vp["input"] + v_out * vp["output"]) / 1e6
            tokens_in, tokens_out = tokens_in + v_in, tokens_out + v_out
        usd["total"] = sum(usd.values())
        out[case] = {"tokens_in": round(tokens_in), "tokens_out": round(tokens_out), "searches": searches,
                     "usd": {k2: round(v, 4) for k2, v in usd.items()},
                     "per_month": round(usd["total"] * TRADING_DAYS["month"], 2),
                     "per_year": round(usd["total"] * TRADING_DAYS["year"], 2),
                     "share_of_cap": round(usd["total"] / DAILY_CAP_USD, 3)}
    return {"date": request["date"], "model": model, "batch": batch, "cards": n_cards, "explainers": n_ex,
            "max_uses": max_uses,
            "sizes_chars": {s: sz[s]["total"] for s in sz}, **out}


def _estimate_release_day(request: dict, model: str, batch: bool) -> dict:
    """The release-day brief (plan 5): one write call, no research, no search, no verifier. Its output is the headline,
    summary and watch_next (write_output_fixed), each triggering release's explainer (write_output_per_explainer)
    and thinking; a rewrite after the validator reads the cached prefix."""
    A = ASSUMPTIONS
    sz = request["sizes"]["write"]
    n_ex = len(request.get("explainers") or [])
    p = {k: v * (BATCH if batch else 1) for k, v in PRICES[model].items()}
    out = {}
    for case in ("low", "high"):
        cpt = A["chars_per_token"][case]
        write_in, prefix = sz["total"] / cpt, sz["cached"] / cpt
        write_out = (A["write_output_fixed"][case] + n_ex * A["write_output_per_explainer"][case]
                     + A["write_thinking"][case])
        k = A["write_attempts"][case]
        usd = {"input": (write_in - prefix) * k * p["input"] / 1e6,
               "cache": (prefix * CACHE_WRITE * p["input"] + prefix * (k - 1) * p["cache_read"]) / 1e6,
               "output": write_out * k * p["output"] / 1e6, "web_search": 0.0}
        usd["total"] = sum(usd.values())
        out[case] = {"tokens_in": round(write_in * k), "tokens_out": round(write_out * k), "searches": 0,
                     "usd": {k2: round(v, 4) for k2, v in usd.items()},
                     "per_month": round(usd["total"] * TRADING_DAYS["month"], 2),
                     "per_year": round(usd["total"] * TRADING_DAYS["year"], 2),
                     "share_of_cap": round(usd["total"] / DAILY_CAP_USD, 3)}
    return {"date": request["date"], "model": model, "batch": batch, "cards": 0,
            "explainers": n_ex, "max_uses": 0, "release_day": True,
            "sizes_chars": {"write": sz["total"]}, **out}


def plan(request: dict, model: str, month_to_date_usd: float, batch: bool = False, day_spent_usd: float = 0.0) -> dict:
    """Whether today's run may be sent, before anything is: the day's spend so far (`day_spent_usd`: earlier paid
    runs for the day, and reservations never settled) plus its high estimate must be within the daily cap, and
    month-to-date spend plus that estimate within the monthly guard. Otherwise no brief is written and `note`
    says why, for the day's data-quality notes."""
    est = estimate(request, model, batch)
    high = est["high"]["usd"]["total"]
    if not request["calls"]:
        return {"send": False, "template": True, "high_usd": 0.0, "note": None}
    if high > DAILY_CAP_USD:
        return {"send": False, "template": False, "high_usd": high,
                "note": f"No brief written: today's high cost estimate ${high:.2f} is over the daily cap of "
                        f"${DAILY_CAP_USD:.2f}."}
    if day_spent_usd + high > DAILY_CAP_USD:
        return {"send": False, "template": False, "high_usd": high,
                "note": f"No brief written: ${day_spent_usd:.2f} already spent on this day plus this run's high "
                        f"estimate ${high:.2f} would pass the daily cap of ${DAILY_CAP_USD:.2f}."}
    if month_to_date_usd + high > MONTHLY_GUARD_USD:
        return {"send": False, "template": False, "high_usd": high,
                "note": f"No brief written: ${month_to_date_usd:.2f} spent this month plus today's high estimate "
                        f"${high:.2f} would pass the ${MONTHLY_GUARD_USD:.0f} monthly guard."}
    return {"send": True, "template": False, "high_usd": high, "note": None}


def spend(usage: dict, served_model: str | None, batch: bool = False) -> dict:
    """Dollars for one call's reply, at the rates of the model the reply names (`model`: a refusal fallback
    may have served). `usage` is the reply's usage block. A model with no price here is priced at the dearest
    known rates and marked, so spend is never under-counted."""
    known = served_model in PRICES
    rates = PRICES[served_model] if known else {k: max(v[k] for v in PRICES.values()) for k in
                                                 ("input", "output", "cache_read")}
    m = BATCH if batch else 1.0
    searches = int(((usage.get("server_tool_use") or {}).get("web_search_requests")) or 0)
    usd = {
        "input": (usage.get("input_tokens") or 0) * rates["input"] * m / 1e6,
        "cache_write": (usage.get("cache_creation_input_tokens") or 0) * rates["input"] * CACHE_WRITE * m / 1e6,
        "cache_read": (usage.get("cache_read_input_tokens") or 0) * rates["cache_read"] * m / 1e6,
        "output": (usage.get("output_tokens") or 0) * rates["output"] * m / 1e6,
        "web_search": searches * WEB_SEARCH_PER_1000 / 1000,
    }
    return {"model": served_model, "priced_as": served_model if known else "dearest known (unpriced model)",
            "usage": usage, "usd": {k: round(v, 6) for k, v in usd.items()}, "total_usd": round(sum(usd.values()), 6)}


def scaled_pack(pack: dict, n: int) -> dict:
    """`pack` with n cards (its cards repeated, with new ids), for the 5/10/15-card table. The writer takes at
    most writer.MAX_CARDS, so a larger n is cut to that, as the pipeline cuts a real day."""
    from .writer import MAX_CARDS

    import copy

    base = pack.get("cards") or []
    if not base:
        raise ValueError("the pack has no cards to scale")
    cards = []
    for i in range(min(n, MAX_CARDS)):
        c = copy.deepcopy(base[i % len(base)])
        c["id"] = f"{c['id']}-{i}" if i >= len(base) else c["id"]
        cards.append(c)
    return {**pack, "cards": cards}


def table(pack: dict, sizes=(5, 10, 15), models=WRITER_MODELS) -> list[dict]:
    """The owner's table: each card count, each model, standard and batch, with the share of the daily cap."""
    from .writer import build_requests

    rows = []
    for n in sizes:
        req = build_requests(scaled_pack(pack, n))
        for m in models:
            for batch in (False, True):
                e = estimate(req, m, batch)
                rows.append({"cards_flagged": n, "cards_written": e["cards"], "model": m, "batch": batch,
                             "low_usd": e["low"]["usd"]["total"], "high_usd": e["high"]["usd"]["total"],
                             "high_share_of_cap": e["high"]["share_of_cap"],
                             "high_per_month": e["high"]["per_month"], "searches_cap": e["max_uses"]})
    return rows


def report(requests: list[dict], models=WRITER_MODELS) -> dict:
    rows = [estimate(r, m) for r in requests if r["calls"] for m in models]   # a template day costs nothing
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
    if rep.get("table"):
        lines += ["", f"BY CARD COUNT (cards repeated from {rep['table_from']}; at most 8 written; share of the "
                      f"${DAILY_CAP_USD:.2f} daily cap at the high end)",
                  f"{'flagged':>7} {'written':>7} {'model':<18} {'rates':<8} {'low':>8} {'high':>8} {'cap':>5} "
                  f"{'month (high)':>13}"]
        for r in rep["table"]:
            lines.append(f"{r['cards_flagged']:>7} {r['cards_written']:>7} {r['model']:<18} "
                         f"{'batch' if r['batch'] else 'standard':<8} ${r['low_usd']:>7.3f} ${r['high_usd']:>7.3f} "
                         f"{r['high_share_of_cap']:>5.0%} ${r['high_per_month']:>12.2f}")
    lines += ["", "ASSUMPTIONS (low / high)"]
    for k, v in rep["assumptions"].items():
        lines.append(f"  {k}: {v['low']} / {v['high']}: {v['why']}")
    lines += ["", ("Standard rates; the cached prefix is written once (1.25x) and read on a rewrite; no "
                   "data-residency multiplier. A refusal fallback, if one runs, bills at the fallback model's "
                   "rates (cost.spend).")]
    return "\n".join(lines)
