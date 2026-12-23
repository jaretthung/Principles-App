"""mca dividend: one listed cash dividend applied by hand to one name's stored adjusted closes (dividend.py; unit
U-A, the planner and the reviewer, 2026-12-23). No provider call: the lists and the bulk file are stubbed."""

from datetime import date
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest

from mca import cli, dividend
from mca.data import eodhd
from mca.data.http import SourceError
from mca.store import CacheStore

S = SimpleNamespace(eodhd_key="k")
EX = date(2026, 12, 21)
DAYS = [d.date() for d in pd.bdate_range(end="2026-12-24", periods=320)]
I_EX = DAYS.index(EX)

# The five real names: the listed amount, the stored closes on the session before the ex-date and on it (from the
# provider's raw closes in the logged reads), the stored one-day scale (runs 51235830764, 51236442796 and the year
# read 51233082045), and for TIP and XLE the step the stored rows already carry (the provider's own factor).
REAL = {
    "UUP": {"amount": 0.71324, "before": 30.49, "on": 29.69, "scale": 3.38e-3},
    "DBA": {"amount": 0.81595, "before": 26.24, "on": 25.78, "scale": 5.77e-3},
    "RSP": {"amount": 0.807, "before": 215.00, "on": 214.75, "scale": 7.42e-3},
    "TIP": {"amount": 0.44465, "before": 104.55, "on": 104.60, "scale": 2.26e-3, "ex": date(2026, 12, 18),
            "stored_factor": 0.995782},
    "XLE": {"amount": 0.39805, "before": 60.05, "on": 60.95, "scale": 1.352e-2, "stored_factor": 0.993343},
}


def _closes(before: float, on: float, scale: float, ex: date, seed: int, after: float | None = None) -> list[float]:
    """A stored history ending on DAYS[-1]: ordinary returns at `scale` before the session before `ex`, then
    `before`, `on` at the ex-date, and small moves after it."""
    i = DAYS.index(ex)
    rng = np.random.default_rng(seed)
    out = [0.0] * len(DAYS)
    out[i - 1], out[i] = before, on
    for k in range(i - 2, -1, -1):
        out[k] = round(out[k + 1] / (1 + rng.normal(0, scale)), 2)
    for k in range(i + 1, len(DAYS)):
        out[k] = round((after if after and k == i + 1 else out[k - 1]) * (1 + rng.normal(0, scale / 4)), 2)
    return out


class World:
    def __init__(self, tmp_path, monkeypatch):
        self.store = CacheStore(tmp_path)
        self.root = tmp_path
        self.lists: dict[str, dict[date, list[float]]] = {}
        self.splits: dict[str, list[date]] = {}
        self.provider: dict[str, dict[date, float]] = {}   # ticker -> {date: the provider's factor at that date}
        self.calls: list[tuple] = []
        self.down = False
        self.bulk_decimals = 6                             # the bulk file's adjusted closes are rounded to this
        monkeypatch.setattr(eodhd, "dividends", self._dividends)
        monkeypatch.setattr(eodhd, "splits", self._splits)
        monkeypatch.setattr(eodhd, "bulk_last_day", self._bulk)

    def add(self, t: str, closes: list[float], adj: list[float] | None = None) -> None:
        meta = pd.DataFrame({"name": [t], "asset_class": "etf", "in_universe": True}, index=[t])
        self.store.upsert_instruments(meta)
        adj = adj if adj is not None else list(closes)
        self.store.upsert_prices(pd.DataFrame([
            {"ticker": t, "date": pd.Timestamp(d), "open": c, "high": c, "low": c, "close": c, "adj_close": a,
             "volume": 1000.0, "source": "eodhd"} for d, c, a in zip(DAYS, closes, adj, strict=True)]))
        self.closes = getattr(self, "closes", {})
        self.closes[t] = closes

    def _dividends(self, symbol, key, start=None):
        t = symbol.split(".")[0]
        self.calls.append(("div", t, start))
        if self.down:
            raise SourceError("provider down")
        rows = [(d, v) for d, vs in sorted(self.lists.get(t, {}).items()) for v in vs if start is None or d >= start]
        return pd.DataFrame({"value": [v for _, v in rows]}, index=[d.isoformat() for d, _ in rows])

    def _splits(self, symbol, key, start=None):
        t = symbol.split(".")[0]
        self.calls.append(("splits", t, start))
        got = [d for d in self.splits.get(t, []) if start is None or d >= start]
        return pd.DataFrame({"split": ["2.000000/1.000000"] * len(got)}, index=[d.isoformat() for d in got])

    def _bulk(self, key, day):
        self.calls.append(("bulk", day))
        names = sorted(self.closes)
        i = DAYS.index(day)
        return pd.DataFrame({"date": pd.Timestamp(day), "close": [self.closes[t][i] for t in names],
                             "adj_close": [round(self.closes[t][i] * self.provider.get(t, {}).get(day, 1.0),
                                                 self.bulk_decimals)
                                           for t in names]}, index=names)

    def adj(self, t: str) -> np.ndarray:
        got = self.store.price_rows([t], "1900-01-01", "2100-12-31").sort_values("date")
        return pd.to_numeric(got["adj_close"]).to_numpy(dtype=float)

    def files(self) -> dict:
        return {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}


