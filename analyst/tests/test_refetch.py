"""The listed re-fetch guard (refetch.py; unit U-B1b, the planner and the reviewer, 2026-12-23). A listed payout is
applied to the name's stored rows by mca dividend's gates, the history read only as a cross-check; a split by its
own rule; a refusal holds the name with the day complete, carried from the latest saved pack until the stored
factor carries the payout; an action that cannot be settled tonight waits (pending). No provider call."""

from datetime import date
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest
from test_jobs import _booted, fake_sources  # noqa: F401 - fake_sources is a fixture
from test_rebase_past_day import _rows, _world

from mca import clock, dividend, industries, jobs, refetch
from mca.data import eodhd
from mca.store import CacheStore, prices_long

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
    assert rec["applied"]["SPL"][str(DAYS[400])]["how"] == "kept rows, prices from the history", lines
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
    assert held_back == {"SPL": refetch.reason(refetch.SPLIT_DIFFERS, DAYS[400], 1, e["why"])}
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
        t = self.t
        if held_on is not None:   # the bootstrap stored every day; `t` has no row for that day or later yet
            p = self.store._path("prices")
            px = pd.read_parquet(p)
            px[~((px["ticker"] == t) & (pd.to_datetime(px["date"]) >= pd.Timestamp(held_on)))].to_parquet(p)
            monkeypatch.setattr(jobs, "GAP_MAX_SHARE", 1.0)       # one name of the small universe is a gap
            monkeypatch.setattr(jobs, "GAP_MAX_WEIGHT", 1.0)
        real_bulk, real_hist, real_fred = eodhd.bulk_last_day, eodhd.history, fred.series

        def bulk(key, d=None, exchange="US", symbols=None):
            df = real_bulk(key, d, exchange, symbols)
            return df.drop(index=t) if str(d) == str(held_on) and t in df.index else df

        def history(sym, key, start=None, end=None):
            if sym.split(".")[0] == t and end is not None:
                if str(end) == str(held_on) and str(start) == str(end):
                    return pd.DataFrame(columns=eodhd.PRICE_COLS)       # no close that night
                if str(end) == str(held_on) and self.entry in self.late_fails:
                    raise SourceError("down")                            # the late-close call fails
            h = real_hist(sym, key, start, end)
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

    def split(self, ex, text="2.000000/1.000000"):
        self.lists[str(ex)] = {"splits": pd.DataFrame({"code": [self.t], "split": [text]})}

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

    monkeypatch.setattr(eodhd, "history", history)
    before = _rows(store, t)
    logs = []
    assert jobs.run_daily(s, store, day, None, log_fn=logs.append) == 0
    assert store.day_status(day) == "complete"
    pack = store.load_pack(day)
    assert pack["held_back"][t] == refetch.reason(dividend.DATE_DISPUTE, day, 1), logs
    assert _basis(pack)["history_differs"][t][0]["kind"] == "factor differs"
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
    assert pack["held_back"][n.t] == refetch.reason(refetch.SPLIT_DIFFERS, d1, 1, e["why"])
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
