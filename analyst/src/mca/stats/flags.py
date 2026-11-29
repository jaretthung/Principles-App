"""From hundreds of tests to five to eight cards.

Three defenses against false alarms:
1. Rank flags by rarity (the empirical tail chance) and show the top few.
2. Print the number expected by chance beside the actual count.
3. Group related flags. Ten chip stocks falling together is one event.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd
from scipy import stats as sps

from .types import CheckResult


@dataclass
class ChanceSummary:
    tests: int
    flags: int
    expected: float
    # Chance of at least `flags` flags if every test were independent and the
    # day ordinary. Tests are correlated, so read this as a rough guide.
    p_at_least: float
    by_check: dict[str, dict[str, float]] = field(default_factory=dict)

    @property
    def headline(self) -> str:
        return f"{self.flags} flags today, {self.expected:.0f} expected by chance"

    @property
    def verdict(self) -> str:
        return verdict(self.flags, self.expected)


def verdict(flags: int, expected: float) -> str:
    """The day's word: quiet, busy or unusual, from its flag count against the count expected by chance."""
    if flags <= expected * 1.5 + 1:
        return "quiet"
    if flags <= expected * 3 + 2:
        return "busy"
    return "unusual"


def chance_summary(results: list[CheckResult]) -> ChanceSummary:
    alphas = np.array([r.alpha for r in results], dtype=float)
    flags = sum(r.flagged for r in results)
    expected = float(alphas.sum())
    # Poisson-binomial tail approximated by a Poisson with the same mean.
    p = float(sps.poisson.sf(flags - 1, expected)) if results else 1.0
    by: dict[str, dict[str, float]] = {}
    for r in results:
        b = by.setdefault(r.check, {"tests": 0, "flags": 0, "expected": 0.0})
        b["tests"] += 1
        b["flags"] += int(r.flagged)
        b["expected"] += r.alpha
    return ChanceSummary(tests=len(results), flags=flags, expected=expected, p_at_least=p, by_check=by)


@dataclass
class Cluster:
    """One event: a lead flag and the flags that moved with it."""

    lead: CheckResult
    members: list[CheckResult]
    reason: str  # why they were grouped

    @property
    def tail(self) -> float:
        return self.lead.tail

    @property
    def subjects(self) -> list[str]:
        return [m.subject for m in self.members]

    def to_dict(self) -> dict:
        return {
            "lead": self.lead.to_dict(),
            "members": [m.to_dict() for m in self.members],
            "reason": self.reason,
        }


def _ticker(subject: str) -> str | None:
    if ":" in subject or "|" in subject:
        return None
    return subject


def shown_share(r: CheckResult) -> float:
    """The rarity a reader is shown: the share of past days at least as extreme (ties counted whole)."""
    if r.n_as_extreme is not None and r.n_history:
        return r.n_as_extreme / r.n_history
    return r.tail


def rank_key(r: CheckResult) -> tuple[float, float]:
    """Rarest first, by the count the card displays, so "as extreme on 5 days" never sits below "6 days".
    Ties (several records, say) go to the larger robust z."""
    return (shown_share(r), -abs(r.z))


def cluster_flags(
    flagged: list[CheckResult],
    rets: pd.DataFrame,
    asof: pd.Timestamp,
    corr_threshold: float = 0.6,
    window: int = 60,
) -> list[Cluster]:
    """Group flags on instruments that usually move together and moved the same way today.

    Two instrument flags join when their 60-day return correlation is at least
    `corr_threshold` and today's moves share a sign. Several checks on the same
    ticker (size and volume, say) always join. Market-wide, pair, event and
    topic flags stand alone.
    """
    flagged = sorted(flagged, key=rank_key)
    n = len(flagged)
    parent = list(range(n))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(i: int, j: int) -> None:
        ri, rj = find(i), find(j)
        if ri != rj:
            parent[max(ri, rj)] = min(ri, rj)  # lowest index (rarest) stays the root

    tick = [_ticker(f.subject.split(":")[0]) if f.check == "streak" else _ticker(f.subject) for f in flagged]
    present = sorted({t for t in tick if t and t in rets.columns})
    corr = pd.DataFrame()
    if len(present) >= 2:
        window_rets = rets[present].loc[:asof].iloc[-window - 1:-1]
        corr = window_rets.corr(min_periods=window // 2)
    today = rets.loc[asof] if asof in rets.index else pd.Series(dtype=float)

    reasons: dict[int, str] = {}
    for i in range(n):
        for j in range(i + 1, n):
            ti, tj = tick[i], tick[j]
            if not ti or not tj:
                continue
            if ti == tj:
                union(i, j)
                reasons[find(i)] = "same instrument"
                continue
            if corr.empty or ti not in corr.index or tj not in corr.index:
                continue
            c = corr.at[ti, tj]
            same_way = np.sign(today.get(ti, np.nan)) == np.sign(today.get(tj, np.nan))
            if np.isfinite(c) and c >= corr_threshold and same_way:
                union(i, j)
                reasons[find(i)] = f"moved together (60-day correlation of {corr_threshold:.1f} or more)"

    groups: dict[int, list[int]] = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)
    clusters = []
    for root, idx in groups.items():
        members = [flagged[k] for k in idx]
        clusters.append(Cluster(lead=flagged[root], members=members,
                                reason=reasons.get(root, "single flag") if len(members) > 1 else "single flag"))
    clusters.sort(key=lambda c: rank_key(c.lead))
    return clusters