class ReadOnly:
    allowed = frozenset({"instruments", "price_rows", "saved_days"})

    def __init__(self, inner):
        self._inner = inner

    def __getattr__(self, name):
        if name not in self.allowed:
            raise AssertionError(f"a dry run touched store.{name}")
        return getattr(self._inner, name)


def _factor(t: str) -> float:
    r = REAL[t]
    return 1 - r["amount"] / r["before"]


def _real(w: World, t: str, seed: int = 1, applied: bool = False, provider_before: str = "adjusted") -> None:
    """One real name: its listed payout; the stored closes with no step (or, `applied`, with the step the provider
    wrote); the provider's factor before the ex-date in the bulk file."""
    r = REAL[t]
    ex = r.get("ex", EX)
    closes = _closes(r["before"], r["on"], r["scale"], ex, seed)
    i = DAYS.index(ex)
    stored = r.get("stored_factor", _factor(t)) if applied else 1.0
    adj = [round(c * stored, 6) if k < i else c for k, c in enumerate(closes)]
    w.add(t, closes, adj)
    w.lists[t] = {ex: [r["amount"]]}
    f = r.get("stored_factor", _factor(t))
    w.provider[t] = {d: (f if provider_before == "adjusted" else 1.0) for d in DAYS[:i]}


@pytest.fixture
def w(tmp_path, monkeypatch):
    return World(tmp_path, monkeypatch)


def _run(w, t, ex=EX, store=None, **kw):
    lines: list[str] = []
    code = dividend.run(S, store or w.store, t, ex, out=lines.append, **kw)
    return code, lines


def _returns(x: np.ndarray) -> np.ndarray:
    return pd.Series(x).pct_change(fill_method=None).to_numpy()


# ---------------------------------------------------------------- the five real names


@pytest.mark.parametrize("t", ["UUP", "DBA", "RSP"])
def test_the_three_late_listings_are_written_from_their_listed_amounts(w, t):
    _real(w, t)
    old = w.adj(t)
    code, lines = _run(w, t, amount=REAL[t]["amount"], source="basischeck-51234854091", write=True)
    assert code == 0, lines
    new = w.adj(t)
    f = _factor(t)
    assert new[:I_EX] == pytest.approx(old[:I_EX] * f, rel=1e-12)       # every row before, the first one included
    assert new[I_EX:] == pytest.approx(old[I_EX:], rel=0)
    ro, rn = _returns(old), _returns(new)
    others = [k for k in range(1, len(DAYS)) if k != I_EX]
    assert np.allclose(rn[others], ro[others], rtol=0, atol=1e-12)
    want = REAL[t]["on"] / (REAL[t]["before"] - REAL[t]["amount"]) - 1
    assert rn[I_EX] == pytest.approx(want, abs=1e-12)
    assert any(x.startswith(f"written: {I_EX} adjusted closes of {t}") for x in lines)
    assert any("other one-day returns changed: none; rows before 2026-12-21 not scaled: 0" in x for x in lines)


def test_uup_comes_out_at_the_codes_own_return(w):
    _real(w, "UUP")
    code, lines = _run(w, "UUP")
    assert code == 0
    line = next(x for x in lines if x.startswith("  ex-date return:"))
    assert "stored -2.6238%" in line and "with the payout -0.2914%" in line   # pct_change, not (c + v) / c - 1


@pytest.mark.parametrize("t", ["TIP", "XLE"])
def test_a_payout_the_stored_rows_already_carry_is_already_applied_and_nothing_is_written(w, t):
    _real(w, t, applied=True)
    before = w.files()
    code, lines = _run(w, t, ex=REAL[t].get("ex", EX), store=ReadOnly(w.store), amount=REAL[t]["amount"])
    assert code == 0
    assert lines[-1].startswith(f"{t}: already applied:")
    assert w.files() == before
    assert not [c for c in w.calls if c[0] == "bulk"]


# ---------------------------------------------------------------- the dry run and the write


def test_a_dry_run_writes_nothing_and_prints_the_write_command(w):
    _real(w, "UUP")
    before = w.files()
    code, lines = _run(w, "UUP", store=ReadOnly(w.store), source="basischeck-51234854091")
    assert code == 0
    assert w.files() == before
    assert lines[-1] == ('dry run: nothing was written; the write would be: mca dividend UUP --ex 2026-12-21 '
                         '--amount 0.71324 --ref 2026-12-14 --source basischeck-51234854091 --write')
    assert [c[0] for c in w.calls] == ["div", "splits", "bulk"]


