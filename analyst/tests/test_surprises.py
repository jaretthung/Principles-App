"""The surprise table (surprises.py): first prints as published that day, a naive proxy, sized by earlier releases."""

import json

import numpy as np
import pandas as pd
import pytest

from mca import surprises as sp

DAY = pd.Timestamp("2026-11-06")


def _monthly(levels: list[float], revise_by: float = 0.0, end_release: pd.Timestamp = DAY) -> list[dict]:
    """ALFRED rows for a monthly series. Month k's value is first published on the release date of month k
    (the 6th of the next month, the last one on `end_release`) and revised by `revise_by` at the next release."""
    n = len(levels)
    months = pd.date_range(end=end_release - pd.DateOffset(months=1), periods=n, freq="MS")
    rel = [(m + pd.DateOffset(months=1)).replace(day=6) for m in months]
    rel[-1] = end_release
    rows = []
    for k, m in enumerate(months):
        if k + 1 < n and revise_by:
            rows.append({"date": str(m.date()), "realtime_start": str(rel[k].date()),
                         "realtime_end": str((rel[k + 1] - pd.Timedelta(days=1)).date()), "value": str(levels[k])})
            rows.append({"date": str(m.date()), "realtime_start": str(rel[k + 1].date()), "realtime_end": "9999-12-31",
                         "value": str(levels[k] + revise_by)})
        else:
            rows.append({"date": str(m.date()), "realtime_start": str(rel[k].date()), "realtime_end": "9999-12-31",
                         "value": str(levels[k])})
    return rows


def test_a_change_is_against_the_prior_month_as_published_that_day():
    levels = [100.0 + 2 * k for k in range(30)]           # +2 a month as first printed
    fp = sp.first_prints(_monthly(levels, revise_by=1.0), "change", pd.Timestamp("2000-01-01"))
    # Each later month is first printed against the prior month already revised up by 1: a change of +1, not +2.
    assert fp["value"].iloc[0] is not None and (fp["value"].iloc[1:] == 1.0).all()
    assert fp["released"].iloc[-1] == DAY and len(fp) == len(levels) - 1      # the first month has no prior
    lv = sp.first_prints(_monthly(levels, revise_by=1.0), "level", pd.Timestamp("2000-01-01"))
    assert list(lv["value"]) == levels                                        # a level: the first print itself
    mom = sp.first_prints(_monthly(levels), "mom", pd.Timestamp("2000-01-01"))
    # P2: a derived first print is kept to PRINT_DP decimals, as a stored one is read (store._first_print_frames).
    assert mom["value"].iloc[-1] == sp.rounded_print((levels[-1] / levels[-2] - 1) * 100) == 1.2821


def test_a_revision_only_vintage_is_not_a_release_and_the_window_start_is_not_one():
    rows = _monthly([100.0, 101.0, 102.0])
    rows.append({"date": rows[0]["date"], "realtime_start": "2026-10-20", "realtime_end": "9999-12-31", "value": "99"})
    fp = sp.first_prints(rows, "level", pd.Timestamp("2000-01-01"))
    assert pd.Timestamp("2026-10-20") not in set(fp["released"]) and len(fp) == 3
    clipped = sp.first_prints(rows, "level", pd.Timestamp(rows[0]["realtime_start"]))
    assert len(clipped) == 2                                                  # clipped start: not a release


