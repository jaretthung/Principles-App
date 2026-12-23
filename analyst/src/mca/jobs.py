"""The scheduled work: load history once, then update and analyse every trading day."""

from __future__ import annotations

import logging
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from . import basis, clock, display
from .config import Settings
from .data import eodhd, finnhub, fomc, fred, gkg, sp500, stooq, tiingo, treasury
from .data.http import ClientError, SourceError
from .panel import BOARD_ONLY_MACRO, MACRO_SERIES
from .pipeline import (
    DailyResult,
    attach_timing,
    hold_back,
    rebuild_explainers,
    run_day,
    time_cards,
)
from .report import render
from .stats import benchmark, quality, timing
from .stats import events as ev_stats
from .store import ResaveRefused, Store, macro_long, prices_long, refusal
from .universe import (
    BY_TICKER,
    INDUSTRY,
    INDUSTRY_BY_TICKER,
    industry_meta,
    universe_meta,
)

log = logging.getLogger(__name__)
ET = ZoneInfo("America/New_York")


def today_et(now: datetime | None = None) -> date:
    """The New York date: the 00:15 UTC schedule entry falls on the previous New York evening."""
    return (now or datetime.now(ET)).astimezone(ET).date()


def symbol(ticker: str) -> str:
    inst = BY_TICKER.get(ticker)
    return inst.eodhd_symbol if inst else f"{ticker}.US"


def exchange(ticker: str) -> str:
    inst = BY_TICKER.get(ticker)
    return inst.exchange if inst else "US"


# ------------------------------------------------------------------ sectors
def build_instruments(log_fn=print) -> pd.DataFrame:
    """Universe rows, the industry funds (stored for the industries board only) and every S&P 500 member, with
    sector, industry and weight."""
    meta = pd.concat([universe_meta(), industry_meta()])
    try:
        sp = sp500.build()
    except (SourceError, ValueError, KeyError) as e:
        log_fn(f"warning: could not build the S&P 500 lookup table ({e}); continuing with the universe only")
        return _labels(meta)
    for t, row in sp.iterrows():
        if t in meta.index:
            for c in ("sector", "industry", "index_weight"):
                if pd.notna(row.get(c)):
                    meta.at[t, c] = row[c]
            meta.at[t, "is_sp500"] = True
        else:
            meta.loc[t] = {"name": row["name"], "asset_class": "stock", "sector": row["sector"],
                           "industry": row["industry"], "index_weight": row.get("index_weight"),
                           "is_sp500": True, "in_universe": False}
    meta = _labels(meta)
    log_fn(f"lookup table: {int(meta['is_sp500'].sum())} S&P 500 members, "
           f"{int(meta['index_weight'].notna().sum())} with index weights")
    meta.attrs["members_fetched"] = True
    return meta


def _labels(meta: pd.DataFrame) -> pd.DataFrame:
    known = {**BY_TICKER, **INDUSTRY_BY_TICKER}
    meta["stands_for"] = [known[t].stands_for if t in known else None for t in meta.index]
    meta["exchange"] = [exchange(t) for t in meta.index]
    return meta


MEMBERS_MIN, MEMBERS_MAX = 480, 520   # a fetched S&P 500 list outside this is not trusted to clear flags
MAX_UNFLAG = 15                        # more departures than this in one rebuild is refused, not applied


class MembershipError(RuntimeError):
    """A rebuild would unflag more S&P 500 members than one rebuild plausibly should."""


def save_instruments(store: Store, meta: pd.DataFrame, log_fn=print) -> None:
    """Upsert the lookup table, keeping is_sp500 equal to the current member list.

    Flags are cleared only when the member list was fetched and holds MEMBERS_MIN to MEMBERS_MAX names;
    otherwise every stored flag is kept. A rebuild that would unflag more than MAX_UNFLAG names raises
    MembershipError and writes nothing. Every flag change is logged, both ways. Rows are never deleted.
    """
    new, _, _ = plan_instruments(store, meta, log_fn)
    store.upsert_instruments(new)


def plan_instruments(store: Store, meta: pd.DataFrame, log_fn=print) -> tuple[pd.DataFrame, list[str], list[str]]:
    """save_instruments without the write: (the rows it upserts, the members it unflags, the names it flags).
    Logs the same lines and raises the same MembershipError. Reads the store only."""
    old = store.instruments()
    was = (old["is_sp500"].fillna(False).astype(bool) if not old.empty and "is_sp500" in old.columns
           else pd.Series(dtype=bool))
    new = meta.copy()
    new["is_sp500"] = new["is_sp500"].fillna(False).astype(bool) if "is_sp500" in new.columns else False
    n_members = int(new["is_sp500"].sum())
    trusted = bool(meta.attrs.get("members_fetched")) and MEMBERS_MIN <= n_members <= MEMBERS_MAX
    if not trusted:
        if meta.attrs.get("members_fetched"):
            log_fn(f"  the fetched S&P 500 list has {n_members} names, outside {MEMBERS_MIN}-{MEMBERS_MAX}: "
                   "no flag is cleared")
        keep = [t for t in new.index if t in was.index and was[t] and not new.at[t, "is_sp500"]]
        new.loc[keep, "is_sp500"] = True
    else:
        gone = was.index[was & ~was.index.isin(new.index)]
        if len(gone):
            rows = old.loc[gone].copy()
            rows["is_sp500"] = False
            new = pd.concat([new, rows[[c for c in new.columns if c in rows.columns]]])
    before = was.reindex(new.index).fillna(False).astype(bool)
    off = sorted(new.index[before & ~new["is_sp500"]])
    on = sorted(new.index[~before & new["is_sp500"]])
    if len(off) > MAX_UNFLAG:
        log_fn(f"  refused: this rebuild would unflag {len(off)} S&P 500 members (more than {MAX_UNFLAG}): "
               f"{', '.join(off)}. Nothing written.")
        raise MembershipError(f"{len(off)} members would be unflagged (limit {MAX_UNFLAG})")
    if off:
        log_fn(f"  no longer S&P 500 members, unflagged: {', '.join(off)}")
    if on and not was.empty:
        log_fn(f"  new S&P 500 members, flagged: {', '.join(on)}")
    return new, off, on


RECLASS_COLS = ("sector", "industry")   # a change moves the sector table and the industries board
WEIGHT_SHOWN = 5


def preview_instruments(store: Store, meta: pd.DataFrame, log_fn=print) -> dict:
    """`mca sectors --dry-run`: what a rebuild would change, written nowhere. The flag lines are save_instruments'
    own; then every stored row whose sector or industry would change (old -> new), and the count of index-weight
    changes with the largest few. A value the rebuild leaves empty keeps the stored one (upsert_instruments), so
    it is not a change. Raises MembershipError as the write would."""
    new, off, on = plan_instruments(store, meta, log_fn)
    old = store.instruments(industry=True)
    both = new.index.intersection(old.index)

    def changed(c: str) -> pd.Index:
        if c not in new.columns or c not in old.columns:
            return pd.Index([])
        a, b = old.loc[both, c], new.loc[both, c]
        if c == "index_weight":
            a, b = pd.to_numeric(a, errors="coerce"), pd.to_numeric(b, errors="coerce")
        return both[b.notna().to_numpy() & (a.isna() | (a != b)).to_numpy()]

    def show(v) -> str:
        return "(none)" if pd.isna(v) else str(v)

    reclass = []
    for c in RECLASS_COLS:
        for t in sorted(changed(c)):
            reclass.append((t, c, old.at[t, c], new.at[t, c]))
            log_fn(f"  {t} {c}: {show(old.at[t, c])} -> {show(new.at[t, c])}")
    if not reclass:
        log_fn("  no stored sector or industry would change")
    moved = changed("index_weight")
    w_old = pd.to_numeric(old.loc[moved, "index_weight"], errors="coerce") if len(moved) else pd.Series(dtype=float)
    w_new = pd.to_numeric(new.loc[moved, "index_weight"], errors="coerce") if len(moved) else pd.Series(dtype=float)
    delta = (w_new - w_old.fillna(0)).abs().sort_values(ascending=False, kind="stable")
    log_fn(f"  index weights that would change: {len(moved)}" + (", largest:" if len(moved) else ""))
    for t in delta.index[:WEIGHT_SHOWN]:
        before = "(none)" if pd.isna(w_old[t]) else f"{w_old[t]:.4%}"
        log_fn(f"    {t}: {before} -> {w_new[t]:.4%}")
    added = sorted(new.index.difference(old.index))
    log_fn(f"  rows that would be added: {len(added)}" + (f": {', '.join(added)}" if added else ""))
    log_fn("dry run: nothing written")
    return {"off": off, "on": on, "reclassified": reclass, "weights_changed": len(moved), "added": added}


# ---------------------------------------------------------------- bootstrap
INDUSTRY_START = date(1990, 1, 1)   # the industry funds are stored from inception (all start after 1990)


def bootstrap(s: Settings, store: Store, years: int = 30, tickers: list[str] | None = None,
              member_years: int = 11, log_fn=print) -> None:
    """Phase 0: the sector table, 20 to 30 years of prices, macro history and the event calendar.

    S&P 500 members outside the universe only feed the movers list, whose
    ten-year percentile needs about 11 years. Keeping them to that depth
    holds the database near 300 MB instead of 600 MB, inside Supabase's
    free 500 MB.
    """
    start = date(today_et().year - years, 1, 1)
    member_start = date(today_et().year - member_years, 1, 1)
    meta = build_instruments(log_fn)
    save_instruments(store, meta, log_fn)
    todo = tickers or list(meta.index)
    in_uni = meta["in_universe"].fillna(False).astype(bool)
    log_fn(f"loading daily history for {len(todo)} instruments (one EODHD call each): "
           f"universe from {start}, industry funds from {INDUSTRY_START}, other S&P 500 members from {member_start}")
    batch, failed = [], []
    for i, t in enumerate(todo, 1):
        try:
            first = (INDUSTRY_START if t in INDUSTRY_BY_TICKER
                     else start if (t not in meta.index or in_uni.get(t, True)) else member_start)
            bars = eodhd.history(symbol(t), s.eodhd_key, first)
            if not bars.empty:
                batch.append(prices_long(t, bars))
        except SourceError as e:
            failed.append(t)
            log_fn(f"  {t}: {e}")
        if len(batch) >= 25 or i == len(todo):
            if batch:
                store.upsert_prices(pd.concat(batch, ignore_index=True))
            batch = []
            log_fn(f"  {i}/{len(todo)}")
    if failed:
        log_fn(f"no history for: {', '.join(failed)}")
    update_macro(s, store, start, log_fn)
    update_events(s, store, today_et() - timedelta(days=730), today_et() + timedelta(days=90), set(meta.index), log_fn)


FIRST_SIGHT_DAYS = 730


NEWS_DAYS = 3   # the run's day and the 2 before: a day GDELT published late is filled on a later run


def utc_now() -> pd.Timestamp:
    return pd.Timestamp.now(tz="UTC")


def news_days(day: date) -> list[date]:
    """The UTC days the nightly run reads: from the earlier of NEWS_DAYS - 1 days before `day` and the previous
    trading day, through `day`. The previous trading day is in the window so a day still open at its own run
    (stored only once it has ended) is stored by the next run, over a weekend or a holiday too."""
    start = min(day - timedelta(days=NEWS_DAYS - 1), clock.previous_trading_day(day))
    return [start + timedelta(days=k) for k in range((day - start).days + 1)]


def news_day_closed(d, files_read: int | None, now: pd.Timestamp) -> bool:
    """A UTC day's shares may be stored once the day has ended, or once all its files were read. Stored values
    are never changed (insert-only), so a share taken while the day is open would miss its last hours for good."""
    end = pd.Timestamp(d).tz_localize(None).tz_localize("UTC") + pd.Timedelta(days=1)
    return pd.Timestamp(now) >= end or files_read == gkg.SLOTS


def update_macro(s: Settings, store: Store, start: date, log_fn=print, news: bool = False,
                 issues: list[str] | None = None, news_day: date | None = None,
                 news_provisional: dict | None = None, curve_day: date | None = None,
                 curve: dict | None = None, curve_late_ok: bool = False) -> None:
    """`issues` collects what failed (GDELT is left out: its gap is reported in the pack's news section).

    The Treasury curve: each year from the CSV, or Treasury's XML feed when the CSV fails (treasury.yield_curve).
    When a year fails both, `curve_day` (default today) is looked for in Treasury's daily XML file and then in
    FRED's constant-maturity series (curve_fallback); the failure is an issue unless one of them holds that day.
    A source that answers without `curve_day` (DGS2, DGS10 and DGS30 for it) is an issue too, so a later entry
    retries; with `curve_late_ok` (the final entry, or a run for a past day: a bond-market holiday never gets a
    curve) it is not, and `curve["note"]` says the yields are as of an earlier day. `curve["source"]` names where
    the run day's curve came from (treasury, treasury_xml, treasury_daily_xml or fred; None when none had it).

    News coverage comes from GDELT's GKG files (`data/gkg.py`, schema/news_gkg.md) for the UTC days news_days()
    names, up to `news_day` (default today). It is inserted only: a stored (series, date) keeps its value and
    source, and a UTC day is stored only once it has ended (update_news; `news_provisional` receives the day's
    shares while it is open).

    A series the store holds no row for (one just added to MACRO_SERIES) is fetched from FIRST_SIGHT_DAYS back,
    once: the conditions panel's 12-month change needs a year of history, and no backfill run is needed."""
    issues = issues if issues is not None else []
    frames = []
    stored = store.macro_stored(MACRO_SERIES)
    first_sight = min(start, today_et() - timedelta(days=FIRST_SIGHT_DAYS))
    for sid in MACRO_SERIES:
        try:
            since = start if sid in stored else first_sight
            frames.append(macro_long(fred.series(sid, s.fred_key, since).to_frame(sid), "fred"))
        except SourceError as e:
            log_fn(f"  FRED {sid}: {e}")
            if sid not in BOARD_ONLY_MACRO:
                issues.append(_failed(f"FRED series {sid}", e))
    # FRED holds the long history; Treasury adds the same-day value, so recent years suffice.
    this_year = today_et().year
    target = curve_day or today_et()
    curve = curve if curve is not None else {}
    failed: list[str] = []
    answered: list[tuple[str, pd.DataFrame]] = []
    for y in range(max(start.year, this_year - 1), this_year + 1):
        try:
            got = treasury.yield_curve(y)
        except SourceError as e:
            log_fn(f"  Treasury {y}: {e}")
            failed.append(_failed(f"Treasury yield curve {y}", e))
            continue
        src = got.attrs.get("source", treasury.SOURCES["csv"])
        if src != treasury.SOURCES["csv"]:
            log_fn(f"  Treasury {y}: the CSV failed; read from {src}")
        frames.append(macro_long(got, src))
        answered.append((src, got))
    held = [src for src, got in answered if _holds(got, target)]
    curve["source"] = held[0] if held else None
    late: pd.DataFrame | None = None
    if failed:
        done, daily, late, note = curve_fallback(s, start, target, log_fn)
        if daily is not None:
            frames.append(daily)
            curve["source"] = curve["source"] or treasury.SOURCES["daily"]
        elif done:
            curve["source"] = curve["source"] or "fred"
        if not done:
            issues.extend(f"{f}; {note}" for f in failed)
    elif not held:
        # Treasury answered, without the run day: not posted yet, or no curve that day (a bond-market holiday).
        latest = max((got.dropna(how="all").index.max() for _, got in answered if len(got)), default=None)
        as_of = latest.date() if latest is not None and not pd.isna(latest) else None
        if curve_late_ok:
            curve["note"] = f"no Treasury curve for {target} in the source at run time; yields as of {as_of}"
            log_fn(f"  Treasury curve: {curve['note']}")
        else:
            issues.append(f"Treasury yield curve for {target} not published yet (the latest is {as_of}); a later "
                          "entry retries")
    if frames:
        # Treasury rows come last, so on a day both sources have, Treasury's same-day value wins.
        store.upsert_macro(pd.concat(frames, ignore_index=True).drop_duplicates(["series", "date"], keep="last"))
    if late is not None and len(late):
        # FRED's curve never replaces a stored value (a Treasury one included): new (series, date) rows only.
        store.insert_macro_if_absent(late)
    if news:
        update_news(store, news_day or today_et(), log_fn, provisional=news_provisional)


