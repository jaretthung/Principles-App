"""Write web/fixtures/briefs.json from the analyst's synthetic market.

Each fixture mirrors a row of the `briefs` table (date, status, pack_hash,
data_pack, text_plain), so swapping the fixture for the live query changes one module.
Run from the repo root with the analyst's virtualenv:

    analyst/.venv/bin/python web/scripts/make_fixtures.py

Synthetic data: a made-up market with planted shocks. It exercises the
reading view; nothing in it describes real markets.
"""

from __future__ import annotations

import json
from pathlib import Path

from mca.brief import pack_hash, sample
from mca.pipeline import attach_timing, run_day
from mca.report import render
from mca.stats import timing
from mca.synthetic import intraday_sessions, make_panel

OUT = Path(__file__).resolve().parents[1] / "fixtures" / "briefs.json"
EARNINGS_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "past-case-earnings.json"


def earnings_example(panel, plants) -> dict:
    """One card's past cases and chart with stored earnings reports on its own case days: the shape of
    event.earnings (EPS against Finnhub's estimate, and the reaction) and of chart.history. The synthetic market
    has no calendar, so the reports are planted here: a beat before the open and a miss after the prior close."""
    from dataclasses import replace

    import pandas as pd

    from mca.stats import past_cases as pc

    asof = plants.chip_crash
    p0 = panel.asof(asof)
    own = [c for c in pc.select(p0, {"ticker": "NVDA", "members": ["NVDA"]}, asof, pc.Cache(p0))
           if c["relation"] == "own"]
    dates = list(p0.dates)
    plant = [("bmo", 0, 1.10, 1.00), ("amc", -1, 0.80, 0.95)]
    ev = pd.DataFrame([{"event_key": "EARNINGS:NVDA", "name": f"NVDA earnings (Q{i + 1} 20xx)",
                        "date": dates[dates.index(c["date"]) + shift], "time_et": t, "ticker": "NVDA",
                        "actual": a, "expected": e} for i, (c, (t, shift, a, e)) in enumerate(zip(own, plant))])
    p = replace(panel, events=ev).asof(asof)
    past, chart = pc.for_card(p, {"ticker": "NVDA", "members": ["NVDA"]}, asof, pc.Cache(p))
    return {"synthetic": True,
            "note": "Synthetic market; the earnings reports are planted. The shape of past_cases.items[].event.earnings "
                    "and chart.history (analyst/schema/past_cases.md).",
            "date": str(asof.date()), "card": {"ticker": "NVDA", "past_cases": past, "chart": chart}}


EXPLAINERS_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "event-explainers.json"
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


def explainers_example() -> dict:
    """One day's event_explainers, built by explainers.build and surprises.build from synthetic inputs: a hotter
    core CPI (outcome rows, a revision, the naive proxy, a direction), a mixed jobs report, FOMC (no number read),
    jobless claims (usually small; a words-only step), company results that reacted (a beat, with its run-up and
    the session it shares) and after-close results still pending, one unknown event (withheld), more company
    results than shown, and the day's price and yield moves."""
    import numpy as np
    import pandas as pd

    from mca import explainers as ex
    from mca import surprises
    from mca.panel import Panel

    rng = np.random.default_rng(11)
    n = 300
    dates = pd.bdate_range("2025-01-02", periods=n)
    day, prior = dates[-1], dates[-2]
    rets = pd.DataFrame(rng.normal(0, 0.01, (n, len(EX_PRICES))), index=dates, columns=EX_PRICES)
    for t, r in EX_DAY.items():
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
    sur = surprises.build(day, today, fetch)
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
                    "The shape of event_explainers (analyst/schema/event_explainers.md).",
            "date": str(day.date()), "surprises": sur, "event_explainers": section}


def main() -> None:
    # The analyst's sample days, with the same synthetic 5-minute timing attached as
    # mca.brief.sample._packs, so each pack equals the one its sample brief was rendered
    # from and hashes the same (analyst/fixtures/rendered-briefs.json).
    panel, plants = make_panel()
    rows = []
    for i, d in enumerate(sample.fixture_days(plants)):
        res = run_day(panel, d)
        need = timing.tickers_needed(res.cards)
        missing = (need[-1],) if str(d) == "2024-10-11" and need else ()
        attach_timing(res, panel, intraday_sessions(panel, d, need, sample.GAP_SHARE[i], missing))
        pack = res.data_pack()
        rows.append({
            "date": res.date.date().isoformat(),
            "status": "stats_only",
            # Hashed once, here, as the analyst does when it saves a pack (briefs.pack_hash).
            "pack_hash": pack_hash(pack),
            "data_pack": pack,
            "text_plain": render(res),
        })
    rows.sort(key=lambda r: r["date"], reverse=True)
    OUT.write_text(json.dumps({"synthetic": True, "briefs": rows}, indent=1) + "\n")
    EARNINGS_OUT.write_text(json.dumps(earnings_example(panel, plants), indent=1) + "\n")
    EXPLAINERS_OUT.write_text(json.dumps(explainers_example(), indent=1) + "\n")
    for r in rows:
        ch = r["data_pack"]["chance"]
        print(r["date"], ch["verdict"], ch["flags"], len(r["data_pack"]["cards"]))


if __name__ == "__main__":
    main()