def test_a_second_run_after_the_write_reports_already_applied_and_writes_nothing(w):
    _real(w, "UUP")
    assert _run(w, "UUP", amount=0.71324, source="run-1", write=True)[0] == 0
    before = w.files()
    code, lines = _run(w, "UUP", amount=0.71324, source="run-1", write=True)
    assert code == 0
    assert lines[-1].startswith("UUP: already applied:")
    assert w.files() == before


def test_the_dry_run_names_the_saved_pack_days_and_rewrites_none(w):
    _real(w, "UUP")
    (w.root / "results").mkdir(exist_ok=True)
    for d in ("2026-12-18", "2026-12-21", "2026-12-22"):
        (w.root / "results" / f"{d}.json").write_text("{}")
    before = w.files()
    code, lines = _run(w, "UUP", store=ReadOnly(w.store))
    assert code == 0
    assert any(x.endswith("span the change: 2 (2026-12-21 to 2026-12-22); no pack is rewritten") for x in lines)
    assert w.files() == before


def test_a_row_before_the_ex_date_with_no_adjusted_close_is_left_and_counted(w):
    _real(w, "UUP")
    rows = w.store.price_rows(["UUP"], "1900-01-01", "2100-12-31")
    gap = rows[pd.to_datetime(rows["date"]) == pd.Timestamp(DAYS[3])].copy()
    gap["adj_close"] = np.nan
    w.store.upsert_prices(gap)
    old = w.adj("UUP")
    code, lines = _run(w, "UUP", amount=0.71324, source="s", write=True)
    assert code == 0, lines
    new = w.adj("UUP")
    assert np.isnan(new[3])
    keep = [k for k in range(I_EX) if k != 3]
    assert new[keep] == pytest.approx(old[keep] * _factor("UUP"), rel=1e-12)
    assert any(f"{I_EX - 1} adjusted closes before 2026-12-21 change" in x and "1 with no adjusted close" in x
               for x in lines)


def test_the_write_is_one_upsert(w, monkeypatch):
    _real(w, "UUP")
    seen = []
    real = w.store.upsert_prices
    monkeypatch.setattr(w.store, "upsert_prices", lambda df: (seen.append(len(df)), real(df)))
    assert _run(w, "UUP", amount=0.71324, source="s", write=True)[0] == 0
    assert seen == [I_EX]


# ---------------------------------------------------------------- refusals before anything is written


def test_write_needs_the_amount_and_the_source_and_asks_nothing_without_them(w):
    _real(w, "UUP")
    for kw in ({"source": "s"}, {"amount": 0.71324}):
        code, lines = _run(w, "UUP", write=True, **kw)
        assert code == 1 and "needs --amount" in lines[-1]
    assert w.calls == []


def test_a_source_of_more_than_one_word_is_refused_before_asking(w):
    _real(w, "UUP")
    code, lines = _run(w, "UUP", amount=0.71324, source="basischeck run 51234854091", write=True)
    assert code == 1 and "--source must be one word" in lines[-1]
    assert w.calls == []


def test_an_amount_that_is_not_the_lists_is_refused(w):
    _real(w, "UUP")
    before = w.files()
    code, lines = _run(w, "UUP", amount=0.7132, source="s", write=True)
    assert code == 1 and "is not the list's 0.71324" in lines[-1]
    assert w.files() == before


def test_a_list_without_the_ex_date_is_refused(w):
    _real(w, "UUP")
    w.lists["UUP"] = {date(2026, 12, 17): [0.71324]}
    code, lines = _run(w, "UUP")
    assert code == 1 and "gives no dividend ex 2026-12-21" in lines[-1]


def test_lists_not_read_refuse(w):
    _real(w, "UUP")
    w.down = True
    code, lines = _run(w, "UUP")
    assert code == 1 and "the provider's lists were not read" in lines[-1]


def test_two_dividends_on_one_date_are_applied_as_their_sum(w):
    _real(w, "UUP")
    w.lists["UUP"] = {EX: [0.5, 0.21324]}
    code, lines = _run(w, "UUP", amount=0.71324, source="s", write=True)
    assert code == 0, lines
    assert "  listed ex 2026-12-21: 0.5 + 0.21324 = 0.71324 (two payouts on one date, applied as their sum)" in lines


def test_two_dividends_whose_sum_the_provider_factor_does_not_confirm_are_refused(w):
    _real(w, "UUP")
    w.lists["UUP"] = {EX: [0.71324, 0.2]}
    code, lines = _run(w, "UUP", amount=0.91324)
    assert code == 1 and "does not explain the provider's factor at R" in lines[-1]


