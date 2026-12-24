"""The listed re-fetch guard (refetch.py; unit U-B1b, the planner and the reviewer, 2026-12-23). A listed payout is
applied to the name's stored rows by mca dividend's gates, the history read only as a cross-check; a split by its
own rule; a refusal holds the name with the day complete, carried from the latest saved pack until the stored
factor carries the payout; an action that cannot be settled tonight waits (pending). No provider call."""

from datetime import date, timedelta
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest
from test_jobs import _booted, fake_sources  # noqa: F401 - fake_sources is a fixture
from test_rebase_past_day import _rows, _world

from mca import basis, clock, dividend, industries, jobs, refetch
from mca.data import eodhd
from mca.store import CacheStore, prices_long

REAL_DIVIDENDS = eodhd.dividends     # read at import: fake_sources and Nights replace it in a test

S = SimpleNamespace(eodhd_key="k")
DAYS = [d.date() for d in pd.bdate_range("2025-06-02", periods=420)]
AT = {d: i for i, d in enumerate(DAYS)}


def _walk(n: int, start: float, scale: float, seed: int) -> list[float]:
    rng = np.random.default_rng(seed)
    out = [start]
    for _ in range(n - 1):
        out.append(round(out[-1] * (1 + rng.normal(0, scale)), 2))
    return out


class W:
    """A store with one name, and the name's own lists (eodhd.dividends and .splits) as `listed` gives them."""

    def __init__(self, tmp_path, monkeypatch):
        self.store = CacheStore(tmp_path)
        self.root = tmp_path
        self.calls = []
        self.listed = {}
        monkeypatch.setattr(eodhd, "dividends", self._lists("div"))
        monkeypatch.setattr(eodhd, "splits", self._lists("splits"))
        monkeypatch.setattr(eodhd, "bulk_last_day", lambda *a, **k: pytest.fail("no bulk read at night"))
        # The sessions are DAYS (weekdays): the guard's "session before" is the day before in DAYS.
        monkeypatch.setattr(clock, "previous_trading_day", lambda d: DAYS[AT[d] - 1])
        monkeypatch.setattr(clock, "is_trading_day", lambda d: d.weekday() < 5)

    def _lists(self, kind):
        def get(symbol, key, start=None):
            self.calls.append((kind, symbol))
            if kind == "div":
                rows = self.listed.get("div", [])
                return pd.DataFrame({"value": [v for _, v in rows]}, index=[d.isoformat() for d, _ in rows])
            rows = self.listed.get("splits", [])
            return pd.DataFrame({"split": [x for _, x in rows]}, index=[d.isoformat() for d, _ in rows])
        return get

    def put(self, t, closes, adj, drop=(), volume=1000.0, days=DAYS):
        self.store.upsert_instruments(pd.DataFrame({"name": [t], "asset_class": "etf", "in_universe": True},
                                                   index=[t]))
        self.store.upsert_prices(pd.DataFrame([
            {"ticker": t, "date": pd.Timestamp(d), "open": c, "high": c, "low": c, "close": c, "adj_close": a,
             "volume": volume, "source": "eodhd"}
            for j, (d, c, a) in enumerate(zip(days[:len(closes)], closes, adj, strict=True)) if j not in drop]))

    def rows(self, t):
        return self.store.price_rows([t], "1900-01-01", "2100-12-31").sort_values("date").reset_index(drop=True)

    def adj(self, t):
        return pd.to_numeric(self.rows(t)["adj_close"]).to_numpy(dtype=float)

    def files(self):
        return {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}


def _history(t, closes, factor, n=None, volume=1000.0, days=DAYS):
    n = n or len(closes)
    idx = pd.DatetimeIndex([pd.Timestamp(d) for d in days[:n]])
    c = pd.Series(closes, index=idx)
    return prices_long(t, pd.DataFrame({"open": c, "high": c, "low": c, "close": c,
                                        "adj_close": (c * pd.Series(factor, index=idx)).round(6),
                                        "volume": volume}))


def _returns(x):
    return pd.Series(x).pct_change(fill_method=None).to_numpy()


@pytest.fixture
def w(tmp_path, monkeypatch):
    return W(tmp_path, monkeypatch)


def _div(k, amount):
    return {"ex": DAYS[k], "kind": "dividend", "amount": amount,
            "text": f"dividend {amount:g}" if amount is not None else "dividend (no amount)"}


def _night(w, t, k, actions, h, book=None, fund=False, since=None):
    """One name's settling on night DAYS[k], recorded as the night records it (jobs._settle_name)."""
    book = book if book is not None else refetch.Book(DAYS[k])
    lines, issues = [], []
    jobs._settle_name(S, w.store, t, DAYS[k], [dict(a) for a in actions], h, book, fund, since, issues,
                      lines.append)
    return book, lines, issues


def _next(book, w, k):
    """The next night's book, carried from this one's record as the saved pack keeps it."""
    nb, lines = refetch.Book(DAYS[k]), []
    refetch.carry(nb, book.record(), w.store, lines.append, S)
    return nb, lines


def _name(w, t="FUND", k=400, amount=0.30, seed=1, start=40.0, scale=4e-3, old_step=None, provider="adjusted",
          hole=0, drop=()):
    """A stored name with closes to DAYS[k] and a payout `amount` ex DAYS[k] (a drop of that size in the raw
    close). `old_step` = (i, f1): a payout already in the stored factor at DAYS[i]. The provider's history: adjusted
    for tonight's payout (or `provider` = "unadjusted"), and, with `hole`, unadjusted for the old payout on the
    `hole` sessions before it."""
    closes = _walk(k + 1, start, scale, seed)
    closes[k] = round(closes[k - 1] - amount, 2)
    f = 1 - amount / closes[k - 1]
    stored = [1.0] * (k + 1)
    if old_step:
        i, f1 = old_step
        stored = [f1 if j < i else 1.0 for j in range(k + 1)]
    w.put(t, closes, [round(c * s, 6) for c, s in zip(closes, stored, strict=True)], drop=drop)
    prov = [s * (f if (j < k and provider == "adjusted") else 1.0) for j, s in enumerate(stored)]
    if old_step and hole:
        i, f1 = old_step
        for j in range(i - hole, i):
            prov[j] /= f1
    return closes, f, _history(t, closes, prov)


# ---------------------------------------------------------------- tonight's payout on the stored rows


def test_a_clean_history_comes_out_as_the_upsert_did_and_records_nothing(w):
    closes, f, h = _name(w)
    book, lines, issues = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert not issues and book.record() == {}, lines
    assert np.allclose(w.adj("FUND"), pd.to_numeric(h["adj_close"]).to_numpy(), rtol=2e-6, atol=0)
    assert "  FUND: payout ex 2026-12-14 applied to 400 stored adjusted closes" in lines


@pytest.mark.parametrize("old_k, f1", [(380, 0.995782), (385, 0.993343)])   # TIP- and XLE-size steps
def test_a_stored_step_is_kept_when_the_history_has_a_hole_there(w, old_k, f1):
    closes, f, h = _name(w, old_step=(old_k, f1), hole=2)
    old = w.adj("FUND")
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    new = w.adj("FUND")
    assert new[:400] == pytest.approx(old[:400] * f, rel=1e-12)       # the old step kept, every row scaled by f
    ro, rn = _returns(old), _returns(new)
    others = [j for j in range(1, 401) if j != 400]
    assert np.allclose(rn[others], ro[others], rtol=0, atol=1e-12)    # only the ex-date's return changes
    got = book.record()["history_differs"]["FUND"]
    assert [x["kind"] for x in got] == ["hole"], lines
    assert got[0]["from"] == str(DAYS[old_k - 2]) and got[0]["to"] == str(DAYS[old_k - 1])


def test_an_nvda_size_payout_is_within_rounding_on_its_night_only(w):
    closes, f, h = _name(w, amount=0.01, start=180.0)
    before = w.files()
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.01)], h)
    assert w.files() == before and not book.held
    e = book.record()["within_rounding"]["FUND"][str(DAYS[400])]
    assert e["step"] < e["floor"], lines
    # The planner's M1: recorded on its own night, never carried.
    nb, _ = _next(book, w, 401)
    assert nb.record() == {} and not nb.due


def test_a_history_with_no_step_on_the_ex_date_night_does_not_lose_the_payout(w):
    """The provider has not adjusted yet: the payout is applied from the list and the raw drop, with a note."""
    closes, f, h = _name(w, provider="unadjusted")
    old = w.adj("FUND")
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert w.adj("FUND")[:400] == pytest.approx(old[:400] * f, rel=1e-12), lines
    e = book.record()["applied"]["FUND"][str(DAYS[400])]
    assert e["notes"] == [dividend.NOT_ADJUSTED] and e["factor"] == pytest.approx(f, abs=1e-10)


def _short(w, amount=0.30, provider="adjusted"):
    """NEW: listed 101 sessions ago, a payout `amount` ex DAYS[400]."""
    closes = _walk(101, 40.0, 4e-3, 5)
    closes[100] = round(closes[99] - amount, 2)
    f = 1 - amount / closes[99]
    days = DAYS[300:401]
    w.put("NEW", closes, closes, volume=1.0, days=days)
    fac = [f if (j < 100 and provider == "adjusted") else 1.0 for j in range(101)]
    return f, _history("NEW", closes, fac, volume=1.0, days=days)


@pytest.mark.parametrize("provider, notes", [("adjusted", [dividend.UNJUDGED]),
                                             ("unadjusted", [dividend.UNJUDGED, dividend.LIST_ONLY])])
def test_fewer_than_a_years_returns_skips_the_large_step_test_with_a_note(w, provider, notes):
    f, h = _short(w, provider=provider)
    book, lines, _ = _night(w, "NEW", 400, [_div(400, 0.30)], h)
    assert book.record()["applied"]["NEW"][str(DAYS[400])]["notes"] == notes, lines
    assert any("no large-step test" in x for x in lines)


def test_a_list_only_payout_above_the_cap_is_held_not_confirmed(w):
    """The planner's M3: from the list alone (no scale, the provider not adjusted), a step above 3% is held."""
    f, h = _short(w, amount=2.0, provider="unadjusted")
    before = w.files()
    book, lines, issues = _night(w, "NEW", 400, [_div(400, 2.0)], h)
    assert w.files() == before and not issues
    assert book.held["NEW"][str(DAYS[400])]["kind"] == refetch.LIST_ONLY_KIND, lines
    held = {}
    book.reasons(held)
    assert held["NEW"] == f"payout not confirmed: list only; held since {DAYS[400]}, night 1"


def test_a_split_fifteen_sessions_back_does_not_stop_tonights_payout(w):
    closes, f, h = _name(w)
    # The stored rows and the history were split two for one 15 sessions back: both factors flat across it.
    w.listed["splits"] = [(DAYS[385], "2.000000/1.000000")]
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert not book.held and np.allclose(w.adj("FUND"), pd.to_numeric(h["adj_close"]), rtol=2e-6), lines
    assert not w.calls                                    # no list is read at night unless R is unexplained


def test_two_payouts_on_one_date_are_applied_as_their_sum(w):
    closes, f, h = _name(w, amount=0.40)
    old = w.adj("FUND")
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30), _div(400, 0.10)], h)
    assert w.adj("FUND")[:400] == pytest.approx(old[:400] * f, rel=1e-12), lines


# ---------------------------------------------------------------- Q6: a payout the night's list gives no amount


def test_a_payout_with_no_amount_anywhere_is_held_and_tried_again_each_night(w):
    closes, f, h = _name(w)
    before = w.files()
    book, lines, _ = _night(w, "FUND", 400, [_div(400, None)], h)
    assert w.files() == before and w.calls == [("div", "FUND.US")]
    assert book.held["FUND"][str(DAYS[400])]["kind"] == refetch.NO_AMOUNT, lines
    # The next night tries again (the planner's Q6): the name's own list now gives the amount.
    nb, carried = _next(book, w, 401)
    assert [a["ex"] for a in nb.due["FUND"]] == [DAYS[400]] and not nb.held, carried
    w.listed["div"] = [(DAYS[400], 0.30)]
    nb, lines, _ = _night(w, "FUND", 401, nb.due["FUND"], h, book=nb)
    assert not nb.held and np.allclose(w.adj("FUND"), pd.to_numeric(h["adj_close"]), rtol=2e-6), lines


def test_the_names_own_list_gives_the_amount_the_nights_list_lacks(w):
    closes, f, h = _name(w)
    w.listed["div"] = [(DAYS[400], 0.30)]
    book, lines, _ = _night(w, "FUND", 400, [_div(400, None)], h)
    assert not book.held and np.allclose(w.adj("FUND"), pd.to_numeric(h["adj_close"]), rtol=2e-6), lines


# ---------------------------------------------------------------- pending: not settled tonight, tried tomorrow


def test_a_payout_with_no_close_on_the_ex_date_waits_and_is_applied_when_it_comes(w):
    closes, f, h = _name(w, drop=(400,))
    before = w.files()
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert w.files() == before and not book.held
    assert book.record()["pending"]["FUND"][str(DAYS[400])]["why"] == refetch.WAIT_EX, lines
    w.put("FUND", closes, closes)                          # the ex-date's row, stored the next night
    nb, _ = _next(book, w, 401)
    nb, lines, _ = _night(w, "FUND", 401, nb.due["FUND"], h, book=nb)
    assert nb.record() == {} and np.allclose(w.adj("FUND"), pd.to_numeric(h["adj_close"]), rtol=2e-6), lines


def test_a_board_only_funds_waiting_payout_is_recorded_in_the_waiting_words(w):
    """D2 for a board-only fund: a payout waiting on its ex-date's row goes in the fund's re-fetch record as the pack
    words it, "waiting", never as a hold."""
    closes, f, h = _name(w, t="XRT", drop=(400,))
    book, lines, issues = _night(w, "XRT", 400, [_div(400, 0.30)], h, fund=True)
    assert book.record() == {} and not issues, lines
    assert w.store.stale_funds(DAYS[400]) == {"XRT": {"since": str(DAYS[400]),
                                                      "reason": refetch.waiting_reason(refetch.WAIT_EX, DAYS[400], 1)}}


def test_a_hole_on_the_session_before_waits_a_night_then_applies_over_the_last_close(w):
    """The planner's ordering rule: no close on the session before the ex-date, the payout waits; still missing
    the next night, it is applied over the last stored close if the factor at R agrees."""
    closes, f, h = _name(w, drop=(399,))
    before = w.files()
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert w.files() == before
    assert book.record()["pending"]["FUND"][str(DAYS[400])]["why"] == refetch.WAIT_BEFORE, lines
    nb, _ = _next(book, w, 401)
    nb, lines, _ = _night(w, "FUND", 401, nb.due["FUND"], h, book=nb)
    e = nb.record()["applied"]["FUND"][str(DAYS[400])]
    assert e["over"] == str(DAYS[398]) and not nb.held, lines
    assert e["factor"] == pytest.approx(1 - 0.30 / closes[398], abs=1e-10)


# ---------------------------------------------------------------- refusals: held, nothing written


def test_a_date_dispute_holds_the_name_and_writes_nothing(w):
    closes, f, h = _name(w)
    rows = w.rows("FUND")
    early = pd.to_datetime(rows["date"]) < pd.Timestamp(DAYS[398])
    rows.loc[early, "adj_close"] = rows.loc[early, "adj_close"] * f      # the step two sessions early
    w.store.upsert_prices(rows)
    before = w.files()
    book, lines, issues = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert book.held["FUND"][str(DAYS[400])]["kind"] == dividend.DATE_DISPUTE, lines
    assert w.files() == before and not issues                       # a refusal is not an issue: the day completes


def test_a_payout_the_raw_closes_do_not_show_is_held(w):
    closes, f, h = _name(w, amount=1.2, scale=2e-3)
    rows = w.rows("FUND")
    rows.loc[pd.to_datetime(rows["date"]) == pd.Timestamp(DAYS[400]), ["close", "adj_close"]] = closes[399]
    w.store.upsert_prices(rows)                           # no drop at the ex-date
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 1.2)], h)
    assert book.held["FUND"][str(DAYS[400])]["kind"] == dividend.EXTREME, lines


def test_a_factor_at_r_the_payout_does_not_explain_is_held_and_the_lists_say_why(w):
    closes, f, h = _name(w)
    h["adj_close"] = h["adj_close"] * 0.9
    w.listed["splits"] = [(DAYS[390], "2.000000/1.000000")]
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    e = book.held["FUND"][str(DAYS[400])]
    assert e["kind"] == dividend.R_UNEXPLAINED, lines
    assert [c[0] for c in w.calls] == ["div", "splits"]   # the only extra calls (the planner's Q1)
    assert "the listed split 2.000000/1.000000" in e["why"]


# ---------------------------------------------------------------- the cross-check


def test_an_older_payout_the_store_lacks_is_named_in_the_record(w):
    closes, f, h = _name(w)
    h.loc[pd.to_datetime(h["date"]) < pd.Timestamp(DAYS[200]), "adj_close"] *= 0.99    # an ADI-like older payout
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert book.record()["history_differs"]["FUND"] == [{"kind": "factor differs", "date": str(DAYS[200]),
                                                         "rows": 200, "ratio": pytest.approx(1 / 0.99, abs=1e-6)}]


def test_a_row_the_history_has_and_the_store_lacks_is_counted_not_inserted(w):
    closes, f, h = _name(w, drop=(100,))
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert book.record()["missing_rows"] == {"FUND": 1}, lines
    assert DAYS[100] not in set(pd.to_datetime(w.rows("FUND")["date"]).dt.date)


# ---------------------------------------------------------------- a same-night second entry (the reviewer's A4)


def test_a_second_entry_on_one_night_writes_nothing_and_records_what_the_first_did(w):
    closes, f, h = _name(w, provider="unadjusted")
    h.loc[pd.to_datetime(h["date"]) < pd.Timestamp(DAYS[200]), "adj_close"] *= 0.99
    first, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    rec = first.record()
    assert set(rec) == {"applied", "history_differs"}, lines
    before = w.files()
    again, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h, book=refetch.Book(DAYS[400], tonight=rec))
    assert w.files() == before and again.record() == rec, lines


# ---------------------------------------------------------------- the hold carried, and its way out


def test_a_hold_is_carried_with_its_nights_counted_and_ends_once_the_factor_carries_it(w):
    closes, f, h = _name(w)
    rows = w.rows("FUND")
    early = pd.to_datetime(rows["date"]) < pd.Timestamp(DAYS[398])
    rows.loc[early, "adj_close"] = rows.loc[early, "adj_close"] * f
    w.store.upsert_prices(rows)
    book, _, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    # A saved day missing between D and D+2 changes nothing: the nights are counted on the calendar.
    nb, lines = _next(book, w, 402)
    assert nb.held["FUND"][str(DAYS[400])]["nights"] == 3 and not nb.due
    assert lines == [f"  still held, payout not applied: FUND ex {DAYS[400]} (night 3)"]
    held = {}
    nb.reasons(held)
    assert held == {"FUND": f"payout not applied: date dispute; held since {DAYS[400]}, night 3"}
    # The way out (mca dividend by hand): the payout's step put into the stored factor at the ex-date.
    rows = w.rows("FUND")
    fix = pd.to_datetime(rows["date"]) < pd.Timestamp(DAYS[400])
    rows.loc[fix, "adj_close"] = pd.to_numeric(rows.loc[fix, "close"]) * f
    w.store.upsert_prices(rows)
    last, lines = _next(nb, w, 403)
    assert last.record() == {} and not last.due
    assert lines == [f"  FUND ex {DAYS[400]}: the held payout is now in the stored factor; no longer held"]


def _two(w, gap, a1=0.25, a2=0.30, between=None):
    """FUND with two payouts the store lacks, ex DAYS[400 - gap] and DAYS[400] (raw drops of their sizes), and the
    provider's history adjusted for both (or, `between`, a factor between them that the second does not explain)."""
    k, e1 = 400, 400 - gap
    closes = _walk(k + 1, 40.0, 4e-3, 7)
    closes[e1] = round(closes[e1 - 1] - a1, 2)
    for j in range(e1 + 1, k):
        closes[j] = round(closes[j - 1] * (1 + 1e-3 * ((j % 3) - 1)), 2)
    closes[k] = round(closes[k - 1] - a2, 2)
    f1, f2 = 1 - a1 / closes[e1 - 1], 1 - a2 / closes[k - 1]
    w.put("FUND", closes, closes)
    g = between if between is not None else f2
    prov = [f1 * g if j < e1 else (g if j < k else 1.0) for j in range(k + 1)]
    return closes, f1, f2, _history("FUND", closes, prov)


@pytest.mark.parametrize("gap", [3, 21])          # three sessions apart, and about a month
def test_two_payouts_due_at_once_are_applied_oldest_first_in_one_write(w, gap, monkeypatch):
    # The planner and the reviewer (12-23): with both missing from the store, the factor at R before both carries
    # both, so each alone is "not explained"; together, oldest to newest, they are, and they are written once.
    closes, f1, f2, h = _two(w, gap)
    old = w.adj("FUND")
    writes = []
    real = w.store.upsert_prices
    monkeypatch.setattr(w.store, "upsert_prices", lambda df: (writes.append(len(df)), real(df))[1])
    book, lines, issues = _night(w, "FUND", 400, [_div(400 - gap, 0.25), _div(400, 0.30)], h)
    new = w.adj("FUND")
    e1 = 400 - gap
    assert not book.held and not issues, lines
    assert new[:e1] == pytest.approx(old[:e1] * f1 * f2, rel=1e-12)
    assert new[e1:400] == pytest.approx(old[e1:400] * f2, rel=1e-12)
    assert new[400:] == pytest.approx(old[400:], rel=0)
    assert len(writes) == 1, writes
    assert f"  FUND: payouts ex {DAYS[e1]}, {DAYS[400]} applied to 400 stored adjusted closes in one write" in lines
    assert any("the 2 payouts' 1 / f" in x and x.endswith(": explained") for x in lines), lines


def test_two_payouts_due_at_once_one_refused_holds_both_and_writes_nothing(w):
    closes, f1, f2, h = _two(w, 3, between=0.99)
    before = w.files()
    book, lines, _ = _night(w, "FUND", 400, [_div(397, 0.25), _div(400, 0.30)], h)
    assert w.files() == before, lines
    assert set(book.held["FUND"]) == {str(DAYS[397]), str(DAYS[400])}
    assert {e["kind"] for e in book.held["FUND"].values()} == {dividend.R_UNEXPLAINED}
    assert any("so none of them is written" in x for x in lines), lines


def _applied_with_a_step_near(w, own_lists):
    """FUND's payout ex DAYS[400] already in the stored factor, with a real earlier payout (0.20) ex DAYS[397] in
    it too, which tonight's list does not name (it was listed on its own night); the name's own list names it or
    not as `own_lists`."""
    closes, f, h = _name(w)
    f0 = 1 - 0.20 / closes[396]
    rows = w.rows("FUND")
    d = pd.to_datetime(rows["date"])
    rows.loc[d < pd.Timestamp(DAYS[400]), "adj_close"] *= f
    rows.loc[d < pd.Timestamp(DAYS[397]), "adj_close"] *= f0
    w.store.upsert_prices(rows)
    if own_lists:
        w.listed["div"] = [(DAYS[397], 0.20), (DAYS[400], 0.30)]
    return h


def test_a_step_near_the_ex_date_is_read_against_the_names_own_list_before_it_refuses(w):
    h = _applied_with_a_step_near(w, own_lists=True)
    before = w.files()
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert not book.held and w.files() == before, lines
    assert any(x.startswith("FUND: already applied:") for x in lines)
    assert ("div", "FUND.US") in w.calls


def test_a_step_near_the_ex_date_no_list_names_holds_the_name(w):
    h = _applied_with_a_step_near(w, own_lists=False)
    before = w.files()
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert book.held["FUND"][str(DAYS[400])]["kind"] == dividend.NOT_FLAT, lines
    assert w.files() == before


def test_no_adjusted_close_at_the_ex_date_waits_rather_than_holds(w):
    # The reviewer (12-23): a missing value is A2's pending case, not an extreme return.
    closes, f, h = _name(w)
    rows = w.rows("FUND")
    rows.loc[pd.to_datetime(rows["date"]) == pd.Timestamp(DAYS[400]), "adj_close"] = np.nan
    w.store.upsert_prices(rows)
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert not book.held, lines
    assert book.pending["FUND"][str(DAYS[400])]["why"] == refetch.WAIT_EX


