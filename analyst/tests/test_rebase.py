"""mca rebase: the one-time repair of a name left on the old basis (rebase.py; the planner and the reviewer,
2026-12-16)."""

from datetime import date, timedelta
from types import SimpleNamespace

import pandas as pd
import pytest

from mca import basis, cli, rebase
from mca.data import eodhd
from mca.data.http import SourceError
from mca.store import PRICE_COLS, CacheStore

DAYS = [date(2026, 12, d) for d in (1, 2, 3, 4, 7, 8)]
R, EX = date(2026, 12, 4), date(2026, 12, 7)
CLOSES = [100.10, 101.20, 99.80, 100.40, 98.90, 99.50]
F = 1 - 0.5 / 100.40          # a 0.50 dividend ex 12-07 over the close before it: earlier adjusted closes times F


def _adj(on_new_basis_until):
    """Adjusted closes: before EX times F on dates up to `on_new_basis_until` (the rest raw), from EX on raw."""
    return [round(c * F, 4) if d < EX and d <= on_new_basis_until else c for d, c in zip(DAYS, CLOSES, strict=True)]


NEW = _adj(R)                        # the provider's present basis
STORED = {
    "TAIL": _adj(date(2026, 12, 3)),   # JNJ's case: on the new basis except the last row before EX
    "ALL": list(CLOSES),               # ADI's case: every row before EX still raw
    "LAG": list(CLOSES),               # as ALL, but the provider's history has not caught up
    "RAW": list(CLOSES),               # as ALL, but one raw close differs at the provider
    "SAME": list(NEW),                 # already on the present basis
    "PTAIL": list(CLOSES),             # as ALL, but the provider's own history has JNJ's stale row at 12-04
}
LISTED = {"OTHER": []}                 # ex-dates in each name's dividend list; every other name: EX


def _fresh(t):
    adj = list(CLOSES) if t == "LAG" else list(NEW)
    if t == "PTAIL":
        adj[3] = CLOSES[3]
    close = list(CLOSES)
    if t == "RAW":
        close[1] = 101.25
    return pd.DataFrame({"open": close, "high": close, "low": close, "close": close, "adj_close": adj,
                         "volume": [1000] * len(DAYS)}, index=pd.to_datetime(DAYS))


class ReadOnly:
    allowed = frozenset({"instruments", "price_rows", "saved_days"})

    def __init__(self, inner):
        self._inner = inner

    def __getattr__(self, name):
        if name not in self.allowed:
            raise AssertionError(f"a dry run touched store.{name}")
        return getattr(self._inner, name)