def test_a_split_near_the_ex_date_is_refused(w):
    _real(w, "UUP")
    w.splits["UUP"] = [DAYS[I_EX - 10]]
    code, lines = _run(w, "UUP")
    assert code == 1 and "splits are out of scope here" in lines[-1]


def test_a_split_after_the_ex_date_up_to_today_is_refused(w):
    _real(w, "UUP")
    w.splits["UUP"] = [DAYS[-1]]
    code, lines = _run(w, "UUP")
    assert code == 1 and "splits are out of scope here" in lines[-1] and str(DAYS[-1]) in lines[-1]


def _scale_before(w, t, upto, k):
    rows = w.store.price_rows([t], "1900-01-01", "2100-12-31").copy()
    early = pd.to_datetime(rows["date"]) < pd.Timestamp(upto)
    rows.loc[early, "adj_close"] = rows.loc[early, "adj_close"] * k
    w.store.upsert_prices(rows)


def test_rounding_size_noise_at_the_ex_date_is_not_an_amount_dispute(w):
    # A factor move above the row's rounding tolerance but far under the payout (0.1% against 2.34%), which the
    # provider's own factor at R shares, so only the ex-date's reading of it is tested.
    _real(w, "UUP")
    _scale_before(w, "UUP", EX, 1 - 1e-3)
    w.provider["UUP"] = {d: _factor("UUP") * (1 - 1e-3) for d in DAYS[:I_EX]}
    code, lines = _run(w, "UUP", amount=0.71324, source="s", write=True)
    assert code == 0, lines
    assert any("other one-day returns changed: none; rows before 2026-12-21 not scaled: 0" in x for x in lines)


def test_a_same_size_step_more_than_five_sessions_away_does_not_block(w):
    _real(w, "UUP")
    _scale_before(w, "UUP", DAYS[I_EX - 8], _factor("UUP"))
    code, lines = _run(w, "UUP")
    assert code == 0, lines


def test_the_planned_rows_are_checked_before_anything_is_written(w, monkeypatch):
    _real(w, "UUP")
    monkeypatch.setattr(dividend, "AFTER_TOL", -1.0)      # every comparison fails, so the check must refuse
    before = w.files()
    code, lines = _run(w, "UUP", amount=0.71324, source="s", write=True)
    assert code == 1 and "the planned rows change more than the ex-date's return" in lines[-1]
    assert w.files() == before


def test_a_stored_step_of_the_same_size_two_sessions_away_is_a_date_dispute(w):
    _real(w, "UUP")
    f = _factor("UUP")
    rows = w.store.price_rows(["UUP"], "1900-01-01", "2100-12-31").copy()
    early = pd.to_datetime(rows["date"]) < pd.Timestamp(DAYS[I_EX - 2])
    rows.loc[early, "adj_close"] = rows.loc[early, "adj_close"] * f
    w.store.upsert_prices(rows)
    before = w.files()
    code, lines = _run(w, "UUP")
    assert code == 1 and "a date dispute: the stored factor steps by" in lines[-1] and str(DAYS[I_EX - 2]) in lines[-1]
    assert w.files() == before


def test_a_revised_amount_is_an_amount_dispute_and_nothing_is_written(w):
    _real(w, "UUP")
    f_old = 1 - 0.65 / REAL["UUP"]["before"]
    rows = w.store.price_rows(["UUP"], "1900-01-01", "2100-12-31").copy()
    early = pd.to_datetime(rows["date"]) < pd.Timestamp(EX)
    rows.loc[early, "adj_close"] = rows.loc[early, "adj_close"] * f_old
    w.store.upsert_prices(rows)
    before = w.files()
    code, lines = _run(w, "UUP", amount=0.71324, source="s", write=True)
    assert code == 1
    assert "an amount dispute" in lines[-1] and "about 0.65" in lines[-1] and "0.71324" in lines[-1]
    assert w.files() == before


def test_a_step_within_rounding_is_refused(w):
    _real(w, "UUP")
    w.lists["UUP"] = {EX: [0.001]}
    code, lines = _run(w, "UUP")
    assert code == 1 and "within rounding" in lines[-1]


def _low_priced_applied(w, t="LOW", before=15.00, on=14.99, amount=0.009, scale=5e-3, seed=3):
    """A low-priced name whose stored adjusted closes, kept to 2 decimals, already carry a small payout (0.06%), and
    the provider's bulk file, also to 2 decimals, that carries it too."""
    closes = _closes(before, on, scale, EX, seed)
    f = 1 - amount / before
    w.add(t, closes, [round(c * f, 2) if k < I_EX else c for k, c in enumerate(closes)])
    w.lists[t] = {EX: [amount]}
    w.provider[t] = {d: f for d in DAYS[:I_EX]}
    w.bulk_decimals = 2