def test_the_reviewers_kinds_are_apart():
    kinds = [dividend.NOT_READ, dividend.SPLIT_NEAR, dividend.BAD_REF, dividend.NO_CLOSE, dividend.EXTREME,
             dividend.NOT_FLAT]
    assert len(set(kinds)) == len(kinds)


def test_a_lone_odd_row_does_not_end_a_hold(w):
    # The planner's D3: a hold ends through dividend.carried, the one test, so an odd row at D-1 that steps by the
    # payout's size into D (the G5 blind spot) does not end it.
    closes, f, h = _name(w)
    rows = w.rows("FUND")
    early = pd.to_datetime(rows["date"]) < pd.Timestamp(DAYS[398])
    rows.loc[early, "adj_close"] = rows.loc[early, "adj_close"] * f
    w.store.upsert_prices(rows)
    book, _, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert book.held["FUND"][str(DAYS[400])]["kind"] == dividend.DATE_DISPUTE
    rows = w.rows("FUND")
    d = pd.to_datetime(rows["date"])
    rows.loc[early, "adj_close"] = pd.to_numeric(rows.loc[early, "close"])          # the dispute's step gone ...
    rows.loc[d == pd.Timestamp(DAYS[399]), "adj_close"] = pd.to_numeric(rows.loc[d == pd.Timestamp(DAYS[399]),
                                                                                 "close"]) * f   # ... one odd row
    w.store.upsert_prices(rows)
    nb, lines = _next(book, w, 401)
    assert str(DAYS[400]) in nb.held["FUND"], lines


def test_every_payout_reason_the_code_can_produce_starts_with_the_one_prefix_constant():
    # The planner's D5 (12-23): kinds are told apart by the reason's fixed words, kept in one constant that the
    # writer and every reader use.
    from mca import industries
    from mca.stats import quality
    held = [dividend.DATE_DISPUTE, dividend.AMOUNT_DISPUTE, dividend.EXTREME, dividend.R_UNEXPLAINED,
            dividend.ROWS_CHECK, dividend.NOT_READ, dividend.NOT_FLAT, dividend.NO_SCALE, refetch.NO_AMOUNT,
            refetch.LIST_ONLY_KIND, refetch.SPLIT_DIFFERS]
    waits = [refetch.WAIT_EX, refetch.WAIT_BEFORE, refetch.WAIT_FETCH]
    why = [refetch.reason(k, DAYS[1], 2) for k in held] + [refetch.waiting_reason(x, DAYS[1], 2) for x in waits]
    why.append(refetch.reason(refetch.SPLIT_DIFFERS, DAYS[1], 2, "stored step 1 at the ex-date and 0.5 on "
                                                                 f"{DAYS[0]}, listed 0.5 (split 2)"))
    for r in why:
        assert r.startswith(quality.PAYOUT_PREFIXES) and refetch.is_payout_reason(r), r
        assert quality.reason_keys(r)[0] in ("payout_not_applied", "payout_not_confirmed"), r
        assert industries.held_drivers({"USO": r}) == {"oil": f"driver held back, USO: {r}"}, r
    assert refetch.reason(refetch.LIST_ONLY_KIND, DAYS[1], 1).startswith(quality.CONFIRM_PREFIX)
    assert not refetch.is_payout_reason(jobs.REFETCH_FAILED)


HOLD_KINDS = (dividend.DATE_DISPUTE, dividend.AMOUNT_DISPUTE, dividend.EXTREME, dividend.R_UNEXPLAINED,
              dividend.ROWS_CHECK, dividend.NOT_READ, dividend.NOT_FLAT, dividend.NO_SCALE, dividend.SPLIT_NEAR,
              dividend.BAD_REF, dividend.NO_CLOSE, refetch.NO_AMOUNT, refetch.LIST_ONLY_KIND, refetch.SPLIT_DIFFERS,
              refetch.SPLIT_UNSHOWN)
WAIT_KINDS = (refetch.WAIT_EX, refetch.WAIT_BEFORE, refetch.WAIT_FETCH)
NUMBERED_WHY = "listed split 2: raw return -0.4% (z -1.1), stored step 0.9 at the ex-date and 0.5 on 2025-06-03"


@pytest.mark.parametrize("kind", [*HOLD_KINDS, "a kind added later"])
def test_every_held_reason_in_the_pack_is_fixed_words_with_no_number_but_its_date_and_night(kind):
    """U-B1c (the planner, 14:13Z): the reason a pack name is held back with reaches the model, so for every kind,
    one added later among them, it is the prefix, the kind, a date and a night count, and holds no other digit,
    whatever `why` the hold has."""
    import re

    from mca.stats import quality

    book = refetch.Book(DAYS[402])
    book.since[("ZZZ", str(DAYS[400]))] = str(DAYS[400])
    book.hold("ZZZ", {"ex": DAYS[400], "kind": "split", "amount": 2.0}, kind, why=NUMBERED_WHY)
    held = {}
    book.reasons(held)
    prefix = "|".join(re.escape(x) for x in (quality.PAYOUT_PREFIX, quality.CONFIRM_PREFIX))
    m = re.fullmatch(rf"({prefix}): (.+); held since (\d{{4}}-\d{{2}}-\d{{2}}), night (\d+)", held["ZZZ"])
    assert m and m.group(2) == kind and m.group(3) == str(DAYS[400]), held
    assert not re.search(r"\d", held["ZZZ"].replace(m.group(3), "").replace(f"night {m.group(4)}", "")), held
    assert book.record()["held"]["ZZZ"][str(DAYS[400])]["why"] == NUMBERED_WHY        # kept in the record


@pytest.mark.parametrize("why", WAIT_KINDS)
def test_every_waiting_reason_in_the_pack_is_fixed_words_with_no_number_but_its_date_and_night(why):
    import re

    book = refetch.Book(DAYS[402])
    book.since[("ZZZ", str(DAYS[401]))] = str(DAYS[401])
    book.wait("ZZZ", {"ex": DAYS[401], "kind": "dividend", "amount": 0.6789}, why)
    held = {}
    book.reasons(held)
    m = re.fullmatch(rf"{re.escape(refetch.PAYOUT_PREFIX)}: waiting, (.+); since (\d{{4}}-\d{{2}}-\d{{2}}), "
                     r"night (\d+)", held["ZZZ"])
    assert m and m.group(1) == why and m.group(2) == str(DAYS[401]), held
    assert not re.search(r"\d", held["ZZZ"].replace(m.group(2), "").replace(f"night {m.group(3)}", "")), held


def test_a_payout_waiting_on_its_ex_date_or_before_holds_the_name(w):
    # The planner's D2 (12-23): the name's return tonight can span the payout's drop, so it is held, visibly.
    closes, f, h = _name(w, drop=(400,))
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    held = {}
    book.reasons(held)
    assert held == {"FUND": f"payout not applied: waiting, {refetch.WAIT_EX}; since {DAYS[400]}, night 1"}, lines
    book.pending["FUND"][str(DAYS[402])] = book.pending["FUND"].pop(str(DAYS[400]))     # a later ex-date: not yet
    held = {}
    book.reasons(held)
    assert held == {}


# ---------------------------------------------------------------- a split


def test_a_late_row_from_before_xles_split_goes_in_on_the_split_basis(tmp_path, monkeypatch):
    """The planner's D1 rule on the provider's real split shape: XLE's 2-for-1 ex 2025-12-05, raw closes 92.22 on
    12-04 to 45.92 on 12-05, not split-adjusted, adjusted closes straight through (the planner's prices run
    51236442796; the other closes here are made up). The stored rows carry the split; the 12-03 row comes late at
    its own day's raw close. It goes in at that close times the stored factor on 12-02, 0.5, so its one-day
    returns on the adjusted closes are the raw closes' own, and the raw close is kept as served."""
    store = CacheStore(tmp_path / "cache")
    d1, x, d3, ex, day = (date(2025, 12, 2), date(2025, 12, 3), date(2025, 12, 4), date(2025, 12, 5),
                          date(2025, 12, 8))
    raw = {d1: 92.00, d3: 92.22, ex: 45.92}
    adj = {d1: 46.00, d3: 46.11, ex: 45.92}
    store.upsert_prices(pd.DataFrame([{"ticker": "XLE", "date": pd.Timestamp(d), "open": raw[d], "high": raw[d],
                                       "low": raw[d], "close": raw[d], "adj_close": adj[d], "volume": 1e6,
                                       "source": "eodhd"} for d in raw]))
    served = {d1: 92.00, x: 91.50}

    def history(sym, key, start=None, end=None):
        assert sym == "XLE.US" and (str(start), str(end)) == (str(d1), str(x))
        return pd.DataFrame({c: [served[d1], served[x]] for c in ("open", "high", "low", "close")}
                            | {"adj_close": [served[d1] / 2, served[x] / 2], "volume": [1e6, 1e6]},
                            index=pd.to_datetime([d1, x]))

    monkeypatch.setattr(eodhd, "history", history)
    monkeypatch.setattr(store, "load_pack", lambda d: None)
    book = refetch.Book(day)
    book.late_ex["XLE"] = {x}
    lines = []
    rows, got = jobs.late_closes(S, store, day, lines.append, book)
    assert got == {} and book.late_rows == {"XLE": [str(x)]} and len(rows) == 1, lines
    r = rows[0].iloc[0]
    assert r["close"] == 91.50 and r["adj_close"] == pytest.approx(91.50 * 0.5, rel=1e-12)
    assert r["adj_close"] / adj[d1] == pytest.approx(91.50 / 92.00, rel=1e-12)
    assert adj[d3] / r["adj_close"] == pytest.approx(92.22 / 91.50, rel=1e-12)
    assert not book.differs and f"  {x} closes the payout waited for, inserted now: XLE" in lines


def test_a_second_entry_keeps_the_first_entrys_late_rows():
    """The rows a payout waited for are stored by the first entry, so a second entry on the night finds them stored
    and inserts none: its record keeps the first entry's late_rows, as it keeps `applied`."""
    book = refetch.Book(DAYS[401])
    book.tonight = {"late_rows": {"FUND": [str(DAYS[398])]}}
    assert book.record() == {"late_rows": {"FUND": [str(DAYS[398])]}}
    book.late_rows = {"FUND": [str(DAYS[399])], "XLE": [str(DAYS[397])]}
    assert book.record()["late_rows"] == {"FUND": [str(DAYS[398]), str(DAYS[399])], "XLE": [str(DAYS[397])]}


def _split(w, hole_at=None, in_history=True, payout=None, drop=()):
    """A name split two for one tonight (DAYS[400]), in the provider's real shape (XLE ex 2025-12-05, the planner's
    prices run 51236442796): the raw closes are not split-adjusted, so they halve at the ex-date, in the store as
    in the history, and the history's adjusted closes before it are halved. With `hole_at`: an older payout (0.99)
    at DAYS[hole_at] that the stored rows carry and the provider's history leaves out on the two sessions before
    it (a hole). Without `in_history`, the provider's history does not show the split yet. `payout`: one paid ex
    the same date, in the raw close's drop and in the history's factor."""
    closes = _walk(401, 80.0, 4e-3, 7)
    closes[400:] = [round(c / 2, 2) for c in closes[400:]]
    if payout:
        closes[400] = round(closes[400] - payout, 2)
    stored = [0.99 if (hole_at is not None and j < hole_at) else 1.0 for j in range(401)]
    w.put("SPL", closes, [round(c * x, 6) for c, x in zip(closes, stored, strict=True)], drop=drop)
    k = 0.5 * (1 - payout / closes[399]) if payout else 0.5      # 1 / basis.implied_ratio of the two
    fac = [x * (k if (j < 400 and in_history) else 1.0) for j, x in enumerate(stored)]    # the provider's basis
    if hole_at is not None:
        fac[hole_at - 2] = fac[hole_at - 1] = k if in_history else 1.0
    return closes, stored, _history("SPL", closes, fac)


SPLIT = {"ex": DAYS[400], "kind": "split", "amount": 2.0, "text": "split 2.000000/1.000000"}


def test_a_clean_split_night_writes_the_history_in_full(w):
    closes, stored, h = _split(w)
    book, lines, _ = _night(w, "SPL", 400, [SPLIT], h)
    assert np.allclose(w.adj("SPL"), pd.to_numeric(h["adj_close"]).to_numpy()), lines
    assert book.record()["applied"]["SPL"][str(DAYS[400])] == {"kind": "split", "ratio": 2.0, "factor": 0.5,
                                                               "how": "history"}


def test_a_split_night_with_a_hole_elsewhere_still_applies_the_split_to_the_kept_rows(w):
    closes, stored, h = _split(w, hole_at=390)
    book, lines, _ = _night(w, "SPL", 400, [SPLIT], h)
    rec = book.record()
    assert rec["applied"]["SPL"][str(DAYS[400])]["how"] == "kept rows, volume from the history", lines
    assert [x["kind"] for x in rec["history_differs"]["SPL"]] == ["hole"]
    got = w.rows("SPL")
    assert pd.to_numeric(got["adj_close"]).to_numpy()[:400] == pytest.approx(
        np.round(np.array(closes[:400]) * stored[:400], 6) / 2, rel=1e-12)
    assert pd.to_numeric(got["close"]).to_numpy()[:400] == pytest.approx(np.array(closes[:400]))   # not split


def test_a_split_the_history_does_not_show_goes_onto_the_kept_rows(w):
    """The planner: the split path must find the split's step in the history; otherwise the split's factor goes
    onto the kept rows' adjusted closes, and nothing is taken from the history."""
    closes, stored, h = _split(w, in_history=False)
    book, lines, _ = _night(w, "SPL", 400, [SPLIT], h)
    e = book.record()["applied"]["SPL"][str(DAYS[400])]
    assert e["how"] == "kept rows; the history has no step at the split", lines
    got = w.rows("SPL")
    assert pd.to_numeric(got["adj_close"]).to_numpy()[:400] == pytest.approx(np.array(closes[:400]) / 2, rel=1e-12)
    assert pd.to_numeric(got["close"]).to_numpy()[:400] == pytest.approx(np.array(closes[:400]))


def test_a_split_with_no_close_on_the_ex_date_waits(w):
    closes = _walk(400, 80.0, 4e-3, 7)
    w.put("SPL", closes, closes)
    before = w.files()
    book, lines, _ = _night(w, "SPL", 400, [SPLIT], _history("SPL", [c / 2 for c in closes], [1.0] * 400))
    assert w.files() == before
    assert book.record()["pending"]["SPL"][str(DAYS[400])]["why"] == refetch.WAIT_EX, lines


def _factor(w, t):
    r = w.rows(t)
    return (pd.to_numeric(r["adj_close"]) / pd.to_numeric(r["close"])).to_numpy(dtype=float)


@pytest.mark.parametrize("in_history", [True, False])
def test_a_split_already_in_the_stored_factor_is_never_applied_again(w, in_history):
    """The reviewer's 1 (12-23): the stored rows decide, not tonight's record. A second night on the split, with no
    record of the first (a fund's, which no record keeps, or an entry whose day was not saved), finds the stored
    factor stepping by the split at its ex-date and writes nothing."""
    closes, stored, h = _split(w, in_history=in_history)
    _night(w, "SPL", 400, [SPLIT], h)
    once = w.files()
    f = _factor(w, "SPL")
    assert f[399] / f[400] == pytest.approx(0.5, rel=1e-6)
    book, lines, _ = _night(w, "SPL", 400, [SPLIT], h)
    assert w.files() == once, lines
    assert book.record()["applied"]["SPL"][str(DAYS[400])] == {"kind": "split", "ratio": 2.0, "factor": 0.5,
                                                               "how": "already in the stored factor"}
    assert f"  SPL: the split ex {DAYS[400]} is already in the stored factor (1 / 2); nothing written" in lines


def test_a_split_and_a_payout_on_one_date_are_applied_once_together(w):
    closes, stored, h = _split(w, payout=0.80)
    acts = [SPLIT, _div(400, 0.80)]
    book, lines, _ = _night(w, "SPL", 400, acts, h)
    f = _factor(w, "SPL")
    assert f[399] / f[400] == pytest.approx(0.5 * (1 - 0.80 / closes[399]), rel=1e-6), lines
    once = w.files()
    book, lines, _ = _night(w, "SPL", 400, acts, h)
    assert w.files() == once and not book.held, lines
    assert book.record()["applied"]["SPL"][str(DAYS[400])]["how"] == "already in the stored factor"


def test_a_split_whose_stored_factor_steps_otherwise_is_held_and_nothing_is_written(w):
    closes, stored, h = _split(w)
    rows = w.rows("SPL")
    early = pd.to_datetime(rows["date"]) < pd.Timestamp(DAYS[400])
    rows.loc[early, "adj_close"] = pd.to_numeric(rows.loc[early, "adj_close"]) * 0.9
    w.store.upsert_prices(rows)
    before = w.files()
    book, lines, _ = _night(w, "SPL", 400, [SPLIT], h)
    assert w.files() == before, lines
    e = book.held["SPL"][str(DAYS[400])]
    assert e["kind"] == refetch.SPLIT_DIFFERS and e["actions"] == [{"kind": "split", "amount": 2.0}]
    assert e["why"] == "stored step 0.9 at the ex-date, listed 0.5 (split 2)"       # both numbers, the planner's (g)
    assert (f"  SPL: the split ex {DAYS[400]} not applied: {e['why']}; nothing written; held for a repair by hand "
            "(mca rebase)") in lines
    held_back = {}
    book.reasons(held_back)
    assert held_back == {"SPL": refetch.reason(refetch.SPLIT_DIFFERS, DAYS[400], 1)}     # fixed words (U-B1c)
    assert book.record()["held"]["SPL"][str(DAYS[400])]["why"] == e["why"]


def test_a_fund_whose_split_step_is_not_as_listed_is_not_ok_with_the_payout_prefix_and_both_numbers(w):
    """The planner's (g) 3 (12-23): a board-only fund held so is not ok, its reason in the fixed words with the
    stored and the listed step; nothing written."""
    closes, stored, h = _split(w)
    rows = w.rows("SPL")
    early = pd.to_datetime(rows["date"]) < pd.Timestamp(DAYS[400])
    rows.loc[early, "adj_close"] = pd.to_numeric(rows.loc[early, "adj_close"]) * 0.9
    w.store.upsert_prices(rows)
    before = w.rows("SPL")
    _night(w, "SPL", 400, [SPLIT], h, fund=True, since=str(DAYS[400]))
    pd.testing.assert_frame_equal(w.rows("SPL"), before)
    why = "stored step 0.9 at the ex-date, listed 0.5 (split 2)"
    got = w.store.stale_funds(DAYS[400])["SPL"]["reason"]
    assert got == refetch.reason(refetch.SPLIT_DIFFERS, DAYS[400], 1, why) and refetch.is_payout_reason(got)
    assert got == f"payout not applied: split step not as listed ({why}); held since {DAYS[400]}, night 1"


def test_a_reverse_split_at_two_decimals_reads_as_applied_by_its_relative_step():
    """The reviewer's addition 1 (12-23, adopted by the planner): close 1.23 before a 1-for-10 reverse split, the
    adjusted closes at two decimals. q = 12.34 / 1.23 = 10.0325 is 0.0033 from the listed 10 in relative terms,
    against a rounding tolerance of 0.0053: applied. The absolute difference, 0.0325, is over the tolerance."""
    rows = pd.DataFrame({"date": DAYS[:2], "adj_close": [12.34, 12.30], "close": [1.23, 12.30]})
    sc = refetch.split_state(rows, DAYS[1], [{"ex": DAYS[1], "kind": "split", "amount": 0.1}])
    tol = dividend.step_tolerance(12.34, 1.23, 12.30, 12.30)
    assert sc.verdict == dividend.ALREADY and sc.q == pytest.approx(10.0325, abs=1e-4) and sc.want == 10.0
    assert abs(sc.q * 0.1 - 1) == pytest.approx(0.0033, abs=1e-4) and tol == pytest.approx(0.0053, abs=1e-4)
    assert abs(sc.q - sc.want) > tol


def _split_alone(w, payout):
    """SPL split ex DAYS[400] with a payout the same date, the stored rows carrying the split alone."""
    closes, stored, h = _split(w, payout=payout)
    rows = w.rows("SPL")
    early = pd.to_datetime(rows["date"]) < pd.Timestamp(DAYS[400])
    rows.loc[early, "adj_close"] = pd.to_numeric(rows.loc[early, "adj_close"]) / 2
    w.store.upsert_prices(rows)
    return closes, h


def test_a_split_stored_without_a_payout_above_rounding_is_held(w):
    """The planner's (h) 2 (12-23), one side: the payout's step (0.80 on about 80, a percent) is above rounding,
    so the split alone is neither the listed step nor flat: held, nothing written."""
    closes, h = _split_alone(w, 0.80)
    before = w.files()
    book, lines, _ = _night(w, "SPL", 400, [SPLIT, _div(400, 0.80)], h)
    assert w.files() == before, lines
    e = book.held["SPL"][str(DAYS[400])]
    assert e["kind"] == refetch.SPLIT_DIFFERS
    want = 0.5 * (1 - 0.80 / closes[399])
    assert e["why"] == f"stored step 0.5 at the ex-date, listed {want:.6g} (split 2, dividend 0.8)"
    assert "within_rounding" not in book.record()


def test_a_split_stored_without_a_payout_within_rounding_reads_as_applied_and_the_payout_as_within(w):
    """The planner's (h) 2 (12-23), the other side: a payout whose step is within the row's rounding cannot be
    told apart, so the split alone reads as applied, nothing is written, and the payout is recorded under
    within_rounding."""
    closes, h = _split_alone(w, 0.004)
    rows = dividend.stored_rows(w.store, "SPL")
    vals = [float(rows.at[k, c]) for k in (399, 400) for c in ("adj_close", "close")]
    step, tol = 0.004 / closes[399], dividend.step_tolerance(*vals)
    assert step <= tol
    before = w.files()
    book, lines, _ = _night(w, "SPL", 400, [SPLIT, _div(400, 0.004)], h)
    assert w.files() == before and not book.held, lines
    rec = book.record()
    assert rec["applied"]["SPL"][str(DAYS[400])]["how"] == "already in the stored factor"
    assert rec["within_rounding"]["SPL"][str(DAYS[400])] == {"step": round(step, 8), "floor": round(tol, 8)}


def _rsplit(w):
    """RSP reverse split one for ten tonight (DAYS[400]) near a dollar (the reviewer's price, 12-23): raw closes at
    two decimals, about 1.23 before the ex-date and ten times that from it, in the store as in the history, whose
    adjusted closes before it are ten times the unrounded price, rounded to two decimals."""
    p = _walk(401, 1.23, 4e-3, 11)
    p = [x * (1 + 0.003 * ((j % 3) - 1)) for j, x in enumerate(p)]      # off the cent, so the rounding differs
    closes = [round(x, 2) for x in p[:400]] + [round(10 * x, 2) for x in p[400:]]
    w.put("RSP", closes, closes)
    idx = pd.DatetimeIndex([pd.Timestamp(d) for d in DAYS[:401]])
    c = pd.Series(closes, index=idx)
    adj = pd.Series([round(10 * x, 2) for x in p[:400]] + closes[400:], index=idx)
    return closes, prices_long("RSP", pd.DataFrame({"open": c, "high": c, "low": c, "close": c, "adj_close": adj,
                                                    "volume": 1000.0}))


RSPLIT = {"ex": DAYS[400], "kind": "split", "amount": 0.1, "text": "split 1.000000/10.000000"}


def _kind(w, kind):
    """(ticker, actions, history) of one action kind ex DAYS[400], the stored rows not carrying it yet."""
    if kind == "payout":
        return ("FUND", [_div(400, 0.30)], _name(w)[2])
    if kind == "two payouts":
        return ("FUND", [_div(400, 0.20), _div(400, 0.30)], _name(w, amount=0.50)[2])
    if kind == "split 2-for-1":
        return ("SPL", [SPLIT], _split(w)[2])
    if kind == "split and payout":
        return ("SPL", [SPLIT, _div(400, 0.80)], _split(w, payout=0.80)[2])
    return ("RSP", [RSPLIT], _rsplit(w)[1])


@pytest.mark.parametrize("who", ["pack name, its record kept", "pack name, no record kept", "board-only fund"])
@pytest.mark.parametrize("kind", ["payout", "two payouts", "split 2-for-1", "split and payout",
                                  "reverse split 1-for-10"])
