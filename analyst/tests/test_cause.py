"""Part B of the timing test: does a claimed cause come before the move? Hand-written drafts, no model."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from mca import clock
from mca.brief import cause, schema
from mca.brief.render import render
from mca.brief.validate import validate

DAY = "2024-10-24"  # a Thursday; prior trading day 2024-10-23 (the TSLA case: earnings after that close)


def _timing(overnight: float, status: str = "ok") -> dict:
    """A card's timing block: `overnight` of the move at the open, the rest added evenly to the close."""
    if status != "ok":
        return {"applicable": True, "status": status, "reason": "TSLA: no 5-minute bars stored"}
    o, c = clock.session(DAY)
    times = pd.date_range(o, c, freq="5min")
    share = overnight + (1 - overnight) * np.arange(len(times)) / (len(times) - 1)
    return {"applicable": True, "status": "ok", "shares": {"overnight": overnight},
            "curve": {"times": [f"{t:%H:%M}" for t in times], "share": [round(float(v), 4) for v in share]}}


def _pack(timing=None, events_today=(), events_prior=()) -> dict:
    card = {"id": "size-tsla", "check": "size", "subject": "TSLA", "ticker": "TSLA", "display": "TSLA",
            "label": "Big move", "lead": {"n_as_extreme": 3, "detail": {"return": -0.05}}, "timing": timing}
    return {"date": DAY, "chance": {"verdict": "busy", "flags": 9, "expected": 5.1}, "cards": [card],
            "events_today": list(events_today), "events_prior": list(events_prior),
            "session": {"open": "2024-10-24T09:30:00-04:00", "close": "2024-10-24T16:00:00-04:00",
                        "prior_date": "2024-10-23", "prior_close": "2024-10-23T16:00:00-04:00"}}


def _fit(at, overnight=0.3, precision="minute", status="ok"):
    c, why = cause.resolve({"source": 1, "at": at, "precision": precision}, _pack(), [{"url": "x"}])
    assert why is None
    return cause.fit(c, _timing(overnight, status), _pack())


@pytest.mark.parametrize("at, overnight, verdict", [
    ("2024-10-23T16:05:00-04:00", 0.66, "fits"),      # earnings after the prior close, move mostly overnight
    ("2024-10-24T07:00:00-04:00", 0.66, "fits"),      # before the open
    ("2024-10-24T07:00:00-04:00", 0.30, "unclear"),   # before the open, but most of the move came later
    ("2024-10-24T11:00:00-04:00", 0.60, "too_late"),  # during the session, the move mostly overnight
    ("2024-10-24T09:40:00-04:00", 0.10, "fits"),      # early in the session, most of the move after
    ("2024-10-24T13:30:00-04:00", 0.10, "unclear"),   # about half done
    ("2024-10-24T15:30:00-04:00", 0.10, "too_late"),  # nearly all done
    ("2024-10-24T16:00:00-04:00", 0.10, "after_close"),
    ("2024-10-25T08:00:00-04:00", 0.66, "after_close"),
    ("2024-10-23T10:00:00-04:00", 0.66, "stale"),     # before the prior close
    ("2024-10-23T20:05:00Z", 0.66, "fits"),           # 16:05 Eastern, written in UTC
])
def test_minute_causes(at, overnight, verdict):
    assert _fit(at, overnight)["verdict"] == verdict


def test_one_bar_of_slack_counts_a_cause_at_a_bar_end_as_before_that_bar():
    # 50% in place at exactly 12:45 on this path; a cause at 12:45 is read as 12:40, so it fits.
    t = _timing(0.0)
    at_half = t["curve"]["times"][t["curve"]["share"].index(next(s for s in t["curve"]["share"] if s >= 0.5))]
    v = _fit(f"2024-10-24T{at_half}:00-04:00", 0.0)
    assert v["verdict"] == "fits" and v["share_after"] >= 0.5


@pytest.mark.parametrize("date, verdict", [
    ("2024-10-24", "unchecked"),   # today, no time: before or after the move is unknown
    ("2024-10-23", "unchecked"),   # the prior trading day, no time: before or after that close is unknown
    ("2024-10-22", "stale"),
    ("2024-10-25", "after_close"),
])
def test_day_precision(date, verdict):
    assert _fit(date, 0.66, precision="day")["verdict"] == verdict


def test_weekend_date_is_before_the_open():
    pack = _pack(_timing(0.7))
    pack["date"], pack["session"]["prior_date"] = "2024-10-28", "2024-10-25"
    pack["session"]["prior_close"] = "2024-10-25T16:00:00-04:00"
    c, _ = cause.resolve({"source": 1, "at": "2024-10-26", "precision": "day"}, pack, [{"url": "x"}])
    assert cause.fit(c, pack["cards"][0]["timing"], pack)["verdict"] == "fits"


