"""The synthetic day of event explainers (web/fixtures/event-explainers.json) and the brief-draft/5 briefs written
over it (web/fixtures/rendered-briefs-v5.json). No model is called; nothing here describes real markets.

`explainers_example` builds one day's event_explainers with explainers.build and surprises.build (the real code)
from made-up prices and ALFRED-style vintages. `v5_fixtures` writes /5 drafts over it in code and renders and
validates them as the nightly writer would (render, validate with the research's cited passages, then
consensus.recompute for the page's values).
"""

from __future__ import annotations

EX_PRICES = ["SPY", "QQQ", "IWM", "SOXX", "TLT", "HYG", "UUP", "GLD", "USO", "XLK", "ADI", "TXN", "ZZZ"]
# The planted day's moves: CPI (hotter) then judges DGS2, TLT, QQQ and SPY "fits", UUP "against" and GLD "flat".
EX_DAY = {"SPY": -0.012, "QQQ": -0.015, "TLT": -0.016, "UUP": -0.010, "GLD": 0.002, "ADI": 0.05, "XLK": -0.004}
EX_DGS2_BP, EX_DGS10_BP = 12.0, 7.0


def _alfred(firsts: list[float], revised: list[float], releases: list) -> list[dict]:
    """ALFRED-style vintage rows: observation k is first published at releases[k] with firsts[k], and revised to
    revised[k] by the next release (the shape surprises.py reads from FRED)."""
    import pandas as pd

    rows, end = [], "9999-12-31"
    for k, (f, g, r) in enumerate(zip(firsts, revised, releases)):
        obs = str((pd.Timestamp(releases[-1]) - pd.DateOffset(months=len(releases) - k)).date())
        last = k == len(releases) - 1
        nxt = None if last else pd.Timestamp(releases[k + 1])
        rows.append({"date": obs, "value": str(f), "realtime_start": str(pd.Timestamp(r).date()),
                     "realtime_end": end if last else str((nxt - pd.Timedelta(days=1)).date())})
        if not last:
            rows.append({"date": obs, "value": str(g), "realtime_start": str(nxt.date()), "realtime_end": end})
    return rows


def _series(rng, n: int, start: float, step: float, noise: float, last: float, kind: str):
    """First prints and revised values for n releases: an index growing by `step` % a month (kind "mom"), or a
    level moving by `step` (kind "level"); the last release lands on `last` (a growth % or a level)."""
    firsts, level = [], start
    for k in range(n):
        if kind == "mom":
            g = (last if k == n - 1 else step + rng.normal(0, noise)) / 100
            level = level * (1 + g)
        else:
            level = last if k == n - 1 else level + step + rng.normal(0, noise)
        firsts.append(round(level, 3))
    revised = [round(f * (1.0006 if kind == "mom" else 1) + (0 if kind == "mom" else rng.normal(0, noise / 2)), 3)
               for f in firsts]
    return firsts, revised


