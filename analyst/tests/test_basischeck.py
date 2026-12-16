"""mca basischeck and basis.py: is a stored name's history on the provider's present basis? Read-only."""

from __future__ import annotations

from datetime import date

import pandas as pd
import pytest

from mca import basis, cli
from mca.data import eodhd
from mca.store import CacheStore
from mca.universe import INDUSTRY

R = date(2026, 12, 4)
FAR = date(2026, 9, 18)

# ---------------------------------------------------------------- basis.py


def test_decimals_reads_the_places_a_provider_value_was_given_to():
    assert [basis.decimals(x) for x in (100.0, 99.5, 100.1234, 0.0001, 1 / 3)] == [0, 1, 4, 4, basis.MAX_DECIMALS]


def test_a_source_s_decimals_are_the_most_common_count_not_one_value_s():
    """40.0 from a source that gives 4 decimals is 40.0000: one value cannot say, the column can. Float residue on a
    few values does not set it either."""
    assert basis.given_decimals([40.0, 39.7222, 12.3456, 7.5, 1 / 3]) == 4
    assert basis.given_decimals([None, float("nan")]) is None


def test_the_tolerance_is_half_a_unit_in_the_last_decimal_of_each_source_relative_to_each_value():
    assert basis.tolerance(100.1234, 100.1234, 4, 4) == pytest.approx(2 * 0.5e-4 / 100.1234)
    assert basis.tolerance(40.0, 39.7222, 4, 2) == pytest.approx(0.5e-4 / 40.0 + 0.5e-2 / 39.7222)
    assert basis.tolerance(1e9, 1e9, 8, 8) == basis.FLOOR


def test_stale_since_gives_each_verdict():
    stored = {"ON": 100.1234, "OLD": 40.1234, "TINY": 100.1234, "NOROW": None, "NOBULK": 10.1234}
    bulk = {"ON": 100.1234, "OLD": 39.7222, "TINY": 100.1234, "NOROW": 5.1234}
    df = basis.stale_since(stored, bulk, list(stored), expected={"TINY": 1.0000005, "ON": 1.0101})
    got = dict(zip(df["ticker"], df["verdict"]))
    assert got == {"ON": basis.ON_BASIS, "OLD": basis.STALE, "TINY": basis.TOO_SMALL, "NOROW": basis.NO_STORED,
                   "NOBULK": basis.NO_BULK}
    assert df.set_index("ticker").at["OLD", "ratio"] == pytest.approx(40.1234 / 39.7222)
    assert df.attrs == {"stored_decimals": 4, "bulk_decimals": 4, "fixed": None}
    on = df.dropna(subset=["ratio"])
    assert (on["tol"] == on["rounding"].clip(lower=basis.STEP_FLOOR)).all()     # the one rule: step_tolerance


def test_a_fixed_tolerance_labels_every_name_with_one_number_and_keeps_the_rounding_one_beside_it():
    stored, bulk = {"A": 100.1434, "B": 100.1234}, {"A": 100.1234, "B": 100.1234}    # A: a 2.0e-4 step
    default = basis.stale_since(stored, bulk, ["A", "B"])
    loose = basis.stale_since(stored, bulk, ["A", "B"], fixed=1e-3)
    assert default["verdict"].tolist() == [basis.STALE, basis.ON_BASIS]
    assert loose["verdict"].tolist() == [basis.ON_BASIS, basis.ON_BASIS]
    assert loose["tol"].tolist() == [1e-3, 1e-3] and loose["rounding"].tolist() == default["rounding"].tolist()
    assert loose.attrs["fixed"] == 1e-3
    # A 1e-5 step, far above its 4-decimal rounding (1e-6), is under the 1e-4 floor: on basis by default.
    small = basis.stale_since({"C": 100.1244}, {"C": 100.1234}, ["C"])
    assert small.at[0, "verdict"] == basis.ON_BASIS and small.at[0, "tol"] == basis.STEP_FLOOR
    assert basis.stale_since({"C": 100.1244}, {"C": 100.1234}, ["C"], fixed=1e-6).at[0, "verdict"] == basis.STALE


