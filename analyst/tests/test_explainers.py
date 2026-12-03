"""Event explainers (explainers.py): the static text covers every calendar key, and each chain step is paired with
its own instrument's move and verdict, computed from data up to the day only."""

import numpy as np
import pandas as pd
import pytest

from mca import explainers as ex
from mca import surprises as sp
from mca import universe
from mca.panel import Panel

TICKERS = ["SPY", "QQQ", "IWM", "TLT", "UUP", "GLD", "XLK", "XLY", "ADI", "TXN", "NVDA"]
N = 300


def _panel(day_moves: dict[str, float], dgs2_bp: float = 0.0, extra: int = 0, seed: int = 3) -> Panel:
    """N quiet sessions (usual swing about 1%, 5 bp for DGS2), the last with the given moves, then `extra`
    noisy sessions after it (data the day must never read)."""
    rng = np.random.default_rng(seed)
    dates = pd.bdate_range("2025-01-02", periods=N + extra)
    base, d2base = rng.normal(0, 0.01, (N, len(TICKERS))), rng.normal(0, 0.05, N)
    later = np.random.default_rng(seed + 1)
    rets = pd.DataFrame(np.vstack([base, later.normal(0, 0.05, (extra, len(TICKERS)))]), index=dates, columns=TICKERS)
    for t, r in day_moves.items():
        rets.at[dates[N - 1], t] = r
    close = 100 * (1 + rets).cumprod()
    d2 = pd.Series(np.concatenate([d2base, later.normal(0, 0.5, extra)]), index=dates)
    d2.iloc[N - 1] = dgs2_bp / 100
    macro = pd.DataFrame({"DGS2": 4 + d2.cumsum()})
    meta = pd.DataFrame({"name": [f"{t} Inc" if t in ("ADI", "TXN", "NVDA") else t for t in TICKERS],
                         "asset_class": ["stock" if t in ("ADI", "TXN", "NVDA") else "etf" for t in TICKERS],
                         "sector": ["Information Technology" if t in ("ADI", "TXN", "NVDA") else None for t in TICKERS],
                         "index_weight": [{"NVDA": 0.07, "ADI": 0.002, "TXN": 0.003}.get(t, np.nan) for t in TICKERS]},
                        index=TICKERS)
    return Panel(close=close, volume=close * 0 + 1e6, macro=macro, meta=meta)


def _day(p: Panel) -> pd.Timestamp:
    return p.dates[N - 1]


def _surprises(key: str, rows: list[tuple[str, float, float, float | None]]) -> dict:
    """A surprise section with (series, first_print, proxy, typical) rows for one release."""
    items = []
    for sid, first, proxy, typical in rows:
        name, units, stat = next((n, u, s) for i, n, u, s in sp.RELEASES[key] if i == sid)
        items.append({"event_key": key, "series": sid, "name": name, "units": units, "stat": stat,
                      "proxy_rule": "previous first print" if stat == "level" else "mean of the last 3 first prints",
                      "observed": "2026-10-01", "released": "2026-11-13", "first_print": first, "previous": proxy,
                      "previous_now": proxy, "revision": 0.0, "proxy": proxy, "surprise": round(first - proxy, 4),
                      "typical": typical, "size": round((first - proxy) / typical, 2) if typical else None})
    return {"items": items, "missing": []}


def _steps(item: dict) -> dict[str, dict]:
    return {s["instrument"]: s for s in item["chain"]["steps"] if s["instrument"]}


def test_every_calendar_key_has_a_complete_entry():
    text = ex.text()
    known = {i.ticker for i in universe.build_universe()} | set(ex.YIELDS) | {"$stock", "$sector"}
    for key in ex.calendar_keys():
        e = text[key]
        assert all(isinstance(e[f], str) and e[f].strip() for f in ("name", "what", "who", "when", "why")), key
        assert 1 <= len(e["watch"]) <= 4 and all(w.strip() for w in e["watch"]), key
        assert isinstance(e["usually_small"], bool), key
        assert len(e["words"]) == 2 and e["higher"] in ("", "stronger", "weaker", "hotter", "cooler"), key
        assert e["steps"] and e["chain_if"].strip(), key
        for s in e["steps"]:
            assert s["text"].strip() and set(s) <= {"text", "instrument", "sign"}, key
            if "instrument" in s:
                assert s["instrument"] in known and s["sign"] in (-1, 0, 1), (key, s)
        if key in sp.RELEASES:          # the headline is one of the surprise table's series for the release
            assert e["headline"] in {sid for sid, *_ in sp.RELEASES[key]} and e["higher"], key
    # Every series the surprise table can carry has its units in words.
    assert {sid for rows in sp.RELEASES.values() for sid, *_ in rows} <= set(ex.UNITS_WORDS)
    # "beat" and "missed" are for earnings only.
    assert [k for k in text if {"beat", "missed"} & set(text[k]["words"])] == ["EARNINGS"]
    small = {"PPI", "PCE", "JOLTS", "INDUSTRIAL_PRODUCTION", "HOUSING_STARTS", "JOBLESS_CLAIMS"}
    assert {k for k in text if text[k]["usually_small"]} == small


