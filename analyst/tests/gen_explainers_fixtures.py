"""The explainers' held-back days, built through the daily run with only the providers faked (test_jobs.fake_sources):
shared by test_explainers_held_back_run.py and, run by hand, the writer of the packs it compares against.

Not collected by the suite (no test_ prefix). Run by hand to write the packs:

    MCA_FIXTURE_OUT=<dir> MCA_FIXTURE_LABEL=<prefix|postfix> PYTHONPATH=src \\
        python -m pytest -p no:cacheprovider tests/gen_explainers_fixtures.py

On the base before the explainers unit (7bf6265) with LABEL=prefix, then on the unit with LABEL=postfix: one
synthetic panel, so the two packs differ only by the code. It writes <dir>/<scenario>.<label>.json, the pack exactly
as the run saved it, and <dir>/<scenario>.<label>.pack_hash. The committed copies:
web/fixtures/explainers-held-back-{prefix,postfix}-synthetic.json ("held") and
tests/golden/explainers_unaffected_day.json ("none", prefix).
"""

import copy
import json
import os
from pathlib import Path

import pandas as pd
import pytest
from test_jobs import fake_sources  # noqa: F401 - the providers, faked

from mca import explainers as ex
from mca import jobs
from mca.config import Settings
from mca.data import eodhd, finnhub
from mca.store import CacheStore

JUMP = {"TLT": 1.40, "SPY": 1.20}   # beyond the screen's 12% for rates and 15% for an equity index
STOCK_JUMP = 1.60                   # beyond 45% for a stock
# The scenarios: the names jumped on the run's day ("STOCK" is the reporting company that reacts on the day), and
# NOCLOSE: that company has no close that night (held back before scoring; before the unit its results were
# withheld, the reviewer's B6).
SCENARIOS = {"none": (), "tlt-stock": ("TLT", "STOCK"), "index": ("SPY",), "held": ("TLT", "SPY", "NOCLOSE"),
             "nohist": ("NOHIST",)}


def stocks(p) -> list[str]:
    return [t for t in p.meta.index if p.meta.at[t, "asset_class"] == "stock" and t in p.close.columns
            and ex._sector_fund(p, t)]


@pytest.fixture()
def panel(market, request):
    """A copy of the session's panel with the run's day (dates[-4]) jumped for the scenario's names; the scenario's
    name rides on it as `scenario` (run reads NOCLOSE from it)."""
    base = market[0]
    p = copy.copy(base)
    p.close = base.close.copy()
    d = base.dates[-4]
    name = getattr(request, "param", "none")
    for t in SCENARIOS[name]:
        if t in ("NOCLOSE", "NOHIST"):
            continue
        t = stocks(base)[0] if t == "STOCK" else t
        p.close.loc[d, t] = p.close.loc[d, t] * (JUMP.get(t) or STOCK_JUMP)
    p.scenario = name
    return p


def earnings(p):
    """One company reporting after the close before the run's day (it reacts on the day) and one reporting after
    the run's day's close (pending)."""
    tk, tk2 = stocks(p)[:2]
    rows = [{"event_key": f"EARNINGS:{t}", "name": f"{t} earnings (Q4 2026)", "date": d, "time_et": "amc",
             "ticker": t, "actual": 2.10, "expected": 1.95, "unit": "EPS", "source": "finnhub",
             "source_url": "https://finnhub.io/docs/api/earnings-calendar"}
            for t, d in ((tk, p.dates[-5]), (tk2, p.dates[-4]))]

    def get(key, start, end, symbols=None, symbol=None):
        out = [r for r in rows if pd.Timestamp(start) <= r["date"] <= pd.Timestamp(end)
               and (symbol is None or r["ticker"] == symbol) and (not symbols or r["ticker"] in symbols)]
        return pd.DataFrame(out)
    return get, tk, tk2


def _no_close(store, monkeypatch, tk: str, day, history: bool = True) -> None:
    """tk has no close on `day`: none stored from the day on, none from the bulk file or the per-symbol call, and
    the small test universe tolerates the one gap (as test_jobs._held_back_day). history=False: tk has no close
    stored at all, and the provider has no history for it (a universe name added with none)."""
    prices = store._path("prices")
    stored = pd.read_parquet(prices)
    gone = (stored["ticker"] == tk) & ((pd.to_datetime(stored["date"]) >= pd.Timestamp(day)) | (not history))
    stored[~gone].to_parquet(prices)
    monkeypatch.setattr(jobs, "GAP_MAX_SHARE", 1.0)
    monkeypatch.setattr(jobs, "GAP_MAX_WEIGHT", 1.0)
    real_bulk, real_hist = eodhd.bulk_last_day, eodhd.history
    monkeypatch.setattr(eodhd, "bulk_last_day", lambda key, d=None, exchange="US", symbols=None: (
        real_bulk(key, d, exchange, symbols).drop(index=tk, errors="ignore")))
    monkeypatch.setattr(eodhd, "history", lambda sym, key, start=None, end=None: (
        pd.DataFrame(columns=eodhd.PRICE_COLS) if sym.split(".")[0] == tk and (not history or start is not None
                                                                              and start == end)
        else real_hist(sym, key, start, end)))


def run(tmp_path, panel, monkeypatch) -> tuple[CacheStore, Settings, object, str, str]:
    """Bootstrap the store, then the daily run of dates[-4]. Returns the store, settings, day and the two
    reporting companies (the one reacting on the day first)."""
    get, tk, tk2 = earnings(panel)
    monkeypatch.setattr(finnhub, "earnings", get)
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)
    day = panel.dates[-4].date()
    names = SCENARIOS[getattr(panel, "scenario", "none")]
    if "NOCLOSE" in names or "NOHIST" in names:
        _no_close(store, monkeypatch, tk, day, history="NOHIST" not in names)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    return store, s, day, tk, tk2


@pytest.mark.parametrize("panel", list(SCENARIOS), indirect=True)
def test_write(tmp_path, panel, monkeypatch, fake_sources, request):  # noqa: F811
    out, label = os.environ.get("MCA_FIXTURE_OUT"), os.environ.get("MCA_FIXTURE_LABEL")
    assert out and label in ("prefix", "postfix"), "set MCA_FIXTURE_OUT and MCA_FIXTURE_LABEL (prefix|postfix)"
    store, _, day, _, _ = run(tmp_path, panel, monkeypatch)
    pj = store.root / "results" / f"{day}.json"
    name = request.node.callspec.params["panel"]
    Path(out).mkdir(parents=True, exist_ok=True)
    (Path(out) / f"{name}.{label}.json").write_bytes(pj.read_bytes())
    (Path(out) / f"{name}.{label}.pack_hash").write_text(store.stored_pack_hash(day) + "\n")
    json.loads(pj.read_text())