def test_decade_counts_puts_each_value_in_exactly_one_bin():
    vals = [0.0, 5e-9, 1e-8, 9.99e-8, 1e-7, 3e-6, 2e-5, 1e-3, 0.05, 1e-1, 2.0, -1e-3, None, float("nan")]
    got = dict(basis.decade_counts(vals))
    assert list(got) == ["0", "below 1e-8", "1e-8 to 1e-7", "1e-7 to 1e-6", "1e-6 to 1e-5", "1e-5 to 1e-4",
                         "1e-4 to 1e-3", "1e-3 to 1e-2", "1e-2 to 1e-1", "1e-1 or more"]
    assert got == {"0": 1, "below 1e-8": 1, "1e-8 to 1e-7": 2, "1e-7 to 1e-6": 1, "1e-6 to 1e-5": 1,
                   "1e-5 to 1e-4": 1, "1e-4 to 1e-3": 0, "1e-3 to 1e-2": 2, "1e-2 to 1e-1": 1, "1e-1 or more": 2}
    assert sum(got.values()) == 12


def test_listed_steps_are_each_actions_own_step_smallest_first():
    ex = date(2026, 12, 15)
    listed = {"A": [{"ex": ex, "kind": "dividend", "amount": 0.5, "text": "dividend 0.5"}],
              "B": [{"ex": ex, "kind": "dividend", "amount": 0.01, "text": "dividend 0.01"},
                    {"ex": ex, "kind": "split", "amount": 2.0, "text": "split 2/1"}],
              "C": [{"ex": ex, "kind": "dividend", "amount": 0.2, "text": "dividend 0.2"}]}   # no prior close
    got = basis.listed_steps(listed, {"A": {ex: 50.0}, "B": {ex: 100.0}})
    assert [(x["ticker"], x["step"]) for x in got] == [("B", pytest.approx(1e-4)), ("A", pytest.approx(1e-2)),
                                                      ("B", 1.0), ("C", None)]


def test_a_round_looking_value_is_judged_at_2_decimals_at_least():
    """40.0 stored and 39.6 in the bulk file, beside 4-decimal values: a 1% payout step. Judged at the value's bare
    decimals (0 and 1) the tolerance would be 1.4% and hide it; at MIN_DECIMALS (2) it is 2.5e-4 and the step is
    stale."""
    stored = {"A": 40.0, "B": 12.3456, "C": 98.7654}
    bulk = {"A": 39.6, "B": 12.3456, "C": 98.7654}
    df = basis.stale_since(stored, bulk, list(stored))
    assert df["verdict"].tolist() == [basis.STALE, basis.ON_BASIS, basis.ON_BASIS]
    assert df["rounding"][0] == pytest.approx(0.005 / 40.0 + 0.005 / 39.6)


def test_each_value_is_judged_at_its_own_decimals_not_its_columns():
    """The first real run's WMT at 2026-09-10: stored 105.52, a 2-decimal close with no payout after it, among
    4-decimal adjusted closes; the bulk file's 105.5196. |ratio - 1| is 3.8e-6, inside its own 2-decimal rounding
    (4.8e-5): on basis. At the column's 4 decimals (about 1e-6) it read stale. A 4-decimal pair is still judged at
    4, and float residue (1 / 3) never at more than its column's count."""
    stored = {"WMT": 105.52, "B": 12.3456, "C": 98.7654, "SRE": 82.6339, "R": 1 / 3}
    bulk = {"WMT": 105.5196, "B": 12.3456, "C": 98.7654, "SRE": 82.6334, "R": 1 / 3}
    df = basis.stale_since(stored, bulk, list(stored)).set_index("ticker")
    assert df.attrs["stored_decimals"] == 4
    assert df.at["WMT", "verdict"] == basis.ON_BASIS
    assert df.at["WMT", "rounding"] == pytest.approx(0.005 / 105.52 + 0.00005 / 105.5196)
    assert df.at["SRE", "rounding"] == pytest.approx(0.00005 / 82.6339 + 0.00005 / 82.6334)   # judged at 4
    assert df.at["SRE", "verdict"] == basis.ON_BASIS              # 6.1e-6: above its rounding, under the 1e-4 floor
    assert df.at["R", "rounding"] == pytest.approx(2 * 0.00005 / (1 / 3))
    assert [basis.value_decimals(x, 4) for x in (105.52, 40.0, 82.6339, 1 / 3)] == [2, 2, 4, 4]
    assert basis.value_decimals(5.123456, 6) == 6 and basis.value_decimals(7.0, None) == 2