def test_every_action_kind_settled_twice_on_one_night_leaves_the_rows_of_one_settling(w, kind, who):
    """The planner (12-23, the reviewer's 1 being a regression of the live code's safe-to-repeat behaviour): every
    action kind, settled a second time on its night, leaves the stored rows as one settling left them, for a pack
    name whose first entry's record was saved (the record decides), one whose record was not (the stored rows
    decide), and a board-only fund (no record is ever kept). The reverse split's stored step after the first
    settling is off the listed 10 by more than its rounding in absolute terms: the relative comparison decides."""
    t, acts, h = _kind(w, kind)
    fund = who == "board-only fund"
    before = w.rows(t)
    book, lines, _ = _night(w, t, 400, acts, h, fund=fund, since=str(DAYS[400]) if fund else None)
    once = w.rows(t)
    f = _factor(w, t)
    assert not np.allclose(pd.to_numeric(once["adj_close"]), pd.to_numeric(before["adj_close"])), lines   # applied
    if kind == "reverse split 1-for-10":
        rows = dividend.stored_rows(w.store, t)
        tol = dividend.step_tolerance(*[float(rows.at[k, c]) for k in (399, 400) for c in ("adj_close", "close")])
        assert abs(f[399] / f[400] - 10.0) > tol and abs(f[399] / f[400] * 0.1 - 1.0) <= tol, lines
    again = refetch.Book(DAYS[400])
    if who == "pack name, its record kept":
        again.tonight = book.record()
    book2, lines2, issues = _night(w, t, 400, acts, h, book=again, fund=fund, since=str(DAYS[400]) if fund else None)
    pd.testing.assert_frame_equal(w.rows(t), once)
    assert not issues and not book2.held and not book2.pending, lines2
    if fund:
        assert w.store.stale_funds(DAYS[401]) == {}, lines2


# ---------------------------------------------------------------- every action of one date (the reviewer's 2)


def _pair_waiting(w, provider):
    """FUND's payouts 0.20 and 0.30 ex DAYS[400], its ex-date row not stored on night 400, so both wait; then the
    row is stored. Returns the stored closes, the factor of the two, the history and night 400's book."""
    closes, f, h = _name(w, amount=0.50, provider=provider, drop=(400,))
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.20), _div(400, 0.30)], h)
    assert book.pending["FUND"][str(DAYS[400])]["actions"] == [{"kind": "dividend", "amount": 0.20},
                                                              {"kind": "dividend", "amount": 0.30}], lines
    w.put("FUND", closes, closes)
    return closes, f, h, book


@pytest.mark.parametrize("provider", ["unadjusted", "adjusted"])
def test_two_payouts_on_one_date_waiting_are_carried_and_applied_together(w, provider):
    closes, f, h, book = _pair_waiting(w, provider)
    old = w.adj("FUND")
    nb, carried = _next(book, w, 401)
    assert [a["amount"] for a in nb.due["FUND"]] == [0.20, 0.30], carried
    nb, lines, _ = _night(w, "FUND", 401, nb.due["FUND"], h, book=nb)
    assert not nb.held and not nb.pending, lines
    assert w.adj("FUND")[:400] == pytest.approx(old[:400] * (1 - 0.50 / closes[399]), rel=1e-9)


def test_a_split_and_a_payout_on_one_date_waiting_are_carried_and_applied_together(w):
    closes, stored, h = _split(w, payout=0.80, drop=(400,))
    book, lines, _ = _night(w, "SPL", 400, [SPLIT, _div(400, 0.80)], h)
    assert [a["kind"] for a in book.pending["SPL"][str(DAYS[400])]["actions"]] == ["split", "dividend"], lines
    w.put("SPL", closes, closes)
    nb, _ = _next(book, w, 401)
    nb, lines, _ = _night(w, "SPL", 401, nb.due["SPL"], h, book=nb)
    f = _factor(w, "SPL")
    assert f[399] / f[400] == pytest.approx(0.5 * (1 - 0.80 / closes[399]), rel=1e-6), lines
    assert not nb.held and not nb.pending


def test_a_held_pair_ends_once_the_stored_factor_carries_both(w):
    closes, f, h = _name(w, amount=0.50)
    rows = w.rows("FUND")
    early = pd.to_datetime(rows["date"]) < pd.Timestamp(DAYS[398])
    rows.loc[early, "adj_close"] = rows.loc[early, "adj_close"] * f            # a step no list names: a dispute
    w.store.upsert_prices(rows)
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.20), _div(400, 0.30)], h)
    assert book.held["FUND"][str(DAYS[400])]["kind"] == dividend.DATE_DISPUTE, lines
    rows = w.rows("FUND")
    fix = pd.to_datetime(rows["date"]) < pd.Timestamp(DAYS[400])
    rows.loc[fix, "adj_close"] = pd.to_numeric(rows.loc[fix, "close"]) * f    # mca dividend --write, the sum
    w.store.upsert_prices(rows)
    nb, lines = _next(book, w, 401)
    assert not nb.held and not nb.due, lines
    assert lines == [f"  FUND ex {DAYS[400]}: the held payout is now in the stored factor; no longer held"]


# ---------------------------------------------------------------- a hold's end (the reviewer's 4 and 5)


@pytest.mark.parametrize("own_lists", [True, False])
def test_a_hold_beside_a_real_payout_stored_near_it_ends_once_the_held_payout_is_written(w, own_lists):
    """The reviewer's 4: a real payout of 0.5% stored three sessions before a held one reads as a step near it,
    so the hold's end reads the name's own list first, as the guarded path does; one no list names keeps it."""
    closes, f, h = _name(w)
    rows = w.rows("FUND")
    d = pd.to_datetime(rows["date"])
    rows.loc[d < pd.Timestamp(DAYS[397]), "adj_close"] = rows.loc[d < pd.Timestamp(DAYS[397]), "adj_close"] * 0.995
    w.store.upsert_prices(rows)
    book = refetch.Book(DAYS[400])
    book.hold("FUND", [_div(400, 0.30)], dividend.EXTREME)
    rows = w.rows("FUND")
    d = pd.to_datetime(rows["date"])
    rows.loc[d < pd.Timestamp(DAYS[400]), "adj_close"] = rows.loc[d < pd.Timestamp(DAYS[400]), "adj_close"] * f
    w.store.upsert_prices(rows)                                          # mca dividend --write, after night 1
    if own_lists:
        w.listed["div"] = [(DAYS[397], round(0.005 * closes[396], 6)), (DAYS[400], 0.30)]
    nb, lines = _next(book, w, 405)
    assert ("div", "FUND.US") in w.calls
    if own_lists:
        assert not nb.held, lines
        return
    assert nb.held["FUND"][str(DAYS[400])]["nights"] == 6, lines


@pytest.mark.parametrize("agrees", [True, False])
def test_a_past_day_hold_no_list_names_ends_once_tonights_history_agrees(w, agrees):
    """The reviewer's 5: a run for a past day holds a name no list names when its history steps on a date no list
    names; with no amount that hold is ended by tonight's history agreeing with the stored rows at every such
    date, and kept while it does not."""
    closes = _walk(401, 40.0, 4e-3, 3)
    w.put("FUND", closes, closes)
    h = _history("FUND", closes, [0.99 if (not agrees and j < 300) else 1.0 for j in range(401)])
    book = refetch.Book(DAYS[399])
    book.hold("FUND", [{"ex": DAYS[399], "kind": "dividend", "amount": None}], dividend.DATE_DISPUTE)
    nb, _ = _next(book, w, 400)
    assert set(nb.recheck) == {"FUND"} and str(DAYS[399]) in nb.held["FUND"]
    before = w.files()
    nb, lines, _ = _night(w, "FUND", 400, [], h, book=nb)
    assert w.files() == before
    if agrees:
        assert "FUND" not in nb.held, lines
        assert f"  FUND ex {DAYS[399]}: the history now agrees with the stored rows; no longer held" in lines
        return
    assert nb.held["FUND"][str(DAYS[399])]["nights"] == 2, lines
    assert f"  FUND ex {DAYS[399]}: still held: the history still differs from the stored rows" in lines



def test_a_past_day_hold_no_list_names_ends_though_an_old_hole_stays_in_the_history(w):
    """The reviewer's C (12-23): an old hole in the provider's history (a payout the stored rows carry, left out of
    the history on the two sessions before it) is not the step that was held: the hold ends once nothing else
    differs, as quiet_differs excepts holes."""
    closes = _walk(401, 40.0, 4e-3, 3)
    stored = [0.99 if j < 200 else 1.0 for j in range(401)]
    w.put("FUND", closes, [round(c * x, 6) for c, x in zip(closes, stored, strict=True)])
    fac = list(stored)
    fac[198] = fac[199] = 1.0                                    # the hole
    h = _history("FUND", closes, fac)
    book = refetch.Book(DAYS[399])
    book.hold("FUND", [{"ex": DAYS[399], "kind": "dividend", "amount": None}], dividend.DATE_DISPUTE)
    nb, _ = _next(book, w, 400)
    nb, lines, _ = _night(w, "FUND", 400, [], h, book=nb)
    assert [x["kind"] for x in nb.differs["FUND"]] == ["hole"], lines
    assert "FUND" not in nb.held, lines
    assert f"  FUND ex {DAYS[399]}: the history now agrees with the stored rows; no longer held" in lines


# ---------------------------------------------------------------- a split is applied only when shown (A, 12-23)

TEXT = {2.0: "2.000000/1.000000", 0.1: "1.000000/10.000000", 1.1: "11.000000/10.000000", 1.05: "21.000000/20.000000",
        4.0: "4.000000/1.000000", 3.0: "3.000000/1.000000"}


def _lsplit(w, ratio=2.0, real=None, move=0.0, zmove=None, n=401, scale=4e-3, history=False, seed=11, payout=None,
            zratio=None):
    """LSP: n stored sessions to DAYS[n-1] (factor 1), a split `ratio` listed ex DAYS[n-1], its own split list
    naming it. `real`: the split the raw closes show at the ex-date (None: none); `move`: the raw return beside it
    (`zmove`: in scales of the stored returns before it, as dividend.ex_returns reads them; `zratio`: the listed
    split 1 + that many scales, a false one); `history`: the
    provider's history carries the listed split (its adjusted closes before the ex-date divided by it), else its
    adjusted closes are the stored ones. `payout`: one paid ex the same date, in the raw drop and the listing.
    Returns (closes, the history, the actions)."""
    k = n - 1
    closes = _walk(n, 80.0, scale, seed)
    if zmove is not None or zratio is not None:
        x = dividend.ex_returns(np.array(closes[:k] + [closes[k - 1]], dtype=float),
                                np.array(closes[:k] + [closes[k - 1]], dtype=float), k, 1.0, 1.0)
        assert x.judged, "zmove and zratio need a scale"
        move = x.med + (zmove or 0.0) * x.scale
        if zratio is not None:
            TEXT.setdefault(round(1 + zratio * x.scale, 6), f"{1 + zratio * x.scale:.6f}/1.000000")
            ratio = basis._split_factor(TEXT[round(1 + zratio * x.scale, 6)])
            TEXT[ratio] = TEXT[round(1 + zratio * x.scale, 6)]
    closes[k] = round(closes[k - 1] * (1 + move) / (real or 1.0) - (payout or 0.0), 4)
    w.put("LSP", closes, closes)
    f = (1 - payout / closes[k - 1]) if payout else 1.0
    fac = [(f / ratio if history else f) if j < k else 1.0 for j in range(n)]
    w.listed = {"splits": [(DAYS[k], TEXT[ratio])], **({"div": [(DAYS[k], payout)]} if payout else {})}
    acts = [{"ex": DAYS[k], "kind": "split", "amount": ratio, "text": f"split {TEXT[ratio]}"}]
    if payout:
        acts.append(_div(k, payout))
    return closes, _history("LSP", closes, fac), acts


def _unshown(book, k=400):
    e = book.held["LSP"][str(DAYS[k])]
    assert e["kind"] == refetch.SPLIT_UNSHOWN
    return e["why"]


@pytest.mark.parametrize("gone", ["D-1", "D-7", "the oldest 20"])
def test_a_split_whose_history_lacks_stored_rows_scales_every_stored_row_settled_twice(w, gone):
    """The reviewer's 1 (13:21Z): the history written in full would leave a stored row it lacks on the old basis,
    so it is written in full only when it has every stored date before the ex-date; otherwise the kept rows take
    the factor (and the history's prices where it has them). Every stored row before the ex-date at 0.5, and the
    second settling writes nothing."""
    closes, stored, h = _split(w)
    drop = {"D-1": [399], "D-7": [393], "the oldest 20": list(range(20))}[gone]
    h = h[~pd.to_datetime(h["date"]).isin([pd.Timestamp(DAYS[j]) for j in drop])].reset_index(drop=True)
    book, lines, _ = _night(w, "SPL", 400, [SPLIT], h)
    assert book.applied["SPL"][str(DAYS[400])]["how"] == "kept rows, volume from the history", lines
    f = _factor(w, "SPL")
    assert f[:400] == pytest.approx(0.5, rel=1e-6) and f[400] == pytest.approx(1.0), lines
    once = w.files()
    book, lines, _ = _night(w, "SPL", 400, [SPLIT], h)
    assert w.files() == once and book.applied["SPL"][str(DAYS[400])]["how"] == "already in the stored factor", lines


@pytest.mark.parametrize("applied", [True, False])
def test_the_factor_at_r_reading_finds_a_stored_split_where_it_is(w, applied):
    """The reviewer's 3 (13:21Z): a k-for-1 split steps the stored factor by 1 / k; the reading at R said a stored
    split was missing when it was there."""
    closes, stored, h = _split(w)
    if applied:
        w.put("SPL", closes, [c * (0.5 if j < 400 else 1.0) for j, c in enumerate(closes)])
    w.listed = {"splits": [(DAYS[400], "2.000000/1.000000")]}
    lines = []
    line = refetch._why_r(S, "SPL", DAYS[401], w.rows("SPL"), lines.append)
    gone = f"the listed split 2.000000/1.000000 ex {DAYS[400]} is not in the stored factor"
    assert (line == "the lists name nothing that explains it") == applied and (gone in line) == (not applied), lines

@pytest.mark.parametrize("history", [False, True])
def test_a_split_listed_with_no_drop_is_held_as_the_closes_contradict_it_whatever_the_history(w, history):
    """Row 2 (the reviewer's A, 12-23): a two-for-one listed and the raw close not halved (the reviewer's 67.63 to
    67.42): the write would leave +99%, so it is held, nothing written, whatever the history says. Before, the
    kept rows were halved on the list alone."""
    closes, h, acts = _lsplit(w, history=history)
    once = w.files()
    book, lines, issues = _night(w, "LSP", 400, acts, h)
    assert w.files() == once and not issues, lines
    why = _unshown(book)
    assert why.startswith("listed split 2: raw return ") and "the closes contradict it" in why, why
    assert ("the history carries it" in why) == history
    assert any(f"LSP: the split ex {DAYS[400]} not applied: {why}; nothing written; held, judged again each night"
               == x.strip() for x in lines), lines
    held = {}
    book.reasons(held)
    assert held["LSP"] == refetch.reason(refetch.SPLIT_UNSHOWN, DAYS[400], 1)          # fixed words (U-B1c)
    assert held["LSP"] == f"{refetch.PAYOUT_PREFIX}: split not shown in the closes; held since {DAYS[400]}, night 1"
    assert book.record()["held"]["LSP"][str(DAYS[400])]["why"] == why                  # the why is in the record


def test_a_reverse_split_listed_with_no_jump_is_held(w):
    """Row 2: a 1-for-10 listed and the raw close not ten times up: the write would leave -90%."""
    closes, h, acts = _lsplit(w, ratio=0.1)
    once = w.files()
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    assert w.files() == once and "the closes contradict it" in _unshown(book), lines


@pytest.mark.parametrize("ratio", [2.0, 0.1])
def test_a_real_split_with_a_scale_is_applied_on_night_one_with_the_history_late(w, ratio):
    """Row 1, unchanged from today: the raw closes show it (beyond Z_STEP scales) and the write leaves an ordinary
    return, so it is applied the same night though the provider's history does not carry it yet (the kept rows)."""
    closes, h, acts = _lsplit(w, ratio=ratio, real=ratio)
    old = w.adj("LSP")
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    assert not book.held and book.applied["LSP"][str(DAYS[400])]["how"] == \
        "kept rows; the history has no step at the split", lines
    assert w.adj("LSP")[:400] == pytest.approx(old[:400] / ratio, rel=1e-12)
    once = w.files()
    book, lines, _ = _night(w, "LSP", 400, acts, h)                      # settled twice: already applied
    assert w.files() == once and not book.held, lines


def test_a_real_split_with_a_further_fall_waits_for_the_history_then_is_applied_once(w):
    """Row 3: a real two-for-one on a day the name also falls 10% (25 scales): the closes show a move but not the
    split alone, so it waits for the history; night two the history carries it and it is applied, once."""
    closes, h, acts = _lsplit(w, real=2.0, move=-0.10)
    once = w.files()
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    assert w.files() == once and "the closes cannot tell and the history has no step at it" in _unshown(book), lines
    _closes, h2, _acts = _lsplit(w, real=2.0, move=-0.10, history=True)
    old = w.adj("LSP")
    nb, carried = _next(book, w, 401)
    nb, lines, _ = _night(w, "LSP", 401, nb.due["LSP"], h2, book=nb)
    assert not nb.held and nb.applied["LSP"][str(DAYS[400])]["kind"] == "split", lines
    assert w.adj("LSP")[:400] == pytest.approx(old[:400] / 2, rel=1e-9)
    nb2, _ = _next(nb, w, 402)
    assert "LSP" not in nb2.due and not nb2.held


@pytest.mark.parametrize(("zratio", "zmove"), [(7.5, -3.9), (3.5, 0.0)],
                         ids=["7.5 scales on a -3.9 day", "3.5 scales on a flat day"])
def test_a_false_split_the_closes_cannot_tell_is_held_with_a_flat_history(w, zratio, zmove):
    """Row 3 (the reviewer's 11:25Z): a false split of 7.5 scales on a day the raw close falls 3.9 leaves about +3.6
    after the write (the reviewer's 8 on a -4 day, kept off the Z_STEP boundary), and one of 3.5 on a flat day
    leaves 3.5: the closes neither show nor contradict either, so with a flat history neither is written."""
    closes, h, acts = _lsplit(w, zratio=zratio, zmove=zmove)
    once = w.files()
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    why = _unshown(book)
    assert w.files() == once and "the closes cannot tell and the history has no step at it" in why, lines


@pytest.mark.parametrize(("ratio", "scale", "history", "applied"), [
    (1.1, 4e-3, False, True), (1.05, 0.02, True, True), (1.05, 0.02, False, False), (1.1, 0.03, False, False),
    (1.1, 0.03, True, True)], ids=["11-for-10 row 1", "21-for-20 row 3 in the history", "21-for-20 row 3 not",
                                   "11-for-10 high scale row 3 not", "11-for-10 high scale row 3 in the history"])
def test_small_ratio_splits_fall_in_the_row_their_closes_put_them(w, ratio, scale, history, applied):
    """The planner (11:19Z and 11:22Z): an 11-for-10 on a name of daily scale 0.4% is 24 scales, shown by the
    closes (row 1); a 21-for-20 on a name of 2%, or an 11-for-10 on one of 3%, is within Z_STEP, so the closes
    cannot tell (row 3): applied only when the history carries it."""
    closes, h, acts = _lsplit(w, ratio=ratio, real=ratio, scale=scale, history=history)
    old = w.adj("LSP")
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    if applied:
        assert not book.held and w.adj("LSP")[:400] == pytest.approx(old[:400] / ratio, rel=1e-7), lines
    else:
        assert "the closes cannot tell" in _unshown(book) and np.array_equal(w.adj("LSP"), old), lines


# Young names: fewer than SCALE_DAYS stored returns, so no scale: held when the return after the write is larger
# in size than the raw one, and otherwise applied only when the history carries it (the planner's 11:21Z).
YOUNG = 120


@pytest.mark.parametrize(("real", "move", "history", "applied"), [
    (2.0, 0.0, True, True), (2.0, 0.0, False, False), (None, 0.0, True, False), (None, 0.0, False, False)],
    ids=["real in the history", "real, the history late", "false, in the history", "false"])
def test_a_young_names_two_for_one(w, real, move, history, applied):
    closes, h, acts = _lsplit(w, real=real, move=move, n=YOUNG, history=history)
    old = w.adj("LSP")
    k = YOUNG - 1
    book, lines, _ = _night(w, "LSP", k, acts, h)
    if applied:
        assert not book.held and w.adj("LSP")[:k] == pytest.approx(old[:k] / 2, rel=1e-9), lines
    else:
        why = _unshown(book, k)
        assert np.array_equal(w.adj("LSP"), old) and f"({k - 1} stored returns, no scale)" in why, lines
        assert ("the closes contradict it" in why) == (real is None), why


@pytest.mark.parametrize(("real", "history", "applied"), [(None, False, False), (1.1, True, True), (1.1, False, False)],
                         ids=["false, a flat history", "real, in the history", "real, the history late"])
def test_a_young_names_eleven_for_ten_on_a_six_percent_fall(w, real, history, applied):
    """The reviewer's arithmetic (11:23Z): a false 11-for-10 on a -6% day leaves +3.4% after the write, smaller than
    6%, so the raw-close rule alone would write it: the history must carry it too. The same raw closes with the
    split real and in the history: applied."""
    closes, h, acts = _lsplit(w, ratio=1.1, real=real, move=(0.94 * 1.1 - 1.0) if real else -0.06, n=YOUNG,
                              history=history)
    old = w.adj("LSP")
    k = YOUNG - 1
    book, lines, _ = _night(w, "LSP", k, acts, h)
    if applied:
        assert not book.held and w.adj("LSP")[:k] == pytest.approx(old[:k] / 1.1, rel=1e-7), lines
    else:
        assert "the closes cannot tell" in _unshown(book, k) and np.array_equal(w.adj("LSP"), old), lines


def test_a_young_names_real_split_waits_a_night_for_the_history_then_is_applied(w):
    k = YOUNG - 1
    closes, h, acts = _lsplit(w, ratio=1.1, real=1.1, move=0.94 * 1.1 - 1.0, n=YOUNG)
    book, lines, _ = _night(w, "LSP", k, acts, h)
    assert "the history has no step" in _unshown(book, k), lines
    _c, h2, _a = _lsplit(w, ratio=1.1, real=1.1, move=0.94 * 1.1 - 1.0, n=YOUNG, history=True)
    old = w.adj("LSP")
    nb, _ = _next(book, w, k + 1)
    nb, lines, _ = _night(w, "LSP", k + 1, nb.due["LSP"], h2, book=nb)
    assert not nb.held and w.adj("LSP")[:k] == pytest.approx(old[:k] / 1.1, rel=1e-7), lines


def test_a_young_names_real_eleven_for_ten_on_a_five_percent_rise_is_held_the_accepted_over_hold(w):
    """The accepted over-hold (the planner's 11:20Z): with no scale, a real 11-for-10 on a +5% day leaves +5% after
    the write, larger than the raw -4.5%, so it is held although it is real and in the history; it is visible
    nightly and mca rebase ends it."""
    k = YOUNG - 1
    closes, h, acts = _lsplit(w, ratio=1.1, real=1.1, move=0.05, n=YOUNG, history=True)
    old = w.adj("LSP")
    book, lines, _ = _night(w, "LSP", k, acts, h)
    assert "the closes contradict it" in _unshown(book, k) and np.array_equal(w.adj("LSP"), old), lines


# ---------------------------------------------------------------- a held split judged again each night (A, 12-23)


def _nights(w, book, h, k0, upto, listed=None, fails=()):
    """Carry `book` night by night from DAYS[k0 + 1] to DAYS[upto], the own split list as `listed` gives it each
    night ({k: [(date, text)]}, the last one standing), its read failing on the nights in `fails`."""
    out = []
    for k in range(k0 + 1, upto + 1):
        if listed is not None and k in listed:
            w.listed["splits"] = listed[k]
        real = eodhd.splits
        if k in fails:
            from mca.data.http import SourceError

            def down(*a, **kw):
                raise SourceError("splits: 503")
            eodhd.splits = down
        try:
            nb, carried = _next(book, w, k)
            nb, lines, _ = _night(w, "LSP", k, nb.due.get("LSP", []), h, book=nb)
        finally:
            eodhd.splits = real
        out.append((nb, carried + lines))
        book = nb
    return book, out