CURVE_CORE = ("DGS2", "DGS10", "DGS30")   # the tenors the pack reads (pipeline): a fallback must hold all three


def _holds(curve: pd.DataFrame, day: date) -> bool:
    t = pd.Timestamp(day)
    return t in curve.index and all(pd.notna(curve.at[t, c]) if c in curve.columns else False for c in CURVE_CORE)


def curve_fallback(s: Settings, start: date, day: date, log_fn=print
                   ) -> tuple[bool, pd.DataFrame | None, pd.DataFrame | None, str]:
    """After the Treasury CSV and XML feed both failed: (whether a source holds `day` itself, the daily file's
    row for it, FRED rows to add where absent, why the day is not complete when it is not).

    1. Treasury's daily XML file, which holds the current week: its row for `day`, stored as treasury_daily_xml.
    2. FRED's constant-maturity series from `start`, stored under source "fred" with FRED's own dates, never over
       a stored value. FRED usually posts a day late: a FRED curve whose latest date is before `day` is still
       stored (as of its own date) but does not complete the day, which stays incomplete and is retried."""
    notes = []
    try:
        daily = treasury.daily_curve()
        if _holds(daily, day):
            log_fn(f"  Treasury curve for {day}: from the daily XML file ({treasury.DAILY_XML})")
            return True, macro_long(daily.loc[[pd.Timestamp(day)]], treasury.SOURCES["daily"]), None, ""
        have = ", ".join(str(d.date()) for d in daily.index) or "no days"
        notes.append(f"the daily XML file holds {have}, not {day}")
    except SourceError as e:
        log_fn(f"  Treasury daily XML file: {e}")
        notes.append("the daily XML file could not be read")
    cols = {}
    for sid, name in treasury.FRED_CURVE.items():
        try:
            cols[name] = fred.series(sid, s.fred_key, start)
        except SourceError as e:
            log_fn(f"  FRED {sid}: {e}")
    curve = pd.DataFrame(cols)
    rows = macro_long(curve, "fred") if len(curve) else None
    if _holds(curve, day):
        log_fn(f"  Treasury curve for {day}: from FRED's constant-maturity series (source fred)")
        return True, None, rows, ""
    last = curve.dropna(how="all").index.max() if len(curve) else None
    if last is None or pd.isna(last):
        notes.append("FRED's curve has no rows")
    elif last.date() < day:
        notes.append(f"FRED's curve is as of {last.date()}, before {day}: it does not complete the day")
    else:
        notes.append(f"FRED has no full curve for {day} (its latest is {last.date()})")
    log_fn(f"  Treasury curve for {day}: not found ({'; '.join(notes)})")
    return False, None, rows, "; ".join(notes)


def update_news(store: Store, day: date, log_fn=print, provisional: dict | None = None) -> int:
    """GKG topic shares for the UTC days news_days(day) names, inserted only. Returns rows written.

    A UTC day still open (news_day_closed: before its end, with fewer than all its files read) is not stored:
    the next run stores it whole. `provisional`, when given, receives `day`'s own shares while it is open
    ({date, values, files_read, files_expected}), for the day's pack only.

    Not stored when a stored 'news:' series has another source (the DOC API's share of articles is a different
    measure under the same names); the pack's news section then reports the topics as missing."""
    foreign = gkg.foreign_sources(store.macro_sources("news:"))
    if foreign:
        held = "; ".join(f"{k} ({', '.join(v)})" for k, v in foreign.items())
        log_fn(f"  GDELT GKG: not stored; news series already hold another source: {held}")
        return 0
    days = news_days(day)
    try:
        cov = gkg.coverage(days)
    except SourceError as e:
        log_fn(f"  GDELT GKG: {e}")
        return 0
    now, info = utc_now(), cov.attrs.get("days", {})
    read_on = {d: (info.get(str(pd.Timestamp(d).date())) or {}).get("files_read") for d in cov.index}
    closed = [d for d in cov.index if news_day_closed(d, read_on[d], now)]
    still_open = [d for d in cov.index if d not in closed]
    written = 0
    if closed:
        rows = cov.loc[closed]
        written = store.insert_macro_if_absent(macro_long(rows.rename(columns=lambda c: f"news:{c}"), gkg.SOURCE))
    read = ", ".join(f"{d} {i['files_read']} files" for d, i in info.items())
    log_fn(f"  GDELT GKG: {written} new rows ({read})")
    for d in still_open:
        log_fn(f"  GDELT GKG: {pd.Timestamp(d).date()} is still open in UTC ({read_on[d]} of {gkg.SLOTS} files): "
               "not stored; the next run stores the whole day")
    t = pd.Timestamp(day)
    if provisional is not None and t in still_open:
        provisional.update({"date": str(day), "values": {k: float(v) for k, v in cov.loc[t].items() if pd.notna(v)},
                            "files_read": read_on[t], "files_expected": gkg.SLOTS})
    if cov.attrs.get("missing"):
        log_fn(f"  GDELT GKG: no coverage for {len(cov.attrs['missing'])} of {len(gkg.THEME_MAP)} topics on {day}: "
               f"{', '.join(cov.attrs['missing'])} (the day still runs; the pack names them)")
    if cov.attrs.get("refused"):
        log_fn(f"  GDELT GKG: {cov.attrs['refused']}; no further GDELT request this run")
    return written


def with_provisional_news(panel, prov: dict):
    """The panel with `prov`'s shares as its news row for that day (in memory only: they are not stored)."""
    import dataclasses

    t = pd.Timestamp(prov["date"])
    nv = panel.news_volume.copy() if not panel.news_volume.empty else pd.DataFrame(columns=list(prov["values"]))
    for k, v in prov["values"].items():
        nv.loc[t, k] = v
    return dataclasses.replace(panel, news_volume=nv.sort_index().astype(float))


def mark_provisional(news: dict, prov: dict) -> dict:
    """The pack's news section for a day whose shares were taken while its UTC day was still open."""
    n, m = prov["files_read"], prov["files_expected"]
    return {**news, "provisional": {"files_read": n, "files_expected": m, "stored": False},
            "note": news.get("note", "") + (f" Today's shares are provisional: {n} of {m} hourly GDELT files were read "
                                            "before the UTC day ended; they are not stored, and the next run stores "
                                            "the whole day.")}


def update_events(s: Settings, store: Store, start: date, end: date, tickers: set[str], log_fn=print,
                  issues: list[str] | None = None, not_configured: list[str] | None = None) -> None:
    """`not_configured` collects optional sources with no key: a declared state, not a failure."""
    issues = issues if issues is not None else []
    not_configured = not_configured if not_configured is not None else []
    frames = []
    calls = [("FRED release calendar", lambda: fred.release_dates(s.fred_key, start, end))]
    if s.finnhub_key:
        calls.append(("Finnhub earnings", lambda: finnhub.earnings(s.finnhub_key, start, end, tickers)))
    else:
        not_configured.append("Finnhub earnings (FINNHUB_API_KEY not set): no earnings dates are fetched")
        log_fn("  Finnhub earnings: not configured (FINNHUB_API_KEY not set); earnings dates are not fetched")
    calls.append(("FOMC calendar", fomc.meetings))
    for name, fn in calls:
        try:
            df = fn()
            if df.empty and name == "FOMC calendar":
                # The page lists every meeting of the year, so a fetched page with none parsed is broken.
                log_fn("  FOMC calendar: the page was fetched but no meeting dates parsed (layout changed?)")
                issues.append("FOMC calendar fetched but no meeting dates parsed (the Fed page layout may have "
                              "changed)")
            frames.append(df)
        except SourceError as e:
            log_fn(f"  {name}: {e}")
            issues.append(_failed(name, e))
    frames = [f for f in frames if not f.empty]
    if frames:
        store.upsert_events(pd.concat(frames, ignore_index=True))


def _failed(what: str, e: Exception) -> str:
    """An issue's wording, plain words for a reader (completeness.reasons is printed on the page; the planner,
    2026-12-05): never the exception's text, which its caller logs. It starts with what was not fetched, as
    before; a refusal is worded by its HTTP status."""
    if isinstance(e, ClientError):
        status = getattr(e, "status", None)
        if status in (404, 410):
            return f"{what} not fetched: the source no longer has it; it may be discontinued, delisted or renamed"
        if status in (401, 403):
            return f"{what} not fetched: the source refused access"
        if status == 429:
            return f"{what} not fetched: the source limited requests tonight"
        return f"{what} not fetched: the source refused the request"
    return f"{what} not fetched tonight"


# -------------------------------------------------------------------- daily
RETRY_SYMBOLS = 5   # per-symbol end-of-day calls for names the bulk file lacks, at most, a run
RECOVERED = "today's close from EODHD's per-symbol end-of-day call (the bulk file had no row)"
# A held-back name's reason and a fund's stored re-fetch reason: fixed words for a reader (the planner, 2026-12-05);
# the exception goes to the run log. The page groups data_quality rows by reason_keys (DATA_QUALITY_KEYS).
REFETCH_FAILED = "history not re-fetched after a split or dividend; adjusted closes are on the old basis"
FUND_REFETCH_FAILED = "history not re-fetched after a split or dividend"
NO_CLOSE = "no close today from the provider (not in EODHD's bulk file; the per-symbol call had none either)"
NO_CLOSE_PREFIX = "no close today"   # the reason-text fallback for a data_quality row stored without reason_keys
GAP_MAX_NAMES, GAP_MAX_SHARE, GAP_MAX_WEIGHT = 3, 0.01, 0.005   # the planner, 2026-12-01
TOLERANCE = (f"stocks only, at most {GAP_MAX_NAMES} names and under {GAP_MAX_SHARE:.0%} of the names checked, "
             f"their S&P 500 weight under {GAP_MAX_WEIGHT:.1%}")


def tolerable_gap(missing: list[str], meta: pd.DataFrame, n_checked: int) -> tuple[bool, str]:
    """Whether names with no close today may be held back with the day still complete, and why (not).

    Stocks only: a fund, index, currency or crypto symbol feeds the pack's measures, so its gap is always an
    issue. At most GAP_MAX_NAMES names and under GAP_MAX_SHARE of the names checked; the S&P 500 members among
    them under GAP_MAX_WEIGHT of the index together. A member with no known weight fails the weight bound; a name
    outside the index meets the count bounds alone."""
    if not missing:
        return True, TOLERANCE
    if len(missing) > GAP_MAX_NAMES or len(missing) >= GAP_MAX_SHARE * n_checked:
        return False, f"{len(missing)} of {n_checked} names checked: over the bound ({TOLERANCE})"

    def col(c, t):
        return meta.at[t, c] if c in meta.columns and t in meta.index else None

    not_stock = [t for t in missing if col("asset_class", t) != "stock"]
    if not_stock:
        return False, f"not a stock: {', '.join(not_stock)} (only stocks may be held back with the day complete)"
    weight = 0.0
    for t in missing:
        member = col("is_sp500", t)
        if member is None or pd.isna(member) or not bool(member):
            continue
        w = pd.to_numeric(pd.Series([col("index_weight", t)]), errors="coerce").iloc[0]
        if pd.isna(w):
            return False, f"{t} is in the S&P 500 with no known index weight"
        weight += float(w)
    if weight >= GAP_MAX_WEIGHT:
        return False, f"their S&P 500 weight is {weight:.2%}, not under {GAP_MAX_WEIGHT:.1%}"
    return True, f"{TOLERANCE}; S&P 500 weight {weight:.2%}"


LATE_CLOSE = "the close the provider lacked on its day, fetched at the next run (inserted; the saved pack is unchanged)"