def test_the_days_release_is_sized_by_earlier_surprises_only():
    rng = np.random.default_rng(1)
    noise = rng.normal(0, 1, 40)
    levels = list(4.0 + 0.1 * noise)
    levels[-1] = levels[-2] + 0.5                                             # a big jump today
    fp = sp.first_prints(_monthly(levels), "level", pd.Timestamp("2000-01-01"))
    got = sp.score(fp, DAY, "level")
    prints = [sp.rounded_print(x) for x in levels]                            # P2: scored as kept, to PRINT_DP
    # P2b': each past surprise is rounded to PRINT_DP before the median; the median itself is not rounded again.
    past = [round(prints[k] - prints[k - 1], sp.PRINT_DP) for k in range(1, len(prints) - 1)]
    typical = float(np.median(np.abs(past)))
    assert got["proxy"] == pytest.approx(prints[-2]) and got["surprise"] == pytest.approx(0.5, abs=1e-3)
    assert got["typical"] == pytest.approx(round(typical, 4)) and got["n_history"] == len(past)
    assert got["size"] == pytest.approx(round(0.5 / typical, 2), abs=0.01) and got["released"] == str(DAY.date())
    assert got["direction"] == "above the stand-in"
    drop = levels[:-1] + [levels[-2] - 0.5]
    assert sp.score(sp.first_prints(_monthly(drop), "level", pd.Timestamp("2000-01-01")), DAY, "level")[
        "direction"] == "below the stand-in"
    # A change release: the mean of the last 3 first prints.
    ch = sp.score(fp, DAY, "change")
    assert ch["proxy"] == pytest.approx(round(float(np.mean(prints[-4:-1])), 4))
    # Too little history: a surprise but no size.
    short = sp.score(sp.first_prints(_monthly(levels[-8:]), "level", pd.Timestamp("2000-01-01")), DAY, "level")
    assert short["size"] is None and short["typical"] is None and short["surprise"] is not None
    # No vintage dated the release day (FRED late): missing, never a later vintage.
    late = sp.score(fp, DAY + pd.Timedelta(days=1), "level")
    assert late == {"missing": "no vintage dated the release day"}


def test_the_section_covers_only_the_days_tracked_releases_and_lists_gaps():
    calls = []
    levels = [150000.0 + 150 * k for k in range(40)]

    def fetch(sid, day):
        calls.append(sid)
        if sid == "UNRATE":
            raise TimeoutError("slow")
        return _monthly(levels)

    ev = [{"event_key": "JOBS"}, {"event_key": "UMICH_SENTIMENT"}, {"event_key": "FOMC"}, {"event_key": "JOBS"}]
    out = sp.build(DAY, ev, fetch)
    assert calls == ["PAYEMS", "UNRATE"] and out["version"] == sp.VERSION
    (item,) = out["items"]
    assert item["series"] == "PAYEMS" and item["first_print"] == 150 and item["proxy_rule"] == "mean of the last 3 first prints"
    assert out["missing"] == [{"event_key": "JOBS", "series": "UNRATE", "name": "Unemployment rate", "units": "%",
                               "surprise_units": "% points", "stat": "level", "proxy_rule": "previous first print",
                               "reason": sp.FETCH_FAILED, "kind": "fetch_failed"}]
    assert out["proxy_note"] == "simple stand-in, not a consensus forecast" and out["note"] is None
    assert sp.build(DAY, [{"event_key": "FOMC"}], fetch)["note"] == "no tracked release today"
    off = sp.build(DAY, ev, None)
    assert off["items"] == [] and {m["reason"] for m in off["missing"]} == {"not fetched (stored data only)"}
    assert {m["kind"] for m in off["missing"]} == {"not_fetched"}


def test_every_row_says_the_unit_of_its_surprise_and_every_missing_row_its_kind():
    """A difference of percentages is percentage points; any other unit is the surprise's own (the planner,
    2026-12-03). Each of the four reasons has its kind, so the page never matches on a reason's words."""
    units = {u for rels in sp.RELEASES.values() for _s, _n, u, _t in rels}
    assert units == {"%", "thousands", "claims", "thousands, annual rate"}
    assert {u: sp.surprise_units(u) for u in units} == {"%": "% points", "thousands": "thousands",
                                                         "claims": "claims", "thousands, annual rate": "thousands, annual rate"}
    assert {r: sp.missing_kind(r) for r in (sp.NOT_FETCHED, sp.FETCH_FAILED, sp.NO_VINTAGE, sp.NO_PROXY)} == {
        sp.NOT_FETCHED: "not_fetched", sp.FETCH_FAILED: "fetch_failed",
        sp.NO_VINTAGE: "no_release_vintage", sp.NO_PROXY: "no_proxy"}
    # A reason's kind comes from the table, never from its words (the planner, 2026-12-05): the old
    # "fetch failed: <ExceptionType>" form is no longer written, and is not in it.
    assert sp.FETCH_FAILED.startswith("fetch failed") and sp.missing_kind("fetch failed: TimeoutError") == "other"
    levels = [100.0 + 2 * k for k in range(30)]
    late = sp.build(DAY + pd.Timedelta(days=1), [{"event_key": "HOUSING_STARTS"}], lambda sid, day: _monthly(levels))
    short = sp.build(DAY, [{"event_key": "CPI"}], lambda sid, day: _monthly(levels[-3:]))
    assert [(m["reason"], m["kind"], m["surprise_units"]) for m in late["missing"]] == [
        (sp.NO_VINTAGE, "no_release_vintage", "thousands, annual rate")]
    assert {(m["reason"], m["kind"], m["surprise_units"]) for m in short["missing"]} == {
        (sp.NO_PROXY, "no_proxy", "% points")}
    item = sp.build(DAY, [{"event_key": "JOBS"}], lambda sid, day: _monthly(levels))["items"]
    assert {i["series"]: i["surprise_units"] for i in item} == {"PAYEMS": "thousands", "UNRATE": "% points"}