def test_a_step_just_above_the_tolerance_is_stale_and_one_below_is_too_small_to_tell_never_on_basis():
    """The smallest payouts: a step is told from rounding exactly when it exceeds the tolerance. A listed payout
    whose step is inside the tolerance is "too small to tell"; it is never read as on basis."""
    s = 100.1234
    tol = basis.step_tolerance(s, s, 4, 4)
    above = round(s / (1 + 3 * tol), 4)          # stays at 4 decimals, the step well above the tolerance
    assert above != s
    df = basis.stale_since({"A": s, "B": s}, {"A": above, "B": s}, ["A", "B"], expected={"B": 1 + tol / 2})
    assert df["verdict"].tolist() == [basis.STALE, basis.TOO_SMALL]


def test_listed_actions_reads_splits_and_dividends_for_stored_names_only():
    acts = {date(2026, 12, 15): {
        "splits": pd.DataFrame([{"code": "SPL", "date": "2026-12-15", "split": "2.000000/1.000000"}]),
        "dividends": pd.DataFrame([{"code": "DIV", "date": "2026-12-15", "dividend": "0.50"},
                                   {"code": "ELSE", "date": "2026-12-15", "dividend": "1.00"}])}}
    got = basis.listed_actions(acts, {"SPL", "DIV"})
    assert got == {"SPL": [{"ex": date(2026, 12, 15), "kind": "split", "amount": 2.0, "text": "split 2.000000/1.000000"}],
                   "DIV": [{"ex": date(2026, 12, 15), "kind": "dividend", "amount": 0.5, "text": "dividend 0.5"}]}


def test_implied_ratio_multiplies_each_actions_factor():
    ex1, ex2 = date(2026, 12, 10), date(2026, 12, 15)
    acts = [{"ex": ex1, "kind": "dividend", "amount": 0.5}, {"ex": ex2, "kind": "split", "amount": 2.0}]
    assert basis.implied_ratio(acts, {ex1: 50.0}) == pytest.approx(2.0 / (1 - 0.01))
    assert basis.implied_ratio(acts, {}) is None                              # no prior close for the payout
    assert basis.implied_ratio([{"ex": ex1, "kind": "dividend", "amount": None}], {ex1: 50.0}) is None


# ---------------------------------------------------------------- mca basischeck

NAMES = {   # ticker: (asset_class, stored adj at R, bulk adj at R, stored adj at FAR, bulk adj at FAR); 4 decimals
    "ON": ("stock", 100.1234, 100.1234, 90.4321, 90.4321),
    "DIV": ("stock", 40.1234, 39.7222, 30.1234, 29.8222),         # a payout on 12-15 the store missed
    "TINY": ("stock", 100.1234, 100.1234, 80.1234, 80.1234),      # a payout too small to see at 4 decimals
    "OLDER": ("stock", 20.1234, 20.1234, 15.1234, 14.9737),       # missed between FAR and R, unlisted
    "FUND": (INDUSTRY, 50.1234, 49.6271, 40.1234, 39.7261),       # an industry fund, missed after R, unlisted
    "NEW": ("stock", None, 10.1234, None, 9.1234),                # listed after R: no stored row
    "GONE": ("stock", 10.1234, None, 9.1234, None),               # no bulk row
}

class ReadOnly:
    """The store the command gets: reading allowed, any other attribute (every write) fails the test."""

    allowed = frozenset({"instruments", "price_rows"})

    def __init__(self, inner):
        self._inner = inner

    def __getattr__(self, name):
        if name not in self.allowed:
            raise AssertionError(f"basischeck touched store.{name}")
        return getattr(self._inner, name)