def test_a_hotter_cpi_pairs_each_step_with_its_own_move_and_the_day_moves_are_listed_once():
    p = _panel({"TLT": -0.02, "UUP": 0.002, "QQQ": 0.03, "SPY": -0.015, "GLD": -0.012}, dgs2_bp=12)
    day = _day(p)
    events = [{"event_key": "CPI", "name": "Consumer Price Index", "date": day, "time_et": "08:30"},
              {"event_key": "JOBLESS_CLAIMS", "name": "Claims", "date": day, "time_et": "08:30"}]
    sur = _surprises("CPI", [("CPIAUCSL", 0.4, 0.3, 0.1), ("CPILFESL", 0.4, 0.3, 0.1)])
    out = ex.build(p, day, events, [], sur)
    cpi = next(i for i in out["items"] if i["event_key"] == "CPI")
    assert cpi["id"] == f"cpi-{day.date()}" and cpi["when"] == "8:30 a.m. ET" and cpi["session"] == str(day.date())
    assert cpi["name"] == "Consumer prices (CPI), October 2026" and cpi["glossary"]["watch"][0] == "Core CPI, month on month"
    assert cpi["glossary"]["usually_small"] is False
    assert cpi["direction"]["word"] == "above" and cpi["direction"]["label"] == "above the stand-in"
    assert cpi["direction"]["reading"] == "hotter than the average of the last 3 releases"
    assert cpi["expectations"] | {} == cpi["expectations"] and cpi["expectations"]["basis"] == "proxy"
    assert cpi["expectations"]["note"] == "simple stand-in forecast, not a consensus forecast"
    st = _steps(cpi)
    assert cpi["chain"]["steps"][0] == {"text": cpi["chain"]["steps"][0]["text"], "instrument": None}   # words only
    assert st["DGS2"]["expected"] == "up" and st["DGS2"]["observed"]["move"] == pytest.approx(12.0, abs=0.05)
    assert st["DGS2"]["observed"]["units"] == "bp" and st["DGS2"]["verdict"] == "fits"
    assert st["TLT"]["expected"] == "down" and st["TLT"]["verdict"] == "fits"
    assert st["QQQ"]["expected"] == "down" and st["QQQ"]["verdict"] == "against"
    assert st["UUP"]["verdict"] == "flat" and abs(st["UUP"]["observed"]["swings"]) < ex.FLAT_SWINGS
    assert cpi["chain"]["instruments"] == ["DGS2", "TLT", "UUP", "GLD", "QQQ", "SPY"]     # derived from the steps
    assert cpi["chain"]["caveat"] == "fits or not, this does not show the release caused the move"
    # Same session: the two releases share the day's moves and say so; the day's moves are listed once.
    claims = next(i for i in out["items"] if i["event_key"] == "JOBLESS_CLAIMS")
    assert cpi["shared_with"] == [claims["id"]] and claims["shared_with"] == [cpi["id"]]
    assert {r["instrument"] for r in out["day_moves"]["rows"]} >= {"SPY", "TLT", "DGS2"}
    assert "reactions" not in cpi and "SOXX" not in cpi["chain"]["instruments"]
    # No surprise row for claims: shown, never judged, with the reason.
    assert claims["expectations"]["basis"] == "none"
    assert {s["verdict"] for s in claims["chain"]["steps"] if s["instrument"]} == {"not_judged"}


def test_a_reading_below_reverses_the_signs_and_in_line_judges_nothing():
    p = _panel({"TLT": -0.02, "QQQ": 0.03}, dgs2_bp=12)
    day = _day(p)
    e = [{"event_key": "CPI", "date": day, "time_et": "08:30"}]
    cool = ex.build(p, day, e, [], _surprises("CPI", [("CPILFESL", 0.2, 0.3, 0.1)]))["items"][0]
    st = _steps(cool)
    assert cool["direction"]["reading"] == "cooler than the average of the last 3 releases"
    assert st["DGS2"]["expected"] == "down" and st["DGS2"]["verdict"] == "against"
    assert st["QQQ"]["expected"] == "up" and st["QQQ"]["verdict"] == "fits"
    flat = ex.build(p, day, e, [], _surprises("CPI", [("CPILFESL", 0.31, 0.3, 0.1)]))["items"][0]
    assert flat["direction"]["word"] == "inline" and "0.025" in flat["direction"]["threshold"]
    assert {s["verdict"] for s in flat["chain"]["steps"] if s["instrument"]} == {"not_judged"}
    assert _steps(flat)["DGS2"]["expected"] == "little change"
    assert _steps(flat)["SPY"]["expected"] == "little change"


