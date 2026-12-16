"""One trading day, start to finish: measure, compare, and assemble the data pack.

The data pack is the only thing Claude will see in Phase 2. Every number in
the brief must come from it, which is what the validator will check.
"""

from __future__ import annotations

import copy
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any

import numpy as np
import pandas as pd

from . import clock, conditions, display, explainers, library, surprises
from .config import Settings
from .panel import Panel
from .stats import (analogs, benchmark, candidates, checks, comovement, decompose, events, features, flags,
                    past_cases, quality, timing)
from .stats.types import CheckResult, clean

log = logging.getLogger(__name__)

GLANCE = ["SPY", "QQQ", "IWM", "RSP", "TLT", "HYG", "GLD", "USO", "UUP", "BTC-USD", "SOXX"]
INSTRUMENT_CHECKS = {"size", "volume", "own_way"}
# Checks whose flagged measure is today's one-day price move. For these, today's
# market/sector/company split and past days with a similar move explain the flag;
# for any other check (volume, a streak, distance from the 200-day average) the
# same evidence describes today's move, which is context only. The UI and the
# Phase 2 writer read `relation` instead of guessing.
TODAYS_MOVE_CHECKS = {"size", "own_way"}
SHOWN_CASES = 40  # past similar days listed case by case on a card


def flag_measure(lead: CheckResult) -> str:
    """What the flagged number measures, in words."""
    if lead.check == "streak":
        return (lead.detail or {}).get("measure") or "run length"
    return {"size": "today's move", "own_way": "today's move beyond what its usual driver predicts",
            "volume": "today's trading volume"}.get(lead.check, lead.label or lead.check)


def _evidence_relation(lead: CheckResult) -> str:
    return "explains_flag" if lead.check in TODAYS_MOVE_CHECKS else "context"


@dataclass
class DailyResult:
    date: pd.Timestamp
    chance: flags.ChanceSummary
    results: list[CheckResult]
    clusters: list[flags.Cluster]
    cards: list[dict]
    glance: list[dict]
    macro_glance: dict
    sector_table: pd.DataFrame
    drivers: pd.DataFrame
    movers: pd.DataFrame
    comovement: dict
    events_today: list[dict]
    events_next: list[dict]
    reactions: pd.DataFrame
    features: dict
    analog_days: pd.DataFrame
    analog_outcomes: dict
    edges: pd.DataFrame
    suspects: pd.DataFrame
    relationship_rows: pd.DataFrame = field(default_factory=pd.DataFrame)
    timings: dict = field(default_factory=dict)
    benchmark: dict = field(default_factory=dict)
    news: dict = field(default_factory=dict)
    events_prior: list[dict] = field(default_factory=list)
    session: dict = field(default_factory=dict)
    # Set by the daily run: complete only when nothing failed or was held back (see jobs.run_daily).
    completeness: dict = field(default_factory=lambda: {"complete": None, "reasons": ["not from a daily run"]})
    # Tickers held back for a reason found before scoring (ticker -> reason), saved so a re-analysis holds them
    # back too. The screen's own suspects are found again from the prices, so they are not listed here.
    held_back: dict = field(default_factory=dict)
    held_back_names: dict = field(default_factory=dict)   # ticker -> stored name, set by the daily run
    # A run for a past day: names re-based for a split or dividend dated from the day to the run date (ticker ->
    # reason; jobs.update_day). Not timed and no 30-minute reaction: bars and closes may be on two bases. Not in
    # the pack.
    rebased: dict = field(default_factory=dict)
    breadth_coverage: dict | None = None   # {"stocks": with a return today, "members": counted}; not in the pack
    # The conditions panel (conditions.py): market rows here; the daily run adds the revised series (ALFRED).
    conditions: dict = field(default_factory=dict)
    surprises: dict = field(default_factory=dict)   # surprises.py: the day's releases; the daily run fills them
    event_explainers: dict = field(default_factory=dict)   # explainers.py: rebuilt when the surprises are
    # display.py: the page-only glance, and the names known before the pack is assembled (`display` in the pack).
    display_glance: dict = field(default_factory=dict)
    names_book: dict = field(default_factory=dict)
    surprise_history: dict = field(default_factory=dict)   # series -> surprises.build's history (ALFRED runs only)
    # Plan 5: the stored pack's release principles (carried_principles), carried on every re-build of a stored day;
    # None on a day's first build, the only time they are computed.
    principles_carried: dict | None = None

    def data_pack(self) -> dict[str, Any]:
        """Everything the brief may cite, JSON-safe, and the page-only `display` section."""
        pack = clean({
            "date": self.date.date().isoformat(),
            "chance": {
                "tests": self.chance.tests, "flags": self.chance.flags,
                "expected": self.chance.expected, "p_at_least": self.chance.p_at_least,
                "verdict": self.chance.verdict, "headline": self.chance.headline,
                "by_check": self.chance.by_check,
            },
            "glance": self.glance,
            "macro_glance": self.macro_glance,
            "benchmark": self.benchmark,
            "news": self.news,
            "cards": self.cards,
            "cause_candidates": {"label": candidates.LABEL, "rule": candidates.RULE, "cap": candidates.CAP},
            "sector_table": self.sector_table.to_dict("records"),
            "index_drivers": self.drivers.to_dict("records"),
            "movers_by_rarity": self.movers.to_dict("records"),
            "comovement": self.comovement,
            "events_today": self.events_today,
            "events_next": self.events_next,
            "events_prior": self.events_prior,
            "session": self.session,
            "reactions": [events.record(r) for r in self.reactions.to_dict("records")] if not self.reactions.empty
            else [],
            "features": self.features,
            "analogs": {
                "method": "similar conditions",
                "days": self.analog_days.assign(date=self.analog_days["date"].astype(str)).to_dict("records")
                if not self.analog_days.empty else [],
                "outcomes_spy": self.analog_outcomes,
            },
            "edges": self.edges.to_dict("records") if not self.edges.empty else [],
            "data_quality": [r | {"reason_keys": quality.reason_keys(r["reason"])}
                             for r in self.suspects.to_dict("records")] if not self.suspects.empty else [],
            "completeness": self.completeness,
            "held_back": self.held_back,
            **({"held_back_names": self.held_back_names} if self.held_back_names else {}),
            "conditions": self.conditions,
            "event_explainers": self.event_explainers,
            "surprises": self.surprises,
        })
        if self.display_glance:      # page only (writer.NOT_FOR_MODEL_TOP); packs from before display/1 have none
            pack["display"] = clean(display.section(self.display_glance, self.names_book, pack,
                                                    self.surprise_history))
        return pack