def test_a_small_payout_already_in_2_decimal_adjusted_closes_is_not_written_twice(w):
    # The reviewer's case (12-23): the stored step at e is under that row's rounding tolerance, so it is not read
    # as "already applied"; the floor must then refuse it rather than apply the payout a second time.
    _low_priced_applied(w)
    before = w.files()
    code, lines = _run(w, "LOW", amount=0.009, source="s", write=True)
    assert code == 1 and "within rounding" in lines[-1], lines
    assert w.files() == before


def test_a_scale_that_is_not_a_number_is_refused(w):
    # 252 flat returns: 1.4826 x MAD is 0 and the fallback leaves no usable scale; the raw-drop test must not pass
    # by comparing with nan.
    closes = [30.49] * I_EX + [29.69] * (len(DAYS) - I_EX)
    w.add("FLAT", closes)
    w.lists["FLAT"] = {EX: [0.71324]}
    w.provider["FLAT"] = {d: 1 - 0.71324 / 30.49 for d in DAYS[:I_EX]}
    before = w.files()
    code, lines = _run(w, "FLAT", amount=0.71324, source="s", write=True)
    assert code == 1 and "no usable scale" in lines[-1], lines
    assert w.files() == before
    assert not [c for c in w.calls if c[0] == "bulk"]


def test_fewer_than_a_years_returns_is_refused(w):
    closes = _closes(30.49, 29.69, 3.38e-3, EX, 1)
    short = DAYS[I_EX - 100:]
    meta = pd.DataFrame({"name": ["NEW"], "asset_class": "etf", "in_universe": True}, index=["NEW"])
    w.store.upsert_instruments(meta)
    w.store.upsert_prices(pd.DataFrame([
        {"ticker": "NEW", "date": pd.Timestamp(d), "open": c, "high": c, "low": c, "close": c, "adj_close": c,
         "volume": 1.0, "source": "eodhd"} for d, c in zip(short, closes[I_EX - 100:], strict=True)]))
    w.lists["NEW"] = {EX: [0.71324]}
    code, lines = _run(w, "NEW")
    assert code == 1 and "fewer than 252" in lines[-1]


def test_uup_at_the_providers_wrong_date_is_refused_by_the_raw_drop(w):
    # The provider's adjusted history holds UUP's step at 12-17, where the raw closes show no drop (z -1.75 there);
    # applied at 12-17 the return would be about +1.8%, five scales up.
    _real(w, "UUP")
    e = date(2026, 12, 17)
    w.lists["UUP"] = {e: [0.71324]}
    w.provider["UUP"] = {d: _factor("UUP") for d in DAYS[:DAYS.index(e)]}
    before = w.files()
    code, lines = _run(w, "UUP", ex=e)
    assert code == 1 and "the raw closes do not show a drop of this size on 2026-12-17" in lines[-1]
    assert w.files() == before


def test_a_real_payout_on_a_crash_day_passes(w):
    # A 10% fall with a 2.4% payout in it: the adjusted return is still far out, but less extreme than the raw one.
    closes = _closes(30.49, 27.44, 3.38e-3, EX, 2)
    w.add("CRSH", closes)
    w.lists["CRSH"] = {EX: [0.71324]}
    w.provider["CRSH"] = {d: 1 - 0.71324 / 30.49 for d in DAYS[:I_EX]}
    code, lines = _run(w, "CRSH")
    assert code == 0, lines


def _odd_row(w, t, day, k):
    """One stored row whose adjusted close is `k` times its own: an odd row, the rows either side as they were."""
    rows = w.store.price_rows([t], "1900-01-01", "2100-12-31").copy()
    at = pd.to_datetime(rows["date"]) == pd.Timestamp(day)
    rows.loc[at, "adj_close"] = rows.loc[at, "adj_close"] * k
    w.store.upsert_prices(rows)


@pytest.mark.parametrize("at, k", [(-1, "f"), (0, "1/f")])
def test_a_lone_odd_row_on_the_session_before_or_on_the_ex_date_is_not_already_applied(w, at, k):
    # U-B1g (the planner and the reviewer, 12-23). With the payout missing from the store, one odd row at D-1 (its
    # factor f) steps by the payout into D; one at D (1 / f), with later rows stored, steps by it into D and back
    # into D+1. Both read "already applied" before; the step back the other way is what refuses them.
    _real(w, "UUP")
    f = _factor("UUP")
    _odd_row(w, "UUP", DAYS[I_EX + at], f if k == "f" else 1 / f)
    before = w.files()
    code, lines = _run(w, "UUP", store=ReadOnly(w.store))
    assert code == 1, lines
    odd = DAYS[I_EX - 1] if at == -1 else DAYS[I_EX + 1]
    assert "but it is not flat near it" in lines[-1] and f"at {odd}, with no payout listed there" in lines[-1]
    assert w.files() == before
    assert not [c for c in w.calls if c[0] == "bulk"]