def test_jobs_is_mixed_when_payrolls_and_unemployment_disagree_and_sign_zero_is_never_judged():
    p = _panel({"SPY": 0.03}, dgs2_bp=12)
    day = _day(p)
    e = [{"event_key": "JOBS", "date": day, "time_et": "08:30"}]
    strong = ex.build(p, day, e, [], _surprises("JOBS", [("PAYEMS", 250, 150, 60), ("UNRATE", 4.0, 4.1, 0.1)]))
    item = strong["items"][0]
    assert item["direction"]["word"] == "above" and item["direction"]["reading"] == "stronger than the average of the last 3 releases"
    assert _steps(item)["DGS2"]["verdict"] == "fits"
    assert _steps(item)["SPY"]["verdict"] == "not_judged" and _steps(item)["SPY"]["expected"] == "no fixed direction"
    mixed = ex.build(p, day, e, [], _surprises("JOBS", [("PAYEMS", 250, 150, 60), ("UNRATE", 4.3, 4.1, 0.1)]))
    m = mixed["items"][0]
    assert m["direction"]["word"] == "mixed" and m["direction"]["label"] == "mixed"
    assert {s["verdict_reason"] for s in m["chain"]["steps"] if s["instrument"] and s["sign"]} == {"mixed reading: not judged"}


def test_earnings_after_the_prior_close_react_today_and_todays_after_close_are_pending():
    p = _panel({"ADI": 0.05, "XLK": 0.004})
    day, prior = _day(p), p.dates[N - 2]
    prior_ev = [{"event_key": "EARNINGS:ADI", "name": "ADI earnings (Q4 2026)", "date": prior, "time_et": "amc",
                 "ticker": "ADI", "actual": 2.10, "expected": 1.95}]
    today_ev = [{"event_key": "EARNINGS:TXN", "name": "TXN earnings (Q4 2026)", "date": day, "time_et": "amc",
                 "ticker": "TXN", "actual": None, "expected": 1.5}]
    out = ex.build(p, day, today_ev, prior_ev, None)
    adi, txn = out["items"]
    assert adi["id"] == f"earnings-adi-{prior.date()}" and adi["session"] == str(day.date()) and adi["state"] == "reacted"
    assert adi["name"] == "ADI Inc (ADI) quarterly results, Q4 2026" and adi["when"] == "after the close"
    assert adi["direction"]["word"] == "beat" and adi["direction"]["label"] == "beat Finnhub's estimate"
    assert adi["expectations"]["basis"] == "provider_estimate" and adi["expectations"]["source"] == "Finnhub earnings calendar"
    assert "non-GAAP" in adi["outcome"]["eps_note"] and adi["outcome"]["revenue_actual"] is None
    st = _steps(adi)
    assert st["ADI"]["verdict"] == "fits" and st["XLK"]["verdict"] == "not_judged"    # the stock; its sector fund shown
    assert adi["positioning"]["sessions"] == 20 and adi["positioning"]["swings"] is not None
    assert txn["state"] == "pending" and txn["session"] is None and txn["chain"]["pending"]
    assert all(s.get("observed") is None for s in txn["chain"]["steps"])
    assert adi["shared_with"] == [] and txn["shared_with"] == []
    # A report before the prior session's open reacted then: it belongs to that day's pack, not this one.
    early = [{**prior_ev[0], "event_key": "EARNINGS:NVDA", "ticker": "NVDA", "time_et": "bmo"}]
    assert [i["event_key"] for i in ex.build(p, day, [], early + prior_ev, None)["items"]] == ["EARNINGS:ADI"]
    # Matched to the cent: in line, nothing judged.
    prior_ev[0]["actual"] = 1.954
    assert ex.build(p, day, [], prior_ev, None)["items"][0]["direction"]["word"] == "inline"