def late_closes(s: Settings, store: Store, day: date, log_fn=print, book=None
                ) -> tuple[list[pd.DataFrame], dict[str, str]]:
    """The previous trading day's held-back names (its pack's completeness.held_back): one per-symbol end-of-day
    call each (RETRY_SYMBOLS at most) for that day's close, returned as rows to insert where no row is stored, so
    the name's return today is a one-day return and its history has no hole (the reviewer's B5, 2026-12-02). The
    previous day's saved pack is never changed. Returns (rows, {ticker: the previous day}) for the held-back names'
    closes; an older row (below) is listed in the book's late_rows instead, the basis record's `late_rows`.

    `book` (a same-night run's refetch.Book, unit U-B1b): the row goes in on the stored basis, its adjusted close
    its raw close times the factor of any action ex tonight an earlier entry already applied (normally none); an
    action ex the previous day comes only from a pending entry, applied later by the guarded path. The one call
    also reads the session before, and a step in the history's own factor between the two that no pending action
    explains is recorded in history_differs, never used (the planner and the reviewer, Q7). A run for a past day
    passes no book and keeps the history's adjusted close.

    With a book, the ex-date row of each name whose payout waits for it (refetch.WAIT_EX) is asked for too, once a
    night, under the same RETRY_SYMBOLS cap (the planner's D1, 12-23). A row older than the previous day goes in at
    its raw close times the stored factor on the session before it: the factor of every action ex after its own
    date already in the store (the reviewer, 12-23), the waiting one not among them. The provider's raw closes
    stay on the share count of their day, before a later split as after it (XLE, XLK and XLY's 2-for-1 splits ex
    2025-12-05: raw closes 92.22 to 45.92, 291.07 to 146.60, 238.14 to 119.73, the planner's prices run
    51236442796), so that product is the row's adjusted close."""
    if not hasattr(store, "load_pack"):
        return [], {}
    prev = clock.previous_trading_day(day)
    try:
        pack = store.load_pack(prev)
    except Exception as e:  # noqa: BLE001 - a lookup that fails costs only the late close
        log_fn(f"  late closes: the {prev} pack could not be read ({e})")
        return [], {}
    names = sorted(((pack or {}).get("completeness") or {}).get("held_back", {}).get("names") or [])
    want = [(t, prev) for t in names]
    for t, exs in sorted((book.late_ex if book is not None else {}).items()):
        want += [(t, x) for x in sorted(exs) if x < day and (t, x) not in want]
    if not want:
        return [], {}
    have = store.price_rows(sorted({t for t, _ in want}), str(min(x for _, x in want)), str(prev))
    stored = set(zip(have["ticker"], pd.to_datetime(have["date"]).dt.date, strict=True)) if len(have) else set()
    # Rows already stored first, then the cap: a name held back for a payout (its close stored) never crowds out
    # one that lacks its close (the reviewer's 6, 12-23).
    want = [w for w in want if w not in stored][:RETRY_SYMBOLS]
    rows, got, said = [], {}, []
    for t, x in want:
        if (t, x) in stored:
            continue
        x2 = clock.previous_trading_day(x)
        try:
            h = eodhd.history(symbol(t), s.eodhd_key, x2 if book is not None else x, x)
        except SourceError as e:
            log_fn(f"  {t}: the per-symbol call for its {x} close failed: {e}")
            continue
        if pd.Timestamp(x) in h.index and pd.notna(h.at[pd.Timestamp(x), "close"]):
            row = prices_long(t, h.loc[[pd.Timestamp(x)]]).assign(**{LATE: True})
            if book is not None:
                from . import refetch
                if x == prev:
                    k = book.factor_tonight(t, day)
                else:
                    b = store.price_rows([t], str(x2), str(x2))
                    a_, c_ = (float(pd.to_numeric(b[col], errors="coerce").iloc[0]) if len(b) else float("nan")
                              for col in ("adj_close", "close"))
                    k = a_ / c_ if a_ > 0 and c_ > 0 else None          # nan compares False: no value, no factor
                    if k is None:
                        log_fn(f"  {t}: its late {x} row is not inserted: no stored close on {x2}, the session "
                               "before, to take its factor from")
                        continue
                row["adj_close"] = pd.to_numeric(row["close"], errors="coerce") * k
                pend = {date.fromisoformat(y) for y in (book.pending.get(t) or {})}
                pend |= {a["ex"] for a in book.due.get(t, [])}
                y = refetch.late_check(h, x, x2, pend)
                if y is not None:
                    log_fn(f"  {t}: the history's own factor steps into its late {x} row ({y['ratio']}); recorded, "
                           "not used")
                    book.differs.setdefault(t, []).append(y)
            rows.append(row)
            said.append((str(x), t))
            if x == prev:
                got[t] = str(x)
            else:    # out of completeness.late_closes, whose reader says "a day late" (D1, 12-23)
                book.late_rows.setdefault(t, []).append(str(x))
    by = {}
    for x, t in sorted(said):
        by.setdefault(x, []).append(t)
    for x, ts in sorted(by.items()):
        log_fn(f"  {x} closes " + ("held back then" if x == str(prev) else "the payout waited for")
               + f", inserted now: {', '.join(ts)}")
    return rows, got


# A late close's rows carry this column until the one write of the run's rows (_write_prices), which inserts them
# only where no row is stored: insert-only by the store call itself, not only by late_closes' read (the planner,
# 2026-12-05, plan 2).
LATE = "_late_close"


def _write_prices(store: Store, frame: pd.DataFrame) -> None:
    """The run's rows upserted; the late closes among them (LATE) inserted only where no row is stored."""
    late = frame[LATE].eq(True) if LATE in frame.columns else pd.Series(False, index=frame.index)
    own = frame[~late].drop(columns=LATE, errors="ignore")
    if len(own):
        store.upsert_prices(own)
    if late.any():
        store.insert_prices_if_absent(frame[late].drop(columns=LATE))


class PastDayRefused(RuntimeError):
    """A run for a past day that cannot know every split and dividend since the day: nothing is written."""


ADJ_TOLERANCE = 1e-6   # |adj_close / close - 1| above this: float noise only, not a threshold
REBASED_BY_ACTION = "a split or dividend dated from the day to the run date"
REBASED_BY_ADJ = "its adjusted close differs from its close, so a split or dividend after the day is in it"


def _past_day_actions(s: Settings, day: date, run_day: date) -> dict[date, dict]:
    """The provider's split and dividend lists for every trading day from `day` to `run_day`, both included,
    fetched before anything is written. One that fails refuses the run (the reviewer and the planner,
    2026-12-05): a run by date has no later entry that recomputes an incomplete day, and the adjusted-close
    trigger is no stand-in for the lists. It does see a split after the day, as the provider's raw closes are not
    split-adjusted (XLE's 2-for-1 ex 2025-12-05: raw closes 92.22 to 45.92, its adjusted closes straight through;
    the planner's prices run 51236442796), but only for a name with a row the run writes, and it names no action
    or date for the guard's date check."""
    out: dict[date, dict] = {}
    x = day
    while x <= run_day:
        if clock.is_trading_day(x):
            try:
                out[x] = eodhd.corporate_actions(s.eodhd_key, x)
            except SourceError as e:
                raise PastDayRefused(
                    f"::error::{day}: the split and dividend list for {x} could not be fetched ({e}); nothing was "
                    f"written. A run for a past day needs every list from {day} to {run_day}: run it again later."
                ) from e
        x += timedelta(days=1)
    return out


def _rebase_past_day(s: Settings, store: Store, day: date, acts_by_day: dict[date, dict], parts: list[pd.DataFrame],
                     us: set[str], meta: pd.DataFrame, board_only: set[str], held_back: dict[str, str],
                     issues: list[str], rebased: dict[str, str], log_fn, book=None) -> None:
    """A run for a past day writes its closes once, after every re-fetch.

    A name is re-based when the lists name it (any day from `day` to the run date) or when a US row the run
    writes (the bulk file's, the per-symbol retry's, a late close) has an adjusted close unlike its close. Its
    history is re-fetched in full, at the same depth as the same-night re-fetch, and replaces its rows for the
    dates it has (a row it lacks is at the same basis and still written). If the
    re-fetch fails, none of its rows is written, so its stored rows are unchanged, and it is held back (an
    industry fund: flagged basis_stale, as on a same-night run). A fund retried only because an earlier
    re-fetch failed keeps the same-night behaviour. The re-fetch also stores rows dated after `day`, ahead of
    those days' own runs; run_day's panel.asof(day) keeps them out of the day's pack."""
    by_action: set[str] = set()
    for acts in acts_by_day.values():
        for df in (acts or {}).values():
            if not df.empty and "code" in df.columns:
                by_action |= set(df["code"]) & us
    written = pd.concat(parts, ignore_index=True)
    mine = written[written["ticker"].isin(us)]
    close = pd.to_numeric(mine["close"], errors="coerce")
    adj = pd.to_numeric(mine["adj_close"], errors="coerce")
    off = (close > 0) & adj.notna() & ((adj / close - 1).abs() > ADJ_TOLERANCE)
    by_adj = set(mine.loc[off, "ticker"]) - by_action

    def listed(names: set[str]) -> str:
        return f": {', '.join(sorted(names))}" if names else ""

    log_fn(f"  re-based {len(by_action)} by corporate action{listed(by_action)}; {len(by_adj)} more by adjusted "
           f"close{listed(by_adj)}")
    for t in sorted(by_action):
        rebased[t] = REBASED_BY_ACTION
    for t in sorted(by_adj):
        rebased[t] = REBASED_BY_ADJ
    try:
        stale = set(store.stale_funds(day)) & board_only
    except Exception as e:  # noqa: BLE001 - the board's bookkeeping never costs the day
        stale = set()
        log_fn(f"  stale industry funds not read: {type(e).__name__}: {e}")
    in_uni = meta["in_universe"].fillna(False).astype(bool)
    keep, fetched, done = written, [], []
    restated, restated_lines = 0, []
    from . import refetch

    listed = basis.listed_actions(acts_by_day, set(rebased))
    book = book if book is not None else refetch.Book(day)
    if stale - set(rebased):
        # A retry writes only on the guarded path (the planner's Q8), which a same-night run has.
        log_fn(f"  stale industry funds left for the next same-night run: {', '.join(sorted(stale - set(rebased)))}")

    def failed(t: str, e: Exception) -> None:
        nonlocal keep
        keep = keep[keep["ticker"] != t]   # its stored rows stay as they are
        if t in board_only:
            why = str(e) if isinstance(e, SourceError) else f"{type(e).__name__}: {e}"
            log_fn(f"  {t} (industry fund, board only): re-fetch after a split or dividend failed: {why}")
            _record_refetch(store, t, day, False, FUND_REFETCH_FAILED, log_fn)
            return
        if not isinstance(e, SourceError):
            raise e
        held_back[t] = REFETCH_FAILED
        issues.append(f"{t} held back: history not re-fetched after a split or dividend")
        log_fn(f"  {t}: re-fetch after a split or dividend failed: {e}; none of its rows written")

    def hold(t: str, acts_t: list[dict]) -> None:
        """None of the name's rows written, and the name held, as the date check holds it."""
        nonlocal keep
        keep = keep[keep["ticker"] != t]
        if t in board_only:
            _record_refetch(store, t, day, False, refetch.reason(refetch.dividend.DATE_DISPUTE, day, 1), log_fn)
            return
        for g in refetch.by_ex(acts_t or [{"ex": day, "kind": "dividend", "amount": None}]).values():
            book.hold(t, g, refetch.dividend.DATE_DISPUTE)

    # Two passes (U-B2b): every name is fetched and compared before any is written, so the night's file fault
    # (refetch.is_fault) is judged on all of them.
    got_all = {}
    for t in sorted(rebased):
        first = INDUSTRY_START if t in board_only else date(day.year - (30 if in_uni.get(t, False) else 11), 1, 1)
        try:
            h = prices_long(t, eodhd.history(symbol(t), s.eodhd_key, first))
            # The date check (unit U-B1, the planner's Q3): the history's factor may step, over the stored rows,
            # only on a date a list names. Otherwise none of the name's rows is written, and it is held.
            stored_t = store.price_rows([t], "1900-01-01", str(day - timedelta(days=1)))
            acts_t = listed.get(t, [])
            # U-B2a's compare, before the history is written.
            got = refetch.compare(stored_t, h, day - timedelta(days=1), {a["ex"] for a in acts_t},
                                  {a["ex"] for a in acts_t if a["kind"] == "split"})
            book.compared_tonight(t, got, t in board_only, log_fn)
            got_all[t] = (h, stored_t, acts_t, got)
        except Exception as e:  # noqa: BLE001 - one of the 16 never raises out of the save (the reviewer)
            failed(t, e)
    book.judge_fault(log_fn, past=True)
    late_funds = set()
    for t, (h, stored_t, acts_t, got) in got_all.items():
        try:
            sp = {a["ex"] for a in acts_t if a["kind"] == "split"}
            bad = refetch.unexplained(stored_t, h, day - timedelta(days=1), {a["ex"] for a in acts_t}, sp)
            bad = refetch.late_payouts(s, t, stored_t, h, day - timedelta(days=1), bad, sp, log_fn)
            if bad:
                for x in bad:
                    log_fn(f"  {t}: the history's factor steps on a date no list names: {x}; none of its rows "
                           "written" + _late_said(x))
                if t not in board_only:
                    book.differs[t] = bad
                hold(t, acts_t)
                continue
            if book.fault:
                # None of its rows written (the planner's E as replaced, 18:05Z): as when its re-fetch fails on the
                # guarded path, each listed action waits (WAIT_FETCH, a carried one kept as it stood) and is tried
                # again by itself; the name is held back for the day.
                log_fn(f"  {t}: a file fault in the provider's history tonight; none of its rows written, held")
                keep = keep[keep["ticker"] != t]
                if t in board_only:
                    _record_refetch(store, t, day, False, FUND_REFETCH_FAILED, log_fn)
                    continue
                held_back[t] = REFETCH_FAILED
                issues.append(f"{t} held back: history not written, a file fault in the provider's history")
                for g in refetch.by_ex(acts_t).values():
                    if not book.keep(t, g):
                        book.wait(t, g, refetch.WAIT_FETCH)
                continue
            # U-B2b (the planner's 1, 17:39Z): a close over the bound is never written; the stored row is kept on the
            # history's factor, and one dated D-1 or D holds the name tonight.
            late = refetch.over_bound(got["corrections"], clock.previous_trading_day(day))
            _log_over(t, got["corrections"], late, clock.previous_trading_day(day),
                      ", for a person to settle (no command settles it yet)", log_fn, ", on the history's factor")
            if late and t in board_only:
                late_funds.add(t)
            elif late:
                book.price_held[t] = [dict(c, bound=got["bound"]) for c in late]
            h = refetch.kept_over(h, stored_t, got["corrections"])
            k, line = restated_closes(store, t, h, day)
            restated_lines.append(line)
            restated += k
            # The history replaces the run's rows for the dates it has; a row it lacks (fetched at the same
            # basis, today's) is still written, so the re-fetch never costs the day its close.
            mine_t = keep["ticker"] == t
            keep = keep[~(mine_t & pd.to_datetime(keep["date"]).isin(pd.to_datetime(h["date"])))]
            fetched.append(h)
            done.append(t)
        except Exception as e:  # noqa: BLE001 - as in the first pass
            failed(t, e)
    # A name the last pack held for a close over the bound on its day, and this run does not re-base, is not fetched
    # on a run for a past day: it is held for the day from that pack's entry (the reviewer's 2, 20:19Z; the
    # planner, 20:20Z), so its return never starts from the disputed close. One re-based is judged by its compare.
    for t in sorted(book.price_recheck - set(rebased)):
        book.price_held[t] = list(book.price_last.get(t) or [])
        log_fn(f"  {t}: held for the day, a close over the bound last night; not re-fetched on a run for a past day")
    _write_prices(store, pd.concat([keep, *fetched], ignore_index=True))
    # A fund's re-fetch is recorded only once its rows are stored, so it never leaves stale_funds unstored.
    for t in done:
        if t in board_only:
            ok = t not in late_funds        # a close over the bound at D-1: not ok tonight only (17:42Z C)
            _record_refetch(store, t, day, ok, None if ok else refetch.PRICE_REASON, log_fn)
    if done:
        log_fn(f"  re-fetched history after splits or dividends: {', '.join(done)}")
    for line in restated_lines:
        if line:
            log_fn(line)
    _restated_total(restated, len(done), log_fn)