def test_a_held_split_whose_listing_is_withdrawn_two_nights_running_ends_with_nothing_written(w):
    closes, h, acts = _lsplit(w)
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    once = w.files()
    book, nights_ = _nights(w, book, h, 400, 402, listed={401: []})
    (n1, l1), (n2, l2) = nights_
    assert n1.held["LSP"][str(DAYS[400])]["absent"] == 1, l1
    why = n1.held["LSP"][str(DAYS[400])]["why"]             # the hold's why, in the log line (the planner's Q4)
    assert why and f"  LSP ex {DAYS[400]}: its split list no longer names it (night 1 of 2); still held ({why})" in l1
    assert "LSP" not in n2.held, l2
    assert n2.record()["withdrawn"] == {"LSP": {str(DAYS[400]): {
        "actions": [{"kind": "split", "amount": 2.0}], "since": str(DAYS[400]), "nights": 3}}}
    assert any("the listing is withdrawn; no longer held, nothing written" in x for x in l2), l2
    assert w.files() == once
    nb, _ = _next(n2, w, 403)
    assert not nb.due and not nb.held and "withdrawn" not in nb.record()      # recorded on its night only


def test_a_held_split_whose_listing_is_gone_one_night_then_back_is_never_released(w):
    closes, h, acts = _lsplit(w)
    book, _l, _ = _night(w, "LSP", 400, acts, h)
    keep = list(w.listed["splits"])
    book, nights_ = _nights(w, book, h, 400, 403, listed={401: [], 402: keep, 403: []})
    for nb, lines in nights_:
        assert nb.held["LSP"][str(DAYS[400])]["kind"] == refetch.SPLIT_UNSHOWN, lines
    assert [nb.held["LSP"][str(DAYS[400])].get("absent") for nb, _ in nights_] == [1, None, 1]


def test_a_failed_split_list_read_never_counts_as_the_listing_gone(w):
    closes, h, acts = _lsplit(w)
    book, _l, _ = _night(w, "LSP", 400, acts, h)
    book, nights_ = _nights(w, book, h, 400, 404, listed={401: []}, fails={402})
    absent = [nb.held.get("LSP", {}).get(str(DAYS[400]), {}).get("absent") for nb, _ in nights_]
    assert absent[:3] == [1, None, 1] and "LSP" not in nights_[3][0].held, nights_[1][1]
    assert any("its split list was not read; still held as it stood" in x for x in nights_[1][1])


def test_a_held_split_whose_ratio_is_corrected_is_applied_once(w):
    """Exit (iii): listed 4-for-1 against raw closes that halve (the write would leave +100%: held); the list then
    gives 2-for-1, which the closes show: applied on that night, once."""
    closes, h, acts = _lsplit(w, ratio=4.0, real=2.0)
    old = w.adj("LSP")
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    assert "the closes contradict it" in _unshown(book), lines
    book, nights_ = _nights(w, book, h, 400, 402, listed={401: [(DAYS[400], TEXT[2.0])]})
    (n1, l1), (n2, l2) = nights_
    assert not n1.held and n1.applied["LSP"][str(DAYS[400])]["ratio"] == 2.0, l1
    assert f"  LSP ex {DAYS[400]}: its split list now gives the split as 2 (was 4)" in l1
    assert w.adj("LSP")[:400] == pytest.approx(old[:400] / 2, rel=1e-12)
    assert "LSP" not in n2.applied and not n2.held, l2


def test_a_split_held_as_not_as_listed_with_its_listing_withdrawn_stays_held_for_a_repair_by_hand(w):
    """A2: the stored factor steps at the ex-date otherwise than listed (0.9 against 0.5): its listing withdrawn,
    the hold does not end, since the stored step is not explained."""
    closes, h, acts = _lsplit(w, real=2.0)
    w.put("LSP", closes, [round(c * 0.9, 6) if j < 400 else c for j, c in enumerate(closes)])
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    assert book.held["LSP"][str(DAYS[400])]["kind"] == refetch.SPLIT_DIFFERS, lines
    book, nights_ = _nights(w, book, h, 400, 403, listed={401: []})
    assert all(nb.held["LSP"][str(DAYS[400])]["kind"] == refetch.SPLIT_DIFFERS for nb, _ in nights_)
    assert any("the stored factor steps at or near it; still held for a repair by hand (mca rebase)" in x
               for x in nights_[-1][1]), nights_[-1][1]


def test_a_split_withdrawn_beside_a_payout_leaves_the_payout_applied_once(w):
    """A3: a false split listed beside a real payout ex the same date: held together; the split's listing then
    withdrawn, the payout goes back as due and takes the payout path, applied once."""
    closes, h, acts = _lsplit(w, payout=0.30)
    old = w.adj("LSP")
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    assert "the closes contradict it" in _unshown(book), lines
    book, nights_ = _nights(w, book, h, 400, 403, listed={401: []})
    (n1, l1), (n2, l2), (n3, l3) = nights_
    assert "LSP" in n1.held and "LSP" not in n2.held and not n2.pending, l2
    assert any("the payout of the same date is settled as a payout" in x for x in l2)
    assert f"  LSP: payout ex {DAYS[400]} applied to 400 stored adjusted closes" in l2
    assert w.adj("LSP")[:400] == pytest.approx(old[:400] * (1 - 0.30 / closes[399]), rel=1e-9)
    assert not n3.held and "LSP" not in n3.applied, l3


def test_a_split_listed_a_day_early_is_held_then_judged_where_the_list_moves_it(w):
    """A2's moved listing: listed ex DAYS[400], the raw closes halving at DAYS[401]. Night 400 holds it (the closes
    contradict it); night 401 the list names DAYS[401] instead: that is judged tonight and applied (row 1); night
    402 the listing at DAYS[400] has been gone two nights and the stored step sits where the list names it: the
    hold ends, recorded as withdrawn, moved to DAYS[401]."""
    closes = _walk(402, 80.0, 4e-3, 11)
    closes[401] = round(closes[400] / 2, 4)
    w.put("LSP", closes[:401], closes[:401])
    w.listed = {"splits": [(DAYS[400], TEXT[2.0])]}
    h = _history("LSP", closes, [1.0] * 402)
    acts = [{"ex": DAYS[400], "kind": "split", "amount": 2.0, "text": "split 2.000000/1.000000"}]
    book, lines, _ = _night(w, "LSP", 400, acts, _history("LSP", closes[:401], [1.0] * 401))
    assert "the closes contradict it" in _unshown(book), lines
    w.put("LSP", closes, closes)
    old = w.adj("LSP")
    book, nights_ = _nights(w, book, h, 400, 402, listed={401: [(DAYS[401], TEXT[2.0])]})
    (n1, l1), (n2, l2) = nights_
    assert f"  LSP ex {DAYS[400]}: its split list now names the split ex {DAYS[401]} (2); judged there tonight" in l1
    assert n1.applied["LSP"][str(DAYS[401])]["kind"] == "split" and "LSP" in n1.held, l1
    assert w.adj("LSP")[:401] == pytest.approx(old[:401] / 2, rel=1e-12)
    assert "LSP" not in n2.held and n2.withdrawn["LSP"][str(DAYS[400])]["moved_to"] == str(DAYS[401]), l2


def test_a_run_for_a_past_day_carries_a_held_split_as_it_stood_with_its_why_and_absent_nights(w):
    """A run for a past day settles no carried action (keep_due): a held split is recorded as it stood, its why and
    its absent nights kept, and its own split list is not read."""
    closes, h, acts = _lsplit(w)
    book, _l, _ = _night(w, "LSP", 400, acts, h)
    book, nights_ = _nights(w, book, h, 400, 401, listed={401: []})
    was = book.held["LSP"][str(DAYS[400])]
    asked = len(w.calls)
    nb, _ = _next(book, w, 402)
    lines = []
    nb.keep_due(lines.append)
    assert nb.held["LSP"][str(DAYS[400])] == dict(was, nights=3) and was["absent"] == 1, lines
    assert len(w.calls) == asked

@pytest.mark.parametrize("back", [10, 15])
@pytest.mark.parametrize("real", [True, False], ids=["the closes show it there", "the closes contradict it there"])
def test_a_split_the_list_moves_far_back_is_judged_at_its_new_date_and_never_lost(w, back, real):
    """The planner's 12:56Z and the reviewer's 2 (13:21Z): a held split's listing moved 10 or 15 sessions back, at
    any distance, is judged at its new date. Shown there: applied once, and the old hold ends as withdrawn the
    night after. Contradicted there: held at the new date, so the split is not lost when the old hold ends."""
    k0 = 400 - back
    closes = _walk(401, 80.0, 4e-3, 11)
    if real:
        closes[k0:] = [round(c / 2, 4) for c in closes[k0:]]
    w.put("LSP", closes, closes)
    w.listed = {"splits": [(DAYS[400], TEXT[2.0])]}
    h = _history("LSP", closes, [1.0] * 401)
    acts = [{"ex": DAYS[400], "kind": "split", "amount": 2.0, "text": "split 2.000000/1.000000"}]
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    assert "the closes contradict it" in _unshown(book), lines
    old = w.adj("LSP")
    book, nights_ = _nights(w, book, h, 400, 403, listed={401: [(DAYS[k0], TEXT[2.0])]})
    (n1, l1), (n2, l2), (n3, l3) = nights_
    assert f"  LSP ex {DAYS[400]}: its split list now names the split ex {DAYS[k0]} (2); judged there tonight" in l1
    assert str(DAYS[400]) in n1.held["LSP"], l1
    if real:
        assert n1.applied["LSP"][str(DAYS[k0])]["kind"] == "split", l1
        assert w.adj("LSP")[:k0] == pytest.approx(old[:k0] / 2, rel=1e-12) and np.array_equal(
            w.adj("LSP")[k0:], old[k0:])
        assert "LSP" not in n2.held and str(DAYS[400]) in n2.withdrawn["LSP"], l2
        assert "moved_to" not in n2.withdrawn["LSP"][str(DAYS[400])]
        assert not n3.held and "LSP" not in n3.applied, l3                    # applied once
    else:
        assert n1.held["LSP"][str(DAYS[k0])]["kind"] == refetch.SPLIT_UNSHOWN, l1
        assert np.array_equal(w.adj("LSP"), old)
        assert set(n2.held["LSP"]) == {str(DAYS[k0])} and str(DAYS[400]) in n2.withdrawn["LSP"], l2
        assert set(n3.held["LSP"]) == {str(DAYS[k0])}, l3                    # still held at the new date


def test_a_moved_split_first_named_on_the_second_absent_night_is_judged_before_the_old_hold_ends(w):
    """The reviewer's condition on 2 (13:21Z): the list drops the held date one night and names the new date (10
    sessions back, closes contradicting it) only on the second: the old hold stays that night while the new date
    is judged, and ends the night after with the new date held."""
    closes = _walk(401, 80.0, 4e-3, 11)
    w.put("LSP", closes, closes)
    w.listed = {"splits": [(DAYS[400], TEXT[2.0])]}
    h = _history("LSP", closes, [1.0] * 401)
    acts = [{"ex": DAYS[400], "kind": "split", "amount": 2.0, "text": "split 2.000000/1.000000"}]
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    book, nights_ = _nights(w, book, h, 400, 403, listed={401: [], 402: [(DAYS[390], TEXT[2.0])]})
    (n1, l1), (n2, l2), (n3, l3) = nights_
    assert set(n1.held["LSP"]) == {str(DAYS[400])} and "LSP" not in n1.withdrawn, l1
    assert set(n2.held["LSP"]) == {str(DAYS[400]), str(DAYS[390])} and "LSP" not in n2.withdrawn, l2
    why = n1.held["LSP"][str(DAYS[400])]["why"]
    assert (f"  LSP ex {DAYS[400]}: its split list no longer names it (night 2 of 2); still held ({why}); the split "
            f"it now names ex {DAYS[390]} is settled first") in l2
    assert set(n3.held["LSP"]) == {str(DAYS[390])} and str(DAYS[400]) in n3.withdrawn["LSP"], l3

def test_an_old_split_already_in_the_stored_factor_makes_no_new_entry_when_a_hold_is_judged(w):
    """The reviewer's condition on 2 (13:21Z): a split the own list names that the stored factor already carries
    (an old one) is not judged again."""
    closes = _walk(401, 80.0, 4e-3, 11)
    closes[300:] = [round(c / 2, 4) for c in closes[300:]]
    w.put("LSP", closes, [c * (0.5 if j < 300 else 1.0) for j, c in enumerate(closes)])
    w.listed = {"splits": [(DAYS[300], TEXT[2.0]), (DAYS[400], TEXT[2.0])]}
    h = _history("LSP", closes, [0.5 if j < 300 else 1.0 for j in range(401)])
    acts = [{"ex": DAYS[400], "kind": "split", "amount": 2.0, "text": "split 2.000000/1.000000"}]
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    w.listed = {"splits": [(DAYS[300], TEXT[2.0])]}
    book, nights_ = _nights(w, book, h, 400, 402)
    for nb, l in nights_:
        assert not any("judged there tonight" in x for x in l) and set(nb.due) <= {"LSP"}, l
    assert "LSP" not in nights_[1][0].held and str(DAYS[400]) in nights_[1][0].withdrawn["LSP"]

def test_a_held_split_from_night_ten_says_it_is_for_a_decision_by_hand(w):
    closes, h, acts = _lsplit(w)
    book = refetch.Book(DAYS[400])
    book.since[("LSP", str(DAYS[400]))] = str(DAYS[391])
    book, lines, _ = _night(w, "LSP", 400, acts, h, book=book)
    assert book.held["LSP"][str(DAYS[400])]["nights"] == 10
    assert any(x.endswith("held, judged again each night; for a decision by hand") for x in lines), lines


def test_a_held_split_settled_twice_on_its_night_leaves_the_rows_and_the_hold_as_one_settling(w):
    closes, h, acts = _lsplit(w)
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    once = w.files()
    again = refetch.Book(DAYS[400])
    again.tonight = book.record()
    book2, lines2, _ = _night(w, "LSP", 400, acts, h, book=again)
    assert w.files() == once and book2.held == book.held, lines2


@pytest.mark.parametrize("saved", [True, False])
def test_a_split_written_with_a_split_adjusted_history_settled_twice_is_not_applied_twice(w, saved):
    """The reviewer's A (12-23): a provider whose history's raw closes before the ex-date are split-adjusted too.
    Entry 1 writes that history in full (the raw closes show the split, the history carries it). Entry 2 then
    finds a flat stored factor and flat raw closes: with entry 1's record, already applied; without it, the write
    would leave +100%, so it is held, nothing written. Never applied twice."""
    closes = _walk(401, 80.0, 4e-3, 11)
    closes[400] = round(closes[399] / 2, 4)
    w.put("LSP", closes, closes)
    w.listed = {"splits": [(DAYS[400], TEXT[2.0])]}
    adjusted = [c / 2 if j < 400 else c for j, c in enumerate(closes)]
    h = _history("LSP", adjusted, [1.0] * 401)
    acts = [{"ex": DAYS[400], "kind": "split", "amount": 2.0, "text": "split 2.000000/1.000000"}]
    book, lines, _ = _night(w, "LSP", 400, acts, h)
    assert book.applied["LSP"][str(DAYS[400])]["how"] == "history", lines
    once = w.files()
    again = refetch.Book(DAYS[400])
    if saved:
        again.tonight = book.record()
    book2, lines2, _ = _night(w, "LSP", 400, acts, h, book=again)
    assert w.files() == once, lines2
    if saved:
        assert not book2.held, lines2
    else:
        assert "the closes contradict it" in _unshown(book2), lines2


# ---------------------------------------------------------------- a payout near a split (the reviewer's B, 12-23)


def _split_then_payout(w, gap, odd=None, applied=False, off=1.0):
    """FUND split two for one ex DAYS[400 - gap], already in the stored factor, then a payout 0.30 ex DAYS[400],
    in the provider's real shape: raw closes halve at the split, in the store as in the history, whose factor
    carries both. Its own lists name both. `odd`: one stored row there off by 1%. `applied`: the stored factor
    carries the payout too. `off`: the stored rows before the split times this (its step not as listed)."""
    k0 = 400 - gap
    closes = _walk(401, 80.0, 4e-3, 5)
    closes[k0:] = [round(c / 2, 2) for c in closes[k0:]]
    closes[400] = round(closes[399] - 0.30, 2)
    f = 1 - 0.30 / closes[399]
    clean = [0.5 if j < k0 else 1.0 for j in range(401)]
    stored = [x * (f if applied and j < 400 else 1.0) for j, x in enumerate(clean)]
    if odd is not None:
        stored[odd] *= 0.99
    stored = [x * (off if j < k0 else 1.0) for j, x in enumerate(stored)]
    w.put("FUND", closes, [round(c * x, 6) for c, x in zip(closes, stored, strict=True)])
    w.listed = {"div": [(DAYS[400], 0.30)], "splits": [(DAYS[k0], "2.000000/1.000000")]}
    return closes, f, _history("FUND", closes, [x * (f if j < 400 else 1.0) for j, x in enumerate(clean)])


@pytest.mark.parametrize("gap", [1, 3, 5])
def test_a_payout_just_after_a_split_settled_twice_is_already_applied_not_held(w, gap):
    """The reviewer's B (12-23): a payout within NEAR sessions after a split. The second settling on the night
    finds the payout's step at the ex-date and the split's on its own session, which the name's own split list
    names and split_carried finds applied: already applied, nothing written, no hold."""
    closes, f, h = _split_then_payout(w, gap)
    old = w.adj("FUND")
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert not book.held and w.adj("FUND")[:400] == pytest.approx(old[:400] * f, rel=1e-9), lines
    once = w.files()
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert w.files() == once and not book.held and not book.pending, lines
    assert ("splits", "FUND.US") in w.calls


def test_a_split_and_a_payout_due_on_one_night_with_the_history_written_in_full_hold_nothing(w):
    """The reviewer's B (12-23), second route: the split ex DAYS[399] and the payout ex DAYS[400] due the same
    night; the split writes the history in full, which carries the payout too, and the payout then reads as
    already applied, tonight's split explaining the step on its own session."""
    closes, f, h = _split_then_payout(w, 1)
    w.listed = {}
    split = {"ex": DAYS[399], "kind": "split", "amount": 2.0, "text": "split 2.000000/1.000000"}
    rows = w.rows("FUND")
    early = pd.to_datetime(rows["date"]) < pd.Timestamp(DAYS[399])
    rows.loc[early, "adj_close"] = pd.to_numeric(rows.loc[early, "close"])       # the split not stored yet
    w.store.upsert_prices(rows)
    book, lines, _ = _night(w, "FUND", 400, [split, _div(400, 0.30)], h)
    assert not book.held and not book.pending, lines
    assert book.record()["applied"]["FUND"][str(DAYS[399])]["how"] == "history"
    assert np.allclose(w.adj("FUND"), pd.to_numeric(h["adj_close"]).to_numpy())


def test_a_capped_fund_repaired_after_a_split_and_a_payout_has_nothing_unapplied(w):
    """The reviewer's B (12-23), third route: unapplied() gives the fund's own splits to carried(), so a fund
    repaired by hand, the payout just after its split, is ok again."""
    closes, f, h = _split_then_payout(w, 3, applied=True)
    rows = dividend.stored_rows(w.store, "FUND")
    splits = pd.DataFrame({"split": ["2.000000/1.000000"]}, index=[DAYS[397].isoformat()])
    assert refetch.unapplied(rows, DAYS[390], DAYS[400], {DAYS[400]: [0.30]}, splits) == []


def test_an_odd_row_beside_a_split_still_refuses_the_payout_as_not_flat(w, tmp_path, monkeypatch):
    """The reviewer's B (12-23): the split explains a step on its own session only, and only applied there; an odd
    row beside it is still an odd row."""
    closes, f, h = _split_then_payout(w, 1, applied=True)
    rows = dividend.stored_rows(w.store, "FUND")
    assert dividend.carried(rows, DAYS[400], 0.30, {DAYS[400]: [0.30]}, {DAYS[399]: 2.0}).verdict == dividend.ALREADY
    assert dividend.carried(rows, DAYS[400], 0.30, {DAYS[400]: [0.30]}).verdict == dividend.NOT_FLAT
    w2 = W(tmp_path / "odd", monkeypatch)
    closes, f, h = _split_then_payout(w2, 1, odd=397, applied=True)
    rows = dividend.stored_rows(w2.store, "FUND")
    c = dividend.carried(rows, DAYS[400], 0.30, {DAYS[400]: [0.30]}, {DAYS[399]: 2.0})
    assert c.verdict == dividend.NOT_FLAT and c.odd[0] in (DAYS[397], DAYS[398])
    w3 = W(tmp_path / "off", monkeypatch)           # the split's own step 0.49, not the listed 0.5: not explained
    closes, f, h = _split_then_payout(w3, 1, applied=True, off=0.98)
    rows = dividend.stored_rows(w3.store, "FUND")
    c = dividend.carried(rows, DAYS[400], 0.30, {DAYS[400]: [0.30]}, {DAYS[399]: 2.0})
    assert c.verdict == dividend.NOT_FLAT and c.odd[0] == DAYS[399]

# ---------------------------------------------------------------- a board-only fund (the planner's Q8)


def test_a_funds_refusal_goes_in_its_refetch_record_never_in_the_pack_and_a_failed_retry_keeps_it(w):
    closes, f, h = _name(w, t="XRT", amount=1.2, scale=2e-3)
    rows = w.rows("XRT")
    rows.loc[pd.to_datetime(rows["date"]) == pd.Timestamp(DAYS[400]), ["close", "adj_close"]] = closes[399]
    w.store.upsert_prices(rows)
    book, lines, issues = _night(w, "XRT", 400, [_div(400, 1.2)], h, fund=True)
    assert book.record() == {} and not issues, lines
    want = {"XRT": {"since": str(DAYS[400]), "reason": refetch.reason(dividend.EXTREME, DAYS[400], 1)}}
    assert w.store.stale_funds(DAYS[400]) == want
    # The next night's retry fails to fetch: the refusal still stands as the fund's reason.
    w.store.save_fund_refetch("XRT", DAYS[401], False, jobs.FUND_REFETCH_FAILED)
    assert w.store.stale_funds(DAYS[401]) == want


# ---------------------------------------------------------------- the board


def test_a_held_driver_blanks_its_slopes_with_the_reason():
    held = {"UUP": refetch.reason(dividend.DATE_DISPUTE, date(2026, 12, 21), 3)}
    got = industries.held_drivers(held)
    assert set(got) == {"dollar"} and "payout not applied: date dispute" in got["dollar"]
    idx = pd.RangeIndex(300)
    rng = np.random.default_rng(0)
    drv = pd.DataFrame({d: rng.normal(0, 1, 300) for d in industries.DRIVERS}, index=idx)
    sens = industries.sensitivities(pd.Series(rng.normal(0, 1, 300)), drv, 299, None, got)
    for win in sens.values():
        assert win["dollar"]["beta"] is None and win["dollar"]["reason"] == got["dollar"]
        assert win["oil"]["beta"] is not None


def test_a_refused_driver_fund_on_the_board_only_is_held_too():
    stale = {"USO": {"since": "2026-12-21", "reason": refetch.reason(dividend.EXTREME, "2026-12-21", 2)},
             "HYG": {"since": "2026-12-21", "reason": jobs.FUND_REFETCH_FAILED}}
    got = industries.held_drivers({}, stale)
    assert set(got) == {"oil"} and got["oil"] == f"driver held back, USO: {stale['USO']['reason']}"


# ---------------------------------------------------------------- whole nights (jobs.run_daily, same-night runs)