def explainers_example(day_moves: dict | None = None, note: str | None = None, events_day: bool = False) -> dict:
    """One day's event_explainers, built by explainers.build and surprises.build from synthetic inputs: a hotter
    core CPI (outcome rows, a revision, the naive proxy, a direction), a mixed jobs report, FOMC (no number read),
    jobless claims (usually small; a words-only step), company results that reacted (a beat, with its run-up and
    the session it shares) and after-close results still pending, one unknown event (withheld), more company
    results than shown, and the day's price and yield moves. `day_moves` replaces EX_DAY (the planted returns).

    `events_day` (web/fixtures/events-day-synthetic.json, the page's events band): the same day with two more
    releases today and the history read as the daily run reads it (a second, longer read): job openings released
    today on only 8 releases (a surprise with no size), PPI whose read fails (missing, kind fetch_failed), and the
    unemployment rate's history read failing (in items, with no history). Off, the output is as it always was."""
    import numpy as np
    import pandas as pd

    from .. import display, surprises
    from .. import explainers as ex
    from ..panel import Panel

    rng = np.random.default_rng(11)
    n = 300
    dates = pd.bdate_range("2025-01-02", periods=n)
    day, prior = dates[-1], dates[-2]
    rets = pd.DataFrame(rng.normal(0, 0.01, (n, len(EX_PRICES))), index=dates, columns=EX_PRICES)
    for t, r in (EX_DAY if day_moves is None else day_moves).items():
        rets.at[day, t] = r
    close = 100 * (1 + rets).cumprod()
    d2, d10 = rng.normal(0, 0.05, n), rng.normal(0, 0.05, n)
    d2[-1], d10[-1] = EX_DGS2_BP / 100, EX_DGS10_BP / 100
    macro = pd.DataFrame({"DGS2": 4 + np.cumsum(d2), "DGS10": 4.3 + np.cumsum(d10)}, index=dates)
    names = {"ADI": "Analog Devices", "TXN": "Texas Instruments", "ZZZ": "Example Corp"}
    meta = pd.DataFrame({"name": [names.get(t, t) for t in EX_PRICES],
                         "asset_class": ["stock" if t in names else "etf" for t in EX_PRICES],
                         "sector": ["Information Technology" if t in names else None for t in EX_PRICES],
                         "index_weight": [{"ADI": 0.002, "TXN": 0.003}.get(t, np.nan) for t in EX_PRICES]},
                        index=EX_PRICES)
    p = Panel(close=close, volume=close * 0 + 1e6, macro=macro, meta=meta)

    months = 40
    monthly = [day - pd.DateOffset(months=months - 1 - k) for k in range(months)]
    weekly = [day - pd.Timedelta(weeks=months - 1 - k) for k in range(months)]
    series = {"CPIAUCSL": (_series(rng, months, 300.0, 0.25, 0.08, 0.40, "mom"), monthly),
              "CPILFESL": (_series(rng, months, 310.0, 0.25, 0.06, 0.45, "mom"), monthly),
              "PAYEMS": (_series(rng, months, 158000.0, 150.0, 40.0, 0.0, "level"), monthly),
              "UNRATE": (_series(rng, months, 4.1, 0.0, 0.05, 4.4, "level"), monthly),
              "ICSA": (_series(rng, months, 220000.0, 0.0, 6000.0, 246000.0, "level"), weekly)}
    (pf, pr), _ = series["PAYEMS"]
    pf[-1] = round(pr[-2] + 260.0, 3)           # payrolls: a strong month, while unemployment rose (mixed)
    rows = {sid: _alfred(f, g, rel) for sid, ((f, g), rel) in series.items()}

    def fetch(sid, _day):
        return rows[sid]

    today = [{"event_key": "CPI", "name": "Consumer price index", "date": day, "time_et": "08:30"},
             {"event_key": "JOBS", "name": "Employment situation", "date": day, "time_et": "08:30"},
             {"event_key": "JOBLESS_CLAIMS", "name": "Initial jobless claims", "date": day, "time_et": "08:30"},
             {"event_key": "FOMC", "name": "FOMC statement", "date": day, "time_et": "14:00"},
             {"event_key": "NEW_SURVEY", "name": "A survey with no glossary entry", "date": day, "time_et": "10:00"},
             {"event_key": "EARNINGS:TXN", "name": "TXN earnings (Q4 2025)", "date": day, "time_et": "amc",
              "ticker": "TXN", "actual": None, "expected": 1.21},
             {"event_key": "EARNINGS:ZZZ", "name": "ZZZ earnings (Q4 2025)", "date": day, "time_et": "amc",
              "ticker": "ZZZ", "actual": None, "expected": 0.40}]
    prior_ev = [{"event_key": "EARNINGS:ADI", "name": "ADI earnings (Q4 2025)", "date": prior, "time_et": "amc",
                 "ticker": "ADI", "actual": 2.10, "expected": 1.95}]
    hist: dict = {}
    # One series with a short history (8 releases of a level): rows "too few earlier surprises to size".
    short_rng = np.random.default_rng(12)
    sf, sg = _series(short_rng, 8, 7600.0, -40.0, 60.0, 7400.0, "level")
    short_rows = _alfred(sf, sg, monthly[-8:])
    if events_day:
        rows["JTSJOL"] = short_rows
        today = today[:3] + [{"event_key": "JOLTS", "name": "Job openings (JOLTS)", "date": day, "time_et": "10:00"},
                             {"event_key": "PPI", "name": "Producer price index", "date": day, "time_et": "08:30"}
                             ] + today[3:]

        def table(sid, _day):
            if sid == "PPIFIS":
                raise ConnectionError("synthetic: the read failed")
            return rows[sid]

        def longer(sid, _day):
            if sid == "UNRATE":
                raise TimeoutError("synthetic: the history read failed")
            return rows[sid]

        sur = surprises.build(day, today, table, histories=hist, history_fetch=longer, log_fn=lambda _m: None)
    else:
        sur = surprises.build(day, today, fetch, histories=hist)
        # Read through the same code on its own so the day's surprises and explainers stay as above; only its
        # history is kept.
        surprises.build(day, [{"event_key": "JOLTS"}], lambda _sid, _day: short_rows, histories=hist)
    cap = ex.MAX_EARNINGS
    ex.MAX_EARNINGS = 2           # two company results shown, so `more_earnings` is above 0 in a small file
    try:
        section = ex.build(p, day, today, prior_ev, sur, [{"ticker": "TXN", "members": ["TXN"]}])
    finally:
        ex.MAX_EARNINGS = cap
    return {"synthetic": True,
            "note": "Synthetic market and releases, built by explainers.build and surprises.build (real code) from "
                    f"made-up prices and ALFRED-style vintages. Company results shown are capped at 2 here (the "
                    f"real cap is {cap}). Several releases share one day only to show every state in one file. "
                    "The shape of event_explainers (analyst/schema/event_explainers.md). surprise_history also holds "
                    "job openings (JTSJOL) with only 8 releases, read on its own, to show rows too short to size."
                    + (f" {note}" if note else ""),
            "date": str(day.date()), "surprises": sur, "event_explainers": section,
            "surprise_history": display.surprise_history(hist), **({"histories": hist} if events_day else {})}