def _glance(p: Panel, rets: pd.DataFrame, asof) -> list[dict]:
    from .stats import robust

    out = []
    for t in GLANCE:
        if t in rets.columns and np.isfinite(rets[t].get(asof, np.nan)):
            sc = robust.score(rets[t], asof)
            out.append({"ticker": t, "return": float(rets.at[asof, t]),
                        "z": sc.z if sc else None, "percentile": sc.percentile if sc else None,
                        **robust.counts(sc)})
    return out


# stats.features._macro's ffill(limit=3): sessions a FRED value is carried past the day it was stored
HY_CARRY = 3


def _macro_glance(p: Panel, asof) -> dict:
    out: dict[str, Any] = {}
    vix = p.vix()
    if asof in vix.index:
        out["vix"] = float(vix.at[asof])
        prev = vix.loc[:asof].iloc[-2] if len(vix.loc[:asof]) > 1 else np.nan
        out["vix_change"] = float(vix.at[asof] - prev)
    for s, key in (("DGS2", "y2"), ("DGS10", "y10"), ("DGS30", "y30")):
        ser = p.macro_series(s).loc[:asof]
        if len(ser) >= 2:
            out[key] = float(ser.iloc[-1])
            out[f"{key}_change_bp"] = float((ser.iloc[-1] - ser.iloc[-2]) * 100)
            out[f"{key}_as_of"] = ser.index[-1].date().isoformat()
            if key not in display.YIELD_ROWS:
                # A yield without a display.glance row: how many sessions its change covers, when that is more than
                # one or the value is not the day's own (so a stale sentence knows); absent on every other day, so
                # an ordinary day's pack is as before (the planner, 2026-12-03).
                n = int(display.spans_between(p.dates[p.dates <= asof], ser.index[-2:])[0])
                if n > 1 or ser.index[-1] != asof:
                    out[f"{key}_spans"] = n
    # The high-yield spread and the day it was stored, so its fact names a day that is not the pack's and states the
    # stored day's level, read from one place. The level is written while it is at most HY_CARRY equity sessions
    # after the day it was stored (the limit features._macro uses); the date whenever a value is stored (the planner,
    # 2026-12-03). The two can differ: a level stored on a day stocks were closed is dropped by features' reindex, so
    # features may carry an older session's level, or none, where this writes the stored day's (the reviewer).
    hy = p.macro_series(display.CREDIT_CONTEXT).loc[:asof]
    if len(hy):
        on = hy.index[-1]
        out["hy_oas_as_of"] = on.date().isoformat()
        if int(((p.dates > on) & (p.dates <= asof)).sum()) <= HY_CARRY:
            out["hy_oas"] = float(hy.iloc[-1])
    return out