def test_every_item_says_why_it_has_no_size():
    """size_reason on every item: null when sized, else the reader's words (the planner, 2026-12-03): too few earlier
    surprises, or a typical surprise of 0. So the page never prints "too few" for a release with plenty."""
    def item(levels):
        (it,) = sp.build(DAY, [{"event_key": "HOUSING_STARTS"}], lambda sid, day: _monthly(levels))["items"]
        return it

    sized = item(_noisy(40))
    assert sized["size"] is not None and sized["size_reason"] is None
    flat = item([4.0] * 39 + [4.1])            # every earlier release came in at its proxy
    assert flat["size"] is None and flat["n_history"] >= sp.MIN_HISTORY and flat["typical"] == 0
    assert flat["size_reason"] == sp.TYPICAL_ZERO
    short = item(_noisy(8))
    assert short["size"] is None and short["n_history"] < sp.MIN_HISTORY
    assert short["size_reason"] == f"{short['n_history']} earlier releases, {sp.MIN_HISTORY} needed"


def test_the_release_revises_last_periods_print_and_the_table_says_by_how_much():
    levels = [100.0 + 2 * k for k in range(30)]
    rows = _monthly(levels, revise_by=1.0)
    out = sp.build(DAY, [{"event_key": "HOUSING_STARTS"}], lambda sid, day: rows)
    (item,) = out["items"]
    # A level: last month was first printed at levels[-2] and is revised up by 1 in today's release.
    assert item["previous"] == levels[-2] and item["previous_now"] == levels[-2] + 1 and item["revision"] == 1.0
    ch = sp.build(DAY, [{"event_key": "JOBS"}], lambda sid, day: rows)["items"]
    payems = next(i for i in ch if i["series"] == "PAYEMS")
    # A change: last month's first-printed change was +1 (against a revised prior); as published today it is
    # levels[-2] + 1 - (levels[-3] + 1) = +2.
    assert payems["previous"] == 1.0 and payems["previous_now"] == 2.0 and payems["revision"] == 1.0


def _noisy(n=60, seed=4):
    rng = np.random.default_rng(seed)
    return list(4.0 + 0.1 * np.cumsum(rng.normal(0, 1, n)))


SINCE = pd.Timestamp("2000-01-01")


@pytest.mark.parametrize("stat", ["level", "change", "mom"])
def test_the_history_sizes_each_release_as_sizes_and_score_do(stat):
    levels = _noisy()
    rows = _monthly(levels)
    fp = sp.first_prints(rows, stat, SINCE)
    out = sp.history(rows, stat, DAY, SINCE)
    assert len(out) == sp.HISTORY_N and out[-1]["released"] == str(DAY.date())
    want = sp.sizes(fp, stat)
    for r in out:
        w = want.get(pd.Timestamp(r["released"]))
        assert (r["size"] is None) == (w is None or not np.isfinite(w))
        if r["size"] is not None:
            assert r["size"] == w
    today = sp.score(fp, DAY, stat)
    assert out[-1]["size"] == today["size"] and out[-1]["surprise"] == today["surprise"]
    assert out[-1]["proxy"] == today["proxy"] and out[-1]["first_print"] == today["first_print"]
    assert out[-1]["n_earlier"] == today["n_history"]