class Nights:
    """The panel's last five sessions as same-night runs, one name `t` (a stock), and the lists by day. With
    `held_on`: `t` has no close that night (the bulk file and the per-symbol call have none), so the night holds it
    back and the next night's late_closes asks for it; `late_fails` = the entries on which that call fails."""

    def __init__(self, tmp_path, panel, monkeypatch, held_on=None, adjusts=False):
        from mca.data import fred
        from mca.data.http import SourceError

        self.s, self.store = _booted(tmp_path, monkeypatch)
        self.root, self.panel, self.mp = tmp_path, panel, monkeypatch
        cal = [d.date() for d in panel.dates]
        prev_of = {d: cal[i - 1] for i, d in enumerate(cal) if i}
        monkeypatch.setattr(jobs.clock, "is_trading_day", lambda d: d in prev_of or d == cal[0])
        monkeypatch.setattr(jobs.clock, "previous_trading_day", lambda d: prev_of[d])
        self.days = cal[-5:]
        self.t = sorted(panel.meta[panel.meta["asset_class"] == "stock"].index)[0]
        self.lists, self.held_on, self.late_fails, self.entry = {}, held_on, set(), 0
        self.fred_fails = False
        self.adjusts = adjusts       # the provider's history adjusted for every payout listed so far (as it is)
        self.shown = {}              # {ex: ratio}: a real split's raw prices from its ex-date on (split())
        t = self.t
        if held_on is not None:   # the bootstrap stored every day; `t` has no row for that day or later yet
            p = self.store._path("prices")
            px = pd.read_parquet(p)
            px[~((px["ticker"] == t) & (pd.to_datetime(px["date"]) >= pd.Timestamp(held_on)))].to_parquet(p)
            monkeypatch.setattr(jobs, "GAP_MAX_SHARE", 1.0)       # one name of the small universe is a gap
            monkeypatch.setattr(jobs, "GAP_MAX_WEIGHT", 1.0)
        real_bulk, real_hist, real_fred = eodhd.bulk_last_day, eodhd.history, fred.series

        def real(df, at):          # a real split: the raw prices (and the bulk file's adjusted close) from ex on
            for ex, k in self.shown.items():
                on = at >= pd.Timestamp(ex)
                for c in ("open", "high", "low", "close", "adj_close"):
                    if c in df.columns:
                        df.loc[on, c] = pd.to_numeric(df.loc[on, c]) / k
            return df

        def bulk(key, d=None, exchange="US", symbols=None):
            df = real_bulk(key, d, exchange, symbols)
            if t in df.index and self.shown:
                df = df.copy()
                real(df, pd.to_datetime(df["date"]).where(df.index == t, pd.Timestamp.min))   # `t`'s row only
            return df.drop(index=t) if str(d) == str(held_on) and t in df.index else df

        def history(sym, key, start=None, end=None):
            if sym.split(".")[0] == t and end is not None:
                if str(end) == str(held_on) and str(start) == str(end):
                    return pd.DataFrame(columns=eodhd.PRICE_COLS)       # no close that night
                if str(end) == str(held_on) and self.entry in self.late_fails:
                    raise SourceError("down")                            # the late-close call fails
            h = real_hist(sym, key, start, end)
            if self.shown and sym.split(".")[0] == t and len(h):
                h = real(h.copy(), pd.Series(h.index, index=h.index))
            if self.adjusts and sym.split(".")[0] == t and len(h):
                h = h.copy()
                for d, x in self.lists.items():
                    if "dividends" in x:
                        ex = pd.Timestamp(d)
                        c = float(self.panel.close[t].loc[:ex].dropna().iloc[-2])
                        h.loc[h.index < ex, "adj_close"] *= 1 - float(x["dividends"]["dividend"].iloc[0]) / c
            return h

        def actions(key, d, exchange="US"):
            return {"splits": pd.DataFrame(), "dividends": pd.DataFrame(), **self.lists.get(str(d), {})}

        def series(sid, key, start=None):
            if self.fred_fails:
                raise SourceError("FRED: 503")
            return real_fred(sid, key, start)

        def own_dividends(symbol, key, start=None):     # the name's own list: every payout the nights listed
            rows = [(d, float(x["dividends"]["dividend"].iloc[0])) for d, x in sorted(self.lists.items())
                    if "dividends" in x and symbol.split(".")[0] == t]
            return pd.DataFrame({"value": [v for _, v in rows]}, index=[d for d, _ in rows])

        monkeypatch.setattr(eodhd, "bulk_last_day", bulk)
        monkeypatch.setattr(eodhd, "history", history)
        monkeypatch.setattr(eodhd, "corporate_actions", actions)
        monkeypatch.setattr(eodhd, "dividends", own_dividends)
        monkeypatch.setattr(eodhd, "splits", lambda symbol, key, start=None: pd.DataFrame({"split": []}))
        monkeypatch.setattr(fred, "series", series)

    def payout(self, ex, share):
        """A payout ex `ex` of `share` x the close before it, on that night's list."""
        c = float(self.panel.close[self.t].loc[:pd.Timestamp(ex)].dropna().iloc[-2])
        self.lists[str(ex)] = {"dividends": pd.DataFrame({"code": [self.t], "dividend": [share * c]})}
        return share * c, 1 - share

    def split(self, ex, text="2.000000/1.000000", real=True):
        """A split ex `ex` on that night's list; `real`: in the provider's shape, its raw prices divided by the
        split from the ex-date on, in the bulk file and the history (whose adjusted close does not carry it). The
        per-symbol history's shape is observed (run 51236442796: raw closes halve at the ex-date); that the bulk
        file on the split night itself carries the post-split close is assumed here, not observed (the planner)."""
        self.lists[str(ex)] = {"splits": pd.DataFrame({"code": [self.t], "split": [text]})}
        if real:
            self.shown[ex] = basis._split_factor(text)

    def run(self, d):
        self.entry += 1
        logs = []
        self.mp.setattr(jobs, "today_et", lambda: d)
        assert jobs.run_daily(self.s, self.store, d, None, log_fn=logs.append) == 0, logs[-8:]
        return self.store.load_pack(d), logs

    def rows(self):
        return self.store.price_rows([self.t], "1900-01-01", "2100-01-01").sort_values("date").reset_index(drop=True)


def _basis(pack):
    return pack["completeness"].get("basis", {})


def test_a_refused_payout_holds_the_name_with_the_day_complete_and_a_hand_write_ends_it(tmp_path, fake_sources,
                                                                                       panel, monkeypatch):
    """The planner's P3: a payout the night refuses holds the name, the day complete and nothing written; after
    mca dividend's write on night 2, night 3 has no hold and no record left of it."""
    n = Nights(tmp_path, panel, monkeypatch)
    d1, d2, d3 = n.days[1:4]
    v, f = n.payout(d1, 0.10)               # ten percent: a drop the raw closes do not show
    before = n.rows()
    for night, d in enumerate((d1, d2), start=1):
        pack, logs = n.run(d)
        assert n.store.day_status(d) == "complete"                     # a refusal adds no issue
        assert pack["held_back"][n.t] == refetch.reason(dividend.EXTREME, d1, night), logs
        assert _basis(pack)["held"][n.t][str(d1)]["nights"] == night
        got = n.rows()
        pd.testing.assert_frame_equal(got[got["date"] < pd.Timestamp(d1)], before[before["date"] < pd.Timestamp(d1)])
    # mca dividend --write after night 2 (its own write: the stored factor scaled before the ex-date).
    rows = dividend.stored_rows(n.store, n.t)
    adj = pd.to_numeric(rows["adj_close"]).to_numpy(dtype=float)
    changed = np.array([x < d1 for x in rows["date"]])
    dividend.write_rows(n.store, rows, np.where(changed, adj * f, adj), changed)
    pack, logs = n.run(d3)
    assert n.t not in pack["held_back"] and "basis" not in pack["completeness"], logs
    assert f"  {n.t} ex {d1}: the held payout is now in the stored factor; no longer held" in logs


def test_a_day_with_no_saved_pack_between_does_not_end_a_hold(tmp_path, fake_sources, panel, monkeypatch):
    n = Nights(tmp_path, panel, monkeypatch)
    d1, d2, d3 = n.days[1:4]
    n.payout(d1, 0.10)
    n.run(d1)
    n.run(d2)
    for p in (n.root / "cache" / "results").glob(f"{d2}.*"):
        p.unlink()                                         # night 2's pack is not saved
    pack, logs = n.run(d3)
    assert pack["held_back"][n.t] == refetch.reason(dividend.EXTREME, d1, 3), logs     # carried from night 1


def test_a_second_entry_keeps_the_first_entrys_basis_record(tmp_path, fake_sources, panel, monkeypatch):
    """The reviewer's A4: the first entry applied the payout and saved the day incomplete for another reason; the
    second entry recomputes the day and finds the payout applied: the same basis block, nothing written twice."""
    n = Nights(tmp_path, panel, monkeypatch)
    d1 = n.days[1]
    n.payout(d1, 0.004)
    n.fred_fails = True
    first, logs = n.run(d1)
    assert first["completeness"]["complete"] is False and _basis(first), logs
    rows = n.rows()
    n.fred_fails = False
    second, logs = n.run(d1)
    assert second["completeness"]["complete"] is True, logs
    assert _basis(second) == _basis(first)
    pd.testing.assert_frame_equal(n.rows(), rows)


@pytest.mark.parametrize("late_fails", [set(), {2}])
def test_a_payout_ex_a_day_whose_close_comes_late_is_applied_once_the_close_is_stored(tmp_path, fake_sources, panel,
                                                                                     monkeypatch, late_fails):
    """The planner's Q7: `t` has no close on D-1, its ex-date. That night the payout waits (no close on the
    ex-date); night D stores the late row on the stored basis first, then applies the payout. With the late call
    failing on night D's first entry (saved incomplete for another reason), the payout waits again and the second
    entry applies it."""
    d0, d1 = [d.date() for d in panel.dates[-4:-2]]
    n2 = Nights(tmp_path, panel, monkeypatch, held_on=d0)
    n2.late_fails = late_fails                             # entry 1 is d0's, entry 2 night d1's first
    v, f = n2.payout(d0, 0.004)
    pack, logs = n2.run(d0)
    assert _basis(pack)["pending"][n2.t][str(d0)]["why"] == refetch.WAIT_EX, logs
    before = n2.rows()
    # A second entry runs only on a day saved incomplete: the first entry also lacks a FRED series.
    n2.fred_fails = bool(late_fails)
    pack, logs = n2.run(d1)
    if late_fails:
        assert _basis(pack)["pending"][n2.t][str(d0)]["nights"] == 2, logs
        n2.fred_fails = False
        pack, logs = n2.run(d1)                            # the second entry: the late close comes
    assert "pending" not in _basis(pack) and n2.t not in pack["held_back"], logs
    got = n2.rows()
    late = got[got["date"] == pd.Timestamp(d0)].iloc[0]
    assert float(late["adj_close"]) == pytest.approx(float(late["close"]))     # the ex-date's own row: factor 1
    old = before[before["date"] < pd.Timestamp(d0)]["adj_close"].to_numpy(dtype=float)
    new = got[got["date"] < pd.Timestamp(d0)]["adj_close"].to_numpy(dtype=float)
    assert new == pytest.approx(old * (1 - v / float(before[before["date"] < pd.Timestamp(d0)]["close"].iloc[-1])),
                                rel=1e-9)


def test_an_ex_date_row_arriving_nights_late_carries_a_later_payout_already_applied(tmp_path, fake_sources, panel,
                                                                                     monkeypatch):
    """The planner's D1 (12-23): late_closes asks, each night, for the ex-date row a pending payout waits for; the
    row, when it comes, carries the factor of every action ex after its own date already in the store (here a later
    payout applied in between), and then the waiting payout is applied over the rows before it. The later payout is
    six sessions after the first, so its factor at R (five sessions before it) does not carry the first."""
    nights = [d.date() for d in panel.dates[-9:-1]]        # eight nights; the harness needs a session after
    d0, d6, d7 = nights[0], nights[6], nights[7]
    n = Nights(tmp_path, panel, monkeypatch, held_on=d0, adjusts=True)
    n.late_fails = set(range(2, 8))                        # the call for d0's row fails on nights 1 to 6
    va, fa = n.payout(d0, 0.004)
    for k, d in enumerate(nights[:7]):
        if d == d6:
            vb, fb = n.payout(d6, 0.003)
        pack, logs = n.run(d)
        if 0 < k < 6:
            assert pack["held_back"][n.t].startswith("payout not applied: waiting, no close on the ex-date"), logs
    assert str(d6) not in (_basis(pack).get("pending") or {}).get(n.t, {}), logs      # the later payout: applied
    assert str(d6) not in (_basis(pack).get("held") or {}).get(n.t, {}), logs
    before = n.rows()
    pack, logs = n.run(d7)
    assert f"  {d0} closes the payout waited for, inserted now: {n.t}" in logs, logs
    assert "pending" not in _basis(pack) and n.t not in pack["held_back"], logs
    # Not in late_closes, whose reader says "a day late"; in the basis record's late_rows (12-23).
    assert "late_closes" not in pack["completeness"] and _basis(pack)["late_rows"] == {n.t: [str(d0)]}
    got = n.rows()
    at = lambda df, d: df[df["date"] == pd.Timestamp(d)].iloc[0]
    nxt = nights[1]
    fb_stored = float(at(before, nxt)["adj_close"]) / float(at(before, nxt)["close"])
    c_b = float(panel.close[n.t].loc[:pd.Timestamp(d6)].dropna().iloc[-2])
    assert fb_stored == pytest.approx(1 - vb / c_b, rel=1e-6)                         # B is in the stored rows
    row = at(got, d0)
    assert float(row["adj_close"]) == pytest.approx(float(row["close"]) * fb_stored, rel=1e-12)
    old = before[before["date"] < pd.Timestamp(d0)]["adj_close"].to_numpy(dtype=float)
    new = got[got["date"] < pd.Timestamp(d0)]["adj_close"].to_numpy(dtype=float)
    c_a = float(before[before["date"] < pd.Timestamp(d0)]["close"].iloc[-1])
    assert new == pytest.approx(old * (1 - va / c_a), rel=1e-9)
    assert fa and fb


def test_a_split_ex_a_day_whose_close_comes_late_is_applied_once_the_close_is_stored(tmp_path, fake_sources, panel,
                                                                                    monkeypatch):
    """A split ex D-1, a day `t` had no close: it waits that night; night D stores the late D-1 row (factor 1:
    nothing ex D was applied), then splits the rows before D-1 (the history shows no split: the kept rows)."""
    d0, d1 = [d.date() for d in panel.dates[-4:-2]]
    n = Nights(tmp_path, panel, monkeypatch, held_on=d0)
    n.split(d0)
    pack, logs = n.run(d0)
    assert _basis(pack)["pending"][n.t][str(d0)]["why"] == refetch.WAIT_EX, logs
    before = n.rows()
    pack, logs = n.run(d1)
    assert "pending" not in _basis(pack), logs
    assert _basis(pack)["applied"][n.t][str(d0)]["how"] == "kept rows; the history has no step at the split"
    got = n.rows()
    late = got[got["date"] == pd.Timestamp(d0)].iloc[0]
    assert float(late["adj_close"]) == pytest.approx(float(late["close"]))
    old = before[before["date"] < pd.Timestamp(d0)]["adj_close"].to_numpy(dtype=float)
    assert got[got["date"] < pd.Timestamp(d0)]["adj_close"].to_numpy(dtype=float) == pytest.approx(old / 2)


def test_a_split_ex_tonight_puts_its_factor_on_a_late_row_the_second_entry_stores(tmp_path, fake_sources, panel,
                                                                                  monkeypatch):
    """The planner's Q7: a split ex D; `t`'s D-1 close comes only at night D's second entry (the first saved the
    day incomplete for another reason). The first entry splits the kept rows; the second stores the late D-1 row
    at its raw close x the split's factor, and does not split again. (The late close is taken to be on the old
    share count, as the provider's raw closes before an ex-date are until it adjusts them.)"""
    d0, d1 = [d.date() for d in panel.dates[-4:-2]]
    n = Nights(tmp_path, panel, monkeypatch, held_on=d0)
    n.split(d1)
    n.run(d0)
    n.late_fails, n.fred_fails = {2}, True
    first, logs = n.run(d1)
    assert _basis(first)["applied"][n.t][str(d1)]["factor"] == 0.5, logs
    kept = n.rows()
    n.fred_fails = False
    second, logs = n.run(d1)
    assert _basis(second) == _basis(first), logs
    got = n.rows()
    late = got[got["date"] == pd.Timestamp(d0)].iloc[0]
    assert float(late["adj_close"]) == pytest.approx(float(late["close"]) * 0.5)
    pd.testing.assert_frame_equal(got[got["date"] != pd.Timestamp(d0)].reset_index(drop=True),
                                  kept.reset_index(drop=True))


@pytest.mark.usefixtures("fake_sources")
def test_a_past_day_history_stepping_on_a_date_no_list_names_is_refused_and_held(tmp_path, panel, monkeypatch):
    """A run for a past day keeps its full re-fetch, with the date check (the planner's Q3): a history whose
    factor steps over the stored rows on a date no list names writes none of the name's rows, and holds it."""
    day, ex = panel.dates[-4].date(), panel.dates[-2].date()
    t = sorted(panel.meta[panel.meta["asset_class"] == "stock"].index)[0]
    s, store = _booted(tmp_path, monkeypatch)
    _world(monkeypatch, panel, t, ex, 0.98)
    listed_world = eodhd.history
    older = panel.dates[-100]

    def history(sym, key, start=None, end=None):      # an older payout the stored rows lack, on no list
        b = listed_world(sym, key, start, end)
        if end is None and sym.rsplit(".", 1)[0] == t:
            b = b.copy()
            b.loc[b.index < older, "adj_close"] *= 0.99
        return b

    own = []             # its own dividend list, read once for the step (U-B2c), names nothing
    monkeypatch.setattr(eodhd, "dividends", lambda symbol, *a, **k: own.append(symbol) or pd.DataFrame({"value": []}))
    monkeypatch.setattr(eodhd, "history", history)
    before = _rows(store, t)
    logs = []
    assert jobs.run_daily(s, store, day, None, log_fn=logs.append) == 0
    assert store.day_status(day) == "complete"
    pack = store.load_pack(day)
    assert pack["held_back"][t] == refetch.reason(dividend.DATE_DISPUTE, day, 1), logs
    assert _basis(pack)["history_differs"][t][0]["kind"] == "factor differs" and own == [jobs.symbol(t)]
    pd.testing.assert_frame_equal(_rows(store, t), before)          # none of its rows written


def test_a_split_whose_first_entry_was_not_saved_is_not_applied_again(tmp_path, fake_sources, panel, monkeypatch):
    """The reviewer's 1 (12-23), full nights: the first entry splits the kept rows and its save fails, so no record
    of the night is kept; the second entry finds the split in the stored factor and writes nothing."""
    n = Nights(tmp_path, panel, monkeypatch)
    d1 = n.days[1]
    n.split(d1)
    before = n.rows()
    real = n.store.save_day

    def fails(*a, **k):
        raise OSError("disk full")

    monkeypatch.setattr(n.store, "save_day", fails)
    with pytest.raises(OSError):
        n.run(d1)
    once = n.rows()
    monkeypatch.setattr(n.store, "save_day", real)
    pack, logs = n.run(d1)
    assert n.store.day_status(d1) == "complete", logs
    pd.testing.assert_frame_equal(n.rows(), once)
    old = before[before["date"] < pd.Timestamp(d1)]["adj_close"].to_numpy(dtype=float)
    assert once[once["date"] < pd.Timestamp(d1)]["adj_close"].to_numpy(dtype=float) == pytest.approx(old / 2)
    assert _basis(pack)["applied"][n.t][str(d1)]["how"] == "already in the stored factor"



def test_a_split_stored_below_a_late_row_is_held_not_applied_again_and_ends_after_a_rebase(tmp_path, fake_sources,
                                                                                          panel, monkeypatch):
    """The reviewer's addition 2 (12-23), adopted by the planner (C): a split ex D, D-1's row missing. Entry 1
    splits the rows up to D-2 and its save fails, so no record of the night is kept; entry 2 inserts the late D-1
    row at the factor of no action. The stored factor is then flat at D with the split's step at D-1: held as not
    as listed, the day complete, and the split not applied a second time. The planner's (g) 1: a rebase-style
    repair by hand (the D-1 row given the split's factor) ends the hold the next night, nothing written."""
    d0, d1, d2 = [d.date() for d in panel.dates[-4:-1]]
    n = Nights(tmp_path, panel, monkeypatch, held_on=d0)
    n.split(d1)
    n.run(d0)                                 # entry 1: no close for d0, held back
    n.late_fails = {2}                        # entry 2 (d1's first) cannot fetch the late d0 row
    real = n.store.save_day

    def fails(*a, **k):
        raise OSError("disk full")

    monkeypatch.setattr(n.store, "save_day", fails)
    with pytest.raises(OSError):
        n.run(d1)
    once = n.rows()
    assert pd.Timestamp(d0) not in set(pd.to_datetime(once["date"]))
    monkeypatch.setattr(n.store, "save_day", real)
    pack, logs = n.run(d1)                    # entry 3: the late d0 row goes in
    got = n.rows()
    dt = pd.to_datetime(got["date"])
    pd.testing.assert_frame_equal(got[dt < pd.Timestamp(d0)].reset_index(drop=True),
                                  once[pd.to_datetime(once["date"]) < pd.Timestamp(d0)].reset_index(drop=True))
    fac = (pd.to_numeric(got["adj_close"]) / pd.to_numeric(got["close"])).to_numpy(dtype=float)
    i0 = list(dt).index(pd.Timestamp(d0))
    assert fac[i0 - 1] / fac[i0] == pytest.approx(0.5) and fac[i0] / fac[i0 + 1] == pytest.approx(1.0), logs
    assert n.store.day_status(d1) == "complete", logs
    e = _basis(pack)["held"][n.t][str(d1)]
    assert e["kind"] == refetch.SPLIT_DIFFERS and e["why"] == (f"stored step 1 at the ex-date and 0.5 on {d0}, "
                                                               "listed 0.5 (split 2)"), logs
    assert pack["held_back"][n.t] == refetch.reason(refetch.SPLIT_DIFFERS, d1, 1)      # fixed words (U-B1c)
    assert any("held for a repair by hand (mca rebase)" in x for x in logs)
    rows = dividend.stored_rows(n.store, n.t)               # the repair: d0's row on the split's factor
    adj = pd.to_numeric(rows["adj_close"]).to_numpy(dtype=float)
    changed = np.array([x == d0 for x in rows["date"]])
    dividend.write_rows(n.store, rows, np.where(changed, adj * 0.5, adj), changed)
    repaired = n.rows()
    pack, logs = n.run(d2)
    assert n.t not in pack["held_back"] and "held" not in _basis(pack), logs
    assert f"  {n.t} ex {d1}: the held split is now in the stored factor; no longer held" in logs
    now = n.rows()
    keep = pd.to_datetime(now["date"]) < pd.Timestamp(d2)
    pd.testing.assert_frame_equal(now[keep].reset_index(drop=True),
                                  repaired[pd.to_datetime(repaired["date"]) < pd.Timestamp(d2)].reset_index(drop=True))

def _own_list(n, monkeypatch, ex):
    """The name's own split list still names the split on every later night (the usual second night)."""
    monkeypatch.setattr(eodhd, "splits", lambda symbol, key, start=None: pd.DataFrame(
        {"split": ["2.000000/1.000000"] if symbol.split(".")[0] == n.t else []},
        index=[pd.Timestamp(ex)] if symbol.split(".")[0] == n.t else []))


def _split_differs_nights(tmp_path, panel, monkeypatch):
    """The late-row night above (held as not as listed on d1), then d2 with no repair: [(night, pack, logs)]."""
    d0, d1, d2 = [d.date() for d in panel.dates[-4:-1]]
    n = Nights(tmp_path, panel, monkeypatch, held_on=d0)
    n.split(d1)
    _own_list(n, monkeypatch, d1)
    n.run(d0)
    n.late_fails = {2}
    real = n.store.save_day

    def fails(*a, **k):
        raise OSError("disk full")

    monkeypatch.setattr(n.store, "save_day", fails)
    with pytest.raises(OSError):
        n.run(d1)
    monkeypatch.setattr(n.store, "save_day", real)
    return n, d1, [(1, *n.run(d1)), (2, *n.run(d2))]


def _split_unshown_nights(tmp_path, panel, monkeypatch):
    """A false two-for-one listed on d1, the raw closes not halved: held as not shown on d1 and d2."""
    n = Nights(tmp_path, panel, monkeypatch)
    d1, d2 = n.days[1:3]
    n.split(d1, real=False)
    _own_list(n, monkeypatch, d1)
    return n, d1, [(1, *n.run(d1)), (2, *n.run(d2))]