def _basis_book(store: Store, day: date, past: bool, held_back: dict[str, str], issues: list[str], log_fn, s=None):
    """The night's refetch.Book (unit U-B1b). Its holds and pending actions come from the latest SAVED pack before
    `day`, at most refetch.CARRY_SESSIONS sessions back (the planner's M2): a pack that cannot be read is an issue,
    so a later entry tries again; no saved pack in the window carries nothing, with a line in the log, and in the
    record when an older saved pack exists (with none, there was nothing to carry). A same-night run also reads the
    night's own pack, if an earlier entry saved it, for what that entry recorded (the reviewer's A4)."""
    from . import refetch

    book = refetch.Book(day)
    if not hasattr(store, "load_pack"):
        return book
    x, prev, found = day, None, False
    for _ in range(refetch.CARRY_SESSIONS):
        x = clock.previous_trading_day(x)
        try:
            prev = store.load_pack(x)
        except Exception as e:  # noqa: BLE001 - reported as an issue; the run goes on
            log_fn(f"  basis: the {x} pack could not be read ({type(e).__name__}: {e}); nothing carried")
            issues.append(f"the {x} pack could not be read, so a name held or waiting for a payout may not be "
                          "carried tonight")
            return book
        if prev is not None:
            found = True
            break
    if not found:
        why = f"no saved pack in the {refetch.CARRY_SESSIONS} sessions before {day}"
        log_fn(f"  basis: {why}; nothing carried")
        try:
            older = any(d < x for d in store.saved_days())
        except Exception as e:  # noqa: BLE001 - only whether the record says so
            log_fn(f"  basis: the saved days were not read ({type(e).__name__}: {e})")
            older = True
        if older:   # an older pack exists, so a hold may have been dropped; with none there was nothing to carry
            book.no_carry = why
    else:
        refetch.carry(book, ((prev.get("completeness") or {}).get("basis")) or {}, store, log_fn, s)
    if not past:
        try:
            own = store.load_pack(day)
        except Exception as e:  # noqa: BLE001 - reported as an issue; the run goes on
            log_fn(f"  basis: tonight's earlier pack could not be read ({type(e).__name__}: {e})")
            issues.append(f"the {day} pack an earlier entry saved could not be read")
            own = None
        book.tonight = ((own or {}).get("completeness") or {}).get("basis") or {}
    book.reasons(held_back)
    return book


def _late_said(x: dict) -> str:
    """The log's words for a late payout (refetch.late_payouts, U-B2c), else none."""
    from . import refetch

    if x.get("kind") != refetch.LATE_PAYOUT:
        return ""
    return (f"; its own dividend list names a payout ex {x['date']} ({x['amount']:g}): a late payout, recorded, "
            "not repaired")


def _compare_name(store: Store, t: str, day: date, due: list[dict], h: pd.DataFrame, book, fund: bool,
                  log_fn) -> dict:
    """U-B2a's compare of one re-fetched name, on the rows as stored before tonight writes any, recorded in the
    book (refetch.compare, refetch.Book.compared_tonight)."""
    from . import refetch

    got = refetch.compare(refetch.dividend.stored_rows(store, t), h, day, {a["ex"] for a in due},
                          {a["ex"] for a in due if a["kind"] == "split"})
    book.compared_tonight(t, got, fund, log_fn)
    return got


def _correct_closes(store: Store, t: str, day: date, got: dict, book, log_fn) -> list[dict]:
    """U-B2b's bounded write of one name's corrections (the planner, 12-23, 16:40Z), before its actions settle so a
    payout's 1 - v/c reads the corrected close: each within the bound rewrites the stored close and adj_close
    (refetch.corrected_rows), none on a file-fault night. One over the bound is never written: dated D-1 or D it
    is returned, for the name to be held tonight; older, the stored row is kept, printed for a person each night
    it is seen."""
    from . import refetch

    cs = got["corrections"]
    within = [c for c in cs if c["within"]]
    if within and book.fault:
        log_fn(f"  {t}: {len(within)} close{'s' if len(within) != 1 else ''} within the bound not corrected: a "
               "file fault tonight")
    elif within:
        rows = refetch.corrected_rows(refetch.dividend.stored_rows(store, t), within)
        if len(rows):
            store.upsert_prices(rows)
            dates = [str(d.date()) for d in sorted(rows["date"])]
            more = len(dates) - refetch.PRICE_ENTRIES_SHOWN     # the most recent dates, then how many earlier
            log_fn(f"  {t}: {len(rows)} stored close{'s' if len(rows) != 1 else ''} corrected within the bound ("
                   + ", ".join(dates[-refetch.PRICE_ENTRIES_SHOWN:]) + (f", and {more} earlier" if more > 0 else "")
                   + "): the close and the adjusted close at the stored factor")
    since = clock.previous_trading_day(day)
    late = refetch.over_bound(cs, since)
    # The late ones hold the name and are said there; the older ones are printed here, as before the cap.
    _log_over(t, [c for c in cs if c not in late], [], since, ", for a person to settle (no command settles it yet)",
              log_fn)
    return late


def _log_over(t: str, cs: list[dict], late: list[dict], since: date, older: str, log_fn, kept: str = "") -> None:
    """One line per close over the bound among the entries shown (refetch.shown_entries: the most recent and every
    late one), then how many more; `older` ends the line of one dated before `since`."""
    from . import refetch

    shown = [c for c in refetch.shown_entries(cs, since) if not c["within"]]
    for c in shown:
        log_fn(f"  {t} {c['date']}: over the bound: the stored close {c['stored']} kept against the history's "
               f"{c['provider']}{kept}" + ("; held tonight" if c in late else older))
    more = sum(not c["within"] for c in cs) - len(shown)
    if more > 0:
        log_fn(f"  {t}: {more} more closes over the bound, older, not shown; every one counted")


def _payout_on_disputed(store: Store, t: str, got: dict, results) -> None:
    """A payout written tonight whose session before its ex-date has a close over the bound (U-B2b; the planner's
    F, 17:44Z): settled on the stored close, and that date's correction says so (its ex-date and amount), so the
    command that one day settles the close by hand knows the factor must be redone with it."""
    from . import refetch

    over = {c["date"]: c for c in got["corrections"] if not c["within"]}
    if not over:
        return
    dates = list(refetch.dividend.stored_rows(store, t)["date"])
    for group, o in results:
        if o.status != refetch.WRITTEN:
            continue
        for a in group:
            ex = a["ex"]
            before = [d for d in dates if d < ex]
            c = over.get(str(before[-1])) if a["kind"] == "dividend" and before else None
            if c is not None:
                c["payout_settled"] = {"ex": str(ex), "amount": a.get("amount")}


def _settle_name(s: Settings, store: Store, t: str, day: date, due: list[dict], h: pd.DataFrame, book,
                 fund: bool, since: str | None, issues: list[str], log_fn, got: dict | None = None) -> None:
    """Every action due for one re-fetched name, on the guarded path, and what it comes to: in the book for a pack
    name, in the fund re-fetch record for a board-only fund (never in the pack: the planner's Q8). `got` is the
    name's compare from the night's first pass (update_day); without it the name is compared here."""
    from . import refetch

    if got is None:
        got = _compare_name(store, t, day, due, h, book, fund, log_fn)
    late = _correct_closes(store, t, day, got, book, log_fn)
    if late and not fund:
        book.price_held[t] = [dict(c, bound=got["bound"]) for c in late]
    results = refetch.settle(s, store, t, day, due, h, book, log_fn)
    _payout_on_disputed(store, t, got, results)
    oks, refused = [], False
    for a, o in results:            # a: every action of one ex-date (the reviewer's 2, 12-23)
        key = str(a[0]["ex"])
        if o.issue:
            issues.append(o.issue)
        if fund:
            oks.append(refetch.board_ok(o))
            if o.status in (refetch.HELD, refetch.PENDING):
                s0, n0 = since or day, refetch.nights(since or day, day)
                # A board-only fund's stored record may keep the why: it is not in the pack and reaches no request
                # (U-B1c); a pack name's reason has fixed words only (refetch.Book.reasons).
                say = (refetch.reason(o.kind, s0, n0, (o.entry or {}).get("why")) if o.status == refetch.HELD
                       else refetch.waiting_reason(o.kind, s0, n0))                                # as the pack (D2)
                _record_refetch(store, t, day, False, say, log_fn)
                refused = True
            continue
        if o.status == refetch.HELD:
            book.hold(t, a, o.kind, (o.entry or {}).get("why"), (o.entry or {}).get("absent"))
        elif o.status == refetch.PENDING:
            book.wait(t, a, o.kind)
        elif o.status == refetch.WITHIN:
            book.within.setdefault(t, {})[key] = o.entry
        elif o.entry:
            book.applied.setdefault(t, {})[key] = o.entry
        if o.within:            # a payout within rounding beside a split already applied (the planner's (h), 12-23)
            book.within.setdefault(t, {})[key] = o.within
    if fund:
        if late and not refused:      # tonight only: the next night's retry clears it, as for any fund (17:42Z C)
            _record_refetch(store, t, day, False, refetch.PRICE_REASON, log_fn)
        elif oks and all(oks) and not late:
            _record_refetch(store, t, day, True, None, log_fn)
        return
    if results and all(o.status == refetch.ALREADY for _a, o in results) and book.stored_tonight("history_differs", t):
        book.differs[t] = book.stored_tonight("history_differs", t)
        if book.stored_tonight("missing_rows", t):
            book.missing[t] = book.stored_tonight("missing_rows", t)
        return
    differs, missing = refetch.differs_after(store, t, day, due, h, s, log_fn)
    for x in differs:
        log_fn(f"  {t}: the history differs from the stored rows: {x}" + _late_said(x))
    if differs:
        book.differs.setdefault(t, []).extend(differs)
    if missing:
        book.missing[t] = missing
    # A date-dispute hold no amount can end (a run for a past day holds a name so when no list names it) ends once
    # tonight's history agrees with the stored rows at every date no list names (the reviewer's 5, 12-23), holes
    # excepted, as in quiet_differs: an old hole in the provider's history is not the step that was held (the
    # reviewer's C, 12-23).
    steps = [x for x in differs if x.get("kind") != "hole"]
    for ex, e in sorted(book.recheck.pop(t, {}).items()):
        if (book.held.get(t) or {}).get(ex) is not e:
            continue                                     # held again tonight, on its own grounds
        if steps:
            log_fn(f"  {t} ex {ex}: still held: the history still differs from the stored rows")
            continue
        (book.held.get(t) or {}).pop(ex, None)
        if not book.held.get(t):
            book.held.pop(t, None)
        log_fn(f"  {t} ex {ex}: the history now agrees with the stored rows; no longer held")


def _basis_record(book, held_back: dict[str, str], gaps: dict, log_fn) -> None:
    book.reasons(held_back)
    log_fn(book.count_line())
    if book.missing:
        n = sum(book.missing.values())
        log_fn(f"  history rows the store lacks, not inserted: {n} across {len(book.missing)} re-fetched "
               f"name{'s' if len(book.missing) != 1 else ''}: "
               + ", ".join(f"{t} ({k})" for t, k in sorted(book.missing.items())))
    rec = book.record()
    if rec:
        gaps["basis"] = rec