def test_the_history_has_no_size_under_12_earlier_and_says_how_many():
    rows = _monthly(_noisy(20))
    out = sp.history(rows, "level", DAY, SINCE)
    assert len(out) == 20 and out[0]["proxy"] is None and out[0]["surprise"] is None
    assert [r["n_earlier"] for r in out] == [0, 0] + list(range(1, 19))
    assert all(r["size"] is None and r["typical"] is None for r in out if r["n_earlier"] < sp.MIN_HISTORY)
    assert all(r["size"] is not None for r in out if r["n_earlier"] >= sp.MIN_HISTORY)
    assert sp.history([], "level", DAY, SINCE) == []


def _model_monthly(n: int, kind: str, seed: int) -> list[tuple]:
    """A monthly series' vintages, oldest first: (vintage day, {month: value as published then}). Month k is first
    published on the 6th of the next month (the last on DAY) and its prior month revised then; each July 20 a
    revision-only vintage revises the last 12 months (adds no month), as an annual benchmark does."""
    rng = np.random.default_rng(seed)
    months = pd.date_range(end=DAY - pd.DateOffset(months=1), periods=n, freq="MS")
    level, snap, out = 100.0, {}, []
    for k, m in enumerate(months):
        rel = DAY if k == n - 1 else (m + pd.DateOffset(months=1)).replace(day=6)
        bench = pd.Timestamp(year=rel.year, month=7, day=20)
        if out and out[-1][0] < bench < rel:
            snap = dict(snap)
            for o in sorted(snap)[-12:]:
                snap[o] = round(snap[o] * (1 + rng.normal(0, 0.002)), 3)
            out.append((bench, snap))
        level = level * (1 + rng.normal(0.002, 0.003)) if kind == "index" else level + rng.normal(0, 0.15)
        snap = dict(snap)
        if snap:
            prev = max(snap)
            snap[prev] = round(snap[prev] + rng.normal(0, 0.05), 3)
        snap[m] = round(level, 3)
        out.append((rel, snap))
    return out


def _model_quarterly(n: int, seed: int) -> tuple[list[tuple], pd.Timestamp]:
    """A quarterly rate's vintages: each quarter's advance estimate 4 weeks after it ends (a new quarter), then a
    second and third estimate a month apart that only revise it (revision-only vintages, as GDP's are)."""
    rng = np.random.default_rng(seed)
    quarters = pd.date_range("2008-01-01", periods=n, freq="QS")
    snap, out = {}, []
    for q in quarters:
        adv = q + pd.DateOffset(months=3) + pd.Timedelta(days=27)
        snap = dict(snap)
        snap[q] = round(2.0 + rng.normal(0, 1.5), 3)
        out.append((adv, snap))
        for later in (adv + pd.DateOffset(months=1), adv + pd.DateOffset(months=2)):
            snap = dict(snap)
            snap[q] = round(snap[q] + rng.normal(0, 0.3), 3)
            out.append((later, snap))
    day = out[-3][0]                                     # the last advance estimate
    return out[:-2], day


def _read(model: list[tuple], start: pd.Timestamp, end: pd.Timestamp, obs: pd.Timestamp | None = None) -> list[dict]:
    """What ALFRED returns for a read from `start` to `end`, built from the vintages themselves: the vintage live at
    `start` begins there, later ones up to `end` follow, observations before `obs` (by default the read alfred_fetch
    makes: surprises.observation_start(start)) are left out, and each value is one row over the days it was
    current."""
    obs = sp.observation_start(start) if obs is None else obs
    vs = [(v, snap) for v, snap in model if v <= end]
    live = [i for i, (v, _) in enumerate(vs) if v <= start]
    if live:
        vs = [(start, vs[live[-1]][1])] + vs[live[-1] + 1:]
    rows = []
    for o in sorted({o for _, snap in vs for o in snap if o >= obs}):
        periods = []
        for v, snap in vs:
            if o in snap and (not periods or periods[-1][1] != snap[o]):
                periods.append((v, snap[o]))
        for k, (rs, val) in enumerate(periods):
            re = "9999-12-31" if k == len(periods) - 1 else str((periods[k + 1][0] - pd.Timedelta(days=1)).date())
            rows.append({"date": str(o.date()), "realtime_start": str(rs.date()), "realtime_end": re,
                         "value": str(val)})
    return rows