def test_company_results_on_a_card_or_with_a_large_index_weight_come_first_and_the_rest_are_counted(monkeypatch):
    p = _panel({})
    day = _day(p)
    ev = [{"event_key": f"EARNINGS:{t}", "date": day, "time_et": "bmo", "ticker": t, "actual": 1.0, "expected": 1.0}
          for t in ("ADI", "NVDA", "TXN")]
    cards = [{"id": "size-txn", "ticker": "TXN", "members": ["TXN", "SOXX"]}]
    order = [i["event_key"] for i in ex.build(p, day, ev, [], None, cards)["items"]]
    assert order == ["EARNINGS:TXN", "EARNINGS:NVDA", "EARNINGS:ADI"]   # on a card, then by index weight
    monkeypatch.setattr(ex, "MAX_EARNINGS", 2)
    out = ex.build(p, day, ev, [], None, cards)
    assert len(out["items"]) == 2 and out["more_earnings"] == 1


def test_fomc_and_untracked_releases_are_shown_but_not_judged_and_an_unknown_key_is_withheld():
    p = _panel({"SPY": 0.02}, dgs2_bp=-15)
    day = _day(p)
    out = ex.build(p, day, [{"event_key": "FOMC", "name": "FOMC statement", "date": day, "time_et": "14:00"},
                            {"event_key": "NEW_THING", "name": "Something new", "date": day, "time_et": "10:00"}], [], None)
    fomc, new = out["items"]
    assert fomc["when"] == "2:00 p.m. ET" and fomc["expectations"]["basis"] == "none"
    assert {s["verdict"] for s in fomc["chain"]["steps"] if s["instrument"]} == {"not_judged"}
    assert _steps(fomc)["DGS2"]["observed"]["move"] == pytest.approx(-15.0, abs=0.05)   # the move is still shown
    assert new["status"] == "withheld" and new["withheld_reason"] == "no glossary entry for this event"
    assert ex.build(p, day, [], [], None)["note"] == "no event reacted today"


def test_nothing_after_the_day_changes_the_section():
    moves = {"TLT": -0.02, "QQQ": 0.03, "ADI": 0.05}
    short, long = _panel(moves, 12), _panel(moves, 12, extra=15)
    day = _day(short)
    assert _day(long) == day
    e = [{"event_key": "CPI", "date": day, "time_et": "08:30"},
         {"event_key": "EARNINGS:ADI", "date": short.dates[N - 2], "time_et": "amc", "ticker": "ADI",
          "actual": 2.0, "expected": 1.0}]
    e.append({"event_key": "EARNINGS:TXN", "date": day, "time_et": "amc", "ticker": "TXN", "actual": 2.0,
              "expected": 1.0})                                  # reacts tomorrow: pending, even with tomorrow stored
    sur = _surprises("CPI", [("CPILFESL", 0.4, 0.3, 0.1)])
    got = ex.build(long, day, [e[0], e[2]], e[1:2], sur)
    assert got == ex.build(short, day, [e[0], e[2]], e[1:2], sur)
    assert next(i for i in got["items"] if i["event_key"] == "EARNINGS:TXN")["state"] == "pending"


def test_the_size_guard_withholds_verdicts_on_a_huge_index_day_unless_the_release_itself_was_large():
    # 2025-04-04-like: SPY fell about 6 usual swings while payrolls came in modestly above the proxy, with the
    # unemployment rate agreeing (a plain "stronger" reading, so without the guard the steps would be judged).
    p = _panel({"SPY": -0.0585, "QQQ": -0.06, "TLT": 0.01}, dgs2_bp=-10)
    day = _day(p)
    e = [{"event_key": "JOBS", "date": day, "time_et": "08:30"}]
    G = ex.guard_settings()
    small = ex.build(p, day, e, [], _surprises("JOBS", [("PAYEMS", 228, 183.3, 60), ("UNRATE", 4.0, 4.1, 0.1)]))
    assert small["guard"] == {"index": "SPY", "index_swings": 4.0, "surprise_size": 2.0, "stock_net_swings": 2.0}
    it = small["items"][0]
    assert it["direction"]["word"] == "above" and it["expectations"]["size"] < G["surprise_size"]
    g = it["guard"]
    assert g["fired"] is True and g["index_move"]["swings"] < -G["index_swings"] and g["measure"] == "surprise_size"
    assert g["text"] == G["fired"] and g["text"].startswith("not judged: the day's move is far larger")
    st = _steps(it)
    assert st["DGS2"]["verdict"] == "not_judged" and st["DGS2"]["verdict_reason"] == G["fired"]
    assert st["DGS2"]["observed"]["move"] == pytest.approx(-10.0, abs=0.05) and st["DGS2"]["expected"] == "up"
    assert st["SPY"]["verdict_reason"] == "no fixed direction"          # a reason that is not about size stays
    assert {s["verdict"] for s in it["chain"]["steps"] if s["instrument"]} == {"not_judged"}
    # The same day with a surprise of 2 or more typical surprises: judged as now, with the caveat.
    big = ex.build(p, day, e, [], _surprises("JOBS", [("PAYEMS", 310, 183.3, 60), ("UNRATE", 4.0, 4.1, 0.1)]))["items"][0]
    assert big["guard"]["fired"] is False and big["guard"]["value"] >= G["surprise_size"]
    assert big["guard"]["text"] == f"{G['held']}; {ex.CAVEAT}"
    assert _steps(big)["DGS2"]["verdict"] == "against" and _steps(big)["DGS2"]["verdict_reason"] is None
    # No sourced size at all (FOMC): the guard fires; its steps were not judged anyway and keep their reason.
    fomc = ex.build(p, day, [{"event_key": "FOMC", "date": day, "time_et": "14:00"}], [], None)["items"][0]
    assert fomc["guard"]["fired"] is True and fomc["guard"]["value"] is None
    # An ordinary day: no guard.
    calm = _panel({"SPY": -0.012}, dgs2_bp=-10)
    assert ex.build(calm, _day(calm), e, [], _surprises("JOBS", [("PAYEMS", 228, 183.3, 60)]))["items"][0]["guard"] is None