def update_day(s: Settings, store: Store, day: date, log_fn=print, held_back: dict[str, str] | None = None,
               issues: list[str] | None = None, not_configured: list[str] | None = None,
               news_provisional: dict | None = None, gaps: dict | None = None, curve: dict | None = None,
               curve_late_ok: bool = False, run_day: date | None = None,
               rebased: dict[str, str] | None = None) -> bool:
    """Fetch one trading day. Returns False if the day has no closing prices (holiday, or not posted yet).

    `run_day`: the date the run happens on (today_et). A run for a past day (`day` before `run_day`) reads
    every close at the provider's present basis, which carries each split and dividend up to `run_day`, while
    the stored closes before `day` carry only those up to their own night. So every name with a split or
    dividend dated from `day` to `run_day` (one corporate_actions call per trading day), or whose row has an
    adjusted close unlike its close, is re-based: its history re-fetched in full before anything is written
    (_rebase_past_day), and listed in `rebased` so it is neither timed nor given a 30-minute reaction. A failed
    corporate_actions call refuses the run before any write (PastDayRefused). A same-night run (no `run_day`,
    or `day` equal to it) is unchanged.

    `held_back` collects tickers whose history could not be re-fetched after a
    split or dividend (ticker -> reason): their stored adjusted closes are on
    the old basis, so today's return would include the dividend drop or the
    split. The caller holds them back from the checks and lists them in the
    pack's data_quality section.

    `issues` collects every fetch that failed; a day with any is saved as
    incomplete, so a later schedule entry recomputes it (run_daily).

    A US name the bulk file has no row for gets one per-symbol end-of-day call (RETRY_SYMBOLS names at most);
    a row dated the day is used, and `gaps["recovered"]` records it. A name still missing is held back. When
    every such name passes tolerable_gap, it is not an issue: `gaps["tolerated"]` lists it, and the day can
    still be complete (the planner, 2026-12-01: one missing close of 546 must not cost the day its brief).
    """
    issues = issues if issues is not None else []
    gaps = gaps if gaps is not None else {}
    meta = store.instruments(industry=True)       # the funds' closes are stored too (never checked: board_only)
    us = [t for t in meta.index if exchange(t) == "US"]
    # Only universe names and current S&P 500 members must have today's close: a stored name outside both
    # (a delisted symbol, a departed member) feeds nothing, so its absence is not an issue.
    flag = {c: (meta[c].fillna(False).astype(bool) if c in meta.columns else pd.Series(False, index=meta.index))
            for c in ("in_universe", "is_sp500")}
    # The industry funds are stored for the industries board only: their close is never required (a missing one
    # is listed in that board's `missing`), so they are never checked here (the reviewer's A, 2026-12-02).
    board_only = set(meta.index[meta["asset_class"].astype(str) == INDUSTRY]) if "asset_class" in meta.columns else set()
    checked = [t for t in us if (flag["in_universe"].get(t, False) or flag["is_sp500"].get(t, False))
               and t not in board_only]
    bulk = eodhd.bulk_last_day(s.eodhd_key, day)
    if bulk.empty or "SPY" not in bulk.index or pd.Timestamp(bulk.at["SPY", "date"]).date() != day:
        log_fn(f"{day}: no closing prices yet (market holiday, or EODHD has not posted the day)")
        return False
    past = run_day is not None and day < run_day
    acts_by_day = _past_day_actions(s, day, run_day) if past else {}
    have = bulk[bulk.index.isin(us)]
    # A bulk row dated before the day (a name with no print today: the file carries its last close) is that
    # earlier day's row, stored on its own night: it is never written here, on a same-night run or a run for a
    # past day (plan 4(e)). The name is then held back as missing below, as before.
    dated = (pd.to_datetime(have["date"]).dt.date == day).to_numpy()
    lagging = sorted(have.index[~dated])
    if lagging:
        shown = ", ".join(lagging[:20]) + (f" and {len(lagging) - 20} more" if len(lagging) > 20 else "")
        log_fn(f"  {len(lagging)} bulk-file rows dated before {day} not written (each is its own day's row, "
               f"stored on its own night): {shown}")
    lag_differs = lagging_differs(store, have[~dated])   # read before anything is written tonight
    have = have[dated]
    rows = [prices_long(t, pd.DataFrame([r[["open", "high", "low", "close", "adj_close", "volume"]]],
                                        index=[pd.Timestamp(r["date"])])) for t, r in have.iterrows()]
    held_back = held_back if held_back is not None else {}
    # A US name with no row, or only an older row, has no close today: it is held back from the checks.
    today_rows = have[pd.to_datetime(have["date"]).dt.date == day]
    missing = sorted(set(checked) - set(today_rows.index))
    if missing:
        shown = ", ".join(missing[:20]) + (f" and {len(missing) - 20} more" if len(missing) > 20 else "")
        log_fn(f"  no close today in the bulk file for {len(missing)} of {len(checked)} US names checked: {shown}")
    # The bulk file can lag on a name's ex-dividend day (HLT, 2026-12-01): ask for that one symbol's day.
    recovered: dict[str, str] = {}
    for t in missing[:RETRY_SYMBOLS]:
        try:
            h = eodhd.history(symbol(t), s.eodhd_key, day, day)
        except SourceError as e:
            log_fn(f"  {t}: the per-symbol end-of-day call failed: {e}")
            continue
        if pd.Timestamp(day) in h.index and pd.notna(h.at[pd.Timestamp(day), "close"]):
            rows.append(prices_long(t, h.loc[[pd.Timestamp(day)]]))
            recovered[t] = RECOVERED
    if recovered:
        gaps["recovered"] = recovered
        log_fn(f"  the per-symbol end-of-day call had today's close for: {', '.join(sorted(recovered))}")
    missing = [t for t in missing if t not in recovered]
    for t in missing:
        held_back[t] = NO_CLOSE
    if missing:
        shown = ", ".join(missing[:20]) + (f" and {len(missing) - 20} more" if len(missing) > 20 else "")
        ok, why = tolerable_gap(missing, meta, len(checked))
        if ok:
            gaps["tolerated"] = {t: why for t in missing}
            log_fn(f"  held back, the day still complete ({TOLERANCE}): {shown}")
        else:
            issues.append(f"{len(missing)} US names have no close today in the bulk file ({shown}); held back "
                          f"({why})")
    # Index, currency and crypto symbols are not in the US bulk file. Each one here (FX, VIX, bitcoin)
    # trades on every NYSE day, so a missing row for the run day is never a foreign holiday.
    for t in meta.index:
        if exchange(t) != "US":
            try:
                h = eodhd.history(symbol(t), s.eodhd_key, day - timedelta(days=7), day)
            except SourceError as e:
                log_fn(f"  {t}: {e}")
                issues.append(_failed(f"{t} history", e))
                continue
            rows.append(prices_long(t, h))
            last = h.index.max().date() if len(h) else None
            if last != day:
                log_fn(f"  {t}: no row for {day} yet (latest {last})")
                issues.append(f"{t} has no row for {day} from EODHD (latest {last}); it trades every NYSE day, so "
                              "the row is late or missing")
    book = _basis_book(store, day, past, held_back, issues, log_fn, s)
    late, got = late_closes(s, store, day, log_fn, None if past else book)
    if got:
        gaps["late_closes"] = got
    if past:
        book.keep_due(log_fn)      # settled only on the guarded path, which a same-night run has (the reviewer's 3)
        listed = {c for acts in acts_by_day.values() for df in (acts or {}).values()
                  if not df.empty and "code" in df.columns for c in df["code"]}
        # True by construction: _past_day_actions raises PastDayRefused, before any write and before this line, when
        # any day's list in the span cannot be read, so on a past day every list was read (the planner, 2026-12-05).
        log_lagging(lag_differs, listed, True, log_fn)
        _rebase_past_day(s, store, day, acts_by_day, rows + late, set(us), meta, board_only, held_back, issues,
                         rebased if rebased is not None else {}, log_fn, book)
        log_fn(f"{day}: {len(today_rows)} US closes from the bulk file")
    else:
        _write_prices(store, pd.concat(rows + late, ignore_index=True))
        log_fn(f"{day}: {len(today_rows)} US closes from the bulk file")

        # A split or dividend changes every past adjusted close, so re-fetch those histories,
        # one ticker at a time: one failure must not leave the others on the old basis.
        acts_read = True
        try:
            acts = eodhd.corporate_actions(s.eodhd_key, day)
        except SourceError as e:
            acts_read = False
            # Adjustment changes past rows only (today's adjusted close equals its close), so nothing in today's
            # bulk file shows which names went ex-dividend. Splits still meet the suspect-move screen; a dividend
            # drop stays in the return. The day is saved incomplete and the next schedule entry tries again.
            acts = {}
            log_fn(f"  corporate actions: {e} (no split or dividend re-fetch today)")
            issues.append("split and dividend list not fetched tonight: a name going ex-dividend today has the "
                          "dividend in its return")
        hit = set()
        for df in acts.values():
            if not df.empty and "code" in df.columns:
                hit |= set(df["code"]) & set(us)
        log_lagging(lag_differs, hit, acts_read, log_fn)
        in_uni = meta["in_universe"].fillna(False).astype(bool)
        # An industry fund whose earlier re-fetch failed is tried again each night until one succeeds (at most 16
        # calls, normally none); until then the board flags it basis_stale.
        try:
            stale = {t: x for t, x in store.stale_funds(day).items() if t in board_only}
        except Exception as e:  # noqa: BLE001 - the board's bookkeeping never costs the day
            stale = {}
            log_fn(f"  stale industry funds not read: {type(e).__name__}: {e}")
        done, restated = [], 0
        listed = basis.listed_actions({day: acts}, hit)
        # A stale fund's retry takes the guarded path with the actions its failed nights listed, read again (the
        # planner's Q8: two calls a day, no new storage); a fund whose lists cannot be read is not retried tonight.
        # Any not-ok record is retried so, whatever wrote it, the code before U-B1b included. Only while its span
        # since its first failed night is refetch.RETRY_SESSIONS sessions or fewer (the planner's D4): beyond, it is
        # not retried and nothing is written, left for a repair by hand, and the boards step names it each night;
        # one check a night (_capped_fund) records it ok once the stored rows are right again.
        from . import refetch

        quiet = []
        for t, x in sorted(stale.items()):
            n = refetch.nights(x["since"], day)
            if n > refetch.RETRY_SESSIONS:
                _capped_fund(s, store, t, x["since"], n, day, log_fn)
                continue
            back = refetch_lists(s, x["since"], day, log_fn)
            if back is None:
                log_fn(f"  {t} (industry fund, board only): not retried tonight; its lists were not read")
                continue
            listed[t] = basis.listed_actions(back, {t}).get(t, []) + listed.get(t, [])
            if not listed[t]:
                quiet.append(t)
        for t in quiet:
            _quiet_fund(s, store, t, stale[t]["since"], day, log_fn)
        retry = {t for t in stale if listed.get(t)}
        for t, acts_t in book.due.items():   # carried holds and pending actions (pack names only)
            listed[t] = acts_t + listed.get(t, [])

        def failed(t: str, e: Exception) -> None:
            """One name whose re-fetch, compare or settling failed (either pass): as before U-B2b."""
            if t in board_only:
                # Not in the pack, so nothing to hold back and no issue: the board flags the fund basis_stale.
                why = str(e) if isinstance(e, SourceError) else f"{type(e).__name__}: {e}"
                log_fn(f"  {t} (industry fund, board only): re-fetch after a split or dividend failed: {why}")
                _record_refetch(store, t, day, False, FUND_REFETCH_FAILED, log_fn)
                return
            if not isinstance(e, SourceError):
                raise e
            held_back[t] = REFETCH_FAILED
            issues.append(f"{t} held back: history not re-fetched after a split or dividend")
            log_fn(f"  {t}: re-fetch after a split or dividend failed: {e}")
            # Tried again each night on the guarded path (the planner's Q8), every action of a date together; a
            # carried date keeps how it stood, so a payout waiting for its ex-date's row is still asked for
            # (the reviewer's 6, 12-23).
            for g in refetch.by_ex(listed.get(t, [])).values():
                if not book.keep(t, g):
                    book.wait(t, g, refetch.WAIT_FETCH)

        # Two passes (U-B2b): every name is fetched and compared before any is written, so the night's file fault
        # (refetch.is_fault) is judged on all of them; then each is corrected and settled.
        fetched = {}
        if book.price_recheck:
            log_fn("  re-fetched again tonight, a close over the bound last night: "
                   + ", ".join(sorted(book.price_recheck)))
        for t in sorted(hit | retry | set(book.due) | set(book.recheck) | book.price_recheck):
            # An industry fund is re-fetched from inception, as it was stored, so its adjusted closes are rebased in full
            # and no return jumps at a depth boundary (the planner, 2026-12-02).
            first = INDUSTRY_START if t in board_only else date(day.year - (30 if in_uni.get(t, False) else 11), 1, 1)
            try:
                h = prices_long(t, eodhd.history(symbol(t), s.eodhd_key, first))
                k, line = restated_closes(store, t, h, day)
                got = _compare_name(store, t, day, listed.get(t, []), h, book, t in board_only, log_fn)
                fetched[t] = (h, k, line, got)
            except Exception as e:  # noqa: BLE001 - one of the 16 never raises out of the save (the reviewer)
                failed(t, e)
        book.judge_fault(log_fn)
        for t, (h, k, line, got) in fetched.items():
            try:
                _settle_name(s, store, t, day, listed.get(t, []), h, book, t in board_only,
                             (stale.get(t) or {}).get("since"), issues, log_fn, got)
                if line:
                    log_fn(line)
                restated += k
                done.append(t)
            except Exception as e:  # noqa: BLE001 - as in the first pass
                failed(t, e)
        if done:
            log_fn(f"  re-fetched history after splits or dividends: {', '.join(done)}")
        _restated_total(restated, len(done), log_fn)
    _basis_record(book, held_back, gaps, log_fn)
    if held_back:
        log_fn(f"  held back from today's checks: {', '.join(sorted(held_back))}")

    update_macro(s, store, day - timedelta(days=30), log_fn, news=True, issues=issues, news_day=day,
                 news_provisional=news_provisional, curve_day=day, curve=curve, curve_late_ok=curve_late_ok)
    update_events(s, store, day - timedelta(days=7), day + timedelta(days=30), set(meta.index) - board_only, log_fn,
                  issues=issues, not_configured=not_configured)
    return True


def _quiet_fund(s: Settings, store: Store, t: str, since: str, day: date, log_fn) -> None:
    """A stale industry fund no list names an action for since its first failed night (the planner's D4, 12-23):
    ok again when the history's factor agrees with the stored rows over the span (holes excepted, as the
    cross-check); otherwise it stays not ok with the reason refetch.DIFFERS_NO_LIST. Nothing is written to its
    rows either way."""
    from . import refetch

    head = f"  {t} (industry fund, board only): stale since {since}; no list names an action for it since"
    try:
        h = prices_long(t, eodhd.history(symbol(t), s.eodhd_key, INDUSTRY_START))
        stored = store.price_rows([t], "1900-01-01", str(day))
        bad = refetch.quiet_differs(stored, h, date.fromisoformat(str(since)), day)
    except Exception as e:  # noqa: BLE001 - one of the 16 never costs the day; the fund stays as it is
        why = str(e) if isinstance(e, SourceError) else f"{type(e).__name__}: {e}"
        log_fn(f"{head}; its history was not read ({why}); nothing written, still not ok")
        return
    if bad:
        for x in bad:
            log_fn(f"{head}, but the history differs from the stored rows: {x}; nothing written, still not ok")
        _record_refetch(store, t, day, False, refetch.DIFFERS_NO_LIST, log_fn)
        return
    log_fn(f"{head}, and the history agrees with the stored rows over the span; nothing written, ok again")
    _record_refetch(store, t, day, True, None, log_fn)


def _capped_fund(s: Settings, store: Store, t: str, since: str, n: int, day: date, log_fn) -> None:
    """A stale industry fund beyond the retry cap (the planner's D4 as corrected, 12-23): not retried and nothing
    written, ever. One history call and the fund's own two lists a night: recorded ok only when the history agrees
    with the stored rows over the span (refetch.quiet_differs) and the stored factor carries every action its lists
    name ex since (refetch.unapplied), so a fund repaired by hand is ok again the next night, and one a provider is
    late with is not. Otherwise the record stays as it is."""
    from . import refetch

    head = (f"  {t} (industry fund, board only): stale since {since}, night {n}, beyond the "
            f"{refetch.RETRY_SESSIONS}-session retry cap; not retried, nothing written")
    x0 = date.fromisoformat(str(since))
    try:
        h = prices_long(t, eodhd.history(symbol(t), s.eodhd_key, INDUSTRY_START))
        start = x0 - timedelta(days=refetch.dividend.LIST_DAYS)
        divs = refetch.dividend.listed_dividends(eodhd.dividends(symbol(t), s.eodhd_key, start))
        splits = eodhd.splits(symbol(t), s.eodhd_key, start)
        stored = store.price_rows([t], "1900-01-01", str(day))
        rows = refetch.dividend.stored_rows(store, t)
    except Exception as e:  # noqa: BLE001 - one of the 16 never costs the day; the fund stays as it is
        why = str(e) if isinstance(e, SourceError) else f"{type(e).__name__}: {e}"
        log_fn(f"{head}; its history or lists were not read ({why}); still not ok: for a repair by hand")
        return
    bad = [f"the history differs from the stored rows: {x}" for x in refetch.quiet_differs(stored, h, x0, day)]
    bad += refetch.unapplied(rows, x0, day, divs, splits)
    if bad:
        log_fn(f"{head}; {'; '.join(bad)}; still not ok: for a repair by hand")
        return
    log_fn(f"{head}; the history agrees with the stored rows over the span and the stored factor carries every "
           "action its lists name since; ok again")
    _record_refetch(store, t, day, True, None, log_fn)


def refetch_lists(s: Settings, since: str, day: date, log_fn):
    from . import refetch
    return refetch.lists_since(s, date.fromisoformat(str(since)), day, log_fn)


RESTATED = 1e-9   # a stored raw close changed by more than this, relatively, is a restatement, not rounding


def restated_closes(store: Store, ticker: str, history: pd.DataFrame, day: date) -> tuple[int, str | None]:
    """How many stored raw closes dated before `day` a re-fetched history (prices_long rows) changes, and the run
    log's line for them, or None (the planner, 2026-12-05). The re-fetch writes close and adj_close from one read,
    so a restated close is written; this only makes it visible. Nothing is stored."""
    new = history[pd.to_datetime(history["date"]) < pd.Timestamp(day)]
    if new.empty:
        return 0, None
    dates = pd.to_datetime(new["date"])
    old = store.price_rows([ticker], str(dates.min().date()), str((pd.Timestamp(day) - pd.Timedelta(days=1)).date()))
    if old.empty:
        return 0, None
    a = pd.Series(pd.to_numeric(new["close"], errors="coerce").to_numpy(), index=dates.dt.normalize())
    b = pd.Series(pd.to_numeric(old["close"], errors="coerce").to_numpy(),
                  index=pd.to_datetime(old["date"]).dt.normalize())
    a, b = a[~a.index.duplicated(keep="last")], b[~b.index.duplicated(keep="last")]
    both = a.index.intersection(b.index)
    a, b = a[both], b[both]
    scale = np.maximum(a.abs(), b.abs())
    moved = ((a - b).abs() > RESTATED * scale) & scale.gt(0)
    if not moved.any():
        return 0, None
    n = int(moved.sum())
    head = (f"  {ticker}: the source restated {n} stored close{'s' if n != 1 else ''}, earliest "
            f"{moved[moved].index.min().date()}")
    from_zero = moved & b.eq(0)
    if from_zero.any():   # no percentage from a stored 0 (the planner, 2026-12-05)
        d = from_zero[from_zero].index.min()
        return n, f"{head}, from 0 to {a[d]:g} on {d.date()}"
    change = ((a - b) / b)[moved]
    return n, f"{head}, largest change {change.loc[change.abs().idxmax()]:+.4%}"


