"""The market data the engine computes on, held as wide tables.

`Panel.asof(date)` returns a copy cut off at that date. The pipeline only
ever sees a cut panel, so no check can use data from after the day it scores.
That is what makes a replay of March 16, 2020 honest.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace

import numpy as np
import pandas as pd

# Columns expected in `meta` (one row per ticker).
META_COLUMNS = ["name", "asset_class", "sector", "industry", "index_weight", "is_sp500", "in_universe"]

# FRED / Treasury series the features and checks use. Yields in percent.
MACRO_SERIES = {
    "DGS3MO": "3-month Treasury yield",
    "DGS2": "2-year Treasury yield",
    "DGS10": "10-year Treasury yield",
    "DGS30": "30-year Treasury yield",
    "T10Y2Y": "10-year minus 2-year Treasury spread",
    "VIXCLS": "CBOE VIX close",
    "BAMLH0A0HYM2": "High-yield option-adjusted spread",
    "BAMLC0A0CM": "Investment-grade option-adjusted spread",
    "DTWEXBGS": "Trade-weighted US dollar index (broad)",
    "DCOILWTICO": "WTI crude oil spot",
    "T10YIE": "10-year breakeven inflation",
    # For the conditions panel (conditions.py); never scored.
    "T10Y3M": "10-year minus 3-month Treasury spread",
    "T5YIE": "5-year breakeven inflation",
    "T5YIFR": "5-year, 5-year forward inflation expectation",
    "DFF": "Effective federal funds rate",
    "DFEDTARU": "Federal funds target range, upper limit",
    "DFEDTARL": "Federal funds target range, lower limit",
    "SOFR": "Secured overnight financing rate",
    "BAMLC0A4CBBB": "BBB corporate option-adjusted spread",
    # For the principles library (library.toml, stats/history_test.py); never scored.
    "DFII10": "10-year TIPS real yield",
    "SAHMREALTIME": "Sahm rule recession indicator (real-time)",
    # Index levels, for the benchmark check (stats/benchmark.py); never scored.
    "SP500": "S&P 500 index level",
    "NASDAQ100": "Nasdaq-100 index level",
    "DJIA": "Dow Jones Industrial Average level",
}

# Discontinued FRED series the library reads for history only (the federal funds target before the range began on
# 2008-12-16: history_test.policy_path). Fetched once by the library's backfill, never nightly: the series ends
# in 2008, so a nightly fetch would return nothing.
HISTORY_ONLY_SERIES = {
    "DFEDTAR": "Federal funds target rate (to 2008-12-15)",
}
# Series read by the boards only (the principles library), never by the pack: a failed nightly fetch of one is
# logged, not an issue, so it cannot cost the day its completeness.
BOARD_ONLY_MACRO = ("DFII10", "SAHMREALTIME")


@dataclass
class Panel:
    close: pd.DataFrame                       # adjusted close, date x ticker
    volume: pd.DataFrame                      # shares traded, date x ticker
    macro: pd.DataFrame = field(default_factory=pd.DataFrame)  # date x series
    meta: pd.DataFrame = field(default_factory=pd.DataFrame)   # ticker -> META_COLUMNS
    events: pd.DataFrame = field(default_factory=pd.DataFrame)  # calendar_events rows
    news_volume: pd.DataFrame = field(default_factory=pd.DataFrame)  # date x topic, share of coverage
    intraday: dict[str, pd.DataFrame] = field(default_factory=dict)   # ticker -> 5-minute bars for the day
    corrections: list[str] = field(default_factory=list)  # vendor errors fixed at load (mca/corrections.py)
    # ticker -> {session: stored close / stored adj_close} for the sessions `intraday` holds bars for: the 5-minute
    # bars are raw, so a 30-minute reaction is measured from a base on that session's own basis
    # (events.reactions_for). Exactly 1.0 on the night a session is saved; absent means 1.0.
    session_basis: dict[str, dict] = field(default_factory=dict)

    def __post_init__(self) -> None:
        for name in ("close", "volume", "macro", "news_volume"):
            df = getattr(self, name)
            if not df.empty:
                df = df.copy()
                df.index = pd.DatetimeIndex(df.index).as_unit("ns").normalize()
                setattr(self, name, df.sort_index())
        if not self.meta.empty:
            for col in META_COLUMNS:
                if col not in self.meta.columns:
                    self.meta[col] = np.nan if col == "index_weight" else None
        days = self._trading_days()
        if days is not None and len(days) < len(self.close):
            self.close = self.close.loc[days]
            self.volume = self.volume.reindex(days)

    def _trading_days(self) -> pd.DatetimeIndex | None:
        """US trading days: the days SPY has a price.

        Bitcoin trades every day and currencies trade on some US holidays, so
        the stored table has rows where no US stock traded. Left in, they make
        each stock's next return NaN (Monday's against an empty Sunday) and
        shrink every rolling window. Without SPY, a day counts if any listed
        instrument (not crypto, currencies or the VIX) has a price.
        """
        if self.close.empty:
            return None
        if "SPY" in self.close.columns and self.close["SPY"].notna().any():
            spy = self.close["SPY"]
            first = spy.first_valid_index()
            # Before SPY's history starts, fall back to the general rule.
            listed = self._listed_days()
            return self.close.index[(spy.notna()) | ((self.close.index < first) & listed)]
        return self.close.index[self._listed_days()]

    def _listed_days(self) -> np.ndarray:
        always_open = {"crypto", "fx", "volatility"}
        cols = [c for c in self.close.columns if (self.asset_class(c) or "stock") not in always_open
                and not str(c).endswith("-USD")]
        if not cols:
            return np.ones(len(self.close), dtype=bool)
        return self.close[cols].notna().any(axis=1).to_numpy()

    # ------------------------------------------------------------------ dates
    @property
    def dates(self) -> pd.DatetimeIndex:
        return self.close.index

    def last_date(self) -> pd.Timestamp:
        return self.close.index[-1]

    def asof(self, date: str | pd.Timestamp) -> "Panel":
        d = pd.Timestamp(date).normalize()
        if d not in self.close.index:
            raise KeyError(f"{d.date()} is not a trading day in the price history")
        ev = self.events
        if not ev.empty and "date" in ev.columns:
            # Scheduled events are known in advance, so future rows stay (for
            # "what to watch tomorrow"), but their outcomes are not known yet.
            # On a replay (a day before the panel's last), a future event's
            # stored consensus may be a later revision, so it is blanked too;
            # on the live day it is what was known that evening.
            ev = ev.copy()
            future = pd.to_datetime(ev["date"]).dt.normalize() > d
            if "actual" in ev.columns:
                ev.loc[future, "actual"] = np.nan
            if "expected" in ev.columns and d < self.close.index[-1]:
                ev.loc[future, "expected"] = np.nan
        return replace(
            self,
            close=self.close.loc[:d],
            volume=self.volume.loc[:d] if not self.volume.empty else self.volume,
            macro=self.macro.loc[:d] if not self.macro.empty else self.macro,
            events=ev,
            news_volume=self.news_volume.loc[:d] if not self.news_volume.empty else self.news_volume,
            # Bars after `asof` are the future too (a panel loaded later holds a later day's bars).
            intraday={t: b[b.index.normalize() <= d] for t, b in self.intraday.items()
                      if len(b) and (b.index.normalize() <= d).any()},
        )

    # ---------------------------------------------------------------- helpers
    def returns(self) -> pd.DataFrame:
        """Simple daily returns. A gap (holiday for one market) is not filled forward."""
        return self.close.pct_change(fill_method=None)

    def has(self, ticker: str) -> bool:
        return ticker in self.close.columns and self.close[ticker].notna().any()

    def tickers(self, universe_only: bool = True) -> list[str]:
        cols = list(self.close.columns)
        if universe_only and not self.meta.empty and "in_universe" in self.meta.columns:
            uni = set(self.meta.index[self.meta["in_universe"].fillna(False).astype(bool)])
            cols = [c for c in cols if c in uni]
        return cols

    def sector_of(self, ticker: str) -> str | None:
        if self.meta.empty or ticker not in self.meta.index:
            return None
        v = self.meta.at[ticker, "sector"]
        return v if isinstance(v, str) and v else None

    def asset_class(self, ticker: str) -> str | None:
        if self.meta.empty or ticker not in self.meta.index:
            return None
        v = self.meta.at[ticker, "asset_class"]
        return v if isinstance(v, str) else None

    def sp500_members(self) -> list[str]:
        if self.meta.empty or "is_sp500" not in self.meta.columns:
            return []
        m = self.meta.index[self.meta["is_sp500"].fillna(False).astype(bool)]
        return [t for t in m if t in self.close.columns]

    def macro_series(self, name: str) -> pd.Series:
        if self.macro.empty or name not in self.macro.columns:
            return pd.Series(dtype=float)
        return self.macro[name].dropna()

    def vix(self) -> pd.Series:
        """VIX close: the price feed if present, else FRED's VIXCLS."""
        if self.has("VIX"):
            return self.close["VIX"].dropna()
        return self.macro_series("VIXCLS")