def _world(tmp_path, monkeypatch, names):
    store = CacheStore(tmp_path)
    meta = pd.DataFrame({"name": list(names), "asset_class": [v[0] for v in names.values()]}, index=list(names))
    meta.loc["EURUSD"] = ["Euro", "fx"]
    store.upsert_instruments(meta)
    rows = []
    for t, (_, s_r, _, s_far, _) in names.items():
        for d, v in ((R, s_r), (FAR, s_far)):
            if v is not None:
                rows.append({"ticker": t, "date": pd.Timestamp(d), "close": v, "adj_close": v})
        rows.append({"ticker": t, "date": pd.Timestamp("2026-12-14"), "close": 50.0, "adj_close": 50.0})
    rows.append({"ticker": "EURUSD", "date": pd.Timestamp(R), "close": 1.1, "adj_close": 1.1})
    store.upsert_prices(pd.DataFrame(rows).assign(open=None, high=None, low=None, volume=None, source="eodhd"))
    before = {p.name: p.read_bytes() for p in tmp_path.iterdir()}
    calls = []

    def bulk_last_day(key, day):
        calls.append(("bulk", day))
        i = 2 if day == R else 4
        got = {t: v[i] for t, v in names.items() if v[i] is not None}
        return pd.DataFrame({"date": pd.Timestamp(day), "close": list(got.values()), "adj_close": list(got.values())},
                            index=list(got))

    def corporate_actions(key, day):
        calls.append(("lists", day))
        div = [{"code": "DIV", "date": "2026-12-15", "dividend": "0.50"},
               {"code": "TINY", "date": "2026-12-15", "dividend": "0.000005"}] if day == date(2026, 12, 15) else []
        return {"splits": pd.DataFrame([]), "dividends": pd.DataFrame(div)}

    monkeypatch.setattr(eodhd, "bulk_last_day", bulk_last_day)
    monkeypatch.setattr(eodhd, "corporate_actions", corporate_actions)
    monkeypatch.setattr(cli, "_store", lambda s: ReadOnly(store))
    return store, calls, lambda: {p.name: p.read_bytes() for p in tmp_path.iterdir()} == before


@pytest.fixture
def world(tmp_path, monkeypatch):
    return _world(tmp_path, monkeypatch, NAMES)


def test_basischeck_reads_every_us_name_at_r_and_writes_nothing(world, capsys):
    _, calls, unchanged = world
    assert cli.main(["basischeck", "--ref", "2026-12-04", "--lists", "2026-12-14:2026-12-15"]) == 0
    out = capsys.readouterr().out
    lines = out.splitlines()
    assert lines[0] == ("planned EODHD calls: 5 (1 bulk-file read for --ref 2026-12-04; 4 list reads for 2 trading "
                        "days in --lists); --max-calls 40")
    assert calls == [("lists", date(2026, 12, 14)), ("lists", date(2026, 12, 15)), ("bulk", R)]
    # EURUSD is not a US name; OLDER is on basis at R (its miss is before R).
    assert lines[1].startswith("labels: provisional; a name is stale when |ratio - 1| is above its rounding tolerance "
                               "or 0.0001, whichever is larger (the default;")
    assert lines[2] == ("not covered: the US bulk file has no FX, index, crypto, futures or FRED macro series; stored "
                        "instruments not on a US exchange, not read (1): EURUSD (FOREX)")
    assert lines[3:6] == [("listed steps (--lists 2026-12-14:2026-12-15): 2 split or dividend rows for stored names, 0 "
                           "with no amount or no prior close; smallest step (a dividend over the close before its "
                           "ex-date, a split's |factor - 1|):"),
                          "  TINY 1.00e-07: dividend 5e-06 ex 2026-12-15, close before 50",
                          "  DIV 1.00e-02: dividend 0.5 ex 2026-12-15, close before 50"]
    i = lines.index("R = 2026-12-04: 7 names read; stale 2, too small to tell 1, no stored row at R 1, no bulk row "
                    "at R 1, on basis 2")
    assert lines[i + 1].startswith("  rounding tolerance at R: median 2.0e-06, largest 5.0e-06: half a unit in the "
                                   "last decimal of each value, at its own decimals (at least 2; at most 4 for stored "
                                   "adjusted closes and 4 for the bulk file's,")
    assert lines[i + 2] == ("  |ratio - 1| by decade, 5 names with both values: 0: 3; below 1e-8: 0; 1e-8 to 1e-7: 0; "
                            "1e-7 to 1e-6: 0; 1e-6 to 1e-5: 0; 1e-5 to 1e-4: 0; 1e-4 to 1e-3: 0; 1e-3 to 1e-2: 0; "
                            "1e-2 to 1e-1: 2; 1e-1 or more: 0")
    assert lines[i + 3:i + 9] == ["  largest |ratio - 1| (2 of 2):",
                                  "    DIV 1.01e-02: stored 40.1234, bulk 39.7222, stale",
                                  "    FUND 1.00e-02: stored 50.1234, bulk 49.6271, stale",
                                  "  smallest non-zero |ratio - 1| (2 of 2):",
                                  "    FUND 1.00e-02: stored 50.1234, bulk 49.6271, stale",
                                  "    DIV 1.01e-02: stored 40.1234, bulk 39.7222, stale"]
    assert lines[i + 9] == "  largest |ratio - 1| among names on basis: 0.0e+00"
    assert lines[i + 10:i + 15] == [
        ("  stale: DIV ratio 1.010100 (tolerance 1.0e-04); listed: dividend 0.5 ex 2026-12-15, implies 1.010101, "
         "explained"),
        "  stale: FUND (industry fund) ratio 1.010001 (tolerance 1.0e-04); listed: none in --lists range",
        ("  too small to tell: TINY ratio 1.000000, tolerance 1.0e-04; listed: dividend 5e-06 ex 2026-12-15, implies "
         "1.00000010"),
        "  no stored row at R (1): NEW",
        "  no bulk row at R (1): GONE"]
    assert lines[i + 16:i + 20] == ["totals: 2 stale names at any R read; EODHD calls made: 5",
                            "stale names, with the day and the ratio:",
                            "  DIV: ex 2026-12-15 (dividend 0.5); ratio 1.010100 at R 2026-12-04",
                            "  FUND: unlisted action after 2026-12-04; ratio 1.010001 at R 2026-12-04"]
    assert lines[-1] == "Nothing was written." and unchanged()


