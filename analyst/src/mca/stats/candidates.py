"""Same-day cause candidates for each card, from stored data only (no model).

A candidate is something that happened in the same window as the card's move and touches the same company,
industry or the whole market. It is listed by coincidence in time and industry, never as an explanation: the
web page may show the top one on a card that has no written brief, and the writer may be given them as leads
to search, never as facts about cause.

For each card, in this order (RULE), at most CAP, with the count of the rest:
1. own_event      an event on the card's own ticker or one of its members;
2. peer_event     an event on a peer, ranked by how rare the peer's move was today;
3. peer_move      a peer among the day's rarest S&P 500 movers, with no event of its own in the window;
4. release        a scheduled release with no ticker (CPI, JOBS ...).

Peers: for a stock, the S&P 500 members of its industry (its sector when the industry is not stored); for a
sector or industry fund, the largest S&P 500 members of the industry or sector it stands for (universe.py), by
index weight (no fund holdings are stored, so these stand in for them); for anything else (indexes, rates, currencies), none.

Window: the existing cause-timing rule (brief/cause.py). An event after today's close cannot be listed for
today's move, and neither can one public before the prior close; an event known only to the day is listed with
its time marked unknown.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from ..panel import Panel
from . import robust

LABEL = "Same-day candidate, not confirmed"
CAP = 3
FUND_PEERS = 10   # a fund's stand-in constituents: its sector's largest S&P 500 members
KINDS = ("own_event", "peer_event", "peer_move", "release")
RULE = ("Listed by coincidence in time and industry, not as explanations. Order: events on the card's own "
        "names; then events on same-industry S&P 500 members, rarest move first; then same-industry members "
        "among the day's rarest movers; then the day's scheduled releases. Only events after the prior close and "
        "before today's close are listed. At most 3 per card; `more` counts the rest.")


def _tickers(card: dict) -> list[str]:
    out = [card.get("ticker"), *(card.get("members") or [])]
    return list(dict.fromkeys(t for t in out if isinstance(t, str) and t))


def peers(p: Panel, card: dict, exclude=()) -> tuple[list[str], str | None, str | None]:
    """(peer tickers, how they were chosen, the group's name)."""
    subject = card.get("ticker")
    if not subject or p.meta.empty or subject not in p.meta.index:
        return [], None, None
    own = set(_tickers(card)) | set(exclude)
    members = [t for t in p.sp500_members() if t not in own]
    meta = p.meta
    cls = p.asset_class(subject)

    def col(t, c):
        v = meta.at[t, c] if c in meta.columns and t in meta.index else None
        return v if isinstance(v, str) and v else None

    if cls == "stock":
        for by in ("industry", "sector"):
            g = col(subject, by)
            if g:
                return [t for t in members if col(t, by) == g], by, g
        return [], None, None
    if cls == "sector":
        # What the fund stands for (universe.py: "Semiconductors", "Health Care" ...): an industry of the
        # members if one matches, else a sector; else the fund's own stored sector.
        from ..universe import BY_TICKER

        stands = col(subject, "stands_for") or getattr(BY_TICKER.get(subject), "stands_for", None) or None
        for by, g in (("industry", stands), ("sector", stands), ("sector", col(subject, "sector"))):
            same = [t for t in members if g and col(t, by) == g]
            if same:
                w = pd.to_numeric(meta.reindex(same)["index_weight"], errors="coerce").fillna(0.0) \
                    if "index_weight" in meta.columns else pd.Series(0.0, index=same)
                return list(w.sort_values(ascending=False, kind="stable").index[:FUND_PEERS]), f"fund_{by}", g
    return [], None, None


def _rarity(p: Panel, rets: pd.DataFrame, t: str, asof) -> dict:
    if t not in rets.columns or not np.isfinite(rets[t].get(asof, np.nan)):
        return {"return": None, "z": None, "percentile": None, "n_as_extreme": None, "n_history": None}
    sc = robust.score(rets[t], asof)
    if sc is None:
        return {"return": float(rets[t][asof]), "z": None, "percentile": None, "n_as_extreme": None, "n_history": None}
    c = robust.counts(sc)
    return {"return": sc.value, "z": sc.z, "percentile": sc.percentile, "n_as_extreme": c["n_as_extreme"],
            "n_history": c["n_history"]}


def _when(cause: dict) -> str:
    prec, d = cause["precision"], cause.get("date")
    if prec == "minute":
        t = pd.Timestamp(cause["at"])
        return f"{t.strftime('%H:%M')} New York time on {t.date()}"
    if prec == "before_open":
        return f"before the open on {d}"
    if prec == "after_close":
        return f"after the close on {d}"
    return f"on {d}, time not known"


def in_window(pack_like: dict) -> list[dict]:
    """The pack's events that the cause-timing rule allows for today's move, each with `when`."""
    from ..brief import cause as cause_mod

    out = []
    for e in [*(pack_like.get("events_prior") or []), *(pack_like.get("events_today") or [])]:
        key = e.get("event_key")
        if not key:
            continue
        c, _ = cause_mod.resolve({"event": key}, pack_like, [])
        if c is None:
            continue
        v = cause_mod.fit(c, None, pack_like)["verdict"]
        if v in ("after_close", "stale"):
            continue
        out.append({**e, "when": _when(c)})
    return out


def _event(kind: str, e: dict, **kw) -> dict:
    return {"kind": kind, "label": LABEL, "event_key": e.get("event_key"), "name": e.get("name"),
            "ticker": e.get("ticker") or None, "date": str(pd.Timestamp(e["date"]).date()), "time_et": e.get("time_et"),
            "when": e["when"], **kw}


def for_card(p: Panel, card: dict, asof, events: list[dict], rets: pd.DataFrame, movers: pd.DataFrame,
             exclude=()) -> dict:
    asof = pd.Timestamp(asof).normalize()
    own = set(_tickers(card))
    group, by, name = peers(p, card, exclude)
    gset = set(group)
    items: list[dict] = []
    for e in events:
        t = e.get("ticker")
        if t and t in own:
            items.append(_event("own_event", e))
    peer_ev = []
    for e in events:
        t = e.get("ticker")
        if t and t in gset:
            peer_ev.append(_event("peer_event", e, peer_by=by, group=name, **_rarity(p, rets, t, asof)))
    peer_ev.sort(key=lambda x: (-(x["percentile"] or 0), -abs(x["z"] or 0)))
    items += peer_ev
    with_event = {x["ticker"] for x in peer_ev}
    if movers is not None and not movers.empty:
        for r in movers.to_dict("records"):
            t = r.get("ticker")
            if t in gset and t not in with_event:
                items.append({"kind": "peer_move", "label": LABEL, "ticker": t, "peer_by": by, "group": name,
                              **_rarity(p, rets, t, asof)})
    for e in events:
        if not e.get("ticker"):
            items.append(_event("release", e))
    out = {"items": items[:CAP], "more": max(0, len(items) - CAP), "peers_by": by, "peer_group": name,
           "peers": len(group)}
    if by in ("fund_industry", "fund_sector"):
        out["peer_note"] = (f"the largest S&P 500 members in {name} by index weight, standing in for the fund's "
                            "holdings, which are not stored")
    return out


def attach(cards: list[dict], p: Panel, asof, pack_like: dict, rets: pd.DataFrame, movers: pd.DataFrame,
           exclude=()) -> None:
    """Put `cause_candidates` on each card. `pack_like` needs date, session, events_today and events_prior."""
    events = in_window(pack_like)
    for c in cards:
        c["cause_candidates"] = for_card(p, c, asof, events, rets, movers, exclude)
