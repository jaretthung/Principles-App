"""The brief code writes must pass the checks on any pack the engine builds (the planner, 2026-12-19): it is the
night's safety net, and a code brief the validator refuses ends a night with the model unreachable with no brief at
all. 2026-12-17's first entry did exactly that ("the 2026-12-17 brief needs a person"), on a day whose pack carried a
company-results card (data_surprise). This builds such a pack through run_day, saves it incomplete in a CacheStore,
and writes code's brief for every fallback reason through the path the nightly step takes (nightly.run for the
incomplete day; nightly._save, which every fallback calls, for the rest), so the validator is save_brief's own. Then
the same for a pack holding a card of every kind the engine can emit, one per branch of sample.card_text (the
every_kind fixture says which cards are made by hand, and how far). No network, no database, no model call."""

import copy
from dataclasses import replace

import numpy as np
import pandas as pd
import pytest

from mca.brief import nightly
from mca.pipeline import run_day
from mca.store import CacheStore


def _results_pack(panel, day):
    """run_day on `day` with a company's results reported after the close, 16 quarters, the last one far from its
    estimate: the engine's own data_surprise card."""
    stock = next(t for t in panel.tickers() if panel.asset_class(t) == "stock")
    on = set(panel.dates)
    dates = [d for d in pd.date_range(end=day, periods=16 * 91, freq="D") if d in on][::63][-16:]
    if dates[-1] != day:
        dates = [*dates[1:], day]
    expected = [1.0 + 0.01 * i for i in range(len(dates))]
    actual = [e + float(x) for e, x in zip(expected, np.random.default_rng(7).normal(0, 0.05, len(dates)))]
    actual[-1] = expected[-1] + 1.5
    ev = pd.DataFrame({"event_key": f"EARNINGS:{stock}", "name": f"{stock} earnings", "date": dates,
                       "time_et": "amc", "ticker": stock, "actual": actual, "expected": expected, "unit": None})
    if panel.events is not None and not panel.events.empty:
        ev = pd.concat([panel.events, ev], ignore_index=True)
    return run_day(replace(panel, events=ev), day)


def _failed(v: dict) -> list[tuple]:
    return [(e.get("rule"), e.get("where")) for e in v.get("errors") or []]


@pytest.fixture(scope="module")
def saved(panel, plants, tmp_path_factory):
    day = plants.quiet[0]
    res = _results_pack(panel, day)
    assert [c["check"] for c in res.cards].count("data_surprise") == 1, [c["check"] for c in res.cards]
    res.completeness = {"complete": False, "reasons": ["EURUSD has no row for the day yet"]}
    store = CacheStore(tmp_path_factory.mktemp("fallback-ds") / "cache")
    store.save_day(res, "")
    assert store.day_status(day.date()) == "incomplete"
    return store, day.date().isoformat()


def test_the_nightly_step_writes_a_brief_that_passes_on_an_incomplete_day_with_a_results_card(saved):
    store, day = saved

    def no_model():
        raise AssertionError("an incomplete day never asks the model")

    out = nightly.run(store, day, no_model)
    assert out["action"] == "code" and out["usage"]["fallback_reason"] == "incomplete"
    assert out["ok"] is True, _failed(out["validator"])


@pytest.mark.parametrize("reason", sorted(nightly.REASONS))
def test_code_writes_a_brief_that_passes_for_every_fallback_reason_on_a_day_with_a_results_card(saved, reason):
    store, day = saved
    out = nightly._save(store, day, nightly.fallback_draft(store.load_pack(day), reason), "code",
                        nightly.usage_entry("code", pd.Timestamp("2026-12-19", tz="UTC"), reason=reason))
    assert out["action"] == "code" and out["ok"] is True, _failed(out["validator"])


# ----------------------------------------------------------------- every kind of card the engine can emit
# Each branch of brief.sample.card_text, as (name, check, how the card is picked). The checks are walked from
# stats.types.CHECK_LABELS (the checks run_all runs), so a check added there without a variant here fails
# test_every_kind_of_card_has_a_variant; facts.LEAD's card kinds are walked the same way.
VARIANTS = ("size_stock_split", "size_fund", "volume", "own_way", "broken_pair", "streak_run", "streak_200d",
            "fear_gauge", "under_surface_breadth", "under_surface_gap", "under_surface_spread",
            "under_surface_rarity_lead", "data_surprise", "news_spike")
UNDER = {"under_surface_breadth": "market:breadth", "under_surface_gap": "market:equal_weight_gap",
         "under_surface_spread": "market:sector_spread"}


def _pick(results, variant, panel):
    """The result a variant's card is built from: the one with the most history, flagged or not (a card's facts
    read its numbers, not whether it was flagged)."""
    def ok(r):
        if r.n_history < 12 or (r.detail or {}).get("short_history"):
            return False
        m = (r.detail or {}).get("measure", "")
        return {"size_stock_split": r.check == "size" and panel.asset_class(r.subject) == "stock",
                "size_fund": r.check == "size" and panel.asset_class(r.subject) != "stock",
                "streak_run": r.check == "streak" and m == "run length",
                "streak_200d": r.check == "streak" and m.startswith("distance"),
                **{v: r.check == "under_surface" and r.subject == s for v, s in UNDER.items()},
                }.get(variant, r.check == variant)
    got = [r for r in results if ok(r)]
    assert got, f"the synthetic panel has no {variant} result on this day"
    return max(got, key=lambda r: r.n_history)