def card_slug(check: str, subject: str) -> str:
    """`check` and `subject` as lower-case letters, digits and single hyphens: safe inside {{card:<id>.path}}."""
    return re.sub(r"-+", "-", re.sub(r"[^a-z0-9]", "-", f"{check}-{subject}".lower())).strip("-")


def assign_card_ids(cards: list[dict]) -> None:
    """Give each card a stable id, unique within the day.

    Phase 2's prose and the UI address cards by id, never by list position,
    because the ranking can change. Different subjects can slug alike
    (BRK.B and BRK-B), so a repeat gets -2, -3 ... in ranking order.
    """
    used: set[str] = set()
    for c in cards:
        base = cid = card_slug(c["check"], c["subject"])
        k = 2
        while cid in used:  # also covers a suffixed id meeting a real slug
            cid, k = f"{base}-{k}", k + 1
        used.add(cid)
        c["id"] = cid


MARKET_NAMES = {"breadth": "market breadth", "equal_weight_gap": "the equal-weight versus cap-weight gap",
                "sector_spread": "the spread between sectors"}


def display_name(subject: str, ticker: str | None = None) -> str:
    """What prose calls a card's subject. The raw subject ("SPY|TLT", "PEP:200d", "market:breadth")
    is an id, not a name, and the brief cannot render it."""
    if ticker:
        return ticker
    if "|" in subject:
        return " and ".join(subject.split("|"))
    kind, _, rest = subject.partition(":")
    if kind == "market":
        return MARKET_NAMES.get(rest, rest.replace("_", " "))
    if kind in ("event", "topic"):
        return rest.replace("_", " ")
    return subject


def _card(p: Panel, cl: flags.Cluster, rets: pd.DataFrame, asof) -> dict:
    lead = cl.lead
    card: dict[str, Any] = {
        "check": lead.check, "label": lead.label, "subject": lead.subject,
        "lead": lead.to_dict(), "members": list(dict.fromkeys(m.subject for m in cl.members)),
        "member_checks": [{"subject": m.subject, "check": m.check, "tail": m.tail, "percentile": m.percentile,
                           "n_history": m.n_history, "n_as_extreme": m.n_as_extreme,
                           "history_since": (m.detail or {}).get("history_since")} for m in cl.members],
        "grouped_because": cl.reason,
        "flag_measures": flag_measure(lead),
    }
    relation = _evidence_relation(lead)
    t = lead.subject if lead.check in INSTRUMENT_CHECKS else None
    if lead.check == "streak":
        t = lead.subject.split(":")[0]
    card["ticker"] = t  # the one instrument the card is about; None for a pair or the market
    card["display"] = display_name(lead.subject, t)
    if t and t in rets.columns:
        if p.asset_class(t) == "stock":
            split = decompose.split_move(p, t, asof, rets)
            if split:
                split.update(about="today's one-day move", relation=relation)
            card["split"] = split
        dates, rule = analogs.similar_move(rets[t], asof)
        if len(dates) and rule:
            shown = dates[-SHOWN_CASES:]
            card["similar_trigger"] = {
                "rule": f"days when {t} {rule}",
                # `dates` and `cases` list the most recent SHOWN_CASES; `outcomes` and
                # `n_matches` count every match since `first_date`.
                "n_matches": len(dates), "first_date": dates[0].date().isoformat(),
                "dates": [d.date().isoformat() for d in shown],
                "cases": analogs.cases(p.close[t], shown, asof),
                "outcomes": analogs.outcomes(p.close[t], dates, asof),
                "about": "today's one-day move", "relation": relation,
            }
    if lead.check == "broken_pair":
        a, b = lead.detail["a"], lead.detail["b"]
        card["pair_history"] = {"a": a, "b": b}
    if lead.check == "fear_gauge":
        # A VIX change over more than one session (a VIX close missing in between), set against SPY's one-day
        # return: the page's spans keys (writer.NOT_FOR_MODEL) and the model's marker, on such a day only; the
        # move and rarity facts say "over N sessions" (the planner, 2026-12-03). No key on any other day.
        sp = display.vix_spans(p, asof)
        if sp:
            card.update(sp)
            card["vix_change_covers"] = display.vix_covers(sp["spans"])
    return card