@pytest.mark.parametrize("kind", [refetch.SPLIT_UNSHOWN, refetch.SPLIT_DIFFERS])
def test_a_split_holds_returns_and_steps_reach_no_request_on_its_first_and_second_night(tmp_path, fake_sources,
                                                                                         panel, monkeypatch, kind):
    """U-B1c (the reviewer and the planner, 14:13Z), full nights: a name held for either split kind, on its first and
    second night, its own split list still naming it. The pack's held-back reason is fixed words, and its
    data_quality rows hold none of the why; the hold's why (its returns, z or steps) is in no draft, research or
    release-day request body, and is still in completeness.basis and the nightly log."""
    import json

    from mca.brief import writer

    make = _split_unshown_nights if kind == refetch.SPLIT_UNSHOWN else _split_differs_nights
    n, d1, nights_ = make(tmp_path, panel, monkeypatch)
    for night, pack, logs in nights_:
        e = _basis(pack)["held"][n.t][str(d1)]
        assert e["kind"] == kind and e["nights"] == night, logs
        why = e["why"]
        assert any(why in x for x in logs), logs
        assert pack["held_back"][n.t] == refetch.reason(kind, d1, night)
        clauses = [c for part in why.split("; ") for c in part.split(", ")]
        rows = [r for r in pack["data_quality"] if r.get("ticker") == n.t]     # the screen may hold it too
        assert rows and not any(c in r["reason"] for r in rows for c in clauses), pack["data_quality"]
        bodies = [json.dumps(writer.write_request(pack)), json.dumps(writer.research_request(pack)),
                  json.dumps(writer.release_day_request(pack, []))]
        for body in bodies:                                    # the whole body, instructions and all
            assert why not in body
            for c in clauses:
                assert c not in body, c
        shown = [writer._pack_text(pack), json.dumps(writer.research_pack(pack)),
                 json.dumps(writer.release_day_view(pack, []))]        # the pack as each request carries it
        for text in shown:
            for words in ("raw return", "(z ", "after the write", "stored step", "contradict"):
                assert words not in text, words


def test_a_run_by_date_between_keeps_a_waiting_payout_and_the_next_night_applies_it(tmp_path, fake_sources, panel,
                                                                                    monkeypatch):
    """The reviewer's 3 (12-23): a payout waits from d0 (no close on its ex-date); d1 is run by date, which
    settles nothing on the guarded path, so its pack keeps the payout waiting and holds the name; d2's same-night
    run then stores the late row and applies it."""
    d0, d1, d2 = [d.date() for d in panel.dates[-5:-2]]
    n = Nights(tmp_path, panel, monkeypatch, held_on=d0)
    v, f = n.payout(d0, 0.004)
    pack, logs = n.run(d0)
    assert _basis(pack)["pending"][n.t][str(d0)]["why"] == refetch.WAIT_EX, logs
    n.entry += 1
    logs = []
    monkeypatch.setattr(jobs, "today_et", lambda: d2)
    assert jobs.run_daily(n.s, n.store, d1, None, log_fn=logs.append) == 0, logs[-8:]
    pack = n.store.load_pack(d1)
    e = _basis(pack)["pending"][n.t][str(d0)]
    assert (e["why"], e["since"], e["nights"]) == (refetch.WAIT_EX, str(d0), 2), logs
    assert pack["held_back"][n.t] == refetch.waiting_reason(refetch.WAIT_EX, d0, 2)
    assert f"  {n.t} ex {d0}: carried as it stood; a run for a past day settles no carried action" in logs
    before = n.rows()
    pack, logs = n.run(d2)
    assert "pending" not in _basis(pack) and n.t not in pack["held_back"], logs
    got = n.rows()
    old = before[before["date"] < pd.Timestamp(d0)]
    new = got[got["date"] < pd.Timestamp(d0)]["adj_close"].to_numpy(dtype=float)
    assert new == pytest.approx(old["adj_close"].to_numpy(dtype=float) * (1 - v / float(old["close"].iloc[-1])),
                                rel=1e-9)


def test_a_failed_refetch_keeps_a_payout_waiting_for_its_ex_date_row_asking_for_it(tmp_path, fake_sources, panel,
                                                                                    monkeypatch):
    """The reviewer's 6 (12-23): a night whose re-fetch fails records a carried payout as it stood, still waiting
    for its ex-date's row, so the next night asks for that row and applies the payout."""
    d0, d1, d2 = [d.date() for d in panel.dates[-5:-2]]
    n = Nights(tmp_path, panel, monkeypatch, held_on=d0)
    n.late_fails = {2}                                     # night d1: the ex-date row's call fails too
    v, f = n.payout(d0, 0.004)
    n.run(d0)
    inner = eodhd.history

    def history(sym, key, start=None, end=None):
        if n.entry == 2 and end is None and sym.split(".")[0] == n.t:
            from mca.data.http import SourceError
            raise SourceError("down")
        return inner(sym, key, start, end)

    monkeypatch.setattr(eodhd, "history", history)
    pack, logs = n.run(d1)
    assert _basis(pack)["pending"][n.t][str(d0)]["why"] == refetch.WAIT_EX, logs
    pack, logs = n.run(d2)
    assert f"  {d0} closes the payout waited for, inserted now: {n.t}" in logs, logs
    assert "pending" not in _basis(pack), logs


def test_names_whose_late_row_is_stored_do_not_count_against_the_cap(tmp_path, monkeypatch):
    """The reviewer's 6 (12-23): rows already stored are dropped before the RETRY_SYMBOLS cap, so names held back
    with their close stored (a payout's hold) never crowd out one that lacks its close."""
    store = CacheStore(tmp_path / "cache")
    prev, day = date(2025, 12, 4), date(2025, 12, 5)
    monkeypatch.setattr(jobs.clock, "previous_trading_day", lambda d: {day: prev, prev: date(2025, 12, 3)}[d])
    stored = [f"A{i}" for i in range(jobs.RETRY_SYMBOLS)]
    store.upsert_prices(pd.DataFrame([{"ticker": t, "date": pd.Timestamp(prev), "open": 10.0, "high": 10.0,
                                       "low": 10.0, "close": 10.0, "adj_close": 10.0, "volume": 1e6,
                                       "source": "eodhd"} for t in stored]))
    monkeypatch.setattr(store, "load_pack", lambda d: {"completeness": {"held_back": {"names": stored + ["B"]}}})
    asked = []

    def history(sym, key, start=None, end=None):
        asked.append(sym)
        return pd.DataFrame({c: [20.0] for c in ("open", "high", "low", "close", "adj_close")} | {"volume": [1e6]},
                            index=pd.to_datetime([prev]))

    monkeypatch.setattr(eodhd, "history", history)
    rows, got = jobs.late_closes(S, store, day, lambda *_: None)
    assert asked == ["B.US"] and got == {"B": str(prev)}


# ---------------------------------------------------------------- U-B2a: the one compare, recorded only


def _corrected(h, k, by):
    """The history with its raw close on DAYS[k] moved by `by` (dollars), its factor kept: a provider's revision."""
    h = h.copy()
    at = pd.to_datetime(h["date"]) == pd.Timestamp(DAYS[k])
    f = h.loc[at, "adj_close"] / h.loc[at, "close"]
    h.loc[at, "close"] = h.loc[at, "close"] + by
    h.loc[at, "adj_close"] = h.loc[at, "close"] * f
    return h


def _frame_of(closes, factor=None, days=DAYS):
    factor = factor or [1.0] * len(closes)
    return pd.DataFrame({"date": days[:len(closes)], "close": closes,
                         "adj_close": [round(c * x, 6) for c, x in zip(closes, factor, strict=True)]})


def _scale_of(frame, n):
    from mca.stats.robust import robust_center_scale
    r = pd.Series(frame["adj_close"]).pct_change(fill_method=None).dropna().to_numpy()
    return robust_center_scale(r[-n:])[1]


@pytest.mark.parametrize("n", [59, 60, 252, 400])
def test_the_bound_follows_the_scale_the_checks_score_with_from_60_returns(n):
    """The planner (16:42Z, the reviewer's point): min(1e-3, 0.2 x the robust scale of the last 252 stored one-day
    returns, as robust.score takes it, from 60 returns on); with 59 or fewer, 1e-3 alone."""
    assert (refetch.PRICE_BOUND, refetch.PRICE_SCALE_SHARE, refetch.PRICE_CENT) == (1e-3, 0.2, 0.01)
    assert (refetch.PRICE_SCALE_DAYS, refetch.PRICE_SCALE_MIN) == (252, 60)
    calm = _frame_of(_walk(n + 1, 100.0, 4e-4, 3))
    got = refetch.price_bound(calm, DAYS[n])
    if n < 60:
        assert got == 1e-3
    else:
        want = 0.2 * _scale_of(calm, min(n, 252))
        assert want < 1e-3 and got == pytest.approx(want, rel=1e-12)
        if n > 252:                                                     # the last 252 only, not all of them
            assert got != pytest.approx(0.2 * _scale_of(calm, n), rel=1e-9)


def test_the_bound_is_a_tenth_of_a_percent_for_a_volatile_name_or_one_with_no_scale():
    assert refetch.price_bound(_frame_of(_walk(401, 100.0, 2e-2, 3)), DAYS[400]) == 1e-3
    assert refetch.price_bound(_frame_of([50.0] * 401), DAYS[400]) == 1e-3                       # no usable scale
    calm = _frame_of(_walk(401, 100.0, 4e-4, 3))
    assert refetch.price_bound(calm, DAYS[40]) == 1e-3            # the scale is taken from rows up to the date only


def test_within_the_bound_is_its_share_of_the_close_or_one_cent():
    assert refetch.within_bound(155.50, 155.57, 1e-3)            # XBI on 12-22, +0.045% (the planner's run)
    assert refetch.within_bound(155.50, 155.6555, 1e-3)          # exactly at the bound
    assert not refetch.within_bound(155.50, 155.66, 1e-3)
    assert refetch.within_bound(5.00, 5.01, 8e-5)                # one cent is always within it
    assert refetch.within_bound(5.01, 5.00, 8e-5)
    assert not refetch.within_bound(5.00, 5.02, 8e-5)
    assert 82.04 - 82.03 > 0.01 and refetch.within_bound(82.03, 82.04, 1e-5)   # one cent exactly, float residue
    assert refetch.within_bound(82.04, 82.03, 1e-5) and not refetch.within_bound(82.03, 82.0401, 1e-5)


@pytest.mark.parametrize("stored, provider", [(48.095, 48.10), (48.10, 48.095), (51.315, 51.32), (51.32, 51.315),
                                              (48.105, 48.10), (48.10, 48.105)])
def test_a_half_cent_given_to_the_cent_is_no_difference_either_way_round(stored, provider):
    """The planner (16:42Z): a later read rounding a stored half cent (CSX, FAST) is not a revision: not listed,
    not counted, not printed. Either rounding mode (48.105 and 48.095 both to 48.10: the planner, 17:37Z)."""
    assert refetch.rounding_only(stored, provider)
    closes = _walk(401, 40.0, 4e-3, 1)
    closes[399] = stored
    prov = list(closes)
    prov[399] = provider
    book = refetch.Book(DAYS[400])
    lines = []
    book.compared_tonight("CSX", refetch.compare(_frame_of(closes), _frame_of(prov), DAYS[400], set()), False,
                          lines.append)
    assert book.record() == {} and lines == []
    assert book.counts()["rows_within"] == 0 and book.counts()["names_compared"] == 1


def test_a_cent_beyond_the_half_cent_is_a_correction():
    assert not refetch.rounding_only(48.095, 48.11) and not refetch.rounding_only(48.10, 48.11)
    # The exact rule (the planner, 17:37Z; the reviewer's 1, 17:47Z): half a unit of the COARSER side only, so a
    # 4-decimal read half a cent and more from a 2-decimal close is a difference, though no rounding gives it.
    assert not refetch.rounding_only(48.1054, 48.10) and not refetch.rounding_only(48.10, 48.1054)
    # A close ending in a zero cent is a 2-decimal close (basis.MIN_DECIMALS), not 1 or 0 from its float.
    assert (basis.value_decimals(48.10, None), basis.value_decimals(50.00, None)) == (2, 2)
    assert not refetch.rounding_only(48.10, 48.14) and not refetch.rounding_only(50.00, 50.04)
    # One cent either way round on a close given to the cent; the two downward ones of the planner's run.
    for a, b in ((82.03, 82.04), (82.04, 82.03), (267.60, 267.59), (76.17, 76.16)):
        assert not refetch.rounding_only(a, b) and not refetch.rounding_only(b, a), (a, b)
    # Rounding only, not basis.step_tolerance's 1e-4 floor: three cents on 497.30 (6e-5) is a revision.
    assert not refetch.rounding_only(497.30, 497.33) and 0.03 / 497.30 < basis.STEP_FLOOR


@pytest.mark.parametrize("by, within", [(0.02, True), (1.0, False)])
def test_a_corrected_raw_close_is_recorded_with_the_bound_and_written_only_within_it(w, by, within):
    closes, f, h = _name(w)
    h = _corrected(h, 399, by)
    bound = refetch.price_bound(refetch.dividend.stored_rows(w.store, "FUND"), DAYS[400])
    assert 2e-4 < bound < 1e-3                  # 0.2 x this name's scale; $0.02 on $35 is within it, $1 is not
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    rec = book.record()
    (c,) = rec["price_corrections"]["FUND"]
    want = {"date": str(DAYS[399]), "stored": closes[399], "provider": pytest.approx(closes[399] + by),
            "change": pytest.approx(by / closes[399], abs=1e-8), "within": within}
    if not within:          # U-B2b: the payout ex D settled on the stored D-1 (the planner's F, 17:44Z)
        want["payout_settled"] = {"ex": str(DAYS[400]), "amount": 0.30}
    assert c == want, lines
    assert rec["price_counts"] == {"names_compared": 1, "names_within": int(within), "rows_within": int(within),
                                   "names_over": int(not within), "rows_over": int(not within)}
    c399 = round(closes[399] + by, 2) if within else closes[399]                # U-B2b: written within it only
    assert pd.to_numeric(w.rows("FUND")["close"]).tolist() == closes[:399] + [pytest.approx(c399)] + closes[400:]
    # The line whole (the planner's 6, 17:37Z): the ticker, the date, both closes as given, the change and the bound.
    want = (f"  FUND {DAYS[399]}: the history's raw close {round(closes[399] + by, 2)} against the stored "
            f"{closes[399]} ({c['change']:+.4%}), {'within' if within else 'over'} the bound ({bound:.2e}, one cent "
            "allowed); recorded")
    assert [x for x in lines if x.startswith(f"  FUND {DAYS[399]}: ")] == [want], lines
    assert book.count_line() == ("  price corrections in re-fetched histories: "
                                 + ("1 within the bound on 1 of 1 name compared (100%); 0 over it on 0 (0%)"
                                    if within else
                                    "0 within the bound on 0 of 1 name compared (0%); 1 over it on 1 (100%)"))


def test_a_night_with_no_correction_keeps_its_record_and_prints_its_count(w):
    closes, f, h = _name(w)
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    assert book.record() == {}, lines
    assert book.count_line() == ("  price corrections in re-fetched histories: 0 within the bound on 0 of 1 name "
                                 "compared (0%); 0 over it on 0 (0%)")
    assert refetch.Book(DAYS[400]).count_line() == ("  price corrections in re-fetched histories: no history "
                                                    "compared tonight")


def test_the_night_count_line_is_printed_with_the_record(w):
    closes, f, h = _name(w)
    book, _, _ = _night(w, "FUND", 400, [_div(400, 0.30)], _corrected(h, 398, 0.02))
    lines, gaps = [], {}
    jobs._basis_record(book, {}, gaps, lines.append)
    assert lines[0] == ("  price corrections in re-fetched histories: 1 within the bound on 1 of 1 name compared "
                        "(100%); 0 over it on 0 (0%)")
    assert gaps["basis"]["price_corrections"]["FUND"][0]["date"] == str(DAYS[398])


def test_a_board_only_fund_is_counted_and_never_in_the_pack(w):
    closes, f, h = _name(w)
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], _corrected(h, 399, 0.02), fund=True)
    assert "price_corrections" not in book.record() and "price_counts" not in book.record(), lines
    assert book.counts() == {"names_compared": 1, "names_within": 1, "rows_within": 1, "names_over": 0,
                             "rows_over": 0}


@pytest.mark.parametrize("by, how", [(0.02, "history"), (0.10, "kept rows, volume from the history")])
def test_a_split_written_in_full_keeps_its_corrections_for_a_second_entry(w, by, how):
    """U-B2b: within the bound the history is written in full, the revised close with it; over it (an older date,
    so no hold) the kept rows take the split's factor and the history's volume, and the stored close stays."""
    closes, stored, h = _split(w)
    h = _corrected(h, 395, by)
    first, lines, _ = _night(w, "SPL", 400, [SPLIT], h)
    rec = first.record()
    assert rec["applied"]["SPL"][str(DAYS[400])]["how"] == how, lines
    assert [(c["date"], c["within"]) for c in rec["price_corrections"]["SPL"]] == [(str(DAYS[395]), by < 0.05)]
    assert w.rows("SPL")["close"].iloc[395] == pytest.approx(closes[395] + (by if by < 0.05 else 0.0))
    again, lines, _ = _night(w, "SPL", 400, [SPLIT], h, book=refetch.Book(DAYS[400], tonight=rec))
    assert again.record()["price_corrections"] == rec["price_corrections"], lines


def test_a_split_the_provider_carries_in_its_raw_closes_is_no_correction():
    """Raw closes the provider split-adjusts are off the stored ones by the split's ratio before it: the stretch's
    median, not a correction on every date (factor_steps' rule)."""
    closes = _walk(401, 80.0, 4e-3, 7)
    stored = _frame_of(closes[:400] + [round(closes[400] / 2, 2)])
    prov = _frame_of([round(c / 2, 6) for c in closes[:400]] + [round(closes[400] / 2, 2)])
    got = refetch.compare(stored, prov, DAYS[400], {DAYS[400]}, {DAYS[400]})
    assert got["corrections"] == []
    prov.loc[prov["date"] == DAYS[300], ["close", "adj_close"]] += 0.01           # one cent: always within
    got = refetch.compare(stored, prov, DAYS[400], {DAYS[400]}, {DAYS[400]})
    assert [(c["date"], c["within"]) for c in got["corrections"]] == [(str(DAYS[300]), True)]


@pytest.mark.parametrize("who", ["provider", "stored"])
def test_a_moved_step_is_a_date_dispute_with_each_sides_date(who):
    """The same payout stepping two sessions apart: the history's own factor steps at DAYS[398] while the list and
    the stored rows say DAYS[400], or the stored rows step at DAYS[398] and the history at DAYS[400]."""
    closes = _walk(401, 40.0, 4e-3, 1)
    at = {"provider": (400, 398), "stored": (398, 400)}[who]
    stored = _frame_of(closes, [0.99 if j < at[0] else 1.0 for j in range(401)])
    prov = _frame_of(closes, [0.99 if j < at[1] else 1.0 for j in range(401)])
    got = refetch.compare(stored, prov, DAYS[400], {DAYS[400]})
    assert [x["kind"] for x in got["steps"]] == ["moved step"]
    (d,) = got["disputes"]
    assert d == {"stored_date": str(DAYS[at[0]]), "provider_date": str(DAYS[at[1]]),
                 "factor": got["steps"][0]["ratio"]}


# The planner's read-only run 51234736451 (12-23): the ten raw closes that differ, signs and dates included (the
# planner, 17:47Z and 18:20Z, for a night D = 2026-12-22): at D (index 400) XBI +0.07, XLK +0.05, DIA +0.02; at
# D-1 (399) XLY +0.03, XLF +0.01, DIA +0.08, HYG -0.01, XLK +0.02, XLV -0.02, IWM -0.01. (U-B2b puts right the
# dates b6ecd68 had: XLK's two amounts were on each other's day, and XLY, XLF, HYG, XLV and IWM were at D.) Three
# pairs are the run's own closes (XBI, HYG, IWM); the other levels are the funds' rough prices.
REAL_TEN = {"XBI": (155.50, {400: 0.07}), "XLK": (290.0, {399: 0.02, 400: 0.05}), "XLY": (238.0, {399: 0.03}),
            "XLF": (52.0, {399: 0.01}), "DIA": (480.0, {399: 0.08, 400: 0.02}), "HYG": (76.17, {399: -0.01}),
            "XLV": (145.0, {399: -0.02}), "IWM": (267.60, {399: -0.01})}


def test_the_counts_on_a_night_shaped_like_the_planners_run_are_ten_rows_on_eight_of_52_names():
    """The planner's read-only run 51234736451 (12-23): 52 funds, 10 raw closes differ on 8 names, all on the last
    two sessions, all within the bound (XBI +0.07 on 155.50 the largest), three of them down a cent or two. Every
    one is recorded (the reviewer's 1: a cent down was read as rounding), and no count of them is a fault."""
    book = refetch.Book(DAYS[400])
    names = [*REAL_TEN, *(f"N{n:02d}" for n in range(52 - len(REAL_TEN)))]
    for n, t in enumerate(names):
        level, by = REAL_TEN.get(t, (40.0 + n, {}))
        closes = _walk(401, level, 1e-2, 100 + n)
        if t in ("XBI", "HYG", "IWM"):            # the run's own close on its one date
            closes[min(by)] = level
        stored, prov = _frame_of(closes), _frame_of(closes)
        for k, x in by.items():
            prov.loc[prov["date"] == DAYS[k], ["close", "adj_close"]] = round(closes[k] + x, 2)
        got = refetch.compare(stored, prov, DAYS[400], set())
        assert [(c["date"], round(c["provider"] - c["stored"], 2), c["within"]) for c in got["corrections"]] == [
            (str(DAYS[k]), x, True) for k, x in sorted(by.items())], t
        book.compared_tonight(t, got, False, lambda *_: None)
    assert book.counts() == {"names_compared": 52, "names_within": 8, "rows_within": 10, "names_over": 0,
                             "rows_over": 0}
    assert book.count_line() == ("  price corrections in re-fetched histories: 10 within the bound on 8 of 52 names "
                                 "compared (15%); 0 over it on 0 (0%)")


@pytest.mark.parametrize("stored, provider", [(82.03, 82.04), (82.04, 82.03)])
def test_a_cent_either_way_on_a_close_given_to_the_cent_is_a_correction_within_the_bound(stored, provider):
    """The planner's pins (17:37Z): 82.04 against 82.03 and 82.03 against 82.04 are differences, both within."""
    closes = _walk(401, 80.0, 4e-3, 1)
    closes[399] = stored
    prov = list(closes)
    prov[399] = provider
    got = refetch.compare(_frame_of(closes), _frame_of(prov), DAYS[400], set())
    assert [(c["date"], c["stored"], c["provider"], c["within"]) for c in got["corrections"]] == [
        (str(DAYS[399]), stored, provider, True)]


def _split_raw(ex: int, adjusted: bool = False):
    """Stored rows and a history split two for one ex DAYS[ex]: the raw closes halve there on both sides (the
    provider's shape), or, `adjusted`, the history's raw closes before it are halved too."""
    closes = _walk(401, 234.0, 4e-3, 7)
    closes[ex:] = [round(c / 2, 2) for c in closes[ex:]]
    fac = [0.5 if j < ex else 1.0 for j in range(401)]
    stored = _frame_of(closes)
    raw = [round(c / 2, 6) if (adjusted and j < ex) else c for j, c in enumerate(closes)]
    prov = pd.DataFrame({"date": DAYS[:401], "close": raw,
                         "adj_close": [round(c * x, 6) for c, x in zip(closes, fac, strict=True)]})
    return closes, stored, prov


@pytest.mark.parametrize("adjusted", [False, True])
@pytest.mark.parametrize("ex", [400, 399])
@pytest.mark.parametrize("by, within", [(0.05, True), (0.50, False)])
def test_a_revised_close_just_after_a_listed_split_is_one_correction_on_its_own_date(ex, by, within, adjusted):
    """The reviewer's 2 (17:47Z): from the last listed split on the line is 1, not the stretch's median. A split ex
    D with D revised was its own median (nothing recorded); ex D-1, the median of two split the change across both
    dates, each with a stored close that was not the stored one."""
    closes, stored, prov = _split_raw(ex, adjusted)
    prov.loc[prov["date"] == DAYS[400], "close"] = round(closes[400] + by, 2)
    got = refetch.compare(stored, prov, DAYS[400], {DAYS[ex]}, {DAYS[ex]})
    assert [(c["date"], c["stored"], c["provider"], c["within"]) for c in got["corrections"]] == [
        (str(DAYS[400]), closes[400], round(closes[400] + by, 2), within)]


def test_a_stretch_of_two_dates_between_listed_splits_records_nothing():
    """Two listed splits two sessions apart: the two dates between them are their own median, so no line, and a
    revision there is not recorded (said in compare's docstring); the last stretch still is."""
    closes = _walk(401, 234.0, 4e-3, 7)
    stored = _frame_of(closes)
    prov = _frame_of(closes)
    prov.loc[prov["date"] == DAYS[399], "close"] += 0.50
    prov.loc[prov["date"] == DAYS[400], "close"] += 0.05
    got = refetch.compare(stored, prov, DAYS[400], {DAYS[398], DAYS[400]}, {DAYS[398], DAYS[400]})
    assert [c["date"] for c in got["corrections"]] == [str(DAYS[400])]