@pytest.mark.parametrize("status", ["small_move", "unavailable"])
def test_untimed_move_is_unchecked_never_an_error(status):
    v = _fit("2024-10-24T11:00:00-04:00", status=status)
    assert v["verdict"] == "unchecked" and v["reason"].startswith(cause.STATUS_WORDS[status])
    assert status not in v["reason"]   # a reader is never shown a status code


def test_day_level_rules_need_no_bars():
    assert _fit("2024-10-25T08:00:00-04:00", status="unavailable")["verdict"] == "after_close"
    assert _fit("2024-10-22T08:00:00-04:00", status="unavailable")["verdict"] == "stale"


@pytest.mark.parametrize("time_et, verdict", [("08:30", "fits"), ("bmo", "fits"), ("amc", "after_close"),
                                              ("11:00", "too_late"), (None, "unchecked")])
def test_event_reference_today(time_et, verdict):
    pack = _pack(_timing(0.66), events_today=[{"event_key": "EARNINGS:TSLA", "name": "Tesla earnings",
                                               "date": DAY, "time_et": time_et}])
    c, why = cause.resolve({"event": "EARNINGS:TSLA"}, pack, [])
    assert why is None and cause.fit(c, pack["cards"][0]["timing"], pack)["verdict"] == verdict


def test_prior_evening_earnings_event_fits_a_mostly_overnight_move():
    pack = _pack(_timing(0.66), events_prior=[{"event_key": "EARNINGS:TSLA", "name": "Tesla earnings",
                                               "date": "2024-10-23", "time_et": "amc"}])
    c, _ = cause.resolve({"event": "EARNINGS:TSLA"}, pack, [])
    assert cause.fit(c, pack["cards"][0]["timing"], pack)["verdict"] == "fits"
    assert cause.event_keys(pack) == ["EARNINGS:TSLA"]


@pytest.mark.parametrize("ct, problem", [
    ({"event": "CPI"}, "no event 'CPI'"),
    ({"source": 2, "at": "2024-10-24T08:00:00-04:00", "precision": "minute"}, "source number from 1 to 1"),
    ({"source": 1, "at": "2024-10-24T08:00:00", "precision": "minute"}, "has no zone"),
    ({"source": 1, "at": "soon", "precision": "minute"}, "not a date or time"),
    ({"source": 1, "at": "2024-10-24", "precision": "hour"}, "precision must be"),
])
def test_bad_cause_times_are_problems(ct, problem):
    c, why = cause.resolve(ct, _pack(), [{"url": "x"}])
    assert c is None and problem in why


def _draft(basis="reported", cause_time=None) -> dict:
    card = {"id": "size-tsla", "title": "Tesla moved", "what_happened": "{{fact:size-tsla.move}}.",
            "reported": "Earnings {{source:1}}." if basis != "unexplained" else "",
            "reading": {"reported": "", "inferred": "The timing fits the earnings."}.get(basis, "No cause found."),
            "basis": basis, "cause_type": "none_found" if basis == "unexplained" else "own_results",
            "channel": "" if basis == "unexplained" else "Results set the price.", "channel_sourced": False,
            "relation_to_day": "no_day_driver"}
    if cause_time is not None:
        card["cause_time"] = cause_time
    return {"date": DAY, "headline": "A busy day.", "summary": "Tesla moved.", "cards": [card], "watch_next": "",
            "day_cause": {"reported": "", "reading": "Nothing drove the day.", "basis": "unexplained",
                          "cause_type": "none_found", "channel": "", "channel_sourced": False},
            "sources": [{"url": "https://example.com/a", "title": "A", "publisher": "P"}]}


def _check(draft, pack=None):
    pack = pack or _pack(_timing(0.66))
    r = render(draft, pack)
    return r, validate(draft, pack, r)


def test_too_late_reported_cause_is_an_error_and_inferred_a_warning():
    late = {"source": 1, "at": "2024-10-24T11:00:00-04:00", "precision": "minute"}
    r, v = _check(_draft("reported", late))
    assert not v["ok"] and [e["verdict"] for e in v["errors"] if e["rule"] == "cause_time"] == ["too_late"]
    assert r.cards[0]["cause_fit"]["verdict"] == "too_late"
    r, v = _check(_draft("inferred", late))
    assert v["ok"] and [w["verdict"] for w in v["warnings"] if w["rule"] == "cause_time"] == ["too_late"]


def test_reported_cause_without_a_time_is_an_unchecked_warning_on_the_card():
    # A condition (flows) has no single time: a reported one may leave cause_time out, and is unchecked.
    d = _draft("reported")
    d["cards"][0]["cause_type"] = "flows"
    r, v = _check(d)
    assert v["ok"] and r.cards[0]["cause_fit"]["verdict"] == "unchecked"
    assert [w["verdict"] for w in v["warnings"] if w["rule"] == "cause_time"] == ["unchecked"]