def tracked_pairs(p: Panel, tickers: list[str]) -> list[tuple[str, str]]:
    """Each name against SPY and against its usual driver, plus the watched pairs."""
    from .universe import WATCHED_PAIRS

    out: dict[tuple[str, str], None] = {}
    for t in tickers:
        for other in ("SPY", checks.driver_for(p, t)):
            if other and other != t and p.has(other):
                out[(other, t)] = None
    for a, b in WATCHED_PAIRS:
        if p.has(a) and p.has(b):
            out[(a, b)] = None
    return list(out)


def attach_timing(result: DailyResult, panel: Panel, sessions: dict[str, dict], typical_window: int = 60) -> None:
    """Put each card's `timing` (stats/timing.py) on it, from the day's 5-minute bars.

    `sessions` comes from Store.load_sessions. A card whose instrument has no
    bars gets status "unavailable" with the reason; nothing is filled in.
    """
    held = set(result.suspects["ticker"]) if not result.suspects.empty else set()
    for c, t in zip(result.cards, time_cards(result.cards, result.date, panel, sessions, held, typical_window,
                                             untimed=result.rebased)):
        c["timing"] = t


def time_cards(cards: list[dict], day, panel: Panel, sessions: dict[str, dict], held: set[str],
               typical_window: int = 60, untimed: dict[str, str] | None = None) -> list[dict]:
    """Each card's `timing` from the day's bars, as of the day (no later prices); `held` names time nothing.
    `untimed` (ticker -> reason): names re-based on a run for a past day, never timed (timing.REBASED).
    attach_timing for a fresh run, mca retime for a saved day's cards."""
    day = pd.Timestamp(day).normalize()
    p = hold_back(panel.asof(day), held, day)
    sessions = {t: v for t, v in sessions.items() if t not in held}  # a held-back name's bars time nothing
    need = timing.tickers_needed(cards)
    cols = [t for t in need if t in p.close.columns]
    rets = p.close[cols].iloc[-(typical_window + 2):].pct_change(fill_method=None)
    today = rets.loc[day] if day in rets.index else pd.Series(dtype=float)
    returns = {t: float(today[t]) for t in cols if pd.notna(today.get(t))}
    typical = {t: float(rets[t].iloc[:-1].abs().median()) for t in cols}
    return [timing.for_card(c, day, sessions, returns, typical, untimed=untimed) for c in cards]


def session_info(asof, prior_day) -> dict:
    """Today's regular session and the prior trading day's close, as Eastern times with the zone."""
    o, c = clock.session(asof)
    nxt = clock.sessions_after(asof, 1)
    out = {"open": clock.iso(o), "close": clock.iso(c), "half_day": clock.is_half_day(asof), "zone": clock.EASTERN,
           "prior_date": None, "prior_close": None,
           # A market view written after this close and before next_close starts at next_close (clock.first_close_after).
           "next_date": nxt.isoformat(), "next_close": clock.iso(clock.session(nxt)[1])}
    if prior_day is not None:
        out["prior_date"] = pd.Timestamp(prior_day).date().isoformat()
        out["prior_close"] = clock.iso(clock.session(prior_day)[1])
    return out


# How the note names topics with no theme code (the pack's not_covered keeps the keys).
NEWS_TOPIC_NAMES = {"recession": "recession", "export_controls": "export controls", "taiwan": "Taiwan",
                    "ai_spending": "AI spending", "bank_stress": "bank stress"}