# ---------------------------------------------------------------- brief-draft/5 over the explainer day
GUARD_DAY = {**EX_DAY, "SPY": -0.06, "QQQ": -0.07}   # SPY far past 4 usual swings: the size guard is in play
EXAMPLE_URL = "https://example.com/synthetic/"
GIST = "A made-up story, used to show how a source is tied to an event."


TONE_SENTENCE = "In this made-up story, investors read the Fed's statement as hawkish, with fewer cuts ahead."
GUIDE_SENTENCE = "In this made-up story, ADI raised its outlook for the next quarter above its earlier range."


def all_supported(payload: dict) -> dict:
    """The independent check's answers for a fixture, written in code (no model is called): every claim
    supported, no paragraph flagged. A real run's answers come from verify.run."""
    from . import verify

    return {"model": verify.MODEL, "ok": True, "ids": payload["ids"], "call": None, "error": None,
            "claims": {c["id"]: "supported" for c in payload["claims"]},
            "paragraphs": {p["id"]: {"compares_with_expectation": False, "contradicts_direction": False}
                           for p in payload["paragraphs"]}}


def v5_draft(pack: dict, cpi_consensus: float, cpi_what: str | None = None) -> tuple[dict, list[dict]]:
    """A brief-draft/5 over `pack` (a sample day carrying explainers_example's section), and the research's cited
    passages. The cases: core CPI with a consensus the passage confirms; the jobs report on code's proxy (no
    consensus written); jobless claims with a consensus whose quote is not in its passage (refused, a warning);
    the FOMC with a hawkish tone and ADI's results with raised guidance, each quoted from its own source's passage."""
    from .sample import sample_draft
    from .schema import VERSION_EXPLAINERS

    ids = {i["event_key"]: i["id"] for i in pack["event_explainers"]["items"]}
    d = sample_draft(pack)
    d["version"] = VERSION_EXPLAINERS
    srcs = [("cpi-preview", "Example story: forecasters on core prices", ids["CPI"]),
            ("claims-preview", "Example story: what to expect from jobless claims", ids["JOBLESS_CLAIMS"]),
            ("fed-statement", "Example story: the Fed's statement", ids["FOMC"]),
            ("adi-results", "Example story: ADI raises its outlook", ids["EARNINGS:ADI"])]
    d["sources"] = [{"url": EXAMPLE_URL + s, "title": t, "publisher": "Example News", "synthetic": True,
                     "gist": GIST, "about": [a]} for s, t, a in srcs]
    quote = f"economists expected core prices to rise {cpi_consensus}% last month"
    passages = [{"url": EXAMPLE_URL + "cpi-preview", "text": f"In this made-up story, {quote}, as the month before."},
                # The claims quote below says 225,000; its own passage says 230,000, so it is refused.
                {"url": EXAMPLE_URL + "claims-preview",
                 "text": "In this made-up story, forecasters looked for about 230,000 claims."},
                # The tone and the guidance each need a quote from their own source that states them, in whole
                # sentences.
                {"url": EXAMPLE_URL + "fed-statement", "text": TONE_SENTENCE + " Officials spoke after the close."},
                {"url": EXAMPLE_URL + "adi-results", "text": GUIDE_SENTENCE + " The shares were not traded yet."}]

    def ex(key, what, why, consensus=None, guidance=None, fomc_tone=None):
        return {"event": ids[key], "consensus": consensus, "guidance": guidance, "fomc_tone": fomc_tone,
                "what_happened": what, "why_it_mattered": why}

    d["explainers"] = [
        ex("CPI", cpi_what or "In this made-up market, core prices rose faster than forecasters expected {{source:1}}.",
           "It kept the question of rate cuts open {{source:1}}.",
           consensus={"value": cpi_consensus, "units": "%", "source": 1, "quote": quote}),
        ex("JOBS", "In this made-up market, the jobs report was released in the morning {{source:1}}.",
           "Its parts pointed different ways {{source:1}}."),
        ex("JOBLESS_CLAIMS", "In this made-up market, weekly jobless claims were reported {{source:2}}.",
           "Claims are usually a small release {{source:2}}.",
           consensus={"value": 225000, "units": "claims", "source": 2,
                      "quote": "forecasters looked for about 225,000 claims"}),
        ex("FOMC", "In this made-up market, the Fed held rates and signalled patience on cuts {{source:3}}.",
           "The statement read hawkish to the story's author {{source:3}}.",
           fomc_tone={"direction": "hawkish", "source": 3, "quote": TONE_SENTENCE}),
        ex("EARNINGS:ADI", "In this made-up market, ADI reported its quarter and raised its outlook {{source:4}}.",
           "The stock rose the next session {{source:4}}.",
           guidance={"direction": "raised", "source": 4, "quote": GUIDE_SENTENCE}),
    ]
    return d, passages