def test_the_size_guard_on_company_results_looks_at_the_stocks_move_net_of_the_index():
    prior_ev = lambda p: [{"event_key": "EARNINGS:ADI", "name": "ADI earnings (Q4 2026)", "date": p.dates[N - 2],
                           "time_et": "amc", "ticker": "ADI", "actual": 2.10, "expected": 1.95}]
    G = ex.guard_settings()
    # The stock fell with the market: its own move is small, so the beat is not judged against it.
    with_mkt = _panel({"SPY": -0.06, "ADI": -0.065, "XLK": -0.06})
    a = ex.build(with_mkt, _day(with_mkt), [], prior_ev(with_mkt), None)["items"][0]
    assert a["guard"]["fired"] is True and a["guard"]["measure"] == "stock_net_swings"
    assert abs(a["guard"]["value"]) < G["stock_net_swings"] and a["guard"]["text"] == G["fired_earnings"]
    assert _steps(a)["ADI"]["verdict"] == "not_judged" and _steps(a)["ADI"]["verdict_reason"] == G["fired_earnings"]
    # The stock rose on its result while the market fell: its own move is the thing to judge.
    own = _panel({"SPY": -0.06, "ADI": 0.05, "XLK": -0.06})
    b = ex.build(own, _day(own), [], prior_ev(own), None)["items"][0]
    assert b["guard"]["fired"] is False and b["guard"]["value"] >= G["stock_net_swings"]
    assert b["guard"]["text"] == f"{G['held_earnings']}; {ex.CAVEAT}" and _steps(b)["ADI"]["verdict"] == "fits"


def test_a_backfilled_result_names_its_own_source():
    p = _panel({"ADI": 0.05})
    ev = [{"event_key": "EARNINGS:ADI", "name": "ADI earnings (quarter ended 2026-09-30)", "date": p.dates[N - 2],
           "time_et": "amc", "ticker": "ADI", "actual": 2.10, "expected": 1.95, "source": "alphavantage"}]
    adi = ex.build(p, _day(p), [], ev, None)["items"][0]
    assert adi["direction"]["label"] == "beat Alpha Vantage's estimate"
    assert adi["expectations"]["source"] == "Alpha Vantage earnings history"
    assert adi["expectations"]["note"] == "Alpha Vantage's EPS estimate" and "adjusted or GAAP" in adi["outcome"]["eps_note"]
    # Guidance is shown when a source states it (brief-draft/5), never scored: the note no longer says code ignores it.
    assert adi["chain"]["note"] == "usually, not always; guidance often matters more"


def test_a_threshold_is_written_no_more_precisely_than_a_release():
    assert [ex.release_text(x) for x in (1248.4835, 312.46, 7.8708, 1.0, 0.025, 0.0112, 0.00049, 0.0, -0.0112)] == [
        "1,248", "312.5", "7.87", "1.00", "0.025", "0.011", "0.00049", "0.00", "-0.011"]
    p = _panel({"TLT": -0.02, "QQQ": 0.03}, dgs2_bp=12)
    day = _day(p)
    e = [{"event_key": "CPI", "date": day, "time_et": "08:30"}]
    flat = ex.build(p, day, e, [], _surprises("CPI", [("CPILFESL", 0.31, 0.3, 0.1234)]))["items"][0]
    assert flat["direction"]["threshold"] == "in line within 0.25 typical surprises (0.031)"