def news_status(p: Panel, asof) -> dict:
    """Which news topics have a coverage value for the day, so a brief never reads a quiet news-spike
    check as "no topic spiked" when a topic was never fetched. Topics are GKG theme topics (data/gkg.py);
    `not_covered` names topics with no theme code, which are not measured at all."""
    from .data.gkg import CITATION, NOT_COVERED, THEME_MAP

    topics = list(THEME_MAP)
    nv = p.news_volume
    have = [t for t in topics if not nv.empty and t in nv.columns and asof in nv.index and pd.notna(nv.at[asof, t])]
    missing = [t for t in topics if t not in have]
    check = "ran"
    if len(missing) == len(topics):
        check = "did_not_run"
        note = (f"The news-spike check did not run today: no news-coverage data came back for any of the "
                f"{len(topics)} topics. No news flag today does not mean news was quiet.")
    elif missing:
        check = "partial"
        note = (f"The news-spike check ran on {len(have)} of {len(topics)} topics; no news-coverage data came back "
                f"for {', '.join(missing)}, so a spike there would not show.")
    else:
        note = f"The news-spike check ran on all {len(topics)} topics."
    names = [NEWS_TOPIC_NAMES.get(t, t.replace("_", " ")) for t in NOT_COVERED]
    listed = f"{', '.join(names[:-1])} and {names[-1]}" if len(names) > 1 else "".join(names)
    note += f" {listed} are not measured at all (no news theme of their own), so no flag there means nothing."
    # `provisional`: null, or {files_read, files_expected, stored: false} when the day's shares were taken while
    # its UTC day was still open (jobs.mark_provisional).
    return {"check": check, "topics": len(topics), "with_data_today": len(have), "missing_today": missing,
            "not_covered": list(NOT_COVERED), "note": note, "citation": dict(CITATION), "provisional": None}


def hold_back(p: Panel, tickers, day) -> Panel:
    """A copy of `p` in which `tickers` have no price, volume or bars on `day`: held-back data reaches nothing.

    Built without re-running Panel.__post_init__, which would drop `day` if SPY were among them.
    """
    cols = [t for t in tickers if t in p.close.columns]
    if not cols and not any(t in p.intraday for t in tickers):
        return p
    day = pd.Timestamp(day).normalize()
    q = copy.copy(p)
    q.close = p.close.copy()
    if day in q.close.index:
        q.close.loc[day, cols] = np.nan
    if not p.volume.empty:
        q.volume = p.volume.copy()
        vcols = [t for t in cols if t in q.volume.columns]
        if day in q.volume.index and vcols:
            q.volume.loc[day, vcols] = np.nan
    gone = set(tickers)
    q.intraday = {t: (b[b.index.normalize() != day] if t in gone else b) for t, b in p.intraday.items()}
    q.intraday = {t: b for t, b in q.intraday.items() if len(b)}
    return q


def explainer_skip(result: DailyResult) -> dict[str, str]:
    """The run's one held-back set for the explainers: the screen's suspects and the names held back before
    scoring (run_day's sus, stored as data_quality), each with its stored reason."""
    rows = result.suspects.to_dict("records") if not result.suspects.empty else []
    out = {r["ticker"]: r.get("reason") for r in rows if r.get("ticker")}
    return {**out, **{t: out.get(t) or why for t, why in (result.held_back or {}).items()}}


def rebuild_explainers(result: DailyResult, p: Panel) -> None:
    """The event explainers from the result's events, surprises and cards (after every change to the surprises)."""
    try:
        result.event_explainers = explainers.build(p, result.date, result.events_today, result.events_prior,
                                                   result.surprises, result.cards, skip=explainer_skip(result))
    except Exception as e:  # noqa: BLE001 - a reporting aid must never stop the day's run
        result.event_explainers = {"label": explainers.LABEL, "items": [], "error": f"{type(e).__name__}: {e}"[:200]}
        return
    if result.principles_carried is None:
        add_release_principles(result.event_explainers, result.surprises, result.date)
    else:
        carry_principles(result.event_explainers, result.principles_carried)


PRINCIPLES_NOT_READ = "principles_not_read"


def carried_principles(stored_pack: dict | None) -> dict | None:
    """What a re-build carries from the day's stored pack (plan 5: principles are written once, at the day's first
    build, and never recomputed): each release explainer's `principles` as stored, by explainer id, or absent when
    the stored item has none (a pack saved before plan 5), and the section's `principles_error`. None when there is no
    stored pack: the first build, which computes them."""
    if not stored_pack:
        return None
    sec = stored_pack.get("event_explainers") or {}
    return {"items": {i["id"]: copy.deepcopy(i["principles"]) for i in sec.get("items") or []
                      if isinstance(i, dict) and "principles" in i and isinstance(i.get("id"), str)},
            "error": sec.get("principles_error")}