def test_two_reference_dates_place_a_miss_between_them(world, capsys):
    _, calls, unchanged = world
    assert cli.main(["basischeck", "--ref", "2026-12-04", "2026-09-18"]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert calls == [("bulk", FAR), ("bulk", R)]
    assert "  OLDER: unlisted action between 2026-09-18 and 2026-12-04; ratio 1.009998 at R 2026-09-18" in lines
    assert "  DIV: unlisted action after 2026-12-04; ratio 1.010100 at R 2026-09-18, 1.010100 at R 2026-12-04" in lines
    assert unchanged()


def test_a_fresh_name_read_stale_prints_premise_check_failed_first_and_exits_1(world, capsys):
    assert cli.main(["basischeck", "--ref", "2026-12-04", "--premise", "ON,DIV"]) == 1
    lines = capsys.readouterr().out.splitlines()
    assert lines[1].startswith("PREMISE CHECK FAILED: 1 of the names given as freshly fetched read stale: "
                               "DIV at 2026-12-04 (ratio 1.010100).")


def test_fresh_names_on_basis_pass_the_premise_check(world, capsys):
    assert cli.main(["basischeck", "--ref", "2026-12-04", "--premise", "ON,NEW,XYZ"]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert lines[1] == ("premise check: the 2 stored names given read on basis or have no row at every R read; "
                        "not stored: XYZ")


def test_more_calls_than_the_guard_allows_are_refused_before_any_call_or_store_read(world, capsys, monkeypatch):
    _, calls, _ = world
    monkeypatch.setattr(cli, "_store", lambda s: (_ for _ in ()).throw(AssertionError("no store opened")))
    # Thanksgiving (11-26) and the weekend are not trading days: 11-25, 11-27 and 11-30 are, so 6 list reads.
    assert cli.main(["basischeck", "--ref", "2026-12-04", "--lists", "2026-11-25:2026-11-30", "--max-calls", "6"]) == 1
    lines = capsys.readouterr().out.splitlines()
    assert lines == [("planned EODHD calls: 7 (1 bulk-file read for --ref 2026-12-04; 6 list reads for 3 trading days "
                      "in --lists); --max-calls 6"),
                     "::error::basischeck refused: 7 calls planned, more than --max-calls 6; nothing was asked"]
    assert calls == []


# Endpoint-style histories: the stored adjusted closes carry 6 decimals (the per-symbol endpoint's), the bulk file 4.
LOWP = {
    "LOW": ("stock", 5.123456, 5.1235, 4.123456, 4.1235),          # $5: rounding alone gives 8.6e-6
    "HIGH": ("stock", 250.123456, 250.1235, 240.123456, 240.1235),  # $250: rounding alone gives 1.8e-7
    "STEP": ("stock", 20.123456, 19.9235, 18.123456, 17.9435),     # a real 1% step
}


def test_a_low_priced_name_off_only_by_rounding_is_on_basis_by_default_and_stale_at_a_fixed_1e_6(tmp_path,
                                                                                                 monkeypatch, capsys):
    """The reviewer's D1 case: endpoint-style rounding on a $5 name. Its |ratio - 1| (8.6e-6) is within what the
    two sources' decimals allow (9.9e-6), so the default labels it on basis; a fixed tolerance of 1e-6 (jobs'
    ADJ_TOLERANCE) labels it stale. The distribution and the extremes show it, with its prices, either way."""
    _, _, unchanged = _world(tmp_path, monkeypatch, LOWP)
    assert cli.main(["basischeck", "--ref", "2026-12-04"]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert "R = 2026-12-04: 3 names read; stale 1, too small to tell 0, no stored row at R 0, no bulk row at R 0, " \
           "on basis 2" in lines
    assert any(m.startswith("  rounding tolerance at R:") and "at most 6 for stored adjusted closes and 4 for the bulk file's," in m
               for m in lines)
    assert ("  |ratio - 1| by decade, 3 names with both values: 0: 0; below 1e-8: 0; 1e-8 to 1e-7: 0; 1e-7 to 1e-6: "
            "1; 1e-6 to 1e-5: 1; 1e-5 to 1e-4: 0; 1e-4 to 1e-3: 0; 1e-3 to 1e-2: 0; 1e-2 to 1e-1: 1; 1e-1 or more: "
            "0") in lines
    i = lines.index("  smallest non-zero |ratio - 1| (3 of 3):")
    assert lines[i + 1:i + 4] == ["    HIGH 1.76e-07: stored 250.123456, bulk 250.1235, on basis",
                                  "    LOW 8.59e-06: stored 5.123456, bulk 5.1235, on basis",
                                  "    STEP 1.00e-02: stored 20.123456, bulk 19.9235, stale"]
    assert unchanged()

    assert cli.main(["basischeck", "--ref", "2026-12-04", "--tolerance", "1e-6"]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert lines[1] == ("labels: provisional; a name is stale when |ratio - 1| is above --tolerance 1e-06, one number "
                        "for every name (the rounding tolerance, the default, is shown at each R for comparison)")
    assert "R = 2026-12-04: 3 names read; stale 2, too small to tell 0, no stored row at R 0, no bulk row at R 0, " \
           "on basis 1" in lines
    assert "  stale: LOW ratio 0.999991 (tolerance 1.0e-06); listed: none in --lists range" in lines
    assert unchanged()


def test_the_extremes_print_20_of_each_and_the_distribution_counts_every_name(tmp_path, monkeypatch, capsys):
    # Off the decade edges: a value exactly on one can read just below it by float residue.
    many = {f"N{k:02d}": ("stock", round(100 + k * 0.01 + 0.005, 4), 100.0, None, None) for k in range(1, 26)}
    _world(tmp_path, monkeypatch, many)
    assert cli.main(["basischeck", "--ref", "2026-12-04", "--tolerance", "1"]) == 0
    lines = capsys.readouterr().out.splitlines()
    big = lines.index("  largest |ratio - 1| (20 of 25):")
    small = lines.index("  smallest non-zero |ratio - 1| (20 of 25):")
    assert small - big == 21
    assert lines[big + 1].startswith("    N25 2.55e-03:") and lines[big + 20].startswith("    N06 6.50e-04:")
    assert lines[small + 1].startswith("    N01 1.50e-04:") and lines[small + 20].startswith("    N20 2.05e-03:")
    assert ("  |ratio - 1| by decade, 25 names with both values: 0: 0; below 1e-8: 0; 1e-8 to 1e-7: 0; 1e-7 to 1e-6: "
            "0; 1e-6 to 1e-5: 0; 1e-5 to 1e-4: 0; 1e-4 to 1e-3: 9; 1e-3 to 1e-2: 16; 1e-2 to 1e-1: 0; 1e-1 or more: "
            "0") in lines