def test_already_applied_is_read_through_the_one_function(w, monkeypatch):
    # The planner's D3 (12-23): carried() is the only test of "the stored rows carry it"; plan() asks it and
    # nothing else, so the nightly guard and the end of a carried hold, which call it too, cannot disagree with it.
    _real(w, "UUP")
    assert dividend.carried(dividend.stored_rows(w.store, "UUP"), EX, 0.71324, {EX: [0.71324]}).verdict is None
    monkeypatch.setattr(dividend, "carried",
                        lambda rows, ex, v, divs, splits=None: dividend.Carried(dividend.ALREADY, (0.0, 0.0)))
    code, lines = _run(w, "UUP")
    assert code == 0 and lines[-1].startswith("UUP: already applied:")


def test_the_odd_row_kind_is_its_own():
    assert dividend.NOT_FLAT not in {dividend.NOT_READ, dividend.DATE_DISPUTE, dividend.AMOUNT_DISPUTE,
                                     dividend.EXTREME, dividend.R_UNEXPLAINED, dividend.WITHIN}


@pytest.mark.parametrize("ex_at", [0, -3])
def test_two_listed_payouts_within_five_sessions_both_applied_read_already_applied(w, ex_at):
    # Each payout's step is explained by its own listing, so neither blocks the other (the reviewer's XLE case of
    # 2019-12-30: two real payouts four sessions apart).
    _real(w, "UUP", applied=True)
    e2 = DAYS[I_EX - 3]
    a2 = 0.5
    f2 = 1 - a2 / w.closes["UUP"][I_EX - 4]
    _scale_before(w, "UUP", e2, f2)
    w.lists["UUP"] = {e2: [a2], EX: [0.71324]}
    before = w.files()
    code, lines = _run(w, "UUP", ex=DAYS[I_EX + ex_at], store=ReadOnly(w.store))
    assert code == 0, lines
    assert lines[-1].startswith("UUP: already applied:")
    assert w.files() == before


def test_a_listed_payout_explains_only_a_step_in_a_payouts_direction(w):
    # The reviewer's case (12-23, adopted by the planner): the payout missing from the store, an odd row on D-1 (its
    # factor f) steps by it into D, and D-1 has a small listed payout of its own (a tenth of the size). The odd
    # row's other step, into D-1, is negative: no cash payout steps that way, so the listing on D-1 does not explain
    # it and the read is not "already applied". A positive step on a listed session still is the payout's own
    # (test_two_listed_payouts_within_five_sessions_both_applied_read_already_applied).
    _real(w, "UUP")
    f = _factor("UUP")
    _odd_row(w, "UUP", DAYS[I_EX - 1], f)
    w.lists["UUP"] = {DAYS[I_EX - 1]: [0.071324], EX: [0.71324]}
    before = w.files()
    code, lines = _run(w, "UUP", store=ReadOnly(w.store))
    assert code == 1, lines
    assert "but it is not flat near it" in lines[-1], lines
    assert f"at {DAYS[I_EX - 1]}, with a payout listed there but against a payout's direction" in lines[-1]
    assert w.files() == before
    rows = dividend.stored_rows(w.store, "UUP")
    g = dividend.carried(rows, EX, 0.71324, {DAYS[I_EX - 1]: [0.071324], EX: [0.71324]})
    assert g.verdict == dividend.NOT_FLAT and g.odd[0] == DAYS[I_EX - 1] and g.odd[1] < 0


def test_a_step_under_a_quarter_of_the_payout_near_the_ex_date_does_not_block_already_applied(w):
    # Above the row's rounding tolerance but under SAME_SIZE of the payout's own step: rounding-size noise, not an
    # odd row.
    _real(w, "UUP", applied=True)
    _odd_row(w, "UUP", DAYS[I_EX - 2], 1 + 0.2 * (1 - _factor("UUP")))
    code, lines = _run(w, "UUP", store=ReadOnly(w.store))
    assert code == 0, lines
    assert lines[-1].startswith("UUP: already applied:")


def test_a_step_of_a_quarter_of_the_payout_near_the_ex_date_blocks_already_applied(w):
    _real(w, "UUP", applied=True)
    _odd_row(w, "UUP", DAYS[I_EX + 2], 1 + 0.3 * (1 - _factor("UUP")))
    code, lines = _run(w, "UUP", store=ReadOnly(w.store))
    assert code == 1 and "but it is not flat near it" in lines[-1], lines


def test_a_step_more_than_five_sessions_away_does_not_block_already_applied(w):
    _real(w, "UUP", applied=True)
    _odd_row(w, "UUP", DAYS[I_EX - 7], _factor("UUP"))
    code, lines = _run(w, "UUP", store=ReadOnly(w.store))
    assert code == 0 and lines[-1].startswith("UUP: already applied:"), lines