def carry_principles(section: dict, carried: dict) -> None:
    """Set each release explainer's `principles` exactly as the stored pack has it (carried_principles); an item
    the stored pack holds none for gets none, so a pre-plan-5 pack re-builds byte for byte."""
    for i in section.get("items") or []:
        if i.get("kind") != "release" or i.get("status") != "pass":
            continue
        if i.get("id") in carried["items"]:
            i["principles"] = copy.deepcopy(carried["items"][i["id"]])
        else:
            i.pop("principles", None)
    if carried.get("error") is not None:
        section["principles_error"] = carried["error"]
    else:
        section.pop("principles_error", None)


def add_release_principles(section: dict, surprises: dict | None, day, entries: list[dict] | None = None) -> None:
    """Each release explainer that passed gets `principles` (library.release_principles: the principles in force on
    `day` that its release tests, statement word for word, `fired` from library.fires on the pack's own sizes). An
    item no principle in force tests gets no key, never an empty list, so such a day keeps the bytes it had before
    plan 5 (the planner, 17:44Z). If the library cannot be read, each gets null and the section `principles_error`
    (a key); the explainers are kept."""
    items = [i for i in section.get("items") or [] if i.get("kind") == "release" and i.get("status") == "pass"]
    if not items:
        return
    try:
        entries = library.load() if entries is None else entries
        found = {i["id"]: library.release_principles(entries, surprises, day, i["event_key"]) for i in items}
    except Exception as e:  # noqa: BLE001 - a reading aid: the explainers stand without it
        log.warning("release principles not read: %s: %s", type(e).__name__, str(e)[:300])
        for i in items:
            i["principles"] = None
        section["principles_error"] = PRINCIPLES_NOT_READ
        return
    for i in items:
        if found[i["id"]]:
            i["principles"] = found[i["id"]]