def _years(day, n):
    return pd.Timestamp((pd.Timestamp(day) - pd.DateOffset(years=n)).date())


def _as_scored_on_its_day(model, stat, d) -> dict:
    """The table's score for the release on `d`, from the read the daily run made that day (YEARS back)."""
    start = _years(d, sp.YEARS)
    return sp.score(sp.first_prints(_read(model, start, d), stat, start), d, stat)


def _model(kind):
    if kind == "quarterly":
        return _model_quarterly(72, 3)
    return _model_monthly(40 if kind == "short" else 160, "rate" if kind == "short" else kind, 5), DAY


@pytest.mark.parametrize(("kind", "stat"), [("index", "mom"), ("index", "change"), ("rate", "level"),
                                            ("quarterly", "level"), ("short", "level")])
def test_each_history_row_is_the_tables_score_on_its_own_release_day(kind, stat):
    """Every one of the 24 rows equals score() as the daily run would have read it on that row's own day, with the
    full 8 years behind each row (not 8 years behind today, which would cut the older rows' windows). A series that
    does not go back that far ("short") is sized on what exists, and n_earlier says how much."""
    model, day = _model(kind)
    since = _years(day, sp.FETCH_YEARS)
    out = sp.history(_read(model, since, day), stat, day, since)
    assert len(out) == sp.HISTORY_N and out[-1]["released"] == str(day.date())
    for r in out:
        want = _as_scored_on_its_day(model, stat, pd.Timestamp(r["released"]))
        if "missing" in want:                                        # the first releases have no proxy
            assert kind == "short" and r["proxy"] is None and r["n_earlier"] == 0
            continue
        assert {k: want[k] for k in ("released", "observed", "first_print", "proxy", "surprise", "typical",
                                     "size")} | {"n_earlier": want["n_history"]} == r
    if kind == "short":
        assert [r["n_earlier"] for r in out] == sorted(r["n_earlier"] for r in out) and out[0]["n_earlier"] < 24
        return
    assert all(r["size"] is not None for r in out)
    per_year = 4 if kind == "quarterly" else 12
    # Each row has its whole 8 years, the oldest too: about YEARS * per_year earlier surprises, less the proxy's
    # first prints and the window's edge (an 8-year read of today alone would give the oldest row ~23 fewer).
    assert min(r["n_earlier"] for r in out) >= sp.YEARS * per_year - 8


@pytest.mark.parametrize(("kind", "events"), [("index", ["CPI", "JOBS"]), ("quarterly", ["GDP"])])
def test_the_history_has_its_own_read_and_the_section_is_unchanged(kind, events):
    """The history comes from a second, longer read; the table's own read and section are as without it."""
    model, day = _model(kind)
    ev = [{"event_key": e} for e in events]
    reads = []

    def table(sid, d):
        reads.append(("table", sid))
        return _read(model, _years(d, sp.YEARS), d)

    def longer(sid, d):
        reads.append(("history", sid))
        return _read(model, _years(d, sp.FETCH_YEARS), d)

    hist: dict = {}
    with_h = sp.build(day, ev, table, histories=hist, history_fetch=longer)
    assert json.dumps(with_h, sort_keys=True) == json.dumps(sp.build(day, ev, table), sort_keys=True)
    assert with_h["items"] and not with_h["missing"]
    sids = [i["series"] for i in with_h["items"]]
    assert sorted(hist) == sorted(sids) and sorted(r for r in reads if r[0] == "history") == sorted(
        ("history", sid) for sid in sids)
    for sid, h in hist.items():
        item = next(i for i in with_h["items"] if i["series"] == sid)
        assert h["releases"][-1]["size"] == item["size"] and h["releases"][-1]["n_earlier"] == item["n_history"]