def _news_result(day):
    """news_spike: the synthetic panel carries no news coverage, so its card is scored from a made-up coverage
    series by the engine's own checks.rate and news spec (90 days, the last one far above the rest)."""
    from mca.config import Thresholds, Windows
    from mca.stats import checks

    idx = pd.bdate_range(end=day, periods=90)
    share = pd.Series(0.001 + np.random.default_rng(3).normal(0, 0.0001, len(idx)), index=idx)
    share.iloc[-1] = 0.004
    spec = checks.default_specs(Thresholds(), Windows())["news_spike"]
    return checks.rate("news_spike", "topic:tariffs", share, pd.Timestamp(day), spec,
                       {"share_of_coverage": float(share.iloc[-1])})


@pytest.fixture(scope="module")
def every_kind(panel, plants, tmp_path_factory):
    """One pack holding a card of every variant, saved incomplete in a CacheStore. Built through the engine:
    run_day with a company's results (the data_surprise card is run_day's own), then one card per other variant
    made by pipeline._card from a one-member cluster around a run_all result on the same day, ids assigned by
    pipeline.assign_card_ids, saved by save_day, read back by load_pack. Hand-made, and only as far as said:
    - news_spike: its result is scored from a made-up coverage series (the panel has no news data; _news_result);
    - under_surface_rarity_lead: the equal-weight gap card with its gap set to 0.0, which has no measure fact
      (it rounds to zero), so the card leads with its rarity, as a stored pack's card can."""
    from mca import pipeline
    from mca.stats import checks, flags

    day = plants.quiet[0]
    res = _results_pack(panel, day)
    ds = next(c for c in res.cards if c["check"] == "data_surprise")
    p = panel.asof(day)
    rets = p.returns()
    results = checks.run_all(p, day, pipeline.Settings().thresholds, pipeline.Settings().windows)
    built = {"data_surprise": ds}
    for v in VARIANTS:
        if v in ("data_surprise", "under_surface_rarity_lead"):
            continue
        r = _news_result(day) if v == "news_spike" else _pick(results, v, panel)
        built[v] = pipeline._card(p, flags.Cluster(lead=r, members=[r], reason="test"), rets, day)
    zero = copy.deepcopy(built["under_surface_gap"])
    zero["lead"]["detail"]["gap"] = 0.0
    built["under_surface_rarity_lead"] = zero
    cards = [built[v] for v in VARIANTS]
    for c in cards:
        c.pop("id", None)
    pipeline.assign_card_ids(cards)
    res.cards = cards
    res.completeness = {"complete": False, "reasons": ["EURUSD has no row for the day yet"]}
    store = CacheStore(tmp_path_factory.mktemp("fallback-every-kind") / "cache")
    store.save_day(res, "")
    pack = store.load_pack(day.date().isoformat())
    return store, day.date().isoformat(), {v: c["id"] for v, c in zip(VARIANTS, pack["cards"])}, pack


def test_every_kind_of_card_has_a_variant(every_kind):
    """A check run_all runs (CHECK_LABELS), or a card kind with a lead fact (facts.LEAD), with no card here fails;
    so does a check named in one of CHECK_LABELS and facts.CHECK_NAMES but not the other."""
    from mca.brief import facts
    from mca.stats.types import CHECK_LABELS

    _, _, ids, pack = every_kind
    assert set(CHECK_LABELS) == set(facts.CHECK_NAMES)
    cards = pack["cards"]
    assert {c["check"] for c in cards} == set(CHECK_LABELS)
    assert {facts.card_kind(c) for c in cards} == set(facts.LEAD)
    by = {v: next(c for c in cards if c["id"] == i) for v, i in ids.items()}
    # Each variant is the branch it is named for.
    assert (by["size_stock_split"].get("split") or {}).get("relation") == "explains_flag"
    assert not by["size_fund"].get("split")
    assert facts.lead_name(by["under_surface_gap"], pack) == f"{ids['under_surface_gap']}.measure"
    assert facts.lead_name(by["under_surface_rarity_lead"], pack) == f"{ids['under_surface_rarity_lead']}.rarity"


@pytest.mark.parametrize("reason", sorted(nightly.REASONS))
def test_code_writes_a_brief_that_passes_on_every_kind_of_card_for_every_fallback_reason(every_kind, reason):
    store, day, ids, _ = every_kind
    out = nightly._save(store, day, nightly.fallback_draft(store.load_pack(day), reason), "code",
                        nightly.usage_entry("code", pd.Timestamp("2026-12-19", tz="UTC"), reason=reason))
    name = {i: v for v, i in ids.items()}
    failed = [(e.get("rule"), name.get((e.get("where") or "").split(".")[1] if "." in (e.get("where") or "") else "",
                                       e.get("where"))) for e in out["validator"].get("errors") or []]
    assert out["action"] == "code" and out["ok"] is True, failed