def _restated_total(total: int, names: int, log_fn) -> None:
    log_fn(f"  restated closes tonight: {total} stored close{'s' if total != 1 else ''} across {names} "
           f"re-fetched name{'s' if names != 1 else ''}")


def lagging_differs(store: Store, lag: pd.DataFrame) -> list[tuple[str, date, str]]:
    """The lagging bulk rows (dated before the day, not written: plan 4(e)) whose price differs from the row stored for
    that date, beyond relative RESTATED: (ticker, date, "raw close" | "adjusted basis"). A name with no stored row
    for the date is not listed."""
    if lag.empty:
        return []
    dates = pd.to_datetime(lag["date"]).dt.normalize()
    old = store.price_rows(sorted(lag.index), str(dates.min().date()), str(dates.max().date()))
    if old.empty:
        return []
    old = old.assign(date=pd.to_datetime(old["date"]).dt.normalize()).drop_duplicates(["ticker", "date"], keep="last")
    stored = old.set_index(["ticker", "date"])
    out = []
    for (t, r), d in zip(lag.iterrows(), dates):
        if (t, d) not in stored.index:
            continue
        o = stored.loc[(t, d)]

        def off(a, b):
            a, b = float(a), float(b)
            return np.isfinite(a) and np.isfinite(b) and abs(a - b) > RESTATED * max(abs(a), abs(b))

        if off(r["close"], o["close"]):
            out.append((t, d.date(), "raw close"))
        elif off(r["adj_close"], o["adj_close"]):
            out.append((t, d.date(), "adjusted basis"))
    return sorted(out)


def log_lagging(differs: list[tuple[str, date, str]], listed: set[str], listed_read: bool, log_fn) -> None:
    """One plain line per lagging bulk row that differs from the stored row, and the night's count, 0 included (the
    planner, 2026-12-05). Run log only: the stored row is kept either way."""
    for t, d, what in differs:
        if what == "raw close":
            why = "raw close differs"
        elif not listed_read:
            why = "adjusted basis differs; the split and dividend list was not read"
        elif t in listed:
            why = "adjusted basis differs; a split or dividend is listed, so its history is re-fetched"
        else:
            why = "adjusted basis differs with no split or dividend listed"
        log_fn(f"  {t} {d}: the source sent a different price for a day already stored; kept the stored row; {why}")
    log_fn(f"  lagging bulk rows that differ from the stored row: {len(differs)}")


def _record_refetch(store: Store, ticker: str, day: date, ok: bool, reason: str | None, log_fn) -> None:
    try:
        store.save_fund_refetch(ticker, day, ok, reason)
    except Exception as e:  # noqa: BLE001 - never costs the day
        log_fn(f"  {ticker}: re-fetch outcome not stored: {type(e).__name__}: {e}")


def fetch_intraday(s: Settings, store: Store, day: date, tickers: list[str], log_fn=print,
                   issues: list[str] | None = None) -> None:
    """A request that fails is an issue; a ticker with no bars served yet is not (its card says "unavailable")."""
    issues = issues if issues is not None else []
    got, empty = [], []
    for t in dict.fromkeys(tickers):
        try:
            bars = eodhd.intraday(symbol(t), s.eodhd_key, day)
        except SourceError as e:
            log_fn(f"  intraday {t}: {e}")
            issues.append(_failed(f"intraday bars for {t}", e))
            continue
        store.upsert_intraday(t, bars)
        (got if len(bars) else empty).append(f"{t} {len(bars)}" if len(bars) else t)
    if got:
        log_fn(f"  intraday bars: {', '.join(got)}")
    if empty:
        log_fn(f"  intraday bars: none served for {', '.join(empty)}")


def adjusted_later(panel, day) -> list[str]:
    """The names whose stored close and adjusted close on `day` differ (ADJ_TOLERANCE): their prices were adjusted
    for a split or dividend after the day (both are equal the night a session is saved)."""
    d = pd.Timestamp(day).normalize()
    basis = getattr(panel, "session_basis", None) or {}
    return sorted(t for t, f in basis.items() if d in f and abs(f[d] - 1) > ADJ_TOLERANCE)


def late_closed(pack: dict | None, panel, day) -> list[str]:
    """The names the stored pack held back for no close that night (stored_held_back, its reason "no close today")
    that have a close for `day` in `panel`, the panel this run analysed: a late close this run read. The panel is
    the truth, so "this re-analysis reads it" holds by construction; recorded_no_close is never consulted here. A
    re-analysis runs on night_panel, which blanks the names the pack records, so in normal running this is empty:
    a name in it is one night_panel missed. A name held back with a close that night (a failed re-fetch) is never
    one (the reviewer and the planner, 2026-12-05)."""
    names = [t for t, why in stored_held_back(pack or {}).items() if str(why).startswith(NO_CLOSE_PREFIX)]
    d = pd.Timestamp(day).normalize()
    if not names or d not in panel.close.index:
        return []
    row = panel.close.loc[d]
    return sorted(t for t in names if t in row.index and pd.notna(row[t]))


def finish(s: Settings, store: Store, res: DailyResult, panel, reports_dir: Path | None = None,
           log_fn=print) -> DailyResult:
    """Time each card's move from stored bars, then write the report and save the day.

    A card timed by an earlier save keeps that timing when this run has no bars for it (a failed or
    unserved fetch): stored bars are never deleted, so a timing once measured is not replaced by
    "unavailable"."""
    attach_timing(res, panel, store.load_sessions(res.date, timing.tickers_needed(res.cards)))
    old = {c.get("id"): c.get("timing") for c in (store.load_pack(res.date.date()) or {}).get("cards", [])}
    for c in res.cards:
        prev = old.get(c.get("id"))
        if (c.get("timing") or {}).get("status") == "unavailable" and prev and prev.get("status") not in (
                None, "unavailable"):
            c["timing"] = prev
    # Past-case research is never put on the pack: the page reads it from its own table (past_cases.md). Put
    # on a re-saved pack, it would change the stored hash, clear the kept brief and let a later entry pay for
    # another (the reviewer, 2026-12-01).
    text = render(res)
    before = store.stored_pack_hash(res.date.date())
    try:
        h, kept = store.save_day(res, text)
    except ResaveRefused as e:
        day = res.date.date()
        adjusted = adjusted_later(panel, res.date) if e.last_digit else []
        late = late_closed(e.stored, panel, day)
        if late:   # night_panel missed a name the pack held back for no close: worth a line of its own
            log_fn(f"::warning::{day}: this re-analysis read a late close for {', '.join(late)}, held back for no "
                   f"close that night: night_panel did not blank it (the pack's record of the night misses it)")
        if not adjusted and not late:
            raise
        raise ResaveRefused(refusal(day.isoformat(), e.stored, e.new, adjusted, late), e.stored, e.new) from e
    if kept:   # a rerun of a saved day: visible in the run's log (the planner, 2026-12-03)
        log_fn(f"{res.date.date()}: pack unchanged by value; stored hash kept ({h})")
    elif before is not None and h != before:
        # A re-save that is not the same by value is never silent: the stored hash is replaced and the brief kept for
        # the old pack is cleared, so a later entry may pay for another (the planner, 2026-12-03).
        log_fn(f"{res.date.date()}: pack changed by value; stored hash replaced ({before} -> {h}); kept brief cleared")
    # How many changes the glance rows' yardsticks hold that cover more than one session: the log only, never the
    # pack (the planner, 2026-12-03).
    log_fn(f"{res.date.date()}: " + display.multi_session_line(display.multi_session_counts(panel, res.date)))
    if reports_dir:
        reports_dir.mkdir(parents=True, exist_ok=True)
        (reports_dir / f"{res.date.date()}.txt").write_text(text)
    log_fn(f"Brief ready: {res.chance.headline}.")
    return res


def attach_alfred(s: Settings, res: DailyResult, panel, log_fn=print) -> None:
    """The conditions panel's revised series and the surprise table's first prints, read from ALFRED as of the
    day (about 10 free requests, plus two a series for the day's tracked releases: the table's read and, separately,
    the page history's longer one). Without a FRED key
    the pack keeps run_day's sections, those series listed as not fetched. A failed series is listed in its
    section; it never makes the day incomplete (neither section is scored)."""
    if not s.fred_key:
        return
    from . import conditions, surprises

    hist: dict = {}   # the surprise table's per-series history, for the page (display.surprise_history)
    builds = {"conditions": lambda: conditions.build(panel, res.date, conditions.alfred_fetch(s.fred_key), log_fn),
              "surprises": lambda: surprises.build(res.date, res.events_today, surprises.alfred_fetch(s.fred_key),
                                                   histories=hist, log_fn=log_fn,
                                                   history_fetch=surprises.alfred_fetch(s.fred_key,
                                                                                        surprises.FETCH_YEARS))}
    for name, build in builds.items():
        try:
            sec = build()
        except Exception as e:  # noqa: BLE001 - a reporting aid must never stop the day's save
            log_fn(f"  {name}: not read from ALFRED ({type(e).__name__})")
            continue
        setattr(res, name, sec)
        if name == "surprises":
            res.surprise_history = hist
        # surprises rows carry `kind`; conditions rows do not, and keep the "fetch failed" prefix for this.
        failed = [m["series"] for m in sec.get("missing", [])
                  if (m["kind"] == "fetch_failed" if "kind" in m else m["reason"].startswith("fetch failed"))]
        if failed:
            log_fn(f"  {name}: ALFRED failed for {', '.join(failed)} (listed in the pack)")
    rebuild_explainers(res, panel)   # the outcomes and verdicts follow the surprises just read


def held_back_names(store: Store, held_back: dict) -> dict[str, str]:
    """Each held-back ticker's stored name, for the validator: prose naming one fails (validate.held_back_errors)."""
    if not held_back:
        return {}
    try:
        meta = store.instruments()
    except Exception:  # noqa: BLE001 - names only; the tickers are still checked
        return {}
    if "name" not in meta.columns:
        return {}
    return {t: str(meta.at[t, "name"]) for t in sorted(held_back)
            if t in meta.index and isinstance(meta.at[t, "name"], str) and meta.at[t, "name"].strip()}


RECORDED_REBASED = "re-based by the run that saved the day (its pack records it)"


def recorded_rebased(pack: dict) -> dict[str, str]:
    """The names the run that saved `pack` re-based (a run for a past day), as the pack itself records them: a
    reaction with r_30m_reason_key r_30m_rebased, and a card whose timing has reason_key not_timed_rebased (its
    ticker, or its own_way driver when the reason names the driver, as timing.for_card writes it). analyse and
    recompute pass them to run_day, so a past-day run's names stay untimed and without a 30-minute reaction (the
    planner, 2026-12-05). Nothing else is inferred: a same-night day re-analysed after a later split or dividend
    is measured on the reacting session's own basis (events.reactions_for), not untimed."""
    out: dict[str, str] = {}
    for r in pack.get("reactions") or []:
        if isinstance(r, dict) and r.get("r_30m_reason_key") == ev_stats.R30_REBASED and r.get("ticker"):
            out[r["ticker"]] = RECORDED_REBASED
    for c in pack.get("cards") or []:
        tm = (c.get("timing") or {}) if isinstance(c, dict) else {}
        if tm.get("reason_key") != timing.REBASED:
            continue
        drv = ((c.get("lead") or {}).get("detail") or {}).get("driver")
        name = drv if drv and str(tm.get("reason") or "").startswith(f"driver {drv}: ") else c.get("ticker")
        if name:
            out[name] = RECORDED_REBASED
    return dict(sorted(out.items()))


NO_CLOSE_KEY = "no_close"   # quality.reason_keys' key for jobs.NO_CLOSE


def recorded_no_close(pack: dict) -> list[str]:
    """The names the run that saved `pack` held back because they had no close that night, as the pack itself
    records them: completeness.held_back's names (held back with the day complete, always for no close), and the
    data_quality rows keyed no_close. A row stored before reason_keys existed is read by its reason text's prefix
    ("no close today", as the page does), and only then (the planner, 2026-12-05)."""
    out = set(((pack.get("completeness") or {}).get("held_back") or {}).get("names") or [])
    for r in pack.get("data_quality") or []:
        if not isinstance(r, dict) or not r.get("ticker"):
            continue
        keys = r.get("reason_keys")
        keyed = isinstance(keys, list)
        if (keyed and NO_CLOSE_KEY in keys) or (not keyed and str(r.get("reason") or "").startswith(NO_CLOSE_PREFIX)):
            out.add(r["ticker"])
    return sorted(out)


def night_panel(panel, pack: dict, day):
    """The panel as the night that saved `pack` held it, for a re-analysis: a name the pack records as having had no
    close that night has no row for the day, even if a later night's late close stored one (the planner,
    2026-12-05). In memory only; the stored row stays for later days' windows."""
    return hold_back(panel, recorded_no_close(pack), day)


def stored_held_back(pack: dict) -> dict[str, str]:
    """The names the run that saved `pack` held back. A pack saved before `held_back` was stored lists them in
    data_quality with the screen's suspects; holding all of those back again is safe (the screen finds its own)."""
    if isinstance(pack.get("held_back"), dict):
        return dict(pack["held_back"])
    return {r["ticker"]: r.get("reason") or "held back by the run that saved the day"
            for r in pack.get("data_quality") or [] if isinstance(r, dict) and r.get("ticker")}


def analyse(s: Settings, store: Store, day, reports_dir: Path | None = None, log_fn=print) -> DailyResult:
    """Analyse a stored day without fetching anything (timing uses whatever bars are stored)."""
    pack = store.load_pack(day) or {}
    panel = night_panel(store.load_panel(intraday_day=day), pack, day)
    res = run_day(panel, day, s, with_relationships=True, held_back=stored_held_back(pack),
                  rebased=recorded_rebased(pack), stored_pack=pack)
    res.held_back_names = dict(pack.get("held_back_names") or {})
    for k in ("curve_source", "curve_note"):   # what the day's own run read; nothing is fetched here
        if k in (pack.get("macro_glance") or {}):
            res.macro_glance[k] = pack["macro_glance"][k]
    # Nothing is fetched here: what the run that saved the day read from ALFRED stays.
    for sec in ("conditions", "surprises"):
        if pack.get(sec):
            setattr(res, sec, pack[sec])
    # The page's surprise history, as the run that read the surprises built it.
    res.surprise_history = dict(((pack.get("display") or {}).get("surprise_history") or {}).get("series") or {})
    rebuild_explainers(res, panel)   # from the stored surprises: the same outcomes, today's code
    # Nothing is fetched here, so the day is only as complete as the run that fetched it said.
    old = pack.get("completeness")
    res.completeness = old or {"complete": None, "reasons": ["re-analysed from stored data; completeness not recorded"]}
    return finish(s, store, res, panel, reports_dir, log_fn)