def v5_brief(pack: dict, cpi_consensus: float, case: str, cpi_what: str | None = None) -> dict:
    """One fixture row as the nightly writer stores it: the draft, the rendered brief with the page's values
    (consensus.recompute, as store.save_brief does), the validator's findings with the independent check's answers
    applied (simulated: all_supported) and the pack it was rendered from."""
    draft, passages = v5_draft(pack, cpi_consensus, cpi_what)
    return v5_brief_of(pack, draft, passages, case)


def v5_brief_of(pack: dict, draft: dict, passages: list[dict], case: str) -> dict:
    """v5_brief for a draft already written."""
    from . import consensus, verify
    from .render import pack_hash, render
    from .validate import validate

    h = pack_hash(pack)
    r = render(draft, pack, pack_hash=h)
    v = validate(draft, pack, r, passages=passages)
    checked = all_supported(verify.items(draft, pack, r.to_dict(), v.get("sourced"), passages))
    v = verify.apply(v, checked, pack, [e["event"] for e in r.explainers or []])
    rendered = consensus.recompute(r.to_dict(), pack, v.get("sourced"), v.get("withheld_explainers"))
    return {"case": case, "date": pack["date"], "pack_hash": h, "draft": draft, "passages": passages,
            "rendered": rendered, "text_final": r.text(), "validator": v, "data_pack": pack}