@pytest.fixture
def world(tmp_path, monkeypatch):
    store = CacheStore(tmp_path)
    names = [*STORED, "OTHER"]
    meta = pd.DataFrame({"name": names, "asset_class": "stock", "in_universe": True}, index=names)
    meta.loc["EURUSD"] = ["Euro", "fx", False]
    store.upsert_instruments(meta)
    rows = [{"ticker": t, "date": pd.Timestamp(d), "open": c, "high": c, "low": c, "close": c, "adj_close": a,
             "volume": 900, "source": "eodhd"}
            for t, adj in {**STORED, "OTHER": list(CLOSES)}.items()
            for d, c, a in zip(DAYS, CLOSES, adj, strict=True)]
    store.upsert_prices(pd.DataFrame(rows))
    calls = []

    def bulk_last_day(key, day):
        calls.append(("bulk", day))
        names = [*STORED, "OTHER"]
        i = DAYS.index(day)
        return pd.DataFrame({"date": pd.Timestamp(day), "close": CLOSES[i], "adj_close": NEW[i]}, index=names)

    def history(symbol, key, start=None, end=None):
        t = symbol.split(".")[0]
        calls.append(("history", t, start))
        if t == "DOWN":
            raise SourceError("provider down")
        return _fresh(t)

    def dividends(symbol, key, start=None):
        t = symbol.split(".")[0]
        calls.append(("div", t, start))
        ex = [e for e in LISTED.get(t, [EX, date(2099, 1, 2)]) if start is None or e >= start]
        return pd.DataFrame({"value": [0.5] * len(ex)}, index=[e.isoformat() for e in ex])

    def splits(symbol, key, start=None):
        calls.append(("splits", symbol.split(".")[0], start))
        return pd.DataFrame(columns=["split"])

    monkeypatch.setattr(eodhd, "bulk_last_day", bulk_last_day)
    monkeypatch.setattr(eodhd, "history", history)
    monkeypatch.setattr(eodhd, "dividends", dividends)
    monkeypatch.setattr(eodhd, "splits", splits)
    files = lambda: {p.relative_to(tmp_path): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    return store, calls, files


S = SimpleNamespace(eodhd_key="k")


def _adj_of(store, t):
    got = store.price_rows([t], "2026-01-01", "2026-12-31").sort_values("date")
    return [float(x) for x in got["adj_close"]]


def test_a_dry_run_shows_each_names_change_and_refusal_and_writes_nothing(world):
    store, calls, files = world
    before = files()
    lines: list[str] = []
    names = ["TAIL", "ALL", "LAG", "RAW", "SAME"]
    assert rebase.run(S, ReadOnly(store), names, R, out=lines.append) == 1     # LAG and RAW refused
    assert files() == before
    lists = [(k, t, R + timedelta(days=1)) for t in names for k in ("div", "splits")]
    assert calls[:10] == lists and calls[10] == ("bulk", R)        # EX's session before is R: no further read
    assert [c[:2] for c in calls[11:]] == [("history", t) for t in names]
    assert {c[2] for c in calls[11:]} == {date(rebase.jobs.today_et().year - 30, 1, 1)}   # the nightly depth
    assert lines[0] == ("planned EODHD calls: 16 (1 bulk-file read for R 2026-12-04; 5 per-symbol histories; 10 "
                        "per-symbol dividend and split lists after R), and 1 bulk-file read per further session "
                        "before a listed ex-date; --max-calls 20")
    by = {x.split(":")[0]: x for x in lines[1:] if not x.startswith("  ")}
    assert by["TAIL"].startswith(f"TAIL: 1 row change, {R} to {R}; largest |stored / provider - 1| "
                                 f"{abs(CLOSES[3] / NEW[3] - 1):.2e} at {R}; at R {R} the provider history "
                                 f"{NEW[3]:.10g} and the bulk file {NEW[3]:.10g} (|ratio - 1| 0.0e+00, tolerance 1.0e-04)")
    assert "; listed ex-dates after R: 2026-12-07; raw closes agree on 6 shared dates;" in by["TAIL"]   # not 2099
    assert by["ALL"].startswith(f"ALL: 4 rows change, 2026-12-01 to {R};")
    assert by["LAG"] == (f"LAG: refused: the provider history is not on the bulk file's basis at R {R} ({CLOSES[3]:.10g} "
                         f"against {NEW[3]:.10g}, |ratio - 1| {abs(CLOSES[3] / NEW[3] - 1):.1e} above 1.0e-04): a "
                         "re-fetch now would store the old basis again")
    assert by["RAW"] == ("RAW: refused: 1 raw close differ from the provider's beyond rounding (2026-12-02 stored 101.2, "
                         "provider 101.25): a data question, not a basis change")
    assert by["SAME"].startswith("SAME: 0 rows change; at R")
    # JNJ's case: the return into the stale row and the ex-date's return both change; ADI's: the ex-date's only.
    i = lines.index(by["TAIL"])
    assert lines[i + 1].startswith("  one-day returns that change by more than 0.0001: 2026-12-04 ")
    assert "; 2026-12-07 " in lines[i + 1]
    j = lines.index(by["ALL"])
    assert lines[j + 1].startswith("  one-day returns that change by more than 0.0001: 2026-12-07 ")
    assert ";" not in lines[j + 1]
    assert lines[-2] == ("saved pack days whose one-day return from the stored adjusted closes would change by more "
                         "than 0.0001: none; no pack is rewritten")
    assert lines[-1] == "dry run: nothing was written; --write would change 5 adjusted closes of 2 names (TAIL, ALL)"


def test_write_changes_only_the_adjusted_closes_of_the_names_not_refused(world):
    store, _, _ = world
    keep = {t: store.price_rows([t], "2026-01-01", "2026-12-31").sort_values("date").reset_index(drop=True)
            for t in [*STORED, "OTHER"]}
    lines: list[str] = []
    assert rebase.run(S, store, ["TAIL", "ALL", "LAG"], R, write=True, out=lines.append) == 1
    assert "written: 5 adjusted closes of 2 names in prices_daily; nothing else" in lines
    assert f"  TAIL at R {R}: stored {NEW[3]:.10g}, bulk file {NEW[3]:.10g}" in lines
    for t in ("TAIL", "ALL"):
        assert _adj_of(store, t) == pytest.approx(NEW, abs=1e-9)
        now = store.price_rows([t], "2026-01-01", "2026-12-31").sort_values("date").reset_index(drop=True)
        other = [c for c in PRICE_COLS if c != "adj_close"]
        pd.testing.assert_frame_equal(now[other], keep[t][other], check_dtype=False)
    for t in ("LAG", "RAW", "SAME", "OTHER"):                 # refused, not named, or not asked
        pd.testing.assert_frame_equal(store.price_rows([t], "2026-01-01", "2026-12-31").sort_values("date")
                                      .reset_index(drop=True), keep[t], check_dtype=False)
    again: list[str] = []
    assert rebase.run(S, store, ["TAIL", "ALL"], R, write=True, out=again.append) == 0
    assert again[1].startswith("TAIL: 0 rows change;") and again[2].startswith("ALL: 0 rows change;")
    assert "written: 0 adjusted closes of 0 names in prices_daily; nothing else" in again


def test_it_refuses_before_asking_anything(world, capsys):
    store, calls, files = world
    before = files()
    lines: list[str] = []
    assert rebase.run(S, store, ["TAIL", "EURUSD", "NOPE"], R, write=True, out=lines.append) == 1
    assert lines[-1] == "::error::rebase refused: not a stored US instrument: EURUSD, NOPE; nothing was asked"
    assert rebase.run(S, store, ["TAIL", "ALL"], R, write=True, max_calls=2, out=lines.append) == 1
    assert lines[-1] == "::error::rebase refused: 7 calls planned, more than --max-calls 2; nothing was asked"
    assert calls == [] and files() == before


def test_the_cli_is_a_dry_run_unless_write(world, monkeypatch, capsys):
    store, _, files = world
    monkeypatch.setattr(cli, "_store", lambda s: store)
    before = files()
    assert cli.main(["rebase", "TAIL,ALL", "--ref", "2026-12-04"]) == 0
    assert files() == before
    assert capsys.readouterr().out.splitlines()[-1].startswith("dry run: nothing was written;")
    assert cli.main(["rebase", "TAIL", "--ref", "2026-12-04", "--write"]) == 0
    assert _adj_of(store, "TAIL") == pytest.approx(NEW, abs=1e-9)


def test_plan_needs_a_row_at_r_on_both_sides():
    st = pd.DataFrame({"ticker": "A", "date": pd.to_datetime(DAYS), "open": CLOSES, "high": CLOSES, "low": CLOSES,
                       "close": CLOSES, "adj_close": CLOSES, "volume": 1, "source": "eodhd"})
    fresh = _fresh("ALL")
    assert rebase.plan(st, fresh, R, None)["refused"] == (f"no bulk-file row at R {R}: the basis cannot be checked")
    assert rebase.plan(st, fresh.drop(pd.Timestamp(R)), R, NEW[3])["refused"] == (
        f"no row in the provider history at R {R}: the basis cannot be checked")


def test_the_check_at_r_is_the_larger_of_rounding_and_the_step_floor():
    assert basis.step_tolerance(100.12, 100.12) == basis.STEP_FLOOR
    assert basis.step_tolerance(3.02, 3.017312) == pytest.approx(0.005 / 3.02 + 0.0000005 / 3.017312)


def test_a_stale_tail_in_the_provider_history_is_refused_at_the_session_before_the_listed_ex_date(world):
    # The reviewer's ruling (a): JNJ's one bad row was visible only on the session before its ex-date. With R two
    # sessions earlier, R agrees; the list names EX, and the history is checked again at 12-04, read once for both.
    store, calls, files = world
    before, r = files(), date(2026, 12, 2)
    lines: list[str] = []
    assert rebase.run(S, store, ["PTAIL", "TAIL"], r, write=True, out=lines.append) == 1
    assert [c for c in calls if c[0] == "bulk"] == [("bulk", r), ("bulk", date(2026, 12, 4))]
    by = {x.split(":")[0]: x for x in lines[1:] if not x.startswith("  ")}
    assert by["PTAIL"] == (f"PTAIL: refused: the provider history is not on the bulk file's basis at 2026-12-04, the "
                           f"session before ex-date 2026-12-07 ({CLOSES[3]:.10g} against {NEW[3]:.10g}, |ratio - 1| "
                           f"{abs(CLOSES[3] / NEW[3] - 1):.1e} above 1.0e-04): a stale tail; a re-fetch now would "
                           "store it again")
    assert "; at 2026-12-04, the session before ex-date 2026-12-07, |ratio - 1| 0.0e+00; listed ex-dates after R: " \
           "2026-12-07;" in by["TAIL"]
    assert "written: 1 adjusted closes of 1 name in prices_daily; nothing else" in lines
    assert _adj_of(store, "PTAIL") == list(CLOSES)                      # refused: nothing of it written
    assert files() != before and _adj_of(store, "TAIL") == pytest.approx(NEW, abs=1e-9)


def test_further_sessions_count_against_the_cap_and_lists_not_read_refuse_the_name(world, monkeypatch):
    store, calls, files = world
    before, r = files(), date(2026, 12, 1)
    lines: list[str] = []
    assert rebase.run(S, store, ["TAIL"], r, write=True, max_calls=4, out=lines.append) == 1
    assert lines[-1] == ("::error::rebase refused: the lists name 1 further session to check (2026-12-04), 5 calls "
                         "in all, more than --max-calls 4; nothing more was asked and nothing was written")
    assert [c[0] for c in calls] == ["div", "splits"] and files() == before
    calls.clear()
    lines.clear()
    listed = eodhd.dividends

    def dividends(symbol, key, start=None):
        if symbol.startswith("SAME."):
            raise SourceError("lists down")
        return listed(symbol, key, start)

    monkeypatch.setattr(eodhd, "dividends", dividends)
    assert rebase.run(S, store, ["SAME", "OTHER"], R, out=lines.append) == 1
    assert "SAME: refused: the provider's dividend and split lists were not read (lists down)" in lines
    assert ("history", "SAME") not in [c[:2] for c in calls]
    assert any(x.startswith("OTHER: 4 rows change,") and "listed ex-dates after R: none;" in x for x in lines)


def test_the_dry_run_names_each_saved_pack_day_whose_return_would_change(world):
    # The reviewer's ruling (c): packs are write-once and not rewritten; the planner decides whether they are noted.
    store, _, files = world
    for d in ("2026-12-04", "2026-12-07", "2026-12-08"):
        (store.root / "results").mkdir(exist_ok=True)
        (store.root / "results" / f"{d}.json").write_text("{}")
    before = files()
    lines: list[str] = []
    assert rebase.run(S, ReadOnly(store), ["TAIL", "ALL"], R, out=lines.append) == 0
    assert lines[-2] == ("saved pack days whose one-day return from the stored adjusted closes would change by more "
                         "than 0.0001: 2026-12-04 (TAIL); 2026-12-07 (TAIL, ALL); no pack is rewritten")
    assert files() == before


def test_plan_refuses_when_a_session_before_an_ex_date_cannot_be_checked():
    st = pd.DataFrame({"ticker": "A", "date": pd.to_datetime(DAYS), "open": CLOSES, "high": CLOSES, "low": CLOSES,
                       "close": CLOSES, "adj_close": CLOSES, "volume": 1, "source": "eodhd"})
    r = date(2026, 12, 2)
    assert rebase.plan(st, _fresh("ALL"), r, NEW[1], [(R, EX, None)])["refused"] == (
        f"no bulk-file row at {R}, the session before ex-date {EX}: the basis cannot be checked there")
    assert rebase.plan(st, _fresh("ALL").drop(pd.Timestamp(R)), r, NEW[1], [(R, EX, NEW[3])])["refused"] == (
        f"no row in the provider history at {R}, the session before ex-date {EX}: the basis cannot be checked there")


def test_the_splits_reader_refuses_a_reply_without_dates(monkeypatch):
    replies = iter([[{"date": "2020-08-31", "split": "4.000000/1.000000"}], [], [{"code": "X"}]])
    monkeypatch.setattr(eodhd, "_get", lambda path, key, **params: next(replies))
    assert list(eodhd.splits("AAPL.US", "k", date(2020, 1, 1)).index) == ["2020-08-31"]
    assert eodhd.splits("AAPL.US", "k").empty
    with pytest.raises(SourceError, match="a reply without dates"):
        eodhd.splits("AAPL.US", "k")


def test_a_stored_date_the_history_cannot_re_base_inside_the_change_refuses_the_name():
    """The reviewer, 2026-12-16: a stored date the provider history lacks, or gives no usable adjusted close for,
    would keep the old basis between re-based rows (false one-day returns into and out of it). On or before the last
    changed date it refuses the name, naming the dates; after it, it is harmless."""
    st = pd.DataFrame({"ticker": "A", "date": pd.to_datetime(DAYS), "open": CLOSES, "high": CLOSES, "low": CLOSES,
                       "close": CLOSES, "adj_close": CLOSES, "volume": 1, "source": "eodhd"})
    d3 = date(2026, 12, 3)
    p = rebase.plan(st, _fresh("ALL").drop(pd.Timestamp(d3)), R, NEW[3])
    assert p["refused"] == (f"1 stored date on or before the last changed date {R} has no usable adjusted close in "
                            f"the provider history ({d3}): it would keep the old basis between re-based rows")
    assert len(p["rows"]) == 0
    no_adj = _fresh("ALL")
    no_adj.loc[pd.Timestamp(date(2026, 12, 1)), "adj_close"] = float("nan")
    no_adj.loc[pd.Timestamp(date(2026, 12, 2)), "adj_close"] = 0.0
    assert rebase.plan(st, no_adj, R, NEW[3])["refused"] == (
        f"2 stored dates on or before the last changed date {R} have no usable adjusted close in the provider "
        "history (2026-12-01, 2026-12-02): they would keep the old basis between re-based rows")
    after = rebase.plan(st, _fresh("ALL").drop(pd.Timestamp(date(2026, 12, 8))), R, NEW[3])   # after the last change
    assert after["refused"] is None and len(after["rows"]) == 4 and after["unshared"] == 1


def test_write_refuses_a_name_with_such_a_gap_and_writes_nothing(world, monkeypatch):
    store, _, files = world
    before = files()
    full = eodhd.history
    monkeypatch.setattr(eodhd, "history", lambda symbol, key, start=None, end=None:
                        full(symbol, key, start, end).drop(pd.Timestamp(date(2026, 12, 3))))
    lines: list[str] = []
    assert rebase.run(S, store, ["ALL"], R, write=True, out=lines.append) == 1
    assert lines[1] == (f"ALL: refused: 1 stored date on or before the last changed date {R} has no usable adjusted "
                        "close in the provider history (2026-12-03): it would keep the old basis between re-based rows")
    assert "written: 0 adjusted closes of 0 names in prices_daily; nothing else" in lines
    assert files() == before and _adj_of(store, "ALL") == pytest.approx(CLOSES, abs=1e-9)