# ---------------------------------------------------------------- the factor at R


def test_a_hole_at_r_moves_to_the_session_before(w):
    _real(w, "UUP")
    r = DAYS[I_EX - 5]
    w.provider["UUP"][r] = 1.0                       # the provider unadjusted at R
    code, lines = _run(w, "UUP")
    assert code == 0, lines
    assert [c[1] for c in w.calls if c[0] == "bulk"] == [r, DAYS[I_EX - 6]]
    assert any("a hole before the ex-date" in x for x in lines)
    assert "--ref " + str(DAYS[I_EX - 6]) in lines[-1]


def test_a_bulk_file_row_of_another_day_is_not_read_as_r(w, monkeypatch):
    _real(w, "UUP")
    real = w._bulk
    monkeypatch.setattr(eodhd, "bulk_last_day", lambda key, day: real(key, day).assign(date=pd.Timestamp(DAYS[0])))
    code, lines = _run(w, "UUP")
    assert code == 1 and "no bulk-file adjusted close at R 2026-12-14" in lines[-1]


def test_a_hole_at_every_r_tried_is_refused(w):
    _real(w, "UUP", provider_before="hole")
    code, lines = _run(w, "UUP")
    assert code == 1 and "unadjusted at every R tried (3)" in lines[-1]
    assert len([c for c in w.calls if c[0] == "bulk"]) == 3


def test_a_factor_at_r_the_payout_does_not_explain_is_refused(w):
    _real(w, "UUP")
    w.provider["UUP"] = {d: 0.99 for d in DAYS[:I_EX]}
    code, lines = _run(w, "UUP")
    assert code == 1 and "does not explain the provider's factor at R" in lines[-1]


def test_a_monthly_payer_with_a_later_payout_already_stored_is_explained_by_the_one_payout(w):
    # Ex 11-20 is missing from the store; ex 12-18 is already in it. At R before 11-20 the provider carries both,
    # the store the later one only, so the ratio is the one missing payout's 1 / f.
    e1, e2 = date(2026, 11, 20), date(2026, 12, 18)
    i1, i2 = DAYS.index(e1), DAYS.index(e2)
    closes = _closes(104.0, 104.1, 2.26e-3, e1, 3)
    closes[i2 - 1] = 104.55
    f1, f2 = 1 - 0.40 / closes[i1 - 1], 1 - 0.44465 / closes[i2 - 1]
    adj = [round(c * f2, 6) if k < i2 else c for k, c in enumerate(closes)]
    w.add("MON", closes, adj)
    w.lists["MON"] = {e1: [0.40], e2: [0.44465]}
    w.provider["MON"] = {d: (f1 * f2 if k < i1 else f2) for k, d in enumerate(DAYS[:i2])}
    code, lines = _run(w, "MON", ex=e1, amount=0.40, source="s", write=True)
    assert code == 0, lines
    assert w.adj("MON")[:i1] == pytest.approx(np.array(adj[:i1]) * f1, rel=1e-12)


def test_a_later_listed_payout_missing_from_the_store_too_is_named_and_refused(w):
    e1, e2 = date(2026, 11, 20), date(2026, 12, 18)
    closes = _closes(104.0, 104.1, 2.26e-3, e1, 3)
    w.add("MON", closes)
    w.lists["MON"] = {e1: [0.40], e2: [0.44465]}
    w.provider["MON"] = {d: 0.99 for d in DAYS}
    code, lines = _run(w, "MON", ex=e1)
    assert code == 1 and "payouts the stored closes do not carry: 2026-12-18 (0.44465)" in lines[-1]
    assert not [c for c in w.calls if c[0] == "bulk"]


# ---------------------------------------------------------------- the command line


def test_the_cli_is_a_dry_run_unless_write(w, monkeypatch, capsys):
    _real(w, "UUP")
    monkeypatch.setattr(cli, "_store", lambda s: w.store)
    before = w.files()
    assert cli.main(["dividend", "UUP", "--ex", "2026-12-21"]) == 0
    assert w.files() == before
    assert capsys.readouterr().out.splitlines()[-1].startswith("dry run: nothing was written;")
    assert cli.main(["dividend", "UUP", "--ex", "2026-12-21", "--write"]) == 1
    assert w.files() == before
    assert cli.main(["dividend", "UUP", "--ex", "2026-12-21", "--amount", "0.71324", "--source", "run-1",
                     "--write"]) == 0
    assert w.files() != before


# ---------------------------------------------------------------- the output, pinned byte for byte