@pytest.mark.parametrize(("kind", "events"), [("index", ["CPI", "JOBS"]), ("quarterly", ["GDP"])])
def test_todays_history_row_is_the_item_on_every_field(kind, events):
    """The page draws today's dot from `items` and earlier ones from the history: on a day both exist, the history's
    last row equals the item on every field the two share (the planner, 2026-12-03), for an m/m series (CPI), a
    change (payrolls) and a level (the unemployment rate, GDP)."""
    model, day = _model(kind)
    hist: dict = {}
    out = sp.build(day, [{"event_key": e} for e in events], lambda sid, d: _read(model, _years(d, sp.YEARS), d),
                   histories=hist, history_fetch=lambda sid, d: _read(model, _years(d, sp.FETCH_YEARS), d))
    stats = {i["stat"] for i in out["items"]}
    assert stats == ({"mom", "change", "level"} if kind == "index" else {"level"}) and sorted(hist) == sorted(
        i["series"] for i in out["items"])
    for item in out["items"]:
        last = hist[item["series"]]["releases"][-1]
        assert last == {k: item[k] for k in ("released", "observed", "first_print", "proxy", "surprise", "typical",
                                             "size")} | {"n_earlier": item["n_history"]}


@pytest.mark.parametrize("where", ["history", "history_fetch"])
def test_a_failing_history_leaves_the_section_as_it_is(monkeypatch, where):
    rows = _monthly(_noisy(40))
    ev = [{"event_key": "JOBS"}]
    before = sp.build(DAY, ev, lambda sid, day: rows)

    def broken(*a, **k):
        raise TimeoutError("history broke")

    if where == "history":
        monkeypatch.setattr(sp, "history", broken)
    hist, logged = {}, []
    after = sp.build(DAY, ev, lambda sid, day: rows, histories=hist, log_fn=logged.append,
                     history_fetch=broken if where == "history_fetch" else None)
    assert json.dumps(after, sort_keys=True) == json.dumps(before, sort_keys=True)
    assert hist == {}
    assert len(logged) == 2 and all("no history for" in m and "TimeoutError: history broke" in m for m in logged)


def test_histories_leave_the_section_unchanged():
    levels = [150000.0 + 150 * k + (k % 5) * 40 for k in range(40)]
    ev = [{"event_key": "JOBS"}]
    hist: dict = {}
    with_h = sp.build(DAY, ev, lambda sid, day: _monthly(levels), histories=hist)
    assert with_h == sp.build(DAY, ev, lambda sid, day: _monthly(levels))
    assert set(hist) == {"PAYEMS", "UNRATE"} and hist["PAYEMS"]["event_key"] == "JOBS"
    assert len(hist["PAYEMS"]["releases"]) == sp.HISTORY_N and hist["UNRATE"]["stat"] == "level"
    (item,) = [i for i in with_h["items"] if i["series"] == "PAYEMS"]
    assert hist["PAYEMS"]["releases"][-1]["size"] == item["size"]


def test_a_missing_reason_not_listed_is_other_and_every_reason_written_is_listed():
    """The reviewer (2026-12-03): a reason missing_kind does not know is a gap in the table ("other"), never a failed
    section; and every reason surprises.py writes into a missing row has its own kind, so "other" stays unused."""
    import ast
    import inspect

    assert sp.missing_kind("a reason added later") == "other"
    tree = ast.parse(inspect.getsource(sp))
    written = [v for n in ast.walk(tree) if isinstance(n, ast.Dict)
               for k, v in zip(n.keys, n.values) if isinstance(k, ast.Constant) and k.value == "missing"]
    names = {v.id for v in written if isinstance(v, ast.Name)} - {"missing"}     # the section's own list of rows
    strings = [v for v in written if not isinstance(v, ast.Name)]
    assert names == {"NO_VINTAGE", "NO_PROXY", "FETCH_FAILED"} and all(getattr(sp, n) in sp.KINDS for n in names)
    # every reason written is a listed constant: the fetch failure's exception goes to the run log (2026-12-05)
    assert strings == []
    assert sp.NOT_FETCHED in sp.KINDS