def v5_fixtures(packs=None) -> dict:
    """Two /5 briefs on the chip-crash sample day, its pack carrying the explainer day's section: an ordinary
    session (CPI judged against a validated consensus) and a session far larger than the releases (the guard:
    CPI's consensus surprise is small, so its steps are not judged; the FOMC's own guard fired)."""
    import json

    from .sample import _packs
    from .schema import VERSION_EXPLAINERS

    plants, packs = packs or _packs()
    base = dict(packs)[plants.chip_crash]
    rows = []
    for case, moves, value in (("ordinary", None, 0.3), ("guard", GUARD_DAY, 0.35)):
        pack = json.loads(json.dumps(base))
        pack["event_explainers"] = explainers_example(moves)["event_explainers"]
        rows.append(v5_brief(pack, value, case))
    return {"synthetic": True, "version": VERSION_EXPLAINERS,
            "note": "Synthetic: the chip-crash sample day's pack with a made-up day of event explainers (dated "
                    "2026-02-25) attached, and brief-draft/5 drafts written in code. Each row is stored as the "
                    "nightly writer stores it (rendered = the page's values, consensus.recompute; the independent "
                    "check's answers simulated in code: every claim supported, no paragraph flagged). Cases: CPI with "
                    "a validated consensus; jobs and jobless claims on code's proxy (the claims consensus is refused, "
                    "a validator warning); FOMC with a sourced tone; ADI with sourced guidance; the guard row's "
                    "session moved far more than the releases (code.guard on CPI, the pack's guard on FOMC).",
            "briefs": rows}


EVENTS_CONSENSUS = 0.6   # core CPI's sourced consensus on the events day: above its first print, which is above the proxy
EVENTS_CPI_WHAT = "In this made-up market, core prices rose less than forecasters expected {{source:1}}."


def events_day_fixture(packs=None) -> dict:
    """web/fixtures/events-day-synthetic.json: one served day (a rendered-briefs-v5.json row) for the page's events
    band. Its pack is the chip-crash sample day's with the events day attached (explainers_example(events_day=True)):
    `surprises`, `event_explainers`, and `display` rebuilt by display.section with that day's surprise history. The
    cases: jobless claims sized beyond 4 typical surprises; job openings released today with no size (8 releases);
    PPI missing (fetch_failed); the unemployment rate in items with no history; CPI with both series. Its /5 brief
    gives core CPI a consensus the passage confirms (EVENTS_CONSENSUS) that its first print came in below, while the
    first print is above the proxy: the two directions differ, as the page shows them side by side."""
    import json

    from .. import display
    from ..stats.types import clean
    from .sample import _packs
    from .schema import VERSION_EXPLAINERS

    plants, packs = packs or _packs()
    pack = json.loads(json.dumps(dict(packs)[plants.chip_crash]))
    ex = explainers_example(events_day=True)
    pack["surprises"], pack["event_explainers"] = ex["surprises"], ex["event_explainers"]
    shown = pack.pop("display")
    pack["display"] = clean(display.section(shown["glance"], shown["names"], pack, ex["histories"]))
    row = v5_brief(pack, EVENTS_CONSENSUS, "events", EVENTS_CPI_WHAT)
    return {"synthetic": True, "version": VERSION_EXPLAINERS,
            "note": "Synthetic: the chip-crash sample day's pack with a made-up day of releases and event explainers "
                    "attached (explainers_example with events_day), its display rebuilt with that day's surprise "
                    "history, and a brief-draft/5 written in code, stored as the nightly writer stores it (as in "
                    "rendered-briefs-v5.json). Cases: jobless claims sized beyond 4 typical surprises; job openings "
                    "released today with no size (8 releases); PPI missing (fetch_failed); the unemployment rate in "
                    "items with no history; CPI with both series; core CPI above the proxy but below a sourced "
                    f"consensus of {EVENTS_CONSENSUS}%. Nothing here describes real markets.",
            "briefs": [row]}


