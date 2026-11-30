"""Same-day cause candidates (stats/candidates.py): stored data only, the cause-timing window, the fixed order,
the cap, and the wording."""

import json
import re
from dataclasses import replace

import pandas as pd
import pytest

from mca.pipeline import run_day, session_info
from mca.stats import candidates, decompose

SEMIS = ["NVDA", "AMD", "AVGO", "QCOM", "MU"]


@pytest.fixture(scope="module")
def day(panel, plants):
    meta = panel.meta.copy()
    meta.loc[SEMIS, "industry"] = "Semiconductors"
    meta.loc[["MSFT", "ORCL", "CRM"], "industry"] = "Software"
    p = replace(panel, meta=meta).asof(plants.chip_crash)
    asof = plants.chip_crash
    prior = p.dates[-2]
    return p, asof, prior


def _ev(key, d, t, ticker=None, name=None):
    return {"event_key": key, "name": name or key, "date": pd.Timestamp(d), "time_et": t, "ticker": ticker}


def _pack(asof, prior, today, before):
    return {"date": asof.date().isoformat(), "session": session_info(asof, prior),
            "events_today": today, "events_prior": before}


def test_only_events_between_the_prior_close_and_todays_close_are_listed(day):
    _, asof, prior = day
    today = [_ev("CPI", asof, "08:30"), _ev("FOMC", asof, "14:00"), _ev("EARNINGS:AMD", asof, "amc", "AMD"),
             _ev("PMI", asof, None)]
    before = [_ev("EARNINGS:NVDA", prior, "amc", "NVDA"), _ev("PPI", prior, "08:30")]
    got = {e["event_key"]: e["when"] for e in candidates.in_window(_pack(asof, prior, today, before))}
    d, pd_ = asof.date(), prior.date()
    assert got == {"EARNINGS:NVDA": f"after the close on {pd_}", "CPI": f"08:30 New York time on {d}",
                   "FOMC": f"14:00 New York time on {d}", "PMI": f"on {d}, time not known"}
    # AMD reports after today's close and PPI came before the prior close: neither is listed.


def test_own_events_then_rarest_peer_events_then_peer_moves_then_releases(day):
    p, asof, prior = day
    rets = p.returns()
    movers = decompose.movers_by_rarity(p, asof, rets, top=60)
    today = [_ev("CPI", asof, "08:30"), _ev("EARNINGS:AMD", asof, "bmo", "AMD"),
             _ev("EARNINGS:AVGO", asof, "bmo", "AVGO"), _ev("ANALYST_DAY:NVDA", asof, "10:00", "NVDA")]
    events = candidates.in_window(_pack(asof, prior, today, []))
    out = candidates.for_card(p, {"ticker": "NVDA", "members": ["NVDA"]}, asof, events, rets, movers)
    assert out["peers_by"] == "industry" and out["peer_group"] == "Semiconductors" and out["peers"] == 4
    candidates.CAP, cap = 99, candidates.CAP
    try:
        full = candidates.for_card(p, {"ticker": "NVDA", "members": ["NVDA"]}, asof, events, rets, movers)
    finally:
        candidates.CAP = cap
    kinds = [x["kind"] for x in full["items"]]
    assert kinds[0] == "own_event" and full["items"][0]["event_key"] == "ANALYST_DAY:NVDA"
    assert kinds == sorted(kinds, key=candidates.KINDS.index)           # the fixed order
    peer_ev = [x for x in full["items"] if x["kind"] == "peer_event"]
    assert [x["ticker"] for x in peer_ev] == sorted(["AMD", "AVGO"], key=lambda t: -candidates._rarity(
        p, rets, t, asof)["percentile"])
    assert all(x["peer_by"] == "industry" and x["n_as_extreme"] is not None for x in peer_ev)
    moves = [x["ticker"] for x in full["items"] if x["kind"] == "peer_move"]
    assert set(moves) <= {"QCOM", "MU"} and "AMD" not in moves             # a peer with an event is listed once
    assert kinds[-1] == "release" and full["items"][-1]["event_key"] == "CPI"
    # The cap: three listed, the rest counted.
    assert len(out["items"]) == 3 and out["more"] == len(full["items"]) - 3
    assert out["items"] == full["items"][:3]


def test_a_stock_with_no_industry_falls_back_to_its_sector_and_says_so(day):
    p, _, _ = day
    group, by, name = candidates.peers(p, {"ticker": "JPM", "members": ["JPM"]})
    assert by == "sector" and name == "Financials" and "JPM" not in group and "BAC" in group


def test_a_fund_stands_in_with_its_sectors_largest_members_and_an_index_has_no_peers(day):
    p, asof, prior = day
    group, by, name = candidates.peers(p, {"ticker": "XLV", "members": ["XLV"]})
    w = p.meta.loc[group, "index_weight"]
    assert by == "fund_sector" and name == "Health Care" and list(w) == sorted(w, reverse=True)
    smh = candidates.peers(p, {"ticker": "SMH", "members": ["SMH"]})
    assert smh[1] == "fund_industry" and set(smh[0]) == set(SEMIS)          # SMH stands for Semiconductors
    out = candidates.for_card(p, {"ticker": "XLV", "members": ["XLV"]}, asof, [], p.returns(), pd.DataFrame())
    assert "not stored" in out["peer_note"]
    events = candidates.in_window(_pack(asof, prior, [_ev("CPI", asof, "08:30")], []))
    spy = candidates.for_card(p, {"ticker": "SPY", "members": ["SPY"]}, asof, events, p.returns(), pd.DataFrame())
    assert spy["peers_by"] is None and [x["kind"] for x in spy["items"]] == ["release"]


def test_the_pack_carries_candidates_on_every_card_labelled_never_as_a_cause(panel, plants):
    r = run_day(panel, plants.chip_crash)
    pack = r.data_pack()
    assert pack["cause_candidates"]["label"] == candidates.LABEL == "Same-day candidate, not confirmed"
    assert pack["cards"] and all("cause_candidates" in c for c in pack["cards"])
    text = json.dumps({"rule": candidates.RULE, "doc": candidates.__doc__,
                       "cards": [c["cause_candidates"] for c in pack["cards"]]})
    # "cause candidates" names the feature; what is forbidden is saying one thing produced another.
    assert not re.search(r"\bbecause\b|\bcaused\b|\bdue to\b|\bdr(?:ove|iven)\b|\bled to\b|\bsparked\b", text, re.IGNORECASE)
    assert all(i["label"] == candidates.LABEL for c in pack["cards"] for i in c["cause_candidates"]["items"])