def test_the_correction_line_gives_both_closes_as_they_are_for_a_close_of_five_figures():
    """The print names both closes (the planner's 6, 17:37Z): to the cent at any size, not to six figures."""
    closes = _walk(401, 12345.67, 1e-3, 1)
    prov = list(closes)
    prov[400] = round(closes[400] + 0.08, 2)
    got = refetch.compare(_frame_of(closes), _frame_of(prov), DAYS[400], set())
    lines = []
    refetch.Book(DAYS[400]).compared_tonight("BIG", got, False, lines.append)
    (c,) = got["corrections"]
    assert lines == [f"  BIG {DAYS[400]}: the history's raw close {prov[400]} against the stored {closes[400]} "
                     f"({c['change']:+.4%}), within the bound ({got['bound']:.2e}, one cent allowed); recorded"]


# ---------------------------------------------------------------- U-B2b: the bounded writes


def _compared(book, names_over, names_within=0, names_same=0):
    """A night's compares without stored rows: `names_over` names with a close over the bound, and so on."""
    for k in range(names_over):
        book.compared[f"O{k:02d}"] = [{"date": str(DAYS[399]), "within": False}]
    for k in range(names_within):
        book.compared[f"W{k:02d}"] = [{"date": str(DAYS[399]), "within": True}] * 5
    for k in range(names_same):
        book.compared[f"S{k:02d}"] = []
    return book


@pytest.mark.parametrize("over, within, same, fault", [
    (11, 0, 41, True), (10, 0, 42, False), (3, 0, 2, True), (3, 0, 3, False), (2, 0, 0, False),
    (0, 52, 0, False), (10, 40, 0, False)])
def test_a_file_fault_is_more_than_10_names_over_or_3_and_more_than_half(over, within, same, fault):
    """The planner (16:40Z): more than PRICE_FAULT_NAMES names over the bound, or at least PRICE_FAULT_FEW that
    are more than half of the names compared; corrections within the bound never count, however many."""
    assert (refetch.PRICE_FAULT_NAMES, refetch.PRICE_FAULT_FEW) == (10, 3)
    book = _compared(refetch.Book(DAYS[400]), over, within, same)
    assert refetch.is_fault(book.compared) is fault
    lines = []
    assert book.judge_fault(lines.append) is fault
    assert bool(lines) is fault and all(x.startswith("::warning::price corrections: ") for x in lines)


def test_a_fault_nights_warning_names_at_most_20_and_gives_the_count():
    book = _compared(refetch.Book(DAYS[400]), 25, 0, 27)
    lines = []
    book.judge_fault(lines.append)
    shown = ", ".join(f"O{k:02d}" for k in range(20))
    assert lines == [(f"::warning::price corrections: 25 of 52 names compared are over the bound ({shown}, ...), a "
                      "fault in the provider's file: no close corrected and no history written in full tonight; "
                      "payouts and splits settle on the stored rows")]
    lines = []
    book.judge_fault(lines.append, past=True)
    assert lines[0].endswith("a fault in the provider's file: a run for a past day: every re-based name is held for "
                             "the fault and none of its rows written")
    assert book.counts()["fault"] is True and "fault" not in refetch.Book(DAYS[400]).counts()


def test_a_real_split_is_no_correction_and_never_counts_toward_a_fault():
    """The planner (17:44Z): a 2-for-1 whose raw closes halve at the ex-date in the stored rows and in the history
    compares as the same on every date, so a night of splits is no fault."""
    book = refetch.Book(DAYS[400])
    for n in range(4):
        closes = _walk(401, 80.0 + n, 4e-3, 7 + n)
        closes[400:] = [round(c / 2, 2) for c in closes[400:]]
        stored = _frame_of(closes)
        prov = _frame_of(closes, [0.5 if j < 400 else 1.0 for j in range(401)])
        got = refetch.compare(stored, prov, DAYS[400], {DAYS[400]}, {DAYS[400]})
        assert got["corrections"] == []
        book.compared_tonight(f"P{n}", got, False, lambda *_: None)
    assert not refetch.is_fault(book.compared) and book.counts()["names_over"] == 0


@pytest.mark.parametrize("by, within", [(0.02, True), (1.0, False)])
def test_a_revised_close_before_a_payout_is_corrected_within_the_bound_and_never_over_it(w, by, within):
    """U-B2b (the planner's Q2 (i) and point 5, 16:40Z): within the bound the stored close and adj_close are
    rewritten before the payout settles (adj_close at the stored factor), so 1 - v/c reads the corrected close.
    Over it, nothing is written for the close, the name is held tonight (D-1), and the payout settles on the stored
    close and says so in the correction (the planner's F, 17:44Z). Settled twice: the second entry applies nothing."""
    closes, f, h = _name(w)
    h = _corrected(h, 399, by)
    bound = refetch.price_bound(refetch.dividend.stored_rows(w.store, "FUND"), DAYS[400])
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    rec = book.record()
    (c,) = rec["price_corrections"]["FUND"]
    rows = w.rows("FUND")
    c399 = round(closes[399] + by, 2) if within else closes[399]
    assert pd.to_numeric(rows["close"]).tolist() == closes[:399] + [pytest.approx(c399)] + closes[400:], lines
    assert rows["open"].tolist() == closes and rows["volume"].tolist() == [1000.0] * 401   # as stored
    f2 = 1 - 0.30 / c399
    want = np.array(closes[:399] + [c399]) * f2
    assert np.allclose(w.adj("FUND")[:400], want, rtol=2e-6, atol=0), lines
    held = {}
    book.reasons(held)
    if within:
        assert "payout_settled" not in c and "price_held" not in rec and held == {}
        assert f"  FUND: 1 stored close corrected within the bound ({DAYS[399]}): the close and the adjusted close " \
               "at the stored factor" in lines
    else:
        assert c["payout_settled"] == {"ex": str(DAYS[400]), "amount": 0.30}
        assert [x["date"] for x in rec["price_held"]["FUND"]] == [str(DAYS[399])]
        assert rec["price_held"]["FUND"][0]["bound"] == bound      # the bound on the rows as stored before tonight
        assert held == {"FUND": "close not confirmed: price correction over the bound"}
    _, lines2, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h, book=refetch.Book(DAYS[400], tonight=rec))
    assert np.allclose(w.adj("FUND")[:400], want, rtol=2e-6, atol=0), lines2       # not applied twice
    assert any("already" in x for x in lines2), lines2


def test_a_fault_night_corrects_no_close(w):
    closes, f, h = _name(w)
    book = _compared(refetch.Book(DAYS[400]), 11, 0, 30)
    book.judge_fault(lambda *_: None)
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], _corrected(h, 398, 0.02), book=book)
    assert pd.to_numeric(w.rows("FUND")["close"]).tolist() == closes, lines
    assert "  FUND: 1 close within the bound not corrected: a file fault tonight" in lines
    assert np.allclose(w.adj("FUND")[:400], np.array(closes[:400]) * f, rtol=2e-6, atol=0)   # the payout settles


def test_an_older_close_over_the_bound_is_kept_and_printed_for_a_person_and_the_name_is_not_held(w):
    closes, f, h = _name(w)
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], _corrected(h, 390, 1.0))
    assert pd.to_numeric(w.rows("FUND")["close"]).tolist() == closes
    assert f"  FUND {DAYS[390]}: over the bound: the stored close {closes[390]} kept against the history's " \
           f"{round(closes[390] + 1.0, 2)}, for a person to settle (no command settles it yet)" in lines
    held = {}
    book.reasons(held)
    assert held == {} and "price_held" not in book.record()


def test_a_price_hold_is_fixed_words_keyed_on_the_page_blanks_its_driver_and_is_never_a_payout_reason():
    """The planner's A (17:42Z): PRICE_PREFIX, its own key, a driver blanked, and not a payout reason."""
    import re

    from mca.stats import quality
    r = refetch.PRICE_REASON
    assert r == "close not confirmed: price correction over the bound" and not re.search(r"\d", r)
    assert r.startswith(quality.PRICE_PREFIX) and quality.reason_keys(r) == ["close_not_confirmed"]
    assert not refetch.is_payout_reason(r) and r.startswith(quality.HELD_PREFIXES)
    assert industries.held_drivers({"USO": r}) == {"oil": f"driver held back, USO: {r}"}
    assert industries.held_drivers({}, {"HYG": {"reason": r}}) == {"credit": f"driver held back, HYG: {r}"}


def test_a_payout_holds_words_win_over_a_price_hold_and_the_record_keeps_both(w):
    """The planner's B (17:42Z): a payout hold on its third night and a close over the bound at D-1: the payout
    hold's words and night count, and completeness.basis holds both."""
    closes, f, h = _name(w)
    book = refetch.Book(DAYS[400])
    book.since[("FUND", str(DAYS[390]))] = str(DAYS[398])
    book.hold("FUND", [_div(390, 0.10)], dividend.DATE_DISPUTE)
    book, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], _corrected(h, 399, 1.0), book=book)
    held = {}
    book.reasons(held)
    assert held == {"FUND": refetch.reason(dividend.DATE_DISPUTE, DAYS[398], 3)}, lines
    rec = book.record()
    assert set(rec) >= {"held", "price_held", "price_corrections"}


def test_a_price_hold_is_not_carried_and_leaves_nothing_for_the_fund_record(w):
    """Not carried (the planner's 2, 17:39Z): the next night's book has no hold from it, only the one re-fetch."""
    closes, f, h = _name(w)
    book, _, _ = _night(w, "FUND", 400, [_div(400, 0.30)], _corrected(h, 400, 1.0))
    rec = book.record()
    assert "price_held" in rec
    nb, lines = refetch.Book(DAYS[401]), []
    refetch.carry(nb, rec, w.store, lines.append, S)
    assert nb.held == {} and nb.pending == {} and nb.due == {} and nb.price_recheck == {"FUND"}, lines
    nb2 = refetch.Book(DAYS[402])
    refetch.carry(nb2, rec, w.store, lambda *_: None, S)
    assert nb2.price_recheck == set()                     # a night later: not fetched for this reason
    from mca.store import stale_from_refetches
    assert stale_from_refetches([{"ticker": "FUND", "day": str(DAYS[400]), "ok": False,
                                  "reason": refetch.PRICE_REASON},
                                 {"ticker": "FUND", "day": str(DAYS[401]), "ok": True, "reason": None}],
                                DAYS[401]) == {}


@pytest.mark.parametrize("next_close", ["still over", "back to ours", "within"])
def test_a_name_held_for_its_d_is_re_fetched_the_next_night_once(w, next_close):
    """The reviewer and the planner (18:05Z): two whole nights, nothing listed on the second. Still over the bound:
    held again (its D is now D-1); the provider back to our close: clear; within the bound: corrected."""
    closes, f, h = _name(w, k=401, amount=0.0)
    h400 = _corrected(h, 400, 1.0)
    first, _, _ = _night(w, "FUND", 400, [], h400)
    assert "price_held" in first.record()
    nb, lines = _next(first, w, 401)
    assert nb.price_recheck == {"FUND"}
    h401 = {"still over": h400, "back to ours": h, "within": _corrected(h, 400, 0.01)}[next_close]
    second, lines2, _ = _night(w, "FUND", 401, [], h401, book=nb)
    held = {}
    second.reasons(held)
    rec = second.record()
    if next_close == "still over":
        assert held == {"FUND": refetch.PRICE_REASON} and rec["price_held"]["FUND"][0]["date"] == str(DAYS[400])
    else:
        assert held == {} and "price_held" not in rec, lines2
    if next_close == "within":
        assert float(w.rows("FUND")["close"].iloc[400]) == pytest.approx(closes[400] + 0.01)
    third, _ = _next(second, w, 402)
    assert third.price_recheck == set()


def _raw(h):
    """A prices_long history as eodhd.history gives it."""
    x = h.copy()
    x["date"] = pd.to_datetime(x["date"])
    return x.set_index("date")[["open", "high", "low", "close", "adj_close", "volume"]]


def test_a_board_only_fund_over_the_bound_at_d_is_not_ok_tonight_only(w, monkeypatch):
    """The planner's C (17:42Z): its record says so with the same words; a not-ok record makes it stale, so it is
    fetched again the next night (nothing new for a fund, 18:05Z), and that retry clears it as for any fund."""
    closes, f, h = _name(w)
    _night(w, "FUND", 400, [_div(400, 0.30)], _corrected(h, 400, 1.0), fund=True)
    assert w.store.stale_funds(DAYS[400])["FUND"]["reason"] == refetch.PRICE_REASON
    monkeypatch.setattr(eodhd, "history", lambda *a, **k: _raw(h))
    lines = []
    jobs._quiet_fund(S, w.store, "FUND", str(DAYS[400]), DAYS[401], lines.append)
    assert "FUND" not in w.store.stale_funds(DAYS[401]), lines


def _split_vol(w, in_history=True):
    """A 2-for-1 ex DAYS[400] whose volumes are in the provider's shape (inferred from our stored rows for XLK, XLY
    and XLE at 2025-12-05, not read from the provider's volume itself): the store's volume before the ex-date is
    in old shares, the history's in new shares, twice as many."""
    rng = np.random.default_rng(11)
    vol = [float(round(1e6 * x)) for x in np.exp(rng.normal(0, 0.1, 401))]
    closes = _walk(401, 80.0, 4e-3, 7)
    closes[400:] = [round(c / 2, 2) for c in closes[400:]]
    new_shares = [v * 2 for v in vol]                                           # every session in new shares
    old_shares = [v if j < 400 else v * 2 for j, v in enumerate(vol)]           # before the ex-date in old shares
    w.store.upsert_instruments(pd.DataFrame({"name": ["SPL"], "asset_class": "etf", "in_universe": True},
                                            index=["SPL"]))
    w.store.upsert_prices(pd.DataFrame([
        {"ticker": "SPL", "date": pd.Timestamp(d), "open": c, "high": c, "low": c, "close": c, "adj_close": c,
         "volume": v, "source": "eodhd"} for d, c, v in zip(DAYS[:401], closes, old_shares, strict=True)]))
    fac = [0.5 if (j < 400 and in_history) else 1.0 for j in range(401)]
    h = _history("SPL", closes, fac)
    h["volume"] = new_shares if in_history else old_shares
    return closes, h


@pytest.mark.parametrize("path", ["full", "kept rows", "kept rows, fault"])
def test_a_split_alone_raises_no_volume_flag_on_either_write(w, path):
    """The planner's 17:40Z (d): after the split the stored volume before it is the history's, in new shares, so
    the volume check reads the ex-date's volume against an average in the same shares. The fixture's 400 sessions
    are under the check's 500 for a percentile, so the z-score it would flag on is pinned, and the ratio."""
    from mca.config import Thresholds, Windows
    from mca.stats import checks
    closes, h = _split_vol(w)
    book = refetch.Book(DAYS[400])
    if path != "full":
        h = _corrected(h, 390, 2.0)             # an older close over the bound: no full write
    if path == "kept rows, fault":
        _compared(book, 11, 0, 30)
        book.judge_fault(lambda *_: None)
    book, lines, _ = _night(w, "SPL", 400, [SPLIT], h, book=book)
    how = book.record()["applied"]["SPL"][str(DAYS[400])]["how"]
    assert how == ("history" if path == "full" else "kept rows, volume from the history"), lines
    spec = checks.default_specs(Thresholds(), Windows())["volume"]
    (res,) = checks.check_volume(w.store.load_panel(), pd.Timestamp(DAYS[400]), spec, set())
    assert 0.7 < res.detail["ratio_to_20d"] < 1.4 and res.z < spec.z and not res.flagged, (res, lines)
    if path != "full":
        assert float(w.rows("SPL")["close"].iloc[390]) == closes[390]            # no close from the history


def test_a_fault_night_split_takes_no_close_from_the_history_but_its_volume(w):
    closes, stored, h = _split(w)
    book = _compared(refetch.Book(DAYS[400]), 11, 0, 30)
    book.judge_fault(lambda *_: None)
    h = _corrected(h, 395, 0.02)
    h["volume"] = 2000.0
    book, lines, _ = _night(w, "SPL", 400, [SPLIT], h, book=book)
    rows = w.rows("SPL")
    assert book.record()["applied"]["SPL"][str(DAYS[400])]["how"] == "kept rows, volume from the history", lines
    assert float(rows["close"].iloc[395]) == closes[395] and rows["volume"].iloc[:400].tolist() == [2000.0] * 400
    assert any(x.endswith("volume from the history, prices as stored (a file fault tonight)") for x in lines)


@pytest.mark.parametrize("second", ["still over", "back to ours"])
def test_two_whole_nights_a_close_over_the_bound_on_d_is_re_fetched_once_the_next_night(tmp_path, fake_sources,
                                                                                      panel, monkeypatch, second):
    """The reviewer and the planner (18:05Z), through run_daily: night 1 lists a payout and the history revises
    D's close by more than the bound, so the name is held. Night 2 lists nothing, and the name is re-fetched for
    that reason alone: still over, held again (D is now D-1); back to our close, clear. Night 3: not fetched for
    this reason."""
    n = Nights(tmp_path, panel, monkeypatch, adjusts=True)
    d0, d1, d2 = n.days[1], n.days[2], n.days[3]
    n.payout(d0, 0.01)
    inner, fetched, revise, night = eodhd.history, [], {"on": True}, {"d": d0}

    def history(sym, key, start=None, end=None):
        if sym.split(".")[0] != n.t or end is not None:
            return inner(sym, key, start, end)
        h = inner(sym, key, start, night["d"])     # the re-fetch: every close to tonight's (the fixture stops early)
        fetched.append(sym)
        at = pd.Timestamp(d0)
        if revise["on"] and at in h.index:
            h = h.copy()
            f = h.at[at, "adj_close"] / h.at[at, "close"]
            h.at[at, "close"] = h.at[at, "close"] * 1.05
            h.at[at, "adj_close"] = h.at[at, "close"] * f
        return h

    monkeypatch.setattr(eodhd, "history", history)
    pack, logs = n.run(d0)
    assert pack["held_back"][n.t] == refetch.PRICE_REASON and len(fetched) == 1, logs[-12:]
    assert _basis(pack)["price_held"][n.t][0]["date"] == str(d0)
    fetched.clear()
    revise["on"] = second == "still over"
    night["d"] = d1
    pack, logs = n.run(d1)
    assert len(fetched) == 1, logs                                      # re-fetched for this reason alone
    assert f"  re-fetched again tonight, a close over the bound last night: {n.t}" in logs
    if second == "still over":
        assert pack["held_back"][n.t] == refetch.PRICE_REASON
    else:
        assert n.t not in pack.get("held_back", {}) and "price_held" not in _basis(pack)
    assert n.store.day_status(d1) == "complete"
    fetched.clear()
    night["d"] = d2
    pack, logs = n.run(d2)
    assert fetched == [] and n.t not in pack.get("held_back", {}), logs


def test_a_correction_keeps_the_stored_factor_and_the_stretchs_ratio():
    """refetch.corrected_rows: the close moves by provider / stored (the compare's stored side is the stored close
    times its stretch's ratio, here 2 before a listed 2-for-1), and adj_close is that close times the STORED factor
    (here 0.98 after an earlier payout), never the provider's; open, high, low and volume as stored; a date not
    named, or named over the bound, is not in it."""
    stored = pd.DataFrame({"ticker": "N", "date": pd.to_datetime([DAYS[10], DAYS[11], DAYS[12]]),
                           "open": [49.0, 50.0, 51.0], "high": [52.0, 52.0, 52.0], "low": [48.0, 48.0, 48.0],
                           "close": [50.0, 50.0, 51.0], "adj_close": [49.0, 49.0, 49.98],
                           "volume": [7.0, 8.0, 9.0], "source": "eodhd"})
    cs = [{"date": str(DAYS[10]), "stored": 100.0, "provider": 100.04, "within": True},
          {"date": str(DAYS[12]), "stored": 102.0, "provider": 110.0, "within": False}]
    rows = refetch.corrected_rows(stored, cs)
    assert list(rows.columns) == refetch.PRICE_COLS and rows["date"].tolist() == [pd.Timestamp(DAYS[10])]
    r = rows.iloc[0]
    assert r["close"] == pytest.approx(50.02, abs=1e-9) and r["adj_close"] == pytest.approx(50.02 * 0.98, abs=1e-9)
    assert (r["open"], r["high"], r["low"], r["volume"]) == (49.0, 52.0, 48.0, 7.0)


def _many(n, over_at=None):
    """n corrections on n business days to DAYS[400], within the bound; the one at `over_at` (a date) over it."""
    days = pd.bdate_range(end=pd.Timestamp(DAYS[400]), periods=n).date
    return [{"date": str(d), "stored": 50.0, "provider": 50.01 if d != over_at else 55.0,
             "change": 2e-4 if d != over_at else 0.1, "within": d != over_at} for d in days]


@pytest.mark.parametrize("over_at", [400, 399])
def test_a_name_with_3000_differing_dates_records_20_and_the_total_and_is_one_name(w, over_at):
    """The reviewer and the planner (18:33Z): a provider that re-scaled a name's old closes gives one entry a date.
    The log and the pack keep the most recent PRICE_ENTRIES_SHOWN plus the total; an entry over the bound at D or D-1
    is always kept (the next night's re-fetch reads it); price_counts counts every row and the name once, and it is
    one name toward the fault test."""
    assert refetch.PRICE_ENTRIES_SHOWN == 20
    cs = _many(3000, DAYS[over_at])
    book, lines = refetch.Book(DAYS[400]), []
    book.compared_tonight("RES", {"corrections": cs, "disputes": [], "bound": 1e-3}, False, lines.append)
    book.compared_tonight("O0", {"corrections": _many(1, DAYS[400]), "disputes": [], "bound": 1e-3}, False,
                          lambda *_: None)
    for k in range(3):
        book.compared_tonight(f"C{k}", {"corrections": [], "disputes": [], "bound": 1e-3}, False, lambda *_: None)
    rec = book.record()
    kept = rec["price_corrections"]["RES"]
    assert [c["date"] for c in kept] == [c["date"] for c in cs[-20:]]
    assert str(DAYS[over_at]) in [c["date"] for c in kept]
    assert rec["price_corrections_total"] == {"RES": 3000}
    assert book.counts() == {"names_compared": 5, "names_within": 1, "rows_within": 2999, "names_over": 2,
                             "rows_over": 2}
    assert not refetch.is_fault(book.compared)      # 2 names over of 5; counted by rows it would be 3,001 over
    assert len([x for x in lines if x.startswith("  RES 2")]) == 20
    assert lines[-1] == (f"  RES: 3000 closes differ in all; 20 shown and recorded (the most recent 20 and any over "
                         f"the bound since {DAYS[399]}), every one counted")
    nb = refetch.Book(DAYS[401])
    refetch.carry(nb, rec, w.store, lambda *_: None, S)
    assert nb.price_recheck == ({"RES", "O0"} if over_at == 400 else {"O0"})


def test_an_older_entry_over_the_bound_or_with_a_payout_settled_on_it_is_kept_past_the_20():
    cs = _many(100, DAYS[200])
    cs[10]["payout_settled"] = {"ex": str(DAYS[300]), "amount": 0.3}
    kept = refetch.shown_entries(cs, DAYS[399])
    assert [c["date"] for c in kept] == [cs[10]["date"], *(c["date"] for c in cs[-20:])]   # date order
    assert refetch.shown_entries(cs[:20], DAYS[399]) == cs[:20]


def test_closes_over_the_bound_are_logged_20_then_a_count():
    """A re-scaled history over the bound on 101 dates logs the 20 most recent, the late one held, then the rest
    as a count; each close as it is, never :g (five-figure closes keep the cent)."""
    days = pd.bdate_range(end=pd.Timestamp(DAYS[400]), periods=101).date
    cs = [{"date": str(d), "stored": 12345.67, "provider": 13000.01, "change": 0.053, "within": False} for d in days]
    late = refetch.over_bound(cs, DAYS[399])
    lines = []
    jobs._log_over("RES", cs, late, DAYS[399], ", for a person to settle (no command settles it yet)", lines.append)
    assert len(lines) == 21 and [c["date"] for c in late] == [str(DAYS[399]), str(DAYS[400])]
    assert lines[0] == (f"  RES {days[-20]}: over the bound: the stored close 12345.67 kept against the history's "
                        "13000.01, for a person to settle (no command settles it yet)")
    assert lines[-2] == f"  RES {DAYS[400]}: over the bound: the stored close 12345.67 kept against the history's " \
                        "13000.01; held tonight"
    assert lines[-1] == "  RES: 81 more closes over the bound, older, not shown; every one counted"