# ---------------------------------------------------------------- model-written briefs that name causes
# The cause sentences a model-written brief may carry outside the explainers: fact-free sentences that cite a source
# (attribution rule 1 refuses a {{fact}} and a cause in one sentence, so the page hides whole fields, never parts).
CAUSE_SOURCE = {"url": EXAMPLE_URL + "chip-export-rules", "title": "Example story: new export rules for chips",
                "publisher": "Example News", "synthetic": True,
                "gist": "A made-up story about new export rules, used to show a cause named in a brief."}


def _with_causes(d: dict, n: int, what: str) -> dict:
    """`d` with a cited cause sentence (source `n`) in its headline, summary, watch_next and first card's
    what_happened."""
    cite = f"{{{{source:{n}}}}}"
    d["headline"] += f" {what} after new export rules {cite}."
    d["summary"] += f" In this made-up market, the selling followed new export rules for chips {cite}."
    d["watch_next"] = f"Whether the export rules are widened {cite} is the next thing to watch."
    d["cards"][0]["what_happened"] += f" The shares moved after new export rules {cite}."
    d["written_by"] = "model"             # as nightly stores a model's draft
    return d


def no_cards_pack() -> dict:
    """The pack of a synthetic quiet day with no cards (plants.quiet[1]), built as sample._packs builds the fixture
    days."""
    from ..pipeline import attach_timing, run_day
    from ..stats import timing
    from ..synthetic import intraday_sessions, make_panel

    panel, plants = make_panel()
    day = plants.quiet[1]
    res = run_day(panel, day)
    if res.cards:
        raise ValueError(f"{day.date()} has cards: no_cards_pack needs a day without")
    attach_timing(res, panel, intraday_sessions(panel, day, timing.tickers_needed(res.cards), 0.45, ()))
    return res.data_pack()