def _stored_as_backfilled(model: list[tuple], stat: str, day: pd.Timestamp) -> pd.DataFrame:
    """The stored first prints as boards.backfill_first_prints writes them: one read per year (observations from 3
    years before it, vintages from January 1 to the year's end or `day`), each period kept at its earliest release,
    then read back as store.stored_first_prints does."""
    from mca.boards import first_release_per_period
    from mca.store import _first_print_frames

    rows = []
    for y in range(model[0][0].year, day.year + 1):
        start = pd.Timestamp(f"{y}-01-01")
        fp = sp.first_prints(_read(model, start, min(pd.Timestamp(f"{y}-12-31"), day), pd.Timestamp(f"{y - 3}-01-01")),
                             stat, start)
        rows += [{"series": "X", "release_date": str(r["released"].date()), "period": str(r["observed"].date()),
                  "value": r["value"], "vintage_date": str(r["released"].date())} for r in fp.to_dict("records")]
    return _first_print_frames(first_release_per_period(rows)[0])["X"]


@pytest.mark.parametrize(("kind", "stat"), [("index", "mom"), ("index", "change"), ("rate", "level"),
                                            ("quarterly", "level")])
def test_the_tables_size_is_the_stored_first_prints_size_on_every_release_day(kind, stat):
    """The pack's size for a release (its own 8-year read on the day) equals surprises.sizes over the stored first
    prints, on each of the last 60 release days of a series longer than 8 years, revision-only vintages included
    (the planner, 2026-12-03): today's reading is measured as the history it is judged against."""
    model, day = _model(kind)
    stored = _stored_as_backfilled(model, stat, day)
    want = sp.sizes(stored, stat)
    days = [pd.Timestamp(d) for d in stored["released"]][-60:]
    # On most of the days the series reaches back past the 8 years and the year before them: the window's start
    # falls inside the series, where the edge was.
    assert len(days) == 60 and days[-1] == day
    assert sum(stored["released"].iloc[0] < _years(d, sp.YEARS + sp.OBS_BACK) for d in days) >= 30
    sized = 0
    for d in days:
        got = _as_scored_on_its_day(model, stat, d)
        w = want.get(d)
        assert got.get("size") == (None if w is None or not np.isfinite(w) else float(w)), d
        sized += got.get("size") is not None
    assert sized >= 55                                   # the agreement is on sizes, not on "no size" both sides


def test_a_read_without_the_years_before_its_start_would_size_differently():
    """Why the read reaches OBS_BACK years before its start: read from the start alone, a release inside the window
    whose period began before it is missing, and the sizes no longer match the stored first prints'."""
    model, day = _model("index")
    want = sp.sizes(_stored_as_backfilled(model, "mom", day), "mom")
    start = _years(day, sp.YEARS)
    cut = sp.score(sp.first_prints(_read(model, start, day, obs=start), "mom", start), day, "mom")
    whole = _as_scored_on_its_day(model, "mom", day)
    assert whole["size"] == want[day] and cut["n_history"] < whole["n_history"]