def test_a_second_entry_keeps_the_first_entrys_payout_settled_flag(w):
    """The reviewer's 1 (20:19Z), the flag: D-1 over the bound and a payout ex D. The first entry settles the payout
    on the stored D-1 and flags the correction; the second finds the payout applied and sets no flag, so its record
    takes the first entry's (refetch.merged_entries)."""
    _, _, h = _name(w)
    h = _corrected(h, 399, 1.0)
    first, _, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h)
    rec = first.record()
    assert rec["price_corrections"]["FUND"][0]["payout_settled"] == {"ex": str(DAYS[400]), "amount": 0.30}
    again, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h, book=refetch.Book(DAYS[400], tonight=rec))
    assert again.record()["price_corrections"] == rec["price_corrections"], lines


def test_a_second_entry_keeps_a_date_the_first_entry_corrected(w):
    """The reviewer's 1 (20:19Z), the date: the first entry corrects D-5 and D, within the bound; the night's bulk
    write then puts D's old close back, so the second entry finds D only. Its record keeps D-5 as the first entry
    recorded it, and the counts read both."""
    closes, _, h = _name(w, amount=0.0)
    h = _corrected(_corrected(h, 395, 0.01), 400, 0.01)
    first, _, _ = _night(w, "FUND", 400, [], h)
    rec = first.record()
    assert [c["date"] for c in rec["price_corrections"]["FUND"]] == [str(DAYS[395]), str(DAYS[400])]
    assert float(w.rows("FUND")["close"].iloc[395]) == pytest.approx(closes[395] + 0.01)
    w.store.upsert_prices(pd.DataFrame([{"ticker": "FUND", "date": pd.Timestamp(DAYS[400]), "open": closes[400],
                                         "high": closes[400], "low": closes[400], "close": closes[400],
                                         "adj_close": closes[400], "volume": 1000.0, "source": "eodhd"}]))
    again, lines, _ = _night(w, "FUND", 400, [], h, book=refetch.Book(DAYS[400], tonight=rec))
    rec2 = again.record()
    assert rec2["price_corrections"] == rec["price_corrections"], lines
    assert rec2["price_counts"]["rows_within"] == 2


def test_400_dates_within_the_bound_are_all_written_and_20_recorded(w):
    """The planner (20:20Z, 4): the cap limits what is recorded and printed only; every within-bound date is
    written."""
    closes, _, h = _name(w, amount=0.0)
    for k in range(400):
        h = _corrected(h, k, 0.01)
    book, lines, _ = _night(w, "FUND", 400, [], h)
    rec = book.record()
    assert len(rec["price_corrections"]["FUND"]) == 20 and rec["price_corrections_total"] == {"FUND": 400}
    assert rec["price_counts"]["rows_within"] == 400
    got = pd.to_numeric(w.rows("FUND")["close"]).to_numpy()
    assert np.allclose(got[:400], np.array(closes[:400]) + 0.01, atol=1e-9) and got[400] == closes[400]
    assert (f"  FUND: 400 closes differ in all; 20 shown and recorded (the most recent 20 and any over the bound "
            f"since {DAYS[399]}), every one counted") in lines


def test_a_past_day_run_the_night_after_a_hold_holds_the_name_from_the_pack_without_a_fetch(tmp_path, fake_sources,
                                                                                           panel, monkeypatch):
    """The reviewer's 2 (20:19Z) and the planner (20:20Z), through run_daily: night D holds the name for a close
    over the bound on D. D+1 is then run as a past day, nothing listed for it: it is not fetched, it is held for
    the day from D's entry, and the log says so and does not say it was re-fetched."""
    n = Nights(tmp_path, panel, monkeypatch, adjusts=True)
    d0, d1, d2 = n.days[1], n.days[2], n.days[3]
    n.payout(d0, 0.01)
    inner, fetched = eodhd.history, []

    def history(sym, key, start=None, end=None):
        if sym.split(".")[0] != n.t or end is not None:
            return inner(sym, key, start, end)
        h = inner(sym, key, start, d0)
        fetched.append(sym)
        at = pd.Timestamp(d0)
        h = h.copy()
        f = h.at[at, "adj_close"] / h.at[at, "close"]
        h.at[at, "close"] = h.at[at, "close"] * 1.05
        h.at[at, "adj_close"] = h.at[at, "close"] * f
        return h

    monkeypatch.setattr(eodhd, "history", history)
    pack, logs = n.run(d0)
    assert pack["held_back"][n.t] == refetch.PRICE_REASON and len(fetched) == 1, logs[-12:]
    fetched.clear()
    monkeypatch.setattr(jobs, "today_et", lambda: d2)           # d1 is now a past day
    logs = []
    assert jobs.run_daily(n.s, n.store, d1, None, log_fn=logs.append) == 0, logs[-8:]
    pack = n.store.load_pack(d1)
    assert fetched == [], logs
    assert pack["held_back"][n.t] == refetch.PRICE_REASON
    assert [x["date"] for x in _basis(pack)["price_held"][n.t]] == [str(d0)]
    assert f"  {n.t}: held for the day, a close over the bound last night; not re-fetched on a run for a past day" \
        in logs
    assert not any("re-fetched again tonight" in x for x in logs)


def test_a_second_entry_keeps_the_first_entrys_counts_and_total_for_a_capped_name(w):
    """The planner's ruling (21:10Z): the first entry records a capped name; the second finds no corrections (the
    first wrote them all). price_counts and price_corrections_total are as the first entry stored them, never
    recounted from the capped list."""
    _, _, h = _name(w, amount=0.0)
    for k in range(380, 400):
        h = _corrected(h, k, 0.01)
    for k in range(300, 330):
        h = _corrected(h, k, 0.01)
    first, _, _ = _night(w, "FUND", 400, [], h)
    rec = first.record()
    assert rec["price_corrections_total"] == {"FUND": 50} and rec["price_counts"]["rows_within"] == 50
    again, lines, _ = _night(w, "FUND", 400, [], h, book=refetch.Book(DAYS[400], tonight=rec))
    rec2 = again.record()
    assert again.compared["FUND"] == [], lines      # nothing new tonight: its own compare, for the fault test
    assert rec2["price_counts"] == rec["price_counts"] and rec2["price_corrections_total"] == {"FUND": 50}
    assert rec2["price_corrections"] == rec["price_corrections"]


def _over_entry(k, at=399):
    return {"date": str(DAYS[at]), "provider": 50.0 + k, "stored": 40.0 + k, "change": 0.25, "within": False}


def test_a_fault_then_a_clean_second_entry_is_no_fault_and_writes_its_corrections(w):
    """The reviewer's case (21:19Z) and the planner (21:19Z, 21:24Z): entry 1 judged a fault, 11 names over the
    bound at D-1; the provider's file is then clean. Entry 2 judges from its own compares only: no fault, its
    within-bound correction written. Its record: `fault` is its own (absent), `fault_earlier` true, each count the
    larger of the two, and the 11 names' entries kept, withdrawn (the provider went back on them)."""
    closes, _, h = _name(w, amount=0.0)
    first = {"price_corrections": {f"O{k:02d}": [_over_entry(k)] for k in range(11)},
             "price_counts": {"names_compared": 12, "names_within": 0, "rows_within": 0, "names_over": 11,
                              "rows_over": 11, "fault": True}}
    book = refetch.Book(DAYS[400], tonight=first)
    for k in range(11):
        book.compared_tonight(f"O{k:02d}", {"corrections": [], "disputes": [], "bound": 0.05}, False, lambda *_: None)
    logs = []
    assert book.judge_fault(logs.append) is False and not logs
    book, lines, _ = _night(w, "FUND", 400, [], _corrected(h, 398, 0.02), book=book)
    assert float(w.rows("FUND")["close"].iloc[398]) == pytest.approx(closes[398] + 0.02), lines
    rec = book.record()
    assert rec["price_counts"] == {"names_compared": 12, "names_within": 1, "rows_within": 1, "names_over": 11,
                                   "rows_over": 11, "fault_earlier": True}
    assert rec["price_corrections"]["O00"] == [dict(_over_entry(0), withdrawn=True)]
    assert "written" not in rec["price_corrections"]["FUND"][0]
    assert "price_held" not in rec


def test_a_fault_nights_within_entries_are_marked_unwritten_and_a_later_entry_withdraws_them(w):
    """The proposal of 21:27Z: on a fault night this entry's within-bound entries are recorded "written": false; a
    later entry that compares the name and no longer finds the date keeps it withdrawn, and one that does not
    compare it keeps it as recorded."""
    _, _, h = _name(w, amount=0.0)
    book = _compared(refetch.Book(DAYS[400]), 11, 0, 30)
    book.judge_fault(lambda *_: None)
    book, _, _ = _night(w, "FUND", 400, [], _corrected(h, 398, 0.02), book=book)
    rec = book.record()
    assert rec["price_counts"]["fault"] is True and "fault_earlier" not in rec["price_counts"]
    assert rec["price_corrections"]["FUND"][0]["written"] is False
    kept = refetch.Book(DAYS[400], tonight=rec).record()        # entry 2 does not compare FUND: as recorded
    assert kept["price_corrections"] == rec["price_corrections"] and kept["price_counts"]["fault_earlier"] is True
    third = refetch.Book(DAYS[400], tonight=kept)           # entry 3 compares it and no longer finds the date
    third.compared_tonight("FUND", {"corrections": [], "disputes": [], "bound": 0.05}, False, lambda *_: None)
    assert third.record()["price_corrections"]["FUND"] == [dict(rec["price_corrections"]["FUND"][0], withdrawn=True)]


def test_a_later_entry_that_writes_an_unwritten_correction_drops_the_key(w):
    """The planner (21:26Z): entry 1, a fault night, does not write D-2's close; entry 2, no fault, finds it again
    and writes it: its entry has no "written" key, a written one."""
    closes, _, h = _name(w, amount=0.0)
    h = _corrected(h, 398, 0.02)
    book = _compared(refetch.Book(DAYS[400]), 11, 0, 30)
    book.judge_fault(lambda *_: None)
    book, _, _ = _night(w, "FUND", 400, [], h, book=book)
    rec = book.record()
    assert rec["price_corrections"]["FUND"][0]["written"] is False
    again, lines, _ = _night(w, "FUND", 400, [], h, book=refetch.Book(DAYS[400], tonight=rec))
    assert float(w.rows("FUND")["close"].iloc[398]) == pytest.approx(closes[398] + 0.02), lines
    e = again.record()["price_corrections"]["FUND"]
    assert len(e) == 1 and "written" not in e[0] and "withdrawn" not in e[0]


def test_a_payout_settled_on_a_close_the_provider_goes_back_on_is_kept_withdrawn(w):
    """The planner (21:40Z): D-1 over the bound and the payout ex D settled on it; entry 2 finds the provider back
    on the stored close. The entry keeps payout_settled and is withdrawn: kept past the cap, holds nothing, and the
    next night does not re-fetch the name for it."""
    _, _, h = _name(w)
    first, _, _ = _night(w, "FUND", 400, [_div(400, 0.30)], _corrected(h, 399, 1.0))
    rec = first.record()
    e1 = rec["price_corrections"]["FUND"][0]
    assert e1["payout_settled"] == {"ex": str(DAYS[400]), "amount": 0.30} and "FUND" in rec["price_held"]
    again, lines, _ = _night(w, "FUND", 400, [_div(400, 0.30)], h, book=refetch.Book(DAYS[400], tonight=rec))
    rec2 = again.record()
    assert rec2["price_corrections"]["FUND"] == [dict(e1, withdrawn=True)] and "price_held" not in rec2, lines
    many = [dict(_over_entry(0, k), within=True) for k in range(370, 395)] + rec2["price_corrections"]["FUND"]
    assert dict(e1, withdrawn=True) in refetch.shown_entries(many, DAYS[399])
    nxt = refetch.Book(DAYS[401])
    refetch.carry(nxt, rec2, w.store, lambda *_: None, S)
    assert nxt.price_recheck == set()


def test_a_withdrawn_close_is_not_held_and_not_re_fetched_the_next_night(w):
    """The planner's pins (21:24Z): entry 1 over the bound at D, the name held; entry 2 finds the provider back on
    the stored close. The entry is kept withdrawn, entry 2 does not hold the name, and the next night does not
    re-fetch it for this reason."""
    _, _, h = _name(w, amount=0.0)
    first, lines, _ = _night(w, "FUND", 400, [], _corrected(h, 400, 1.0))
    rec = first.record()
    assert rec["price_held"]["FUND"][0]["date"] == str(DAYS[400]), lines
    again, lines, _ = _night(w, "FUND", 400, [], h, book=refetch.Book(DAYS[400], tonight=rec))
    rec2 = again.record()
    assert rec2["price_corrections"]["FUND"] == [dict(rec["price_corrections"]["FUND"][0], withdrawn=True)]
    assert "price_held" not in rec2 and not any("over the bound" in x for x in lines), lines
    held = {}
    again.reasons(held)
    assert held == {}
    nxt = refetch.Book(DAYS[401])
    refetch.carry(nxt, {"price_corrections": rec2["price_corrections"]}, w.store, lambda *_: None, S)
    assert nxt.price_recheck == set()
    plain = refetch.Book(DAYS[401])
    refetch.carry(plain, {"price_corrections": rec["price_corrections"], "price_held": rec["price_held"]}, w.store,
                  lambda *_: None, S)
    assert plain.price_recheck == {"FUND"}


def test_a_name_the_second_entry_does_not_compare_keeps_the_first_entrys_entries(w):
    """The planner (21:19Z): a name an earlier entry recorded and this entry did not compare keeps its entries."""
    first = {"price_corrections": {"OTH": [dict(_over_entry(0), within=True)]},
             "price_counts": {"names_compared": 1, "names_within": 1, "rows_within": 1, "names_over": 0,
                              "rows_over": 0}}
    book = refetch.Book(DAYS[400], tonight=first)
    rec = book.record()
    assert rec["price_corrections"] == first["price_corrections"] and rec["price_counts"] == first["price_counts"]


def test_a_last_entry_that_cannot_read_the_list_keeps_the_first_entrys_price_hold(tmp_path, fake_sources, panel,
                                                                                    monkeypatch):
    """The reviewer's gap (22:59Z) and the planner (22:59Z), through run_daily: entry 1 holds the name for a close
    over the bound on D and saves the day incomplete (a FRED series); entry 2, the night's last, cannot read the
    split and dividend list, so it does not compare the name. Its pack keeps the hold, in held_back and in
    price_held, with the entry."""
    from mca.data.http import SourceError

    n = Nights(tmp_path, panel, monkeypatch, adjusts=True)
    d0 = n.days[1]
    n.payout(d0, 0.01)
    inner = eodhd.history

    def history(sym, key, start=None, end=None):
        if sym.split(".")[0] != n.t or end is not None:
            return inner(sym, key, start, end)
        h = inner(sym, key, start, d0).copy()
        at = pd.Timestamp(d0)
        f = h.at[at, "adj_close"] / h.at[at, "close"]
        h.at[at, "close"] = h.at[at, "close"] * 1.05
        h.at[at, "adj_close"] = h.at[at, "close"] * f
        return h

    monkeypatch.setattr(eodhd, "history", history)
    n.fred_fails = True
    first, logs = n.run(d0)
    assert first["completeness"]["complete"] is False and first["held_back"][n.t] == refetch.PRICE_REASON, logs[-12:]
    n.fred_fails = False
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": (_ for _ in ()).throw(
        SourceError("lists: 503")))
    second, logs = n.run(d0)
    assert second["held_back"][n.t] == refetch.PRICE_REASON, logs[-12:]
    assert _basis(second)["price_held"] == _basis(first)["price_held"]
    assert _basis(second)["price_corrections"][n.t] == _basis(first)["price_corrections"][n.t]


def _late_world(w, k=300, share=0.01):
    """LATE: stored without a payout ex DAYS[k] that its history carries (a "factor differs" step there); the
    payout's amount is `share` of the close before. CLEAN: stored as its history. Returns (LATE's history, the
    amount, CLEAN's history)."""
    closes = _walk(401, 50.0, 4e-3, 21)
    w.put("LATE", closes, closes)
    v = round(share * closes[k - 1], 4)
    h = _history("LATE", closes, [1 - v / closes[k - 1] if i < k else 1.0 for i in range(401)])
    other = _walk(401, 30.0, 4e-3, 22)
    w.put("CLEAN", other, other)
    return h, v, _history("CLEAN", other, [1.0] * 401)


@pytest.mark.parametrize("listed, kind", [
    ("same", refetch.LATE_PAYOUT),             # the own list names it, its size agrees
    ("weekend", refetch.LATE_PAYOUT),          # listed on the Saturday before: counts for the next session
    ("double", "factor differs"),              # listed that session, the amount does not agree with the step
    ("none", "factor differs")])               # the step's size agrees, no payout listed
def test_a_factor_step_the_names_own_list_names_is_a_late_payout(w, listed, kind):
    """U-B2c (the planner, 23:01Z, with its c: a near miss each way): the kind and the amount in history_differs,
    nothing written or held differently, and the own list read once, for that name only."""
    h, v, hc = _late_world(w)
    k = 300
    sat = DAYS[k] - timedelta(days=DAYS[k].weekday() + 2) if DAYS[k].weekday() == 0 else None
    if listed == "weekend":
        assert sat is not None and sat.weekday() == 5
    w.listed = {"div": {"same": [(DAYS[k], v)], "weekend": [(sat, v)], "double": [(DAYS[k], 2 * v)],
                        "none": []}[listed]}
    rows = w.rows("LATE")
    book = refetch.Book(DAYS[400])
    book, lines, issues = _night(w, "LATE", 400, [], h, book=book)
    book, _, _ = _night(w, "CLEAN", 400, [], hc, book=book)
    got = book.record()["history_differs"]
    assert list(got) == ["LATE"] and [x["kind"] for x in got["LATE"]] == [kind], lines
    assert got["LATE"][0]["date"] == str(DAYS[k])
    if kind == refetch.LATE_PAYOUT:
        assert got["LATE"][0]["amount"] == v
        assert any(x.endswith(f"; its own dividend list names a payout ex {DAYS[k]} ({v:g}): a late payout, "
                              "recorded, not repaired") for x in lines), lines
    else:
        assert "amount" not in got["LATE"][0] and not any("late payout" in x for x in lines)
    assert w.calls == [("div", jobs.symbol("LATE"))]            # one extra call, for LATE only
    pd.testing.assert_frame_equal(w.rows("LATE"), rows)
    held = {}
    book.reasons(held)
    assert held == {} and issues == []


def test_a_failed_read_of_the_own_list_leaves_the_step_as_it_is(w, monkeypatch):
    from mca.data.http import SourceError

    h, _, _ = _late_world(w)
    monkeypatch.setattr(eodhd, "dividends", lambda *a, **k: (_ for _ in ()).throw(SourceError("dividends: 503")))
    book, lines, _ = _night(w, "LATE", 400, [], h)
    assert [x["kind"] for x in book.record()["history_differs"]["LATE"]] == ["factor differs"]
    assert ("  LATE: its own dividend list was not read (SourceError: dividends: 503); a step of its factor no list "
            "names stays as it is") in lines


@pytest.mark.parametrize("off", [0.98, 1.02])
def test_a_late_payout_is_sized_on_the_stored_close_before_it_even_when_the_history_disputes_that_close(w, off):
    """The reviewer's 2 (2026-12-24): the history's own close of the session before is 2% off, so the two sides'
    last agreed date is a session earlier; the payout (10%) is still sized on the stored close before its ex-date.
    k: the session after the walk's largest move, so that the two closes size the payout apart."""
    closes = _walk(401, 50.0, 4e-3, 21)       # LATE's, as _late_world stores them
    k = max(range(50, 350), key=lambda i: abs(closes[i - 1] / closes[i - 2] - 1.0))
    h, v, _ = _late_world(w, k=k, share=0.10)
    h = h.copy()
    h.loc[h.index[k - 1], ["close", "adj_close"]] *= off
    w.listed = {"div": [(DAYS[k], v)]}
    book, lines, _ = _night(w, "LATE", 400, [], h)
    assert [(x["kind"], x["date"], x.get("amount")) for x in book.record()["history_differs"]["LATE"]] == [
        (refetch.LATE_PAYOUT, str(DAYS[k]), v)], lines


def test_no_own_list_is_read_on_a_night_with_no_factor_step(w):
    _, _, hc = _late_world(w)
    book, lines, _ = _night(w, "CLEAN", 400, [], hc)
    assert w.calls == [] and "history_differs" not in book.record(), lines


@pytest.mark.parametrize("reply", [{"message": "limit"}, [{"x": 1}], [{"date": "2024-01-05"}], "limit reached",
                                   [{"date": None, "value": 1}]],
                         ids=["object", "no-date", "no-value", "string", "null-date"])
def test_a_malformed_own_list_never_costs_the_night(tmp_path, fake_sources, panel, monkeypatch, reply):
    """The reviewer's 1 (2026-12-24), through run_daily with the real eodhd.dividends: a pack name's history steps
    at an old date no list names, and its own list answers 200 with something other than the usual rows. The day is
    saved, the step stays "factor differs", and the log names the error."""
    n = Nights(tmp_path, panel, monkeypatch, adjusts=True)
    d0 = n.days[1]
    n.payout(d0, 0.01)
    old = [d.date() for d in panel.dates][-30]
    inner = eodhd.history

    def history(sym, key, start=None, end=None):
        h = inner(sym, key, start, end)
        if sym.split(".")[0] == n.t and end is None and len(h):
            h = h.copy()
            h.loc[h.index < pd.Timestamp(old), "adj_close"] *= 0.99
        return h

    asked = []

    def get(path, key, **params):
        asked.append(path)
        return reply

    nights = eodhd.dividends

    def dividends(symbol, key, start=None):      # the settle's own reads (from just before d0) answer as usual
        return (REAL_DIVIDENDS if start is not None and start <= old else nights)(symbol, key, start)

    monkeypatch.setattr(eodhd, "_get", get)
    monkeypatch.setattr(eodhd, "dividends", dividends)
    monkeypatch.setattr(eodhd, "history", history)
    pack, logs = n.run(d0)
    assert [x["kind"] for x in _basis(pack)["history_differs"][n.t]] == ["factor differs"], logs[-12:]
    assert asked == [f"div/{jobs.symbol(n.t)}"]
    assert any(x.startswith(f"  {n.t}: its own dividend list was not read (") for x in logs), logs


def test_a_past_day_run_records_a_late_payout_and_holds_the_name_as_before(tmp_path, fake_sources, panel,
                                                                            monkeypatch):
    """U-B2c at the past-day check, through run_daily: the re-based name's history carries an old payout the
    store lacks, which its own list names. The step is recorded as a late payout with its amount; the name is held
    and none of its rows written, as for any step no list names."""
    n = Nights(tmp_path, panel, monkeypatch, adjusts=True)
    d1 = n.days[2]
    n.payout(d1, 0.01)
    cal = [d.date() for d in panel.dates]
    old = cal[-30]
    c = float(panel.close[n.t].loc[pd.Timestamp(cal[-31])])
    v = round(0.01 * c, 4)
    inner_h, inner_d = eodhd.history, eodhd.dividends

    def history(sym, key, start=None, end=None):
        h = inner_h(sym, key, start, end)
        if sym.split(".")[0] == n.t and end is None and len(h):
            h = h.copy()
            h.loc[h.index < pd.Timestamp(old), "adj_close"] *= 1 - v / c
        return h

    def dividends(symbol, key, start=None):
        f = inner_d(symbol, key, start)
        return pd.concat([f, pd.DataFrame({"value": [v]}, index=[old])]) if symbol.split(".")[0] == n.t else f

    monkeypatch.setattr(eodhd, "history", history)
    monkeypatch.setattr(eodhd, "dividends", dividends)
    before = n.rows()
    monkeypatch.setattr(jobs, "today_et", lambda: n.days[4])        # d1 is a past day
    logs = []
    assert jobs.run_daily(n.s, n.store, d1, None, log_fn=logs.append) == 0, logs[-8:]
    pack = n.store.load_pack(d1)
    got = _basis(pack)["history_differs"][n.t]
    assert [(x["kind"], x["date"], x.get("amount")) for x in got] == [(refetch.LATE_PAYOUT, str(old), v)], logs
    assert any(x.startswith(f"  {n.t}: the history's factor steps on a date no list names: ")
               and x.endswith(f"; none of its rows written; its own dividend list names a payout ex {old} ({v:g}): "
                              "a late payout, recorded, not repaired") for x in logs), logs
    assert n.t in pack["held_back"]
    pd.testing.assert_frame_equal(n.rows(), before)