RETIME_VERSION = "retime/1"
# The reasons timing.for_card gives when the day's bars were missing or incomplete: what a later fetch can fix.
_NO_BARS = ("no 5-minute bars stored", "regular-session bars", "the first bar starts", "the bars end at", "no bars for")


def _waiting_for_bars(card: dict) -> bool:
    t = card.get("timing") or {}
    return t.get("status") == "unavailable" and any(r in str(t.get("reason") or "") for r in _NO_BARS)


def retime(s: Settings, store: Store, today, sessions: int = 2, log_fn=print,
           issues: list[str] | None = None) -> list[dict]:
    """Time again the saved cards of the `sessions` trading days before `today` whose bars were not served when
    the day was saved (EODHD publishes them hours after the close). The bars of that day only are fetched and
    stored; each card timed now is written once to brief_retimes, with the brief's cause_time checked again
    against it. The pack, its hash and the brief are never changed, and no model is called. A card whose bars are
    still missing on the window's last session is written as 'never_served'. Returns the rows written.

    A card whose ticker or own_way driver is after-action at the day is not retimed and gets no row (the planner,
    2026-12-05): bars for a past day fetched later are on a basis the provider does not document. After-action:
    a split or dividend list names it for a trading day after the day, up to `today`, or its stored row for the
    day has an adjusted close unlike its close (ADJ_TOLERANCE). The lists are read before any bar is fetched,
    once per date across the window; a list that fails leaves that day un-retimed tonight (no fetch, no rows),
    with an issue and one ::warning:: line."""
    from .brief import cause as cause_mod

    issues = issues if issues is not None else []
    if not store.has_retime_table():
        log_fn("retime: brief_retimes is not there yet (migration 1300); nothing done")
        return []
    days, d = [], pd.Timestamp(today).date()
    for _ in range(sessions):
        d = clock.previous_trading_day(d)
        days.append(d)
    written: list[dict] = []
    lists: dict[date, dict | None] = {}   # the split and dividend lists, once per date across the window
    for k, day in enumerate(days):
        last_chance = k == len(days) - 1
        pack = store.load_pack(day)
        if not pack:
            log_fn(f"retime {day}: no saved day")
            continue
        h = store.stored_pack_hash(day)
        if not h:
            log_fn(f"retime {day}: the saved day has no pack_hash; nothing retimed")
            continue
        done = store.stored_retimes(day, h)   # retimes of this pack only: a redone day's cards are new
        cards = [c for c in pack.get("cards") or [] if _waiting_for_bars(c) and c.get("id") not in done]
        if not cards:
            log_fn(f"retime {day}: nothing waiting for bars")
            continue
        after = _after_action(s, store, day, pd.Timestamp(today).date(), lists, log_fn)
        if after is None:
            log_fn(f"::warning::{day}: not retimed tonight: a split and dividend list after the day could not be "
                   "fetched; the next run in the window tries again")
            issues.append(f"retime {day}: the split and dividend list after the day could not be fetched tonight")
            continue
        keep = []
        for c in cards:
            hit = sorted({c.get("ticker"), _driver(c)} & after)
            if hit:
                log_fn(f"retime {day} {c['id']}: not retimed: a split or dividend after the day ({', '.join(hit)})"
                       + ("; the window ends" if last_chance else ""))
            else:
                keep.append(c)
        cards = keep
        if not cards:
            continue
        fetch_intraday(s, store, day, timing.tickers_needed(cards), log_fn, issues)
        panel = store.load_panel(intraday_day=day)
        held = set(stored_held_back(pack))
        new = time_cards(cards, day, panel, store.load_sessions(day, timing.tickers_needed(cards)), held)
        stored = store.stored_draft(day) or {}
        draft = stored.get("draft") or {}
        by_id = {c.get("id"): c for c in draft.get("cards") or [] if isinstance(c, dict)}
        for card, t in zip(cards, new):
            still = t.get("status") == "unavailable"
            if still and not last_chance:
                log_fn(f"retime {day} {card['id']}: bars still not served ({t.get('reason')}); next run tries again")
                continue
            fit = None
            dc = by_id.get(card["id"])
            if not still and dc and (dc.get("basis") == "reported"
                                     or (dc.get("basis") == "inferred" and dc.get("cause_time") is not None)):
                cause, _ = cause_mod.resolve(dc.get("cause_time"), pack, draft.get("sources") or [])
                fit = cause_mod.fit(cause, t, pack)
            row = {"date": day.isoformat(), "card_id": card["id"], "ticker": card.get("ticker"),
                   "outcome": "never_served" if still else "retimed", "timing": t, "cause_fit": fit,
                   "bars": int(t.get("bars") or 0), "retime_version": RETIME_VERSION, "pack_hash": h}
            if store.save_retime(row):
                written.append(row)
                log_fn(f"retime {day} {card['id']}: {row['outcome']}"
                       + (f", {t.get('status')}" if not still else f" ({t.get('reason')})")
                       + (f", cause {fit['verdict']}" if fit else ""))
    return written


def _driver(card: dict) -> str | None:
    return ((card.get("lead") or {}).get("detail") or {}).get("driver") if card.get("check") == "own_way" else None


def _after_action(s: Settings, store: Store, day: date, today: date, lists: dict, log_fn) -> set[str] | None:
    """The names after-action at `day` (retime): named by a split or dividend list for a trading day in
    (day, today], or with a stored row for `day` whose adjusted close is unlike its close. None if a list failed.
    `lists` caches each date's list (None: it failed) across the window's days."""
    names: set[str] = set()
    x = day + timedelta(days=1)
    while x <= today:
        if clock.is_trading_day(x):
            if x not in lists:
                try:
                    lists[x] = eodhd.corporate_actions(s.eodhd_key, x)
                except SourceError as e:
                    log_fn(f"  retime: split and dividend list for {x}: {e}")
                    lists[x] = None
            if lists[x] is None:
                return None
            for df in lists[x].values():
                if not df.empty and "code" in df.columns:
                    names |= set(df["code"])
        x += timedelta(days=1)
    basis = store.load_panel(intraday_day=day).session_basis
    d = pd.Timestamp(day).normalize()
    names |= {t for t, by in basis.items() if d in by and abs(1 / by[d] - 1) > ADJ_TOLERANCE}
    return names


def recompute(s: Settings, store: Store, day) -> DailyResult:
    """A stored day analysed again with today's code, in memory: analyse() and finish()'s timing, without
    the save. Read-only on the store (the evaluation packs and the writer's test runs use it)."""
    pack = store.load_pack(day) or {}
    panel = night_panel(store.load_panel(intraday_day=day), pack, day)
    res = run_day(panel, day, s, with_relationships=True, held_back=stored_held_back(pack),
                  rebased=recorded_rebased(pack), stored_pack=pack)
    res.held_back_names = dict(pack.get("held_back_names") or {})
    for k in ("curve_source", "curve_note"):   # what the day's own run read; nothing is fetched here
        if k in (pack.get("macro_glance") or {}):
            res.macro_glance[k] = pack["macro_glance"][k]
    res.completeness = pack.get("completeness") or {
        "complete": None, "reasons": ["re-analysed from stored data; completeness not recorded"]}
    attach_alfred(s, res, panel)   # ALFRED as of the day: the same values the day's own run read
    attach_timing(res, panel, store.load_sessions(res.date, timing.tickers_needed(res.cards)))
    old = {c.get("id"): c.get("timing") for c in pack.get("cards", [])}
    for c in res.cards:
        prev = old.get(c.get("id"))
        if (c.get("timing") or {}).get("status") == "unavailable" and prev and prev.get("status") not in (
                None, "unavailable"):
            c["timing"] = prev
    return res


WATCH_DAYS = 5                  # trading days the watchdog looks back over
WATCH_FROM = date(2026, 11, 27)  # the first day the daily job was meant to save; nothing before it is checked


def watchdog(store: Store, now: datetime | None = None, log_fn=print, late_final: bool = False,
             since: date = WATCH_FROM, briefs: bool = False) -> int:
    """Every Daily close run ends with this, whatever its gate decided: are the last WATCH_DAYS NYSE trading
    days (before today's New York date, and not before `since`) saved complete? For each that is not, print
    a GitHub ::error:: naming the day and the by-hand command, and return 1, so a missed or incomplete day
    keeps the runs red for a week, not only the next one. `late_final`: this run is the last schedule entry
    and started after midnight in New York, so it did not finalise yesterday. `briefs` (the writer is on): also
    warn, without changing the exit status or spending anything, for each of those days saved complete that has
    no brief (unwritten)."""
    today = today_et(now)
    prev = clock.previous_trading_day(today)
    days, d = [], today
    for _ in range(WATCH_DAYS):
        d = clock.previous_trading_day(d)
        if d < since:
            break
        days.append(d)
    if not days:
        log_fn(f"Watchdog: no trading day to check before {today} and from {since}.")
        return 0
    bad = [(d, st) for d in days if (st := store.day_status(d)) != "complete"]
    for d in days if hasattr(store, "load_pack") else []:
        if d in dict(bad):
            continue
        absent = (((store.load_pack(d) or {}).get("completeness") or {}).get("held_back") or {}).get("names")
        if absent:
            log_fn(f"::notice::{d}: saved complete with {len(absent)} name{'s' if len(absent) > 1 else ''} absent "
                   f"(no close from the provider): {', '.join(absent)}")
    if briefs:
        unwritten(store, [d for d in days if d not in dict(bad)], log_fn)
    if not bad:
        log_fn(f"Watchdog: {prev}, the previous trading day, is saved complete." if days == [prev] else
               f"Watchdog: the last {len(days)} trading days, {days[-1]} to {prev}, are saved complete.")
        return 0
    for d, st in bad:
        what = "not saved" if st is None else "saved incomplete"
        which = "the previous NYSE trading day" if d == prev else f"a NYSE trading day in the last {WATCH_DAYS}"
        late = ("The final schedule entry started after midnight in New York, too late to finalise it. "
                if late_final and d == prev and prev == today - timedelta(days=1) else "")
        log_fn(f"::error::{d}: {which} is {what}. {late}Run Actions > Daily close > Run workflow with date {d} "
               f"(or `mca run --date {d}`). Exiting 1 so this run shows red.")
    return 1


def unwritten(store: Store, days: list[date], log_fn=print) -> list[date]:
    """Days saved complete with no brief rendered from the pack stored now (the run timed out after saving, or
    the writer step was cancelled). A ::warning:: each, with the paid nightly attempts already used: a report
    for a by-hand `write`, never a retry; a ::notice:: instead for a day with no cards saved before pack hashing
    (no brief can be stored for it). Returns the days warned about."""
    from .brief.nightly import MAX_PAID_PER_DAY
    from .store import effective_usage

    if not (hasattr(store, "brief_state") and store.has_brief_columns()):
        return []
    out = []
    for d in days:
        state = store.brief_state(d)
        if state and state.get("rendered"):
            continue
        pack = store.load_pack(d) if store.stored_pack_hash(d) is None else None
        if pack is not None and not pack.get("cards"):
            # Saved before pack hashing (migration 0400), with no cards: nothing can store a brief for it, and
            # the stored pack is never replaced to make one (the planner, 2026-12-02: 11-27). A notice, so real
            # missing briefs stand out.
            log_fn(f"::notice::{d}: saved before pack hashing; no cards; no brief will be written")
            continue
        paid = [u for u in effective_usage((state or {}).get("usage"))
                if u.get("run", "nightly") == "nightly" and float(u.get("cost_usd") or 0) > 0]
        log_fn(f"::warning::{d}: pack saved complete, no brief; paid attempts used {len(paid)} of "
               f"{MAX_PAID_PER_DAY}. Nothing writes it automatically: dispatch `write {d}` by hand if wanted.")
        out.append(d)
    return out


