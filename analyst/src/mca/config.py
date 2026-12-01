"""Settings read from the environment. Keys never live in the repository."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


@dataclass(frozen=True)
class Thresholds:
    """When a move counts as rare. Both tests must agree for a flag."""

    z: float = 3.0            # robust z-score magnitude
    percentile: float = 0.99  # share of the last 10 years' days that were smaller
    max_cards: int = 8        # flags shown in the brief, ranked by rarity
    cluster_corr: float = 0.6  # 60-day correlation above which same-direction flags are one event


@dataclass(frozen=True)
class Windows:
    z_lookback: int = 252          # one trading year for the robust z ruler
    pct_lookback: int = 2520       # ten trading years for the percentile
    pct_min_history: int = 500     # fewer days than this and the percentile is not trusted
    volume_avg: int = 20
    driver_fit: int = 60
    corr: int = 60
    comovement: tuple[int, ...] = (20, 60, 250)
    analog_k: int = 15
    analog_min_gap: int = 20
    horizons: tuple[int, ...] = (1, 5, 20, 60)


@dataclass(frozen=True)
class Settings:
    eodhd_key: str | None = field(default_factory=lambda: os.environ.get("EODHD_API_KEY"))
    fred_key: str | None = field(default_factory=lambda: os.environ.get("FRED_API_KEY"))
    finnhub_key: str | None = field(default_factory=lambda: os.environ.get("FINNHUB_API_KEY"))
    tiingo_key: str | None = field(default_factory=lambda: os.environ.get("TIINGO_API_KEY"))
    alphavantage_key: str | None = field(default_factory=lambda: os.environ.get("ALPHAVANTAGE_API_KEY"))
    database_url: str | None = field(default_factory=lambda: os.environ.get("DATABASE_URL"))
    cache_dir: Path = field(default_factory=lambda: Path(os.environ.get("MCA_CACHE_DIR", "data")))
    user_agent: str = "market-close-analyst/0.1 (personal research tool)"
    thresholds: Thresholds = field(default_factory=Thresholds)
    windows: Windows = field(default_factory=Windows)


def load() -> Settings:
    return Settings()