def run_day(panel: Panel, asof, settings: Settings | None = None, with_relationships: bool = False,
            held_back: dict[str, str] | None = None, rebased: dict[str, str] | None = None,
            stored_pack: dict | None = None) -> DailyResult:
    """`held_back`: tickers to keep out of the checks for a reason found before scoring
    (ticker -> reason, e.g. a failed history re-fetch); listed in data_quality with the screen's.

    `rebased`: on a run for a past day, names whose history was re-based for a split or dividend dated after
    the day (jobs.update_day). Their 30-minute reactions are left empty with a reason (events.no_30m), and
    the daily run leaves them untimed.

    `stored_pack`: the day's stored pack, on a re-build of a stored day; its release principles are carried, never
    recomputed (plan 5, carried_principles). None: the day's first build.

    One held-back set (the screen's suspects and `held_back`) and one panel with their day blanked
    (hold_back) feed every part of the day: checks, cards and their splits, the glance, sector table,
    drivers, movers, co-movement and relationship rows, features and breadth, event reactions, the
    benchmark check and edges.
    """
    s = settings or Settings()
    th, w = s.thresholds, s.windows
    asof = pd.Timestamp(asof).normalize()
    p = panel.asof(asof)  # nothing after `asof` exists from here on
    tm: dict[str, float] = {}
    t0 = time.perf_counter()

    rets = p.returns()
    sus = quality.suspect_moves(p, asof)
    extra = [{"ticker": t, "return": float(rets.at[asof, t]) if t in rets.columns and asof in rets.index
              and np.isfinite(rets.at[asof, t]) else None, "reason": why}
             for t, why in sorted((held_back or {}).items()) if t not in set(sus["ticker"])]
    if extra:
        sus = pd.DataFrame([*sus.to_dict("records"), *extra], columns=["ticker", "return", "reason"])
    skip = set(sus["ticker"]) if not sus.empty else set()
    p = hold_back(p, skip, asof)
    full = hold_back(panel, skip, asof)
    rets = p.returns()
    tm["quality"] = time.perf_counter() - t0

    results = checks.run_all(p, asof, th, w, skip)
    tm["checks"] = time.perf_counter() - t0
    chance = flags.chance_summary(results)
    flagged = [r for r in results if r.flagged]
    clusters = flags.cluster_flags(flagged, rets, asof, th.cluster_corr, w.corr)
    cards = [_card(p, c, rets, asof) for c in clusters[: th.max_cards]]
    assign_card_ids(cards)
    tm["cards"] = time.perf_counter() - t0

    try:
        bench = benchmark.check(p, asof, members_from=full)
    except Exception as e:  # noqa: BLE001 - a reporting check must never stop the day's run
        bench = {"state": "unchecked", "lines": [], "comparisons": [],
                 "note": f"Benchmark check failed ({type(e).__name__}); nothing was compared."}
    tm["benchmark"] = time.perf_counter() - t0

    feat = features.compute(p)
    analog_days = analogs.similar_conditions(feat, asof, w.analog_k, w.analog_min_gap)
    analog_out = analogs.outcomes(p.close["SPY"], analog_days["date"], asof, w.horizons) if p.has("SPY") and not analog_days.empty else {}
    tm["analogs"] = time.perf_counter() - t0

    ev = p.events
    ev_today, ev_next, ev_prior = [], [], []
    prior_day = p.dates[p.dates < asof][-1] if (p.dates < asof).any() else None
    if not ev.empty:
        d = pd.to_datetime(ev["date"]).dt.normalize()
        ev_today = ev[d == asof].to_dict("records")
        later = d[d > asof]
        if not later.empty:
            ev_next = ev[d == later.min()].to_dict("records")
        # The prior trading day's events: an earnings report after that close (or on a holiday
        # between) is a cause a brief can point at for today's move.
        if prior_day is not None:
            ev_prior = ev[(d >= prior_day) & (d < asof)].to_dict("records")

    result = DailyResult(
        date=asof, chance=chance, results=results, clusters=clusters, cards=cards,
        glance=_glance(p, rets, asof), macro_glance=_macro_glance(p, asof),
        sector_table=decompose.sector_table(p, asof, rets),
        drivers=decompose.index_drivers(p, asof, rets, exclude=skip),
        movers=decompose.movers_by_rarity(p, asof, rets, exclude=skip),
        comovement=comovement.summary(rets, list(rets.columns), asof),
        events_today=ev_today, events_next=ev_next,
        reactions=events.no_30m(events.todays_reactions(p, asof), rebased or {}),
        features=feat.loc[asof].to_dict() if asof in feat.index else {},
        analog_days=analog_days, analog_outcomes=analog_out,
        edges=decompose.edges(p, asof, exclude=skip),
        suspects=sus, benchmark=bench, news=news_status(p, asof),
        events_prior=ev_prior, session=session_info(asof, prior_day),
        held_back=dict(sorted((held_back or {}).items())),
        rebased=dict(sorted((rebased or {}).items())),
        breadth_coverage=checks.breadth_coverage(p, rets, asof),
    )
    try:
        candidates.attach(result.cards, p, asof, {"date": asof.date().isoformat(), "session": result.session,
                                                  "events_today": ev_today, "events_prior": ev_prior},
                          rets, result.movers, exclude=skip)
    except Exception as e:  # noqa: BLE001 - a reporting aid must never stop the day's run
        for c in result.cards:
            c["cause_candidates"] = {"items": [], "more": 0, "error": f"{type(e).__name__}: {e}"[:200]}
    try:
        past_cases.attach(result.cards, p, asof, exclude=skip)
    except Exception as e:  # noqa: BLE001 - as above
        for c in result.cards:
            c.pop("chart", None)
            c["past_cases"] = {"label": past_cases.LABEL, "items": [], "error": f"{type(e).__name__}: {e}"[:200]}
    try:
        result.conditions = conditions.build(p, asof, None)
    except Exception as e:  # noqa: BLE001 - as above
        result.conditions = {"label": conditions.LABEL, "blocks": [], "missing": [],
                             "error": f"{type(e).__name__}: {e}"[:200]}
    try:
        result.display_glance = display.glance(p, rets, asof)
    except Exception as e:  # noqa: BLE001 - as above
        result.display_glance = {"window": display.WINDOW, "rows": [], "error": f"{type(e).__name__}: {e}"[:200]}
    result.names_book = display.name_book(p)
    try:
        result.surprises = surprises.build(asof, result.events_today, None)
    except Exception as e:  # noqa: BLE001 - as above
        result.surprises = {"label": surprises.LABEL, "items": [], "missing": [],
                            "error": f"{type(e).__name__}: {e}"[:200]}
    result.principles_carried = carried_principles(stored_pack)
    rebuild_explainers(result, p)
    cm_tickers = result.comovement.get("tickers", [])
    if with_relationships and cm_tickers:
        result.relationship_rows = comovement.relationship_rows(rets, tracked_pairs(p, cm_tickers), asof, w.comovement)
    tm["total"] = time.perf_counter() - t0
    result.timings = tm
    return result