def _pinned_scenarios():
    """(label, setup(w), ticker, ex, run keyword arguments, runs): the cleared tool's output on the three late
    listings, the two already-applied names and each refusal, pinned before the plan was split from the print
    (unit U-B1, the planner, 2026-12-23); the odd-row case was added last by unit U-B1g, every case before it
    unchanged."""
    def wrong_date(w):
        _real(w, "UUP")
        e = date(2026, 12, 17)
        w.lists["UUP"] = {e: [0.71324]}
        w.provider["UUP"] = {d: _factor("UUP") for d in DAYS[:DAYS.index(e)]}

    def date_dispute(w):
        _real(w, "UUP")
        _scale_before(w, "UUP", DAYS[I_EX - 2], _factor("UUP"))

    def amount_dispute(w):
        _real(w, "UUP")
        _scale_before(w, "UUP", EX, 1 - 0.65 / REAL["UUP"]["before"])

    def hole_at_r(w):
        _real(w, "UUP")
        w.provider["UUP"][DAYS[I_EX - 5]] = 1.0

    def new_listing(w):
        closes = _closes(30.49, 29.69, 3.38e-3, EX, 1)
        meta = pd.DataFrame({"name": ["NEW"], "asset_class": "etf", "in_universe": True}, index=["NEW"])
        w.store.upsert_instruments(meta)
        w.store.upsert_prices(pd.DataFrame([
            {"ticker": "NEW", "date": pd.Timestamp(d), "open": c, "high": c, "low": c, "close": c, "adj_close": c,
             "volume": 1.0, "source": "eodhd"} for d, c in zip(DAYS[I_EX - 100:], closes[I_EX - 100:], strict=True)]))
        w.lists["NEW"] = {EX: [0.71324]}

    def flat(w):
        closes = [30.49] * I_EX + [29.69] * (len(DAYS) - I_EX)
        w.add("FLAT", closes)
        w.lists["FLAT"] = {EX: [0.71324]}
        w.provider["FLAT"] = {d: 1 - 0.71324 / 30.49 for d in DAYS[:I_EX]}

    def split(w):
        _real(w, "UUP")
        w.splits["UUP"] = [DAYS[I_EX - 10]]

    def unexplained(w):
        _real(w, "UUP")
        w.provider["UUP"] = {d: 0.99 for d in DAYS[:I_EX]}

    def small(w):
        _real(w, "UUP")
        w.lists["UUP"] = {EX: [0.001]}

    def odd_before(w):
        _real(w, "UUP")
        _odd_row(w, "UUP", DAYS[I_EX - 1], _factor("UUP"))

    write = {"source": "basischeck-51234854091", "write": True}
    out = []
    for t in ("UUP", "DBA", "RSP"):
        out.append((f"{t} dry run", lambda w, t=t: _real(w, t), t, EX, {}, 1))
        out.append((f"{t} write, then again", lambda w, t=t: _real(w, t), t, EX,
                    {"amount": REAL[t]["amount"], **write}, 2))
    for t in ("TIP", "XLE"):
        out.append((f"{t} already applied", lambda w, t=t: _real(w, t, applied=True), t, REAL[t].get("ex", EX),
                    {"amount": REAL[t]["amount"]}, 1))
    out += [("UUP at the provider's date", wrong_date, "UUP", date(2026, 12, 17), {}, 1),
            ("date dispute", date_dispute, "UUP", EX, {}, 1),
            ("amount dispute", amount_dispute, "UUP", EX, {"amount": 0.71324, "source": "s", "write": True}, 1),
            ("hole at R", hole_at_r, "UUP", EX, {}, 1),
            ("hole at every R", lambda w: _real(w, "UUP", provider_before="hole"), "UUP", EX, {}, 1),
            ("factor at R not explained", unexplained, "UUP", EX, {}, 1),
            ("within rounding", small, "UUP", EX, {}, 1),
            ("low-priced, already in 2 decimals", _low_priced_applied, "LOW", EX,
             {"amount": 0.009, "source": "s", "write": True}, 1),
            ("fewer than a year", new_listing, "NEW", EX, {}, 1),
            ("no usable scale", flat, "FLAT", EX, {"amount": 0.71324, "source": "s", "write": True}, 1),
            ("split near", split, "UUP", EX, {}, 1),
            ("odd row before the ex-date (U-B1g)", odd_before, "UUP", EX, {}, 1)]
    return out


def _pinned_output(tmp_path, monkeypatch) -> str:
    text = []
    for k, (label, setup, t, ex, kw, runs) in enumerate(_pinned_scenarios()):
        w = World(tmp_path / f"s{k}", monkeypatch)
        setup(w)
        for _ in range(runs):
            code, lines = _run(w, t, ex=ex, **kw)
            text += [f"== {label}: exit {code}", *lines]
    return "\n".join(text) + "\n"


PINNED = __import__("pathlib").Path(__file__).parent / "golden" / "dividend_output.txt"


def test_the_output_is_pinned_byte_for_byte(tmp_path, monkeypatch):
    assert _pinned_output(tmp_path, monkeypatch) == PINNED.read_text()