def test_a_reported_event_without_a_time_is_an_error():
    _, v = _check(_draft("reported"))       # own_results: an event, so code must be able to time it
    assert [e["rule"] for e in v["errors"]] == ["cause_type"]
    assert v["errors"][0]["where"] == "cards.size-tsla.cause_time"


def test_fitting_cause_is_clean_and_inferred_without_a_time_is_not_checked():
    r, v = _check(_draft("reported", {"source": 1, "at": "2024-10-23T16:05:00-04:00", "precision": "minute"}))
    assert v["ok"] and not [w for w in v["warnings"] if w["rule"] == "cause_time"]
    assert r.cards[0]["cause_fit"]["verdict"] == "fits"
    r, v = _check(_draft("inferred"))
    assert r.cards[0]["cause_fit"] is None and not [w for w in v["warnings"] if w["rule"] == "cause_time"]


def test_stale_and_unclear_are_warnings_not_errors():
    for at, overnight, verdict in (("2024-10-22T10:00:00-04:00", 0.66, "stale"),
                                   ("2024-10-24T07:00:00-04:00", 0.3, "unclear")):
        _, v = _check(_draft("reported", {"source": 1, "at": at, "precision": "minute"}), _pack(_timing(overnight)))
        assert v["ok"] and [w["verdict"] for w in v["warnings"] if w["rule"] == "cause_time"] == [verdict]


def test_unexplained_card_with_a_cause_time_is_a_render_problem():
    r, v = _check(_draft("unexplained", {"source": 1, "at": "2024-10-24", "precision": "day"}))
    assert any(p["where"] == "cards.size-tsla.cause_time" for p in r.problems) and not v["ok"]


def test_schema_pins_event_keys_and_drops_the_event_form_without_events():
    with_events = _pack(events_prior=[{"event_key": "EARNINGS:TSLA", "date": "2024-10-23", "time_et": "amc"}])
    ct = schema.draft_schema(with_events)["properties"]["cards"]["items"]["properties"]["cause_time"]
    assert ct["oneOf"][0]["properties"]["event"]["enum"] == ["EARNINGS:TSLA"]
    ct = schema.draft_schema(_pack())["properties"]["cards"]["items"]["properties"]["cause_time"]
    assert len(ct["oneOf"]) == 1 and "source" in ct["oneOf"][0]["properties"]


def test_a_reading_cites_no_source_and_an_unexplained_cause_reports_nothing():
    # N5: `reading` is our reading; an unsourced channel cites no source either
    d = _draft("inferred")
    d["cards"][0]["reading"] = "The timing fits the earnings {{source:1}}."
    d["cards"][0]["reported"] = ""
    _, v = _check(d)
    assert [e["where"] for e in v["errors"] if e["rule"] == "reading_source"] == ["cards.size-tsla.reading"]
    d = _draft("inferred")
    d["cards"][0]["channel"] = "Results set the price {{source:1}}."
    _, v = _check(d)
    assert any(e["where"] == "cards.size-tsla.channel" and "channel_sourced" in e["detail"] for e in v["errors"])
    # N7: nothing was reported, so `reported` is empty
    d = _draft("unexplained")
    d["cards"][0]["reported"] = "Earnings {{source:1}}."
    _, v = _check(d)
    assert [e["where"] for e in v["errors"] if e["rule"] == "basis"] == ["cards.size-tsla.reported"]


@pytest.mark.parametrize("ct, events, needed", [
    ("own_results", [{"event_key": "EARNINGS:TSLA", "date": "2024-10-23", "time_et": "amc"}], "EARNINGS:TSLA"),
    ("own_results", [{"event_key": "EARNINGS:NVDA", "date": "2024-10-23", "time_et": "amc"}], None),
    ("economic_data", [{"event_key": "CPI", "date": DAY, "time_et": "08:30"}], "CPI"),
    ("economic_data", [{"event_key": "EARNINGS:TSLA", "date": "2024-10-23", "time_et": "amc"}], None),
    ("central_bank", [{"event_key": "FOMC", "date": DAY, "time_et": "14:00"}], "FOMC"),
    ("own_news", [{"event_key": "EARNINGS:TSLA", "date": "2024-10-23", "time_et": "amc"}], None),
])
def test_an_inferred_event_gives_its_time_when_the_pack_has_one(ct, events, needed):
    # N7: code can time an inferred event cause only from a cause_time; when the pack holds an event of that
    # kind, the draft must give one
    d = _draft("inferred")
    d["cards"][0]["cause_type"] = ct
    pack = _pack(_timing(0.66), events_prior=events)
    _, v = _check(d, pack)
    errs = [e for e in v["errors"] if e["where"] == "cards.size-tsla.cause_time"]
    if needed is None:
        assert not errs
    else:
        assert len(errs) == 1 and needed in errs[0]["detail"]
        d["cards"][0]["cause_time"] = {"event": needed}
        _, v = _check(d, pack)
        assert not [e for e in v["errors"] if e["where"] == "cards.size-tsla.cause_time"]