def causes_fixtures(no_display: dict, packs=None) -> dict:
    """web/fixtures/rendered-briefs-causes.json: model-written briefs that name causes, for the page that hides a
    model's cause text and shows code's (the planner, 2026-12-03). Case `causes`: brief-draft/5 over the chip-crash
    day with the explainer day (as rendered-briefs-v5.json's ordinary row), a cited cause sentence in the headline,
    summary, watch_next and a card's what_happened, and explainers whose why_it_mattered cite a cause. Case
    `causes_no_display`: brief-draft/4 over `no_display` (web/fixtures/briefs-no-display.json's stored day: no
    `display`, no explainers), the same sentences outside explainers. Case `code_no_cards`: a day with no cards as
    nightly now stores it (no_cards_pack, writer.template_draft: written_by "code", fallback_reason null). Each row
    is stored as the nightly writer stores it and passes validate as a real brief does."""
    import json

    from . import writer
    from .render import pack_hash, render
    from .sample import _packs, sample_draft
    from .schema import VERSION_GIST
    from .validate import validate

    plants, packs = packs or _packs()
    pack = json.loads(json.dumps(dict(packs)[plants.chip_crash]))
    pack["event_explainers"] = explainers_example()["event_explainers"]
    draft, passages = v5_draft(pack, 0.3)
    draft["sources"].append({**CAUSE_SOURCE, "about": [pack["cards"][0]["id"]]})
    _with_causes(draft, len(draft["sources"]), "Chip stocks fell")
    row = v5_brief_of(pack, draft, passages, "causes")

    nd = json.loads(json.dumps(no_display))
    d = sample_draft(nd)
    d["version"], d["sources"] = VERSION_GIST, [dict(CAUSE_SOURCE)]
    _with_causes(d, 1, "The flagged stocks moved")
    h = pack_hash(nd)
    r = render(d, nd, pack_hash=h)
    nd_row = {"case": "causes_no_display", "date": nd["date"], "pack_hash": h, "draft": d, "passages": [],
              "rendered": r.to_dict(), "text_final": r.text(), "validator": validate(d, nd, r, gist=True),
              "data_pack": nd}

    quiet = no_cards_pack()
    t = writer.template_draft(quiet)
    h = pack_hash(quiet)
    r = render(t, quiet, pack_hash=h)
    code_row = {"case": "code_no_cards", "date": quiet["date"], "pack_hash": h, "draft": t, "passages": [],
                "rendered": r.to_dict(), "text_final": r.text(), "validator": validate(t, quiet, r),
                "data_pack": quiet}
    return {"synthetic": True,
            "note": "Synthetic: briefs stored as the nightly writer stores them, written in code (no model is called). "
                    "Case causes: brief-draft/5 (written_by model) over the chip-crash sample day with the explainer "
                    "day attached, as rendered-briefs-v5.json's ordinary row, plus a made-up export-rules story "
                    "cited by a cause sentence in the headline, summary, watch_next and the first card's "
                    "what_happened; its explainers' why_it_mattered cite causes as in that file, and its two validator "
                    "warnings are that file's (ADI's quarter, the refused claims consensus). Case "
                    "causes_no_display: brief-draft/4 (written_by model) over briefs-no-display.json's stored day (no "
                    "display, no explainers, its own pack_hash), the same kind of sentences, no warnings. Case "
                    "code_no_cards: a quiet day with no cards (2024-09-24) as nightly stores it from now on "
                    "(writer.template_draft: written_by code, fallback_reason null; only facts, no cause). The "
                    "sample_draft rows in rendered-briefs.json and "
                    "rendered-briefs-v5.json keep written_by model on purpose: they stand in for model-written briefs "
                    "in the web tests. A cause sits only in sentences with no {{fact}} (attribution rule 1), so the "
                    "page can hide whole fields. Nothing here describes real markets.",
            "briefs": [row, nd_row, code_row]}


def release_day_pack() -> dict:
    """A synthetic quiet day with no cards (no_cards_pack's day) on which core CPI prints hot: the real pipeline
    (run_day, surprises.build on ALFRED-style vintages, rebuild_explainers), with the library's principles read as if
    added before the synthetic panel's days (the panel ends in 2025; library.toml's entries were added in 2026-12)."""
    import datetime as dt

    import numpy as np
    import pandas as pd

    from .. import library, pipeline, surprises
    from ..pipeline import attach_timing, run_day
    from ..stats import timing
    from ..synthetic import intraday_sessions, make_panel

    panel, plants = make_panel()
    day = plants.quiet[1]
    res = run_day(panel, day)
    if res.cards:
        raise ValueError(f"{day.date()} has cards: release_day_pack needs a day without")
    res.events_today = [*res.events_today, {"event_key": "CPI", "name": "Consumer price index", "date": day,
                                            "time_et": "08:30"}]

    def vintages(seed, start, last):
        f, _ = _series(np.random.default_rng(seed), 40, start, 0.25, 0.06, last, "mom")
        rel = [day - pd.DateOffset(months=39 - k) for k in range(40)]
        return _alfred(f, [round(x * 1.0001, 3) for x in f], rel)

    rows = {"CPILFESL": vintages(3, 310.0, 0.9), "CPIAUCSL": vintages(4, 300.0, 0.3)}
    res.surprises = surprises.build(day, res.events_today, lambda sid, _d: rows[sid], log_fn=lambda _m: None)
    pipeline.rebuild_explainers(res, panel)
    early = [{**e, "added": dt.date(2011, 1, 3)} for e in library.load()]
    pipeline.add_release_principles(res.event_explainers, res.surprises, day, entries=early)
    attach_timing(res, panel, intraday_sessions(panel, day, timing.tickers_needed(res.cards), 0.45, ()))
    return res.data_pack()