@pytest.mark.parametrize(("kind", "events"), [("index", ["CPI", "JOBS"]), ("quarterly", ["GDP"])])
def test_the_year_before_the_window_moves_only_the_typical_surprise_and_what_follows_from_it(kind, events):
    """On a release day the section and the page's history differ from a read cut at the window's start only in the
    typical surprise, the size, the count of earlier surprises and the reason for no size: the first print, the
    stand-in, the surprise and its side are the release's own (the planner, 2026-12-03). With no tracked release
    the section is the same."""
    model, day = _model(kind)
    ev = [{"event_key": e} for e in events]

    def build(cut):
        hist: dict = {}
        out = sp.build(day, ev, lambda sid, d: _read(model, _years(d, sp.YEARS), d,
                                                     _years(d, sp.YEARS) if cut else None),
                       histories=hist,
                       history_fetch=lambda sid, d: _read(model, _years(d, sp.FETCH_YEARS), d,
                                                          _years(d, sp.FETCH_YEARS) if cut else None))
        return out, hist

    (new, new_h), (old, old_h) = build(False), build(True)
    moved = {"typical", "size", "n_history", "size_reason"}
    assert [i["series"] for i in new["items"]] == [i["series"] for i in old["items"]]
    assert new["missing"] == old["missing"]
    changed = set()
    for a, b in zip(new["items"], old["items"]):
        assert {k: v for k, v in a.items() if k not in moved} == {k: v for k, v in b.items() if k not in moved}
        changed |= {k for k in moved if a.get(k) != b.get(k)}
    assert changed and changed <= moved
    assert {k: v for k, v in new.items() if k != "items"} == {k: v for k, v in old.items() if k != "items"}
    assert new_h.keys() == old_h.keys()
    for sid in new_h:
        for a, b in zip(new_h[sid]["releases"], old_h[sid]["releases"], strict=True):
            keep = {"typical", "size", "n_earlier"}
            assert {k: v for k, v in a.items() if k not in keep} == {k: v for k, v in b.items() if k not in keep}
    quiet = [{"event_key": "FOMC"}]
    assert sp.build(day, quiet, lambda sid, d: _read(model, _years(d, sp.YEARS), d)) == sp.build(
        day, quiet, lambda sid, d: _read(model, _years(d, sp.YEARS), d, _years(d, sp.YEARS)))


# ---------------------------------------------------------------- sized: the one place a surprise is sized (P2b')


def test_sized_without_rounding_is_the_size_as_before():
    past = [0.1, -0.2, 0.3] * 4
    assert sp.sized(0.25, past, round_surprise=False) == (0.25, 0.2, 1.25)
    assert sp.sized(0.25, past[:-1], round_surprise=False) == (0.25, None, None)       # below MIN_HISTORY
    assert sp.sized(1e-16, [1e-16] * 12, round_surprise=False) == (1e-16, 1e-16, 1.0)  # residue sized: the defect


def test_sized_with_rounding_a_repeat_is_at_the_stand_in_and_a_zero_typical_gives_no_size():
    s, typical, size = sp.sized(-1.4e-17, [0.1, -0.2, 0.3] * 4, round_surprise=True)
    assert (s, typical, size) == (0.0, 0.2, 0.0) and str(s) == "0.0" and str(size) == "0.0"    # never -0.0
    assert sp.sized(1e-16, [1e-16] * 12, round_surprise=True) == (0.0, 0.0, 0.0)          # whatever the typical
    assert sp.sized(0.2, [1e-16] * 12, round_surprise=True) == (0.2, 0.0, None)           # no size on a 0 typical
    assert sp.sized(0.123456, [0.11114] * 12, round_surprise=True) == (0.1235, 0.1111, round(0.1235 / 0.1111, 2))
    # typical is the median of the rounded surprises, never rounded again: an even count's median of 0.00005 stays,
    # so it is no new edge to a zero typical (the reviewer, 2026-12-05).
    assert sp.sized(0.0002, [0.0001, 0.0] * 6, round_surprise=True) == (0.0002, 0.00005, 4.0)


@pytest.mark.parametrize("on", [False, True])
@pytest.mark.parametrize("last", [0.7, 0.9])
def test_score_and_sizes_size_through_sized_alike(monkeypatch, on, last):
    """Repeated prints of 0.7 (residue surprises) with a last one repeated or real: the pack's score and the library's
    sizes give the same size, with or without P2b'."""
    monkeypatch.setattr(sp, "ROUND_SURPRISE", on)
    days = pd.date_range("2010-01-15", periods=30, freq="MS") + pd.Timedelta(days=14)
    fp = pd.DataFrame({"observed": days - pd.DateOffset(months=1), "released": days, "value": [0.7] * 29 + [last]})
    sc = sp.score(fp, days[-1], "change")
    got = sp.size_table(fp, "change", years=100).loc[days[-1]]
    assert (sc["size"] is None) == pd.isna(got["size"])
    assert sc["size"] is None or sc["size"] == got["size"]
    if on:
        assert (sc["surprise"], sc["size"], sc["direction"]) == ((0.0, 0.0, "at the stand-in") if last == 0.7
                                                                 else (0.2, None, "above the stand-in"))