def run_daily(s: Settings, store: Store, day: date | None = None, reports_dir: Path | None = None, log_fn=print,
              skip_if_saved: bool = False, final: bool = False) -> int:
    """One day's run. Red means one thing: nothing will fix this today without a person. Exit status:
    0 - the day is saved complete, was already saved complete (with `skip_if_saved`), or is not a trading day;
        or, on a non-final entry, the closes are not posted yet or the day was saved incomplete: late vendor
        data at 18:15 New York is expected and the next schedule entry retries regardless, so the run
        prints a GitHub warning annotation (::warning::) instead of failing;
    1 - on the final entry (`final`: the 00:15 UTC entry, or a run by hand), closes still not posted or the
        day saved incomplete; the last log line says nothing retries and how to recompute by hand;
        a run without `skip_if_saved` (by hand) for a day stored complete: nothing fetched, nothing written.
    A crash exits 1 on any entry. An incomplete day is still saved, so it has a page with its data-quality notes."""
    day = day or today_et()
    if not clock.is_trading_day(day):
        log_fn(f"{day}: the market is closed (weekend or NYSE holiday); nothing to do.")
        return 0
    st = store.day_status(day)
    if st == "complete":
        if skip_if_saved:
            log_fn(f"{day}: already saved complete by an earlier run; nothing to do.")
            return 0
        # A pack is reproducible only while the inputs it was built from are what is stored: a run that may not
        # save a complete day may not change its inputs either, so it fetches nothing (the planner, 2026-12-05,
        # plan 2). Exit 1 so a run by hand cannot pass unnoticed.
        log_fn(f"{day} is stored complete; nothing fetched, nothing written. `mca analyse --date {day}` recomputes "
               "it from the stored data and saves only a pack the same by value (it fills a missing hash); otherwise "
               "it refuses and prints what differs.")
        return 1
    if skip_if_saved and st == "incomplete":
        log_fn(f"{day}: saved earlier but incomplete; recomputing.")
    held_back: dict[str, str] = {}
    issues: list[str] = []
    not_configured: list[str] = []
    earlier = (store.load_pack(day) or {}).get("completeness") or {}
    retry = (f"Nothing retries today: recompute by hand with Actions > Daily close > Run workflow, date {day} "
             f"(or `mca run --date {day}`)." if final else "A later schedule entry retries.")
    prov: dict = {}   # the day's news shares while its UTC day is still open: in the pack, never stored
    gaps: dict = {}   # names recovered by a per-symbol call, and names held back with the day complete
    curve: dict = {}  # where the day's Treasury curve came from, and a note when there was none for the day
    # A missing run-day curve is retried by earlier entries; the final entry and a run for a past day (the next
    # morning's catch-up) take the yields as of the last published day instead (a bond-market holiday).
    run_on = today_et()
    late_ok = final or day < run_on
    rebased: dict[str, str] = {}   # a run for a past day: names re-based for a later split or dividend
    try:
        fetched = update_day(s, store, day, log_fn, held_back, issues, not_configured, news_provisional=prov,
                             gaps=gaps, curve=curve, curve_late_ok=late_ok, run_day=run_on, rebased=rebased)
    except PastDayRefused as e:
        log_fn(str(e))
        return 1
    if not fetched:
        if not final:
            log_fn(f"::warning::{day}: a trading day with no closing prices yet; nothing saved. {retry}")
            return 0
        log_fn(f"{day}: a trading day with no closing prices yet; nothing saved. Exiting 1 so the run shows red. "
               + retry)
        return 1
    panel = store.load_panel(intraday_day=day)
    # Intraday bars for the 30-minute event reactions, before the analysis needs them.
    d = pd.Timestamp(day)
    has_events = not panel.events.empty and (pd.to_datetime(panel.events["date"]).dt.normalize() == d).any()
    if has_events:
        fetch_intraday(s, store, day, ev_stats.REACTION_PANEL, log_fn, issues)
        panel = store.load_panel(intraday_day=day)
    if prov.get("values"):
        panel = with_provisional_news(panel, prov)
    # A day already stored complete keeps the release principles it was saved with (plan 5): they are written once.
    # An incomplete save is not the first build (the reviewer's F1): the next entry recomputes it, principles too.
    stored = store.load_pack(day) if hasattr(store, "load_pack") else None
    stored = stored if ((stored or {}).get("completeness") or {}).get("complete") else None
    res = run_day(panel, day, s, with_relationships=True, held_back=held_back, rebased=rebased, stored_pack=stored)
    if prov.get("values"):
        res.news = mark_provisional(res.news, prov)
    attach_alfred(s, res, panel, log_fn)
    # Bars for every card's instrument and each own_way driver, fetched before the
    # day is saved so the stored pack carries each card's timing.
    fetch_intraday(s, store, day, timing.tickers_needed(res.cards), log_fn, issues)
    res.completeness = {"complete": not issues, "reasons": list(dict.fromkeys(issues))}
    if not_configured:
        res.completeness["not_configured"] = not_configured
    res.held_back_names = held_back_names(store, res.held_back)
    res.macro_glance["curve_source"] = curve.get("source")
    if curve.get("note"):
        res.macro_glance["curve_note"] = curve["note"]
    if gaps.get("recovered"):
        res.completeness["recovered"] = gaps["recovered"]
    if gaps.get("basis"):   # unit U-B1: written only when it has an entry
        res.completeness["basis"] = gaps["basis"]
    if gaps.get("late_closes"):   # the previous day's held-back closes, inserted by this run (late_closes)
        res.completeness["late_closes"] = {"names": gaps["late_closes"], "reason": LATE_CLOSE}
    if gaps.get("tolerated"):
        # Complete with names absent: the watchdog and the page tell this apart from a day with every close.
        res.completeness["held_back"] = {"names": sorted(gaps["tolerated"]), "reason": NO_CLOSE,
                                         "rule": next(iter(gaps["tolerated"].values())),
                                         "breadth": res.breadth_coverage}
    try:
        finish(s, store, res, panel, reports_dir, log_fn)
    except ResaveRefused as e:   # saved complete by another run since the entry guard read it: nothing written
        log_fn(f"::error::{e}")
        return 1
    if issues:
        reasons = res.completeness["reasons"]
        # A reason an earlier entry also saved is likely a source that is down or a series that is gone,
        # not a code failure: say so plainly.
        again = [r for r in reasons if r in (earlier.get("reasons") or [])]
        same = (f" The same {'reason' if len(again) == 1 else f'{len(again)} reasons'} made the earlier entry "
                f"incomplete too: {'; '.join(again)}." if again else "")
        if not final:
            log_fn(f"::warning::{day}: saved INCOMPLETE ({len(reasons)} issues: {'; '.join(reasons)}).{same} "
                   "A later schedule entry recomputes the day.")
            return 0
        log_fn(f"{day}: saved INCOMPLETE ({len(reasons)} issues: {'; '.join(reasons)}).{same} Exiting 1 so the "
               f"run shows red. " + retry)
        return 1
    return 0


# -------------------------------------------------------------------- verify
# Free index series on FRED that an ETF tracks, used when Stooq refuses. They
# differ from the ETF only by dividends on ex-dividend days, well under 0.5%.
FRED_TWIN = {fund: series for fund, (series, _name) in benchmark.TWINS.items()}


def second_source(t: str, fred_key: str | None, start, tiingo_key: str | None = None) -> tuple[pd.Series, str]:
    """The first independent source that answers: Tiingo (needs a key), Stooq, then FRED's index twin.

    Tiingo and Stooq price the same instrument. FRED's twin is the index a fund
    tracks, a weaker check used only when no second vendor answers.
    """
    errors = []
    if tiingo_key:
        try:
            return tiingo.history(t, tiingo_key, start), "Tiingo"
        except SourceError as e:
            errors.append(f"tiingo: {e}")
    try:
        return stooq.history(t), "Stooq"
    except SourceError as e:
        errors.append(str(e))
    if t in FRED_TWIN and fred_key:
        return fred.series(FRED_TWIN[t], fred_key, start), f"FRED {FRED_TWIN[t]}"
    raise SourceError("; ".join(errors))


def _index_twin(t: str, fred_key: str | None, start) -> pd.Series:
    if t not in FRED_TWIN or not fred_key:
        return pd.Series(dtype=float)
    try:
        return fred.series(FRED_TWIN[t], fred_key, start).dropna()
    except SourceError:
        return pd.Series(dtype=float)


def verify(store: Store, tickers: list[str], days: int = 250, tolerance: float = 0.005,
           fred_key: str | None = None, log_fn=print, tiingo_key: str | None = None) -> int:
    """Phase 0's gate: is each stored price what a second vendor reports?

    Fails when two vendors disagree about the same instrument. A fund parting
    from its index while the vendors agree is a market event (an ETF trading
    away from its holdings, as SPY did on the 2026 Russell reconstitution day):
    it is listed, not failed. With no second vendor, the index is the only
    check, and a gap fails because it cannot be told apart from a bad price.
    """
    panel = store.load_panel(start=str(today_et() - timedelta(days=int(days * 1.6))))
    for note in panel.corrections:
        log_fn(f"correction: {note}")
    if any("rebuilt" in n for n in panel.corrections):
        log_fn("  (corrected closes follow the index, so the index comparison passes there by construction; "
               "the member rebuild is the independent check)")
    bad = 0
    checked, unchecked = [], []
    confirmed: dict[str, pd.Series] = {}  # ticker -> its second vendor's prices
    members = set(panel.sp500_members())
    for t in tickers:
        if not panel.has(t):
            log_fn(f"{t}: not in the store")
            bad += 1
            continue
        mine = panel.close[t].dropna().iloc[-days:]
        start = mine.index[0].date()
        try:
            other, name = second_source(t, fred_key, start, tiingo_key)
        except SourceError as e:
            covered = " (covered only in aggregate, by the member check below)" if t in members else ""
            log_fn(f"{t}: UNCHECKED, no second source reachable ({e}){covered}")
            unchecked.append(t)
            continue
        checked.append(t)
        other = other.dropna()
        is_index = name.startswith("FRED")
        if not is_index:
            confirmed[t] = other
        diff = quality.compare_sources(mine, other.loc[mine.index[0]:], tolerance)
        overlap = len(mine.index.intersection(other.index))
        status = "ok" if diff.empty else f"{len(diff)} days disagree by more than {tolerance:.1%}"
        log_fn(f"{t} vs {name}{' (its index; no second vendor answered)' if is_index else ''}: "
               f"{overlap} overlapping days, {status}")
        if not diff.empty:
            bad += 1
            third = quality.index_from_members(panel) if t == "SPY" else pd.Series(dtype=float)
            for d, r in diff.head(5).iterrows():
                line = f"    {d.date()}  EODHD {r['primary']:+.2%}  {name} {r['secondary']:+.2%}"
                if d in third.index:
                    m = third[d]
                    nearer = "EODHD" if abs(m - r["primary"]) < abs(m - r["secondary"]) else name
                    line += f"  members {m:+.2%} (sides with {nearer})"
                log_fn(line)
        if not is_index:
            _report_tracking(t, mine, _index_twin(t, fred_key, start), tolerance, log_fn)
    if "SPY" in tickers and panel.has("SPY"):
        bad += _check_members(panel, days, tolerance, log_fn, _index_twin("SPY", fred_key, None),
                              spy_confirmed="SPY" in confirmed)
    log_fn(f"\nchecked against a second source: {len(checked)} of {len(tickers)} "
           f"({', '.join(checked) or 'none'})" + (f"; unchecked: {', '.join(unchecked)}" if unchecked else ""))
    return 1 if bad else 0


def benchmark_from_index(panel, index: pd.Series, tolerance: float = 0.005):
    """A copy of the panel in which SPY follows its index on days the two part by more than `tolerance`.

    For testing what a fund-vs-index gap does to the statistics: SPY is the
    market factor for every stock's split and regression, so a day SPY trades
    away from its holdings shifts every stock's "company" part. Returns the
    copy and the days changed. Returns elsewhere are untouched.
    """
    from dataclasses import replace

    spy = panel.close["SPY"].dropna()
    r_spy = spy.pct_change(fill_method=None)
    r_idx = index.reindex(spy.index).pct_change(fill_method=None)
    gap = (r_spy - r_idx).dropna()
    swap = list(gap.index[gap.abs() > tolerance])
    r = r_spy.copy()
    r[swap] = r_idx[swap]
    level = spy.iloc[0] * (1 + r.fillna(0.0)).cumprod()
    close = panel.close.copy()
    close.loc[spy.index, "SPY"] = level
    return replace(panel, close=close), swap


def compare_benchmark(panel, dates: list[str], index: pd.Series, settings=None, log_fn=print,
                      tolerance: float = 0.005) -> None:
    """Run each day twice, SPY as traded and SPY following its index, and show what changes."""
    alt, swapped = benchmark_from_index(panel, index, tolerance)
    log_fn(f"SPY replaced by its index on {len(swapped)} days: "
           + ", ".join(str(d.date()) for d in swapped[-10:]))
    for d in dates:
        ts = pd.Timestamp(d)
        if ts not in panel.dates:
            log_fn(f"{d}: not a trading day in the stored history")
            continue
        a, b = run_day(panel, ts, settings), run_day(alt, ts, settings)
        fa = {(r.check, r.subject): r for r in a.results if r.flagged}
        fb = {(r.check, r.subject): r for r in b.results if r.flagged}
        log_fn(f"\n{d}: SPY as traded {a.chance.flags} flags ({a.chance.verdict}); "
               f"SPY as its index {b.chance.flags} flags ({b.chance.verdict}); {a.chance.expected:.1f} expected by chance")
        for name, only in (("only with SPY as traded", fa.keys() - fb.keys()),
                           ("only with SPY as its index", fb.keys() - fa.keys())):
            if only:
                items = sorted(only, key=lambda k: (fa.get(k) or fb.get(k)).tail)
                log_fn(f"  {name} ({len(only)}): " + ", ".join(f"{s} [{c}]" for c, s in items[:15])
                       + (" ..." if len(only) > 15 else ""))
        same = fa.keys() & fb.keys()
        log_fn(f"  flagged both ways: {len(same)}")


def _report_tracking(t: str, mine: pd.Series, index: pd.Series, tolerance: float, log_fn) -> None:
    """A vendor-confirmed fund against its index: gaps are market events, listed and never failed."""
    if index.empty:
        return
    gaps = quality.compare_sources(mine, index.loc[mine.index[0]:], tolerance)
    if gaps.empty:
        log_fn(f"{t} vs its index FRED {FRED_TWIN[t]}: tracks within {tolerance:.1%} every day")
        return
    log_fn(f"{t} vs its index FRED {FRED_TWIN[t]}: {len(gaps)} days apart by more than {tolerance:.1%}; "
           f"the price is vendor-confirmed, so these are market events, not data errors")
    for d, r in gaps.head(5).iterrows():
        log_fn(f"    {d.date()}  {t} {r['primary']:+.2%}  index {r['secondary']:+.2%}")


def _check_members(panel, days: int, tolerance: float, log_fn, index: pd.Series | None = None,
                   spy_confirmed: bool = False) -> int:
    """SPY against the index rebuilt from its members: checks ~500 stocks' data in one pass.

    A gap fails unless both other witnesses explain it: a second vendor
    confirms SPY's price, and FRED's S&P 500 agrees with the members. Then the
    members are right and SPY itself traded away from its holdings.
    """
    rebuilt = quality.index_from_members(panel)
    spy = panel.returns()["SPY"].dropna().iloc[-days:]
    both = pd.concat({"spy": spy, "members": rebuilt}, axis=1, join="inner").dropna()
    if len(both) < 20:
        log_fn("SPY vs its members: not enough member history with index weights")
        return 0
    idx = pd.Series(dtype=float)
    if index is not None and not index.empty:
        idx = index.reindex(panel.close["SPY"].dropna().index).pct_change(fill_method=None)
    gap = both["spy"] - both["members"]
    off = both[gap.abs() > tolerance]
    explained = [d for d in off.index if spy_confirmed and d in idx.index
                 and abs(idx[d] - off.at[d, "members"]) <= tolerance]
    failing = off.drop(explained)
    tail = "ok" if off.empty else f"{len(off)} days apart by more than {tolerance:.1%}"
    if explained:
        tail += f" ({len(explained)} explained: SPY's price is vendor-confirmed and FRED's index agrees with the members)"
    log_fn(f"SPY vs index rebuilt from {panel.meta['index_weight'].notna().sum()} members: {len(both)} days, "
           f"typical gap {gap.abs().median():.2%}, {tail}")
    for d, r in off.head(5).iterrows():
        if d in explained:
            log_fn(f"    {d.date()}  SPY {r['spy']:+.2%}  members {r['members']:+.2%}  index {idx[d]:+.2%}: "
                   "SPY traded away from its holdings (market event)")
            continue
        rets = panel.returns().loc[d]
        w = pd.to_numeric(panel.meta["index_weight"], errors="coerce")
        contrib = (rets.reindex(w.index) * w).dropna()
        worst = contrib.abs().sort_values(ascending=False).head(3).index
        names = ", ".join(f"{t} {rets[t]:+.1%}" for t in worst)
        log_fn(f"    {d.date()}  SPY {r['spy']:+.2%}  members {r['members']:+.2%}  biggest contributors: {names}")
    return 0 if failing.empty else 1


# -------------------------------------------------------------------- replay
KNOWN_DAYS = {
    "2020-03-16": "COVID crash: S&P 500 down about 12%, VIX record close",
    "2024-08-05": "Yen carry-trade unwind: VIX spike, Nikkei crash",
    "2025-04-04": "Second day of the April 2025 tariff shock",
}


def dull_days(panel, n: int = 5, lookback: int = 500) -> list[pd.Timestamp]:
    """The n calmest recent days: smallest |SPY return| with VIX barely moving, 20+ days apart."""
    r = panel.returns()["SPY"].iloc[-lookback:]
    v = np.log(panel.vix()).diff().reindex(r.index).abs()
    score = (r.abs() / r.abs().median() + v / v.median()).dropna().sort_values()
    picked: list[pd.Timestamp] = []
    pos = {d: i for i, d in enumerate(r.index)}
    for d in score.index:
        if pos[d] < 260:  # leave a year of history before the first candidate
            continue
        if all(abs(pos[d] - pos[p]) >= 20 for p in picked):
            picked.append(d)
        if len(picked) == n:
            break
    return sorted(picked)