def release_day_draft(pack: dict) -> dict:
    """The release-day brief over `pack` as the nightly writer stores it (written in code, no model is called): the
    reply's fields (each number a fact, each principle by its fact, the same-day caveat, a words-only explainer), made
    into the stored draft by release_day.draft."""
    from . import facts, release_day, writer

    events = release_day.release_day_trigger(pack)
    have = {f.name for f in facts.available(pack)}
    lines = []
    for ev in events:
        ex = next(x for _, x in facts.release_items(pack) if x["event_key"] == ev["event_key"])
        sids = [it["series"] for _, it in facts.released_today(pack) if it["event_key"] == ev["event_key"]]
        lines += [f"{{{{fact:pack.surprise.{sid}}}}}." for sid in sids]
        lines += [f"{{{{fact:{n}}}}}." for n in sorted(have) if n.startswith(f"pack.chain.{ev['event_key']}.")][:2]
        lines += [f"{{{{fact:pack.principle.{p['id']}}}}}: {{{{fact:pack.principle.{p['id']}.met}}}}."
                  for p in ex.get("principles") or []]
        if not ev["principles_fired"]:
            lines.append("The release met no principle's condition.")
    lines.append("These moves happened on the same day, and that alone does not show the release caused them.")
    reply = {"date": pack["date"], "headline": "{{fact:pack.verdict}}.", "summary": " ".join(lines),
             "explainers": [{"event": eid, "consensus": None, "guidance": None, "fomc_tone": None,
                             "what_happened": "The consumer price index measures the prices households pay for goods "
                                              "and services, and the core measure leaves out food and energy.",
                             "why_it_mattered": "Markets follow it because prices feed into the path of interest "
                                                "rates."} for eid in writer.release_explainer_ids(pack, events)],
             "watch_next": "{{fact:pack.next}}." if "pack.next" in have else "Nothing scheduled stands out."}
    return {**release_day.draft(reply, events), "written_by": "model", "version": writer.VERSION_EXPLAINERS}


def release_day_fixtures(pack: dict | None = None) -> dict:
    """web/fixtures/rendered-briefs-release-day.json (plan 5; the front end, 2026-12-07): case `release_day`, the
    release-day brief as the nightly writer stores it (brief-draft/5, written_by model, cards [] and sources [],
    reason_key and release_day stamped by code, the triggering release's explainer); case `release_day_withheld`, the
    same brief with its explainer citing a source ([1]) while sources is []: the validator refuses it (ok false)."""
    import copy

    from .render import pack_hash, render
    from .validate import validate

    pack = pack or release_day_pack()
    h = pack_hash(pack)
    rows = []
    for case in ("release_day", "release_day_withheld"):
        d = release_day_draft(pack)
        if case == "release_day_withheld":
            d = copy.deepcopy(d)
            d["explainers"][0]["what_happened"] += " A report on the release said so {{source:1}}."
        r = render(d, pack, pack_hash=h)
        rows.append({"case": case, "date": pack["date"], "pack_hash": h, "draft": d, "passages": [],
                     "rendered": r.to_dict(), "text_final": r.text(), "validator": validate(d, pack, r),
                     "data_pack": pack})
    return {"synthetic": True,
            "note": "Synthetic: a quiet day with no card (2024-09-24's synthetic market) on which core CPI prints hot, "
                    "built by the real pipeline from made-up ALFRED-style vintages; the library's principles read as "
                    "if added before the synthetic panel. Case release_day: the release-day brief (plan 5) as the "
                    "nightly writer stores it, written in code (no model is called): brief-draft/5, written_by model, "
                    "cards [] and sources [], reason_key release_day and the release_day block code stamps, and the "
                    "CPI explainer's words. Case release_day_withheld: the same brief with its explainer citing a "
                    "source [1] while sources is []: the validator refuses it. Nothing here describes real markets.",
            "briefs": rows}
