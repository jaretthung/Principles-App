"""Where data lives: Postgres (Supabase) in production, Parquet files locally.

Both stores take the same long-format frames and return the same Panel,
so the engine never knows which one it is reading.
"""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Iterable, Protocol

import numpy as np
import pandas as pd

from . import corrections
from .data import fred
from .panel import Panel
from .stats.types import clean
from .surprises import rounded_print
from .universe import INDUSTRY

log = logging.getLogger(__name__)

PRICE_COLS = ["ticker", "date", "open", "high", "low", "close", "adj_close", "volume", "source"]
MACRO_COLS = ["series", "date", "value", "source"]
EVENT_COLS = ["event_key", "name", "date", "time_et", "ticker", "actual", "expected", "prior", "unit", "source", "source_url"]
INSTRUMENT_COLS = ["name", "asset_class", "sector", "industry", "index_weight", "is_sp500", "in_universe", "stands_for", "exchange"]


INTRADAY_COLS = ["open", "high", "low", "close", "volume"]


def _sessions(bars: pd.DataFrame, daily: pd.DataFrame, tickers: list[str]) -> dict[str, dict]:
    """Per ticker: the day's 5-minute bars (wall-clock index) and its raw daily open and close."""
    out = {}
    for t in tickers:
        b = bars[bars["ticker"] == t] if not bars.empty else bars
        d = daily[daily["ticker"] == t] if not daily.empty else daily
        bb = b.assign(ts=pd.to_datetime(b["ts"])).set_index("ts")[INTRADAY_COLS].astype(float).sort_index() \
            if len(b) else pd.DataFrame(columns=INTRADAY_COLS)
        o = pd.to_numeric(d["open"], errors="coerce").iloc[0] if len(d) else None
        c = pd.to_numeric(d["close"], errors="coerce").iloc[0] if len(d) else None
        out[t] = {"bars": bb, "open": None if o is None or pd.isna(o) else float(o),
                  "close": None if c is None or pd.isna(c) else float(c)}
    return out


# A Daily close's job is limited to 30 minutes (daily.yml): a day saved this recently (complete or not: an incomplete
# day may be recomputed complete by the next entry) with no library board for its pack may still be between its save
# and its boards step (library-versions --write refuses then).
NIGHTLY_MINUTES = 40


class Store(Protocol):
    def upsert_instruments(self, df: pd.DataFrame) -> None: ...
    def upsert_prices(self, df: pd.DataFrame) -> None: ...
    def insert_prices_if_absent(self, df: pd.DataFrame) -> int: ...
    def upsert_intraday(self, ticker: str, df: pd.DataFrame) -> None: ...
    def upsert_macro(self, df: pd.DataFrame) -> None: ...
    def macro_stored(self, names) -> set[str]: ...
    def upsert_events(self, df: pd.DataFrame) -> None: ...
    def insert_events_if_absent(self, df: pd.DataFrame) -> int: ...
    def insert_macro_if_absent(self, df: pd.DataFrame) -> int: ...
    def macro_sources(self, prefix: str) -> dict[str, set[str]]: ...
    def stored_events(self) -> pd.DataFrame: ...
    def listing_cut(self) -> dict[str, pd.Timestamp]: ...
    def listing_hidden(self) -> pd.DataFrame: ...
    def instruments(self, industry: bool = False) -> pd.DataFrame: ...
    def price_rows(self, tickers: list[str], start: str, end: str) -> pd.DataFrame: ...
    def load_panel(self, start: str | None = None, intraday_day=None, industry: bool = False) -> Panel: ...
    def load_sessions(self, day, tickers: list[str]) -> dict[str, dict]: ...
    def save_day(self, result, report_text: str) -> tuple[str | None, bool]: ...
    def has_day(self, day) -> bool: ...
    def day_status(self, day) -> str | None: ...
    def saved_days(self) -> list: ...
    def load_pack(self, day) -> dict | None: ...
    def save_brief(self, date, draft: dict, usage: dict | None = None, source_dates=None,
                   searched_urls=None, passages=None) -> dict: ...
    def record_usage(self, day, entry: dict) -> None: ...
    def has_brief_columns(self) -> bool: ...
    def stored_pack_hash(self, day) -> str | None: ...
    def brief_state(self, day) -> dict | None: ...
    def stored_render_head(self, day) -> dict | None: ...
    def stored_draft(self, day) -> dict | None: ...
    def has_retime_table(self) -> bool: ...
    def stale_funds(self, day) -> dict[str, dict]: ...
    def save_fund_refetch(self, ticker: str, day, ok: bool, reason: str | None = None) -> bool: ...
    def stored_retimes(self, day, pack_hash: str | None = None) -> dict[str, dict]: ...
    def save_retime(self, row: dict) -> bool: ...
    def has_library_tables(self) -> bool: ...
    def stored_library_versions(self) -> dict[tuple[str, int], dict]: ...
    def save_library_version(self, row: dict, created_at=None) -> bool: ...
    def supersede_library_version(self, id_: str, version: int, by: int) -> bool: ...
    def save_board(self, table: str, row: dict) -> bool: ...
    def stored_board(self, table: str, day, pack_hash: str | None = None) -> dict | None: ...
    def stored_first_prints(self) -> dict[str, pd.DataFrame]: ...
    def first_print_rows(self) -> list[dict]: ...
    def first_prints_now(self) -> tuple[pd.Timestamp, list[dict]]: ...
    def save_first_prints(self, rows: list[dict]) -> int: ...
    def release_days(self, event_keys: list[str]) -> dict[str, set]: ...
    def nightly_unfinished(self, minutes: int = NIGHTLY_MINUTES) -> str | None: ...
    def month_spend(self, now=None) -> float: ...
    def stored_briefs(self) -> list[dict]: ...
    def has_case_table(self) -> bool: ...
    def cases_done(self) -> set[tuple[str, str]]: ...
    def case_research(self) -> dict[tuple[str, str], dict]: ...
    def save_case(self, row: dict) -> None: ...
    def research_ledger(self, now=None, all_time: bool = False) -> list[dict]: ...
    def research_spend(self, now=None) -> float: ...
    def total_month_spend(self, now=None) -> float: ...
    # The morning briefing (migration 20261209001600) and the owner's chat (migration 20261210001700): their spend
    # counts in every guard (month_spend_parts).
    def has_morning_tables(self) -> bool: ...
    def morning_spend(self, now=None) -> float: ...
    def events_between(self, start, end) -> pd.DataFrame: ...
    def morning_state(self, day) -> dict: ...
    def record_morning_usage(self, row: dict) -> str: ...
    def save_morning(self, day, render: dict, draft: dict | None, basis_date, basis_pack_hash: str | None) -> bool: ...
    def withhold_morning(self, day) -> bool: ...
    def morning_rows(self) -> list[dict]: ...
    def withheld_mornings(self) -> list[dict]: ...
    def has_chat_tables(self) -> bool: ...
    def chat_spend(self, now=None) -> float: ...


def morning_keeps(stored_status: str | None, stored_by: str | None, new_by: str) -> bool:
    """Whether a stored edition is kept against a new one, in the write itself (both stores): a withheld edition
    always, and a model edition against code's."""
    return stored_status == "withheld" or (stored_by == "model" and new_by == "code")


def effective_usage(entries) -> list[dict]:
    """The usage entries that count as spending: every entry except a reservation that a later entry settled
    (it carries `settles` = the reservation's id). A reservation never settled (a run that died mid-call)
    counts at its reserved amount, in the per-day cap and the month guard alike."""
    entries = list(entries or [])
    settled = {e.get("settles") for e in entries if e.get("settles")}
    return [e for e in entries if not (e.get("reservation") and e["reservation"] in settled)]


def _utc(t) -> pd.Timestamp:
    t = pd.Timestamp(t if t is not None else pd.Timestamp.now(tz="UTC"))
    return t.tz_convert("UTC") if t.tzinfo else t.tz_localize("UTC")


def _this_month(at, now) -> bool:
    if not at:
        return False
    at, now = _utc(at), _utc(now)
    return (at.year, at.month) == (now.year, now.month)


def _spent_this_month(entries, now) -> float:
    """The cost of the writer runs in `entries` (a row's usage list) that ran in `now`'s UTC month."""
    return round(sum(float(e.get("cost_usd") or 0.0) for e in effective_usage(entries)
                     if _this_month(e.get("at"), now)), 6)


RESEARCH_RUNS = ("cases", "episodes")   # usage entries for research, beside the brief's own runs


def total_spend(ledger_total: float, ledger_research: float, tables: float) -> float:
    """Month-to-date for every guard: all usage entries (briefs and research runs, reservations held), plus
    research cost found in the research tables beyond what the ledger already counts (a row whose ledger
    entry was lost still counts). Never less than either source."""
    return round(ledger_total + max(0.0, tables - ledger_research), 6)


class MorningLockHeld(RuntimeError):
    """A paid morning run already holds this date: the reservation insert met the lock (migration 1600's unique
    index morning_one_paid). Nothing may be sent."""


MORNING_KINDS = ("reserved", "settled", "released", "code")


def morning_effective(rows) -> list[dict]:
    """morning_usage rows as effective_usage reads usage entries: a reservation counts at its reserved cost until a
    settled or released row names it, as a nightly reservation does until an entry settles it."""
    out = []
    for r in rows or []:
        e = {"at": r["at"], "cost_usd": float(r["cost_usd"] or 0)}
        if r["kind"] == "reserved":
            e["reservation"] = str(r["id"])
        elif r["kind"] in ("settled", "released"):
            e["settles"] = str(r["reservation"])
        out.append(e)
    return effective_usage(out)


def morning_month(rows, now) -> float:
    """This UTC month's morning spend, unsettled reservations at their reserved amount."""
    return round(sum(e["cost_usd"] for e in morning_effective(rows) if _this_month(e["at"], now)), 6)


def chat_month(rows, now) -> float:
    """This UTC month's chat spend (chat_usage rows: reserved, settled, released), a reservation at its
    estimate until a row closes it: morning_month's rule, which migration 1700's chat_spent() keeps too."""
    return morning_month(rows, now)


def month_spend_parts(store, now=None) -> dict:
    """The month-to-date every guard reads (total_month_spend), with its parts: every usage entry this month
    (usage), the research runs' entries among them (research_entries), the research tables' own cost
    (research_tables), the morning editions' spend (morning, morning_usage) and the owner's chat (chat,
    chat_usage). A part that cannot be read raises; nothing here turns an error into $0."""
    usage = store.month_spend(now)
    led = round(sum(float(e.get("cost_usd") or 0) for e in store.research_ledger(now)), 6)
    tables = store.research_spend(now)
    morning = store.morning_spend(now)
    chat = store.chat_spend(now)
    return {"usage": usage, "research_entries": led, "research_tables": tables, "morning": morning, "chat": chat,
            "total": total_spend(usage + morning + chat, led, tables)}


# A brief rendered from a pack with no stored hash could not show which pack it was checked against.
def same_pack(a, b) -> bool:
    """Whether two packs are the same by value, as Postgres jsonb equality decides it: key order, 1 against 1.0 and
    -0.0 against 0.0 do not matter; a bool equals only a bool (jsonb: true is not 1); a missing key is not a null.
    Both stores use it to decide that a re-saved day is the same pack, which keeps its stored hash (the planner,
    2026-12-03)."""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(same_pack(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same_pack(x, y) for x, y in zip(a, b))
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a == b
    return type(a) is type(b) and a == b


_NO_HASH = ("the pack for {d} has no stored pack_hash (saved before migration 20261129000400): run `mca analyse "
            "--date {d}` first, which recomputes it from stored data and, on a day stored complete, fills the hash "
            "only when the recomputed pack is the same by value (otherwise it refuses and prints what differs); then "
            "save the brief")


def _status(pack: dict | None) -> str | None:
    """"complete" only when the saved pack says so; a pack saved before the field existed is incomplete. The one
    predicate for a complete day: day_status (which --skip-if-saved and the run's entry guard read) and save_day's
    refusal both use it (the planner, 2026-12-05)."""
    if pack is None:
        return None
    return "complete" if (pack.get("completeness") or {}).get("complete") is True else "incomplete"


class ResaveRefused(RuntimeError):
    """A save of a day stored complete whose new pack is not the same by value as the stored one: nothing of the day
    was written (the planner, 2026-12-05, plan 2). Its message says what differs, in plain words. `stored` and `new`
    are the two packs, so a caller that knows more (jobs.finish: which names had a later price adjustment) can say
    it; `last_digit` is whether every difference is in the last digits of a number (last_digits_only)."""

    def __init__(self, message: str, stored: dict | None = None, new: dict | None = None):
        super().__init__(message)
        self.stored, self.new = stored, new
        self.last_digit = stored is not None and new is not None and last_digits_only(stored, new)


DIFF_SHOWN = 12   # places a refusal names; the rest are counted


def _said(v) -> str:
    t = json.dumps(v, default=str)
    return t if len(t) <= 60 else t[:57] + "..."


def pack_differences(stored, new, path: str = "") -> list[str]:
    """Where two packs differ by value (same_pack's rule), one plain line per place: a value changed, a key added
    or removed, a list of another length."""
    if same_pack(stored, new):
        return []
    if isinstance(stored, dict) and isinstance(new, dict):
        out = []
        for k in sorted(set(stored) | set(new), key=str):
            p = f"{path}.{k}" if path else str(k)
            if k not in new:
                out.append(f"{p}: stored, absent now")
            elif k not in stored:
                out.append(f"{p}: absent stored, {_said(new[k])} now")
            else:
                out += pack_differences(stored[k], new[k], p)
        return out
    if isinstance(stored, list) and isinstance(new, list) and len(stored) == len(new):
        return [x for i, (a, b) in enumerate(zip(stored, new)) for x in pack_differences(a, b, f"{path}[{i}]")]
    if isinstance(stored, list) and isinstance(new, list):
        return [f"{path or 'the pack'}: {len(stored)} items stored, {len(new)} now"]
    return [f"{path or 'the pack'}: {_said(stored)} stored, {_said(new)} now"]


# A relative difference at or below this between two numbers is the last digits of a float (a statistic recomputed on
# re-based adjusted closes), not a change in the data (the planner, 2026-12-05). It only words the refusal: the
# refusal itself stands whatever the size of the difference.
LAST_DIGIT = 1e-9


def _last_digit(a, b) -> bool:
    nums = all(isinstance(x, (int, float)) and not isinstance(x, bool) and np.isfinite(x) for x in (a, b))
    return nums and abs(a - b) <= LAST_DIGIT * max(abs(a), abs(b))


def last_digits_only(stored, new) -> bool:
    """Whether the two packs have the same shape and every value that differs is a number within LAST_DIGIT."""
    if same_pack(stored, new):
        return True
    if isinstance(stored, dict) and isinstance(new, dict):
        return stored.keys() == new.keys() and all(last_digits_only(stored[k], new[k]) for k in stored)
    if isinstance(stored, list) and isinstance(new, list):
        return len(stored) == len(new) and all(last_digits_only(a, b) for a, b in zip(stored, new))
    return _last_digit(stored, new)


# Pack sections whose places trace to one kind of stored input, as far as the pack itself can tell (the planner,
# 2026-12-05). A list section whose rows carry a ticker traces to that name's prices.
_KIND_BY_SECTION = {"macro_glance": "macro series", "events_today": "the event calendar",
                    "events_next": "the event calendar", "events_prior": "the event calendar", "news": "news counts",
                    "session": "the trading calendar", "conditions": "a release or first print",
                    "surprises": "a release or first print", "event_explainers": "a release or first print",
                    "features": "prices or a macro series (the day's features)"}
_PLACE = re.compile(r"^([A-Za-z_]+)(?:\[(\d+)\])?(?:\.([A-Za-z_0-9]+))?")


def input_kinds(stored: dict, new: dict, places: list[str]) -> list[str]:
    """Which kinds of stored input the places where two packs differ trace to, read from the packs themselves:
    "prices for <names>" (a row with a ticker), "the <check> card for <subject>" (a card: its subject may be a pair,
    a moving average or a market measure, so it is never called a price; "a card for <subject>" when the row does not
    say its check), "macro series (<fields>)", "the event calendar", ..., or "derived figures only (<sections>)" for a
    place no single input explains. Plain, ordered, deduplicated."""
    names: list[str] = []
    cards: list[str] = []
    macro: list[str] = []
    other: list[str] = []
    derived: list[str] = []
    for place in places:
        m = _PLACE.match(place)
        if not m:
            continue
        sec, i, field = m.group(1), m.group(2), m.group(3)
        if sec in _KIND_BY_SECTION and sec != "macro_glance":
            if _KIND_BY_SECTION[sec] not in other:
                other.append(_KIND_BY_SECTION[sec])
            continue
        if i is not None:
            rows = [x for x in ((stored or {}).get(sec), (new or {}).get(sec)) if isinstance(x, list)]
            row = next((r[int(i)] for r in rows if int(i) < len(r) and isinstance(r[int(i)], dict)), {})
            tk, subject = row.get("ticker"), row.get("subject")
            if isinstance(tk, str):
                if tk not in names:
                    names.append(tk)
                continue
            if isinstance(subject, str):
                check = row.get("check")
                card = f"the {check} card for {subject}" if isinstance(check, str) and check else f"a card for {subject}"
                if card not in cards:
                    cards.append(card)
                continue
        if sec == "macro_glance" and field:
            base = re.sub(r"_(as_of|change_bp|change)$", "", field)
            if base not in macro:
                macro.append(base)
        elif sec not in derived:
            derived.append(sec)
    out = ([f"prices for {', '.join(names)}"] if names else []) + cards + (
        [f"macro series ({', '.join(macro)})"] if macro else []) + other
    if derived:
        out.append(f"derived figures only ({', '.join(derived)})")
    return out


def refusal(day, stored: dict, new: dict, adjusted: list[str] | None = None, late: list[str] | None = None) -> str:
    """The refusal of a re-save of a day stored complete, in plain words, with the places its pack differs. When
    every difference is in the last digits of a number it says so, and, given `adjusted` (the names whose prices
    were adjusted after the day), that it follows that adjustment, so a harmless refusal is not read as a change in
    the data. Given `late` (names held back that night whose close for the day a later night inserted: late
    closes), it says the re-analysis reads those closes, which the stored pack never had (the reviewer,
    2026-12-05)."""
    diffs = pack_differences(stored, new)
    shown = "; ".join(diffs[:DIFF_SHOWN]) + (f"; and {len(diffs) - DIFF_SHOWN} more" if len(diffs) > DIFF_SHOWN else "")
    n = f"{len(diffs)} place{'s' if len(diffs) != 1 else ''}"
    kind = ""
    if last_digits_only(stored, new):
        kind = (f"last-digit differences only on {len(diffs)} field{'s' if len(diffs) != 1 else ''}"
                + (f" after a later price adjustment on {', '.join(adjusted)}" if adjusted else "") + ". ")
    elif diffs:
        kinds = input_kinds(stored, new, diffs)
        if kinds:
            kind = f"As far as the pack can tell, the differences trace to: {'; '.join(kinds)}. "
    if late:
        its = "its" if len(late) == 1 else "their"
        kind += (f"{', '.join(late)} had no close that night (held back); a later night inserted {its} close for "
                 f"the day (a late close), and this re-analysis reads it. ")
    return (f"{day}: refused: the day is stored complete and this run's pack differs from the stored one in {n}; "
            f"nothing was written (the pack, its hash, the brief and the day's other rows are as stored). {kind}"
            f"What differs: {shown}")


def _py(v):
    """A database-ready Python value: NaN/NA -> None, numpy -> Python, Timestamp -> datetime."""
    if v is None or v is pd.NA or v is pd.NaT:
        return None
    if isinstance(v, pd.Timestamp):
        return v.to_pydatetime()
    if isinstance(v, np.generic):
        v = v.item()
    if isinstance(v, float) and not np.isfinite(v):
        return None
    return v


# ---------------------------------------------------------------- shaping
def prices_long(ticker: str, bars: pd.DataFrame, source: str = "eodhd") -> pd.DataFrame:
    """A history frame (date index, open..volume) -> long rows for one ticker."""
    df = bars.copy()
    df.index.name = "date"
    df = df.reset_index()
    df["ticker"] = ticker
    df["source"] = source
    if "adj_close" not in df.columns:
        df["adj_close"] = df.get("close")
    for c in PRICE_COLS:
        if c not in df.columns:
            df[c] = np.nan
    return df[PRICE_COLS]


def macro_long(wide: pd.DataFrame, source: str) -> pd.DataFrame:
    df = wide.copy()
    df.index.name = "date"
    out = df.reset_index().melt(id_vars="date", var_name="series", value_name="value").dropna(subset=["value"])
    out["source"] = source
    return out[MACRO_COLS]


def without_industry(prices: pd.DataFrame, meta: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """`prices` and `meta` without the industry funds (asset_class "industry"): what every part of the pack reads.

    They are dropped before the panel is built, so no check, card, table, brief section or completeness rule can
    see them, and a pack is the same whether or not they are stored (the reviewer's A, 2026-12-02). Only the
    industries board asks for them (load_panel(industry=True))."""
    if meta.empty or "asset_class" not in meta.columns:
        return prices, meta
    ind = set(meta.index[meta["asset_class"].astype(str) == INDUSTRY])
    if not ind:
        return prices, meta
    return prices[~prices["ticker"].isin(ind)], meta.drop(index=sorted(ind))


# Migration 1400 (analyst/schema/library_and_sectors.md): the library's versions, both boards and first prints.
BOARD_TABLES = ("library_board", "industry_board")
LIBRARY_VERSION_COLUMNS = ("id", "version", "kind", "theme", "target_label", "statement", "fails_when", "chain",
                           "test_spec", "display", "spec_text", "units", "regimes", "added", "note", "history", "history_error",
                           "superseded_by", "engine_version")
LIBRARY_VERSION_JSON = ("chain", "test_spec", "display", "history")
FIRST_PRINT_COLUMNS = ("series", "release_date", "period", "value", "vintage_date")


def _first_print_frames(rows: list[dict]) -> dict[str, pd.DataFrame]:
    """Stored first prints as surprises.first_prints frames (observed, released, value), one per series, each value
    rounded to surprises.PRINT_DP decimals (P2: a backfilled row is stored unrounded; the frame reads it as the pack
    derives it)."""
    out: dict[str, list] = {}
    for r in rows:
        out.setdefault(r["series"], []).append({"observed": pd.Timestamp(r["period"]),
                                                "released": pd.Timestamp(r["release_date"]),
                                                "value": rounded_print(r["value"])})
    return {k: pd.DataFrame(v).sort_values("released", kind="stable").reset_index(drop=True)
            for k, v in sorted(out.items())}


def session_basis(prices: pd.DataFrame, day: pd.Timestamp) -> dict[str, dict]:
    """Panel.session_basis for the intraday session `day`: each ticker's stored close / adj_close on that day (the
    planner and the reviewer, 2026-12-05: a 30-minute reaction's base on the reacting session's own basis). Only
    rows with both prices positive, as H0's trigger reads them; a ticker without one is absent, which means 1.0."""
    d = prices[pd.to_datetime(prices["date"]).dt.normalize() == day]
    close, adj = pd.to_numeric(d["close"], errors="coerce"), pd.to_numeric(d["adj_close"], errors="coerce")
    ok = (close > 0) & (adj > 0)   # NaN compares False
    for t, c, a in zip(d["ticker"][~ok], close[~ok], adj[~ok]):
        if pd.notna(c) and pd.notna(a):   # a price at or below 0: the run log names it (nothing stored)
            log.warning("session basis: %s on %s has close %s and adjusted close %s; its factor is taken as 1.0",
                        t, day.date(), c, a)
    return {t: {day: float(c) / float(a)} for t, c, a in zip(d["ticker"][ok], close[ok], adj[ok])}


def created(t) -> pd.Timestamp | None:
    """A stored created_at as a UTC timestamp; None when the row has none (a cache row written before rows were
    stamped, which counts as stored before every freeze)."""
    if t is None or (not isinstance(t, str) and pd.isna(t)):
        return None
    return _utc(t)


def only_pack_names(meta: pd.DataFrame, industry: bool = False) -> pd.DataFrame:
    """The lookup table as the pack and the brief see it: without the industry funds' rows unless `industry`.

    Every reader but the daily save (which stores the funds' closes) and the industries board takes it this way,
    so the brief's validator, the writer and the case research never learn the funds' names ("Banks",
    "Airlines") and a brief passes or fails exactly as it would with the funds unstored (the reviewer's A)."""
    if industry or meta.empty or "asset_class" not in meta.columns:
        return meta
    return meta[meta["asset_class"].astype(str) != INDUSTRY]


def listing_cut(prices: pd.DataFrame) -> dict[str, pd.Timestamp]:
    """Per ticker, the last date through which its stored company reports are ignored: the session after its first
    stored price date (its second stored price date). Alpha Vantage returns a row dated on the listing day, which is
    not an earnings release (ARM 2023-09-14, PLTR 2020-09-30, REAL 2019-06-28), and a report a day later would have
    no prior session to react from either. `prices` needs `ticker` and `date` and at least each ticker's first two
    stored dates. A ticker whose first date is the frame's first date is left out: the frame does not show when it
    listed (a panel loaded from `start`, or a name stored from the first day of the history)."""
    if prices is None or prices.empty:
        return {}
    px = pd.DataFrame({"ticker": prices["ticker"].astype(str).to_numpy(),
                       "date": pd.to_datetime(prices["date"]).dt.normalize().to_numpy()}).drop_duplicates()
    floor = px["date"].min()
    px = px.sort_values(["ticker", "date"])
    two = px[px.groupby("ticker").cumcount() < 2].groupby("ticker")["date"].agg(["min", "max"])
    two = two[two["min"] > floor]
    return {str(t): pd.Timestamp(last) for t, last in two["max"].items()}


def without_listing_rows(events: pd.DataFrame, cut: dict[str, pd.Timestamp]) -> pd.DataFrame:
    """`events` without the EARNINGS:<t> rows dated on or before cut[t] (listing_cut). Every stored earnings
    history goes through here (build_panel, stored_events), so no reader of it can skip the rule."""
    if events is None or events.empty or not cut or "event_key" not in events.columns:
        return events
    key = events["event_key"].astype(str)
    tk = key.str.split(":", n=1).str[1].where(key.str.startswith("EARNINGS:"))
    last = pd.to_datetime(tk.map(cut))
    drop = last.notna() & (pd.to_datetime(events["date"]).dt.normalize() <= last)
    return events[~drop.to_numpy()]


def listing_rows(events: pd.DataFrame, cut: dict[str, pd.Timestamp]) -> pd.DataFrame:
    """The rows without_listing_rows leaves out, for checking what the rule hides (cli earnbackfill)."""
    if events is None or events.empty or not cut or "event_key" not in events.columns:
        return events.iloc[0:0] if events is not None else pd.DataFrame()
    kept = without_listing_rows(events, cut)
    return events[~events.index.isin(kept.index)]


PRINTED_END = r"\(quarter ended (\d{4}-\d{2}-\d{2})\)"


def unconfirmed_earnings_mask(events: pd.DataFrame | None) -> np.ndarray:
    """Per row of `events`, whether it is an EARNINGS:<t> row whose report date is "date not confirmed" (the
    planner, 2026-12-03): its name prints a quarter end ("(quarter ended X)", data/earnhist.av_rows), the row is
    dated on or before that end, and none of the name's printed quarter ends in `events` is mid-month (not the last
    day of its month). A company reports after its quarter closes, so such a date is the period end filled in for
    the report date (BRK-B: eleven rows on the quarter end; its releases come on Saturdays about five weeks later).
    A name with any mid-month printed end keeps a 52/53-week fiscal calendar that Alpha Vantage prints sometimes as
    the true end and sometimes as the month end, so for it a date on or before the printed end proves nothing and
    the rule says nothing. Computed when read, from stored fields only: no stored row is changed or deleted.

    Open question, not ruled on: rows dated a few days AFTER the printed end may also carry a filled-in date. Of the
    211 stored rows dated on, before, or within nine days after the printed end, 127 belong to the nine names with a
    mid-month end; 84 do not. Telling those 84 apart needs the reaction in prices (no outsized net-of-SPY move on
    the implied session or the next), which is weak evidence; revisit only if a wrong past case is seen."""
    if events is None or events.empty or "event_key" not in events.columns or "name" not in events.columns:
        return np.zeros(0 if events is None else len(events), dtype=bool)
    key = events["event_key"].astype(str)
    earn = key.str.startswith("EARNINGS:")
    tk = key.str.split(":", n=1).str[1].where(earn)
    end = pd.to_datetime(events["name"].astype(str).str.extract(PRINTED_END, expand=False), errors="coerce")
    end = end.where(earn)
    mid = end.notna() & (end.dt.day != end.dt.days_in_month)
    has_mid = mid.groupby(tk).any()
    # A row whose name has no printed mid-month end (or no earnings name: NaN from the map) is a calendar filer's.
    # eq(True), not fillna(False): a bool is no fill value for the all-NaN float map of a frame without one.
    calendar = ~tk.map(has_mid).eq(True)
    day = pd.to_datetime(events["date"], errors="coerce").dt.normalize()
    return (earn & end.notna() & calendar & (day <= end)).to_numpy()


def unconfirmed_earnings_rows(events: pd.DataFrame | None) -> pd.DataFrame:
    """The rows of `events` whose report date is not confirmed (unconfirmed_earnings_mask)."""
    if events is None:
        return pd.DataFrame()
    return events[unconfirmed_earnings_mask(events)]


def build_panel(prices: pd.DataFrame, macro: pd.DataFrame, meta: pd.DataFrame, events: pd.DataFrame,
                industry: bool = False, cut: dict[str, pd.Timestamp] | None = None) -> Panel:
    """`cut`: listing_cut over every stored price, which a store passes when `prices` start later than the stored
    history; by default it is read from `prices`."""
    cut = listing_cut(prices) if cut is None else cut
    if not industry:
        prices, meta = without_industry(prices, meta)
    prices = prices.copy()
    prices["date"] = pd.to_datetime(prices["date"])
    px = prices["adj_close"].where(prices["adj_close"].notna(), prices["close"])
    close = prices.assign(px=px).pivot_table(index="date", columns="ticker", values="px", aggfunc="last")
    close, notes = corrections.apply(close)
    volume = prices.pivot_table(index="date", columns="ticker", values="volume", aggfunc="last")
    news = pd.DataFrame()
    mac = pd.DataFrame()
    if not macro.empty:
        macro = macro.copy()
        macro["date"] = pd.to_datetime(macro["date"])
        wide = macro.pivot_table(index="date", columns="series", values="value", aggfunc="last")
        news_cols = [c for c in wide.columns if str(c).startswith("news:")]
        news = wide[news_cols].rename(columns=lambda c: c.split(":", 1)[1])
        mac = wide.drop(columns=news_cols)
    if not events.empty:
        events = events.copy()
        events["date"] = pd.to_datetime(events["date"])
        events = without_listing_rows(fred.one_per_month(events), cut)
    return Panel(close=close, volume=volume.reindex(close.index), macro=mac, meta=meta,
                 events=events, news_volume=news.dropna(how="all"), corrections=notes)


def _anomaly_rows(result) -> list[dict]:
    cluster_of: dict[int, int] = {}
    for i, cl in enumerate(result.clusters, 1):
        for m in cl.members:
            cluster_of[id(m)] = i
    rows = []
    for r in result.results:
        rows.append({
            "date": result.date.date(), "check_type": r.check, "subject": r.subject,
            "value": r.value, "z": r.z, "percentile": r.percentile, "n_history": r.n_history,
            "direction": r.direction, "alpha": r.alpha, "flagged": r.flagged,
            "cluster": cluster_of.get(id(r)),
            # Ordinary results keep their numbers but not their detail, to save space.
            "detail": json.dumps(clean(r.detail)) if (r.flagged or r.tail < 0.05) else "{}",
        })
    return rows


def _analog_rows(result) -> list[dict]:
    d = result.date.date()
    rows = []
    if not result.analog_days.empty:
        rows.append({
            "date": d, "method": "conditions", "subject": "", "rule": "15 closest days on the daily features",
            "matched": json.dumps(clean(result.analog_days.assign(date=result.analog_days["date"].astype(str)).to_dict("records"))),
            "outcomes": json.dumps(clean(result.analog_outcomes)),
        })
    for c in result.cards:
        st = c.get("similar_trigger")
        if st:
            rows.append({"date": d, "method": "trigger", "subject": c["subject"], "rule": st["rule"],
                         "matched": json.dumps(st["dates"]), "outcomes": json.dumps(clean(st["outcomes"]))})
    return rows


# ------------------------------------------------------------- Parquet store
def stale_from_refetches(rows: list[dict], day) -> dict[str, dict]:
    """{ticker: {since, reason}} for each fund whose last re-fetch on or before `day` failed: `since` is its
    first failure after its last success (a success on the same day as a failure wins). The reason is the latest
    failure's, except that a payout the guard refused (refetch.is_payout_reason) is never replaced by a later failure
    of another kind, such as a retry whose fetch failed: the refusal still stands (unit U-B1b)."""
    from .refetch import is_payout_reason

    d = pd.Timestamp(day).date().isoformat()
    out: dict[str, dict] = {}
    for t in sorted({r["ticker"] for r in rows}):
        mine = sorted((r for r in rows if r["ticker"] == t and r["day"] <= d), key=lambda r: (r["day"], r["ok"]))
        ok_days = [r["day"] for r in mine if r["ok"]]
        fails = [r for r in mine if not r["ok"] and (not ok_days or r["day"] > ok_days[-1])]
        if fails:
            refused = [r for r in fails if is_payout_reason(r["reason"])]
            out[t] = {"since": fails[0]["day"], "reason": (refused or fails)[-1]["reason"]}
    return out


class CacheStore:
    """Local Parquet files. Good for development and for replays without a database."""

    def __init__(self, root: str | Path):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def _path(self, name: str) -> Path:
        return self.root / f"{name}.parquet"

    def _read(self, name: str, cols: list[str]) -> pd.DataFrame:
        p = self._path(name)
        return pd.read_parquet(p) if p.exists() else pd.DataFrame(columns=cols)

    def _merge(self, name: str, new: pd.DataFrame, keys: list[str], cols: list[str]) -> None:
        if new.empty:
            return
        old = self._read(name, cols)
        new = new.copy()
        if "date" in new.columns:
            new["date"] = pd.to_datetime(new["date"])
        if not old.empty and "date" in old.columns:
            old["date"] = pd.to_datetime(old["date"])
        both = pd.concat([old, new[cols]], ignore_index=True) if not old.empty else new[cols]
        both = both.drop_duplicates(keys, keep="last").sort_values(keys).reset_index(drop=True)
        both.to_parquet(self._path(name), index=False)

    def upsert_instruments(self, df: pd.DataFrame) -> None:
        old = self._read("instruments", ["ticker", *INSTRUMENT_COLS])
        new = df.reset_index().rename(columns={"index": "ticker"})
        for c in INSTRUMENT_COLS:
            if c not in new.columns:
                new[c] = None
        if not old.empty:
            # Keep known values when the new frame leaves a column empty.
            merged = old.set_index("ticker").combine_first(new.set_index("ticker"))
            merged.update(new.set_index("ticker")[INSTRUMENT_COLS].dropna(how="all", axis=1))
            out = merged.reset_index()
        else:
            out = new
        out[["ticker", *INSTRUMENT_COLS]].astype({"index_weight": float}).to_parquet(self._path("instruments"), index=False)

    def instruments(self, industry: bool = False) -> pd.DataFrame:
        """The lookup table; the industry funds' rows only if `industry` (only_pack_names)."""
        return only_pack_names(self._read("instruments", ["ticker", *INSTRUMENT_COLS]).set_index("ticker"), industry)

    def price_rows(self, tickers: list[str], start: str, end: str) -> pd.DataFrame:
        df = self._read("prices", PRICE_COLS)
        d = pd.to_datetime(df["date"])
        return df[df["ticker"].isin(tickers) & (d >= pd.Timestamp(start)) & (d <= pd.Timestamp(end))]

    def upsert_prices(self, df: pd.DataFrame) -> None:
        self._merge("prices", df, ["ticker", "date"], PRICE_COLS)

    def insert_prices_if_absent(self, df: pd.DataFrame) -> int:
        """New price rows only: a stored (ticker, date) keeps every value. Returns rows written."""
        x = df.copy()
        x["date"] = pd.to_datetime(x["date"])
        old = self._read("prices", PRICE_COLS)
        if not old.empty:
            have = set(zip(old["ticker"], pd.to_datetime(old["date"])))
            x = x[[(t, d) not in have for t, d in zip(x["ticker"], x["date"])]]
        x = x.drop_duplicates(["ticker", "date"])
        if len(x):
            self._merge("prices", x[PRICE_COLS], ["ticker", "date"], PRICE_COLS)
        return len(x)

    def upsert_intraday(self, ticker: str, df: pd.DataFrame) -> None:
        if df.empty:
            return
        x = df.copy()
        x.index.name = "ts"
        x = x.reset_index().assign(ticker=ticker)
        cols = ["ticker", "ts", "open", "high", "low", "close", "volume"]
        self._merge("intraday", x[cols], ["ticker", "ts"], cols)

    def upsert_macro(self, df: pd.DataFrame) -> None:
        self._merge("macro", df, ["series", "date"], MACRO_COLS)

    def macro_stored(self, names) -> set[str]:
        """Which of `names` have at least one stored row."""
        m = self._read("macro", MACRO_COLS)
        return set(names) & set(m["series"]) if not m.empty else set()

    def insert_macro_if_absent(self, df: pd.DataFrame) -> int:
        """New macro rows only: a stored (series, date) keeps its value and source. Returns rows written."""
        x = df.copy()
        x["date"] = pd.to_datetime(x["date"])
        old = self._read("macro", MACRO_COLS)
        if not old.empty:
            have = set(zip(old["series"], pd.to_datetime(old["date"])))
            x = x[[(k, d) not in have for k, d in zip(x["series"], x["date"])]]
        x = x.drop_duplicates(["series", "date"])
        if len(x):
            self._merge("macro", x[MACRO_COLS], ["series", "date"], MACRO_COLS)
        return len(x)

    def macro_sources(self, prefix: str) -> dict[str, set[str]]:
        """Each stored series whose name starts with `prefix` (literally), and the sources its rows came from."""
        m = self._read("macro", MACRO_COLS)
        m = m[m["series"].astype(str).str.startswith(prefix)] if not m.empty else m
        return {s: set(g["source"]) for s, g in m.groupby("series")} if not m.empty else {}

    def upsert_events(self, df: pd.DataFrame) -> None:
        x = df.copy()
        for c in EVENT_COLS:
            if c not in x.columns:
                x[c] = None
        old = self._read("events", ["id", *EVENT_COLS])
        if not old.empty:
            old["date"] = pd.to_datetime(old["date"])
            x["date"] = pd.to_datetime(x["date"])
            m = x.merge(old[["event_key", "date", "id", "actual", "expected", "source"]], on=["event_key", "date"],
                        how="left", suffixes=("", "_old"))
            # A stored row from another source is left exactly as it is: one row never mixes two providers.
            m = m[m["id"].isna() | (m["source"].astype(object).fillna("") == m["source_old"].astype(object).fillna(""))]
            # A later fetch without a value must not erase one already stored.
            m["actual"] = m["actual"].astype(object).where(m["actual"].notna(), m["actual_old"])
            m["expected"] = m["expected"].astype(object).where(m["expected"].notna(), m["expected_old"])
            x = m.drop(columns=["actual_old", "expected_old", "source_old"])
            start = int(old["id"].max()) + 1
        else:
            x["id"] = np.nan
            start = 1
        missing = x["id"].isna()
        x.loc[missing, "id"] = np.arange(start, start + missing.sum())
        x["id"] = x["id"].astype(int)
        self._merge("events", x[["id", *EVENT_COLS]], ["event_key", "date"], ["id", *EVENT_COLS])

    def insert_events_if_absent(self, df: pd.DataFrame) -> int:
        """New calendar rows only: a row whose (event_key, date) is stored is left exactly as it is. Returns the
        number of rows written (a stored or repeated (event_key, date) is not counted)."""
        x = df.copy()
        for c in EVENT_COLS:
            if c not in x.columns:
                x[c] = None
        x["date"] = pd.to_datetime(x["date"])
        old = self._read("events", ["id", *EVENT_COLS])
        if not old.empty:
            have = set(zip(old["event_key"], pd.to_datetime(old["date"])))
            new = x[[(k, d) not in have for k, d in zip(x["event_key"], x["date"])]]
        else:
            new = x
        new = new.drop_duplicates(["event_key", "date"])
        if len(new):
            start = int(old["id"].max()) + 1 if not old.empty else 1
            new = new.assign(id=np.arange(start, start + len(new)))
            self._merge("events", new[["id", *EVENT_COLS]], ["event_key", "date"], ["id", *EVENT_COLS])
        return len(new)

    def stored_events(self) -> pd.DataFrame:
        """The stored company results (EARNINGS:* rows), without loading prices."""
        return without_listing_rows(self._earnings_rows(), self.listing_cut()).reset_index(drop=True)

    def _earnings_rows(self) -> pd.DataFrame:
        ev = self._read("events", ["id", *EVENT_COLS])
        return ev[ev["event_key"].astype(str).str.startswith("EARNINGS:")].reset_index(drop=True)

    def listing_hidden(self) -> pd.DataFrame:
        """The stored EARNINGS:* rows the listing rule leaves out of every reader."""
        return listing_rows(self._earnings_rows(), self.listing_cut()).reset_index(drop=True)

    def listing_cut(self) -> dict[str, pd.Timestamp]:
        """listing_cut over the stored prices."""
        return listing_cut(self._read("prices", ["ticker", "date"]))

    def load_panel(self, start: str | None = None, intraday_day=None, industry: bool = False) -> Panel:
        """The stored panel; `intraday` holds the 5-minute bars of `intraday_day` (default: the last date).
        The industry funds are left out unless `industry` (build_panel)."""
        prices = self._read("prices", PRICE_COLS)
        if prices.empty:
            raise RuntimeError(f"no prices in {self.root}; run `mca bootstrap` first")
        cut = listing_cut(prices)
        if start:
            prices = prices[pd.to_datetime(prices["date"]) >= pd.Timestamp(start)]
        meta = self._read("instruments", ["ticker", *INSTRUMENT_COLS]).set_index("ticker")
        panel = build_panel(prices, self._read("macro", MACRO_COLS), meta, self._read("events", ["id", *EVENT_COLS]),
                            industry=industry, cut=cut)
        intr = self._read("intraday", ["ticker", "ts"])
        last = pd.Timestamp(intraday_day).normalize() if intraday_day is not None else panel.last_date()
        if not intr.empty:
            intr["ts"] = pd.to_datetime(intr["ts"])
            today = intr[intr["ts"].dt.normalize() == last]
            panel.intraday = {t: g.set_index("ts").drop(columns="ticker") for t, g in today.groupby("ticker")}
        panel.session_basis = session_basis(prices, last)
        return panel

    def load_sessions(self, day, tickers: list[str]) -> dict[str, dict]:
        d = pd.Timestamp(day).normalize()
        intr = self._read("intraday", ["ticker", "ts", *INTRADAY_COLS])
        if not intr.empty:
            ts = pd.to_datetime(intr["ts"])
            intr = intr[(ts >= d) & (ts < d + pd.Timedelta(days=1)) & intr["ticker"].isin(tickers)]
        px = self._read("prices", PRICE_COLS)
        if not px.empty:
            px = px[(pd.to_datetime(px["date"]) == d) & px["ticker"].isin(tickers)]
        return _sessions(intr, px, tickers)

    def has_day(self, day) -> bool:
        """Whether the day's pack is saved (save_day writes it last of the day's results)."""
        return (self.root / "results" / f"{pd.Timestamp(day).date().isoformat()}.json").exists()

    def day_status(self, day) -> str | None:
        """None if the day is not saved; else "complete" or "incomplete" (from the pack's completeness)."""
        return _status(self.load_pack(day))

    def saved_days(self) -> list:
        """Every day with a saved pack, oldest first."""
        return sorted(pd.Timestamp(q.stem).date() for q in (self.root / "results").glob("????-??-??.json"))

    def load_pack(self, day) -> dict | None:
        """The day's saved data pack, or None."""
        p = self.root / "results" / f"{pd.Timestamp(day).date().isoformat()}.json"
        return json.loads(p.read_text()) if p.exists() else None

    def save_day(self, result, report_text: str) -> tuple[str | None, bool]:
        """As PgStore.save_day: a pack the same by value as the stored one (same_pack) is left as stored, bytes
        and hash; returns (the hash in force, whether it was kept). A day stored complete with a pack that differs
        raises ResaveRefused before anything is written."""
        out = self.root / "results"
        d = result.date.date().isoformat()
        from .brief import pack_hash

        pack = result.data_pack()
        pj, hp = out / f"{d}.json", out / f"{d}.pack_hash"
        old = json.loads(pj.read_text()) if pj.exists() else None
        if _status(old) == "complete" and not same_pack(old, pack):
            raise ResaveRefused(refusal(d, old, pack), old, pack)
        out.mkdir(exist_ok=True)
        if old is not None and hp.exists() and same_pack(old, pack):
            (out / f"{d}.txt").write_text(report_text)
            return hp.read_text().strip(), True
        h = pack_hash(pack)
        hp.write_text(h + "\n")  # hashed once, as saved
        (out / f"{d}.txt").write_text(report_text)
        pj.write_text(json.dumps(pack, indent=1))  # last: its presence means the day is saved
        return h, False

    def has_brief_columns(self) -> bool:
        return True   # files have no columns to migrate

    def stored_pack_hash(self, day) -> str | None:
        hp = self.root / "results" / f"{pd.Timestamp(day).date().isoformat()}.pack_hash"
        return hp.read_text().strip() if hp.exists() else None

    def record_usage(self, day, entry: dict) -> None:
        """As PgStore.record_usage: append `entry` to the day's usage list on its own, before any save."""
        d = str(pd.Timestamp(day).date())
        if not (self.root / "results" / f"{d}.json").exists():
            raise KeyError(f"no data pack stored for {d}")
        path = self.root / "results" / f"{d}.brief.json"
        b = json.loads(path.read_text()) if path.exists() else {}
        b["usage"] = (b.get("usage") or []) + [clean(entry)]
        path.write_text(json.dumps(b, indent=1))

    def save_brief(self, date, draft: dict, usage: dict | None = None, source_dates=None,
                   searched_urls=None, passages=None, verified=None) -> dict:
        """As PgStore.save_brief, into results/<date>.brief.json beside the stored pack."""
        from .brief import render, validate

        d = str(pd.Timestamp(date).date())
        pack = json.loads((self.root / "results" / f"{d}.json").read_text())
        hp = self.root / "results" / f"{d}.pack_hash"
        if not hp.exists():
            raise RuntimeError(_NO_HASH.format(d=d))
        r = render(draft, pack, pack_hash=hp.read_text().strip(), source_dates=source_dates)
        v = _verified(validate(draft, pack, r, instruments=self.instruments(), searched_urls=searched_urls,
                               passages=passages), r, pack, verified)
        path = self.root / "results" / f"{d}.brief.json"
        before = json.loads(path.read_text()).get("usage") if path.exists() else None
        path.write_text(json.dumps(clean({
            "draft": draft, "rendered": _rendered(r, pack, v), "text_final": r.text(), "validator": v,
            "status": "validated" if v["ok"] else "rejected",
            "pack_hash": hp.read_text().strip(),
            "usage": (before or []) + ([usage] if usage else [])}), indent=1))
        return v

    def brief_state(self, day) -> dict | None:
        """The stored brief for `day`: status, whether it was rendered from the pack stored now, its usage."""
        d = str(pd.Timestamp(day).date())
        path, hp = self.root / "results" / f"{d}.brief.json", self.root / "results" / f"{d}.pack_hash"
        if not path.exists():
            return None
        b = json.loads(path.read_text())
        current = hp.exists() and b.get("pack_hash") == hp.read_text().strip()
        return {"status": b.get("status"), "rendered": bool(b.get("rendered")) and current,
                "usage": b.get("usage") or []}

    def stored_render_head(self, day) -> dict | None:
        """As PgStore.stored_render_head: the stored render's written_by and the pack_hash it was rendered from,
        with the hash of the pack stored now; None when no render is stored. A render of an earlier pack is
        returned as it is (its pack_hash differs): this store keeps it where PgStore's save_day clears it."""
        d = str(pd.Timestamp(day).date())
        path, hp = self.root / "results" / f"{d}.brief.json", self.root / "results" / f"{d}.pack_hash"
        if not path.exists():
            return None
        r = json.loads(path.read_text()).get("rendered")
        if not r:
            return None
        return {"written_by": r.get("written_by"), "pack_hash": r.get("pack_hash"),
                "stored_pack_hash": hp.read_text().strip() if hp.exists() else None}

    def stored_draft(self, day) -> dict | None:
        """The stored brief's draft, validator and status for `day` (read-only; for mca revalidate), or None."""
        path = self.root / "results" / f"{pd.Timestamp(day).date().isoformat()}.brief.json"
        if not path.exists():
            return None
        b = json.loads(path.read_text())
        return {"draft": b.get("draft"), "validator": b.get("validator"), "status": b.get("status")}

    def has_retime_table(self) -> bool:
        return True

    def _refetch_path(self) -> Path:
        return self.root / "library" / "fund_refetches.json"

    def stale_funds(self, day) -> dict[str, dict]:
        """As PgStore.stale_funds."""
        p = self._refetch_path()
        return stale_from_refetches(json.loads(p.read_text()) if p.exists() else [], day)

    def save_fund_refetch(self, ticker: str, day, ok: bool, reason: str | None = None) -> bool:
        """As PgStore.save_fund_refetch: one row per (ticker, day, ok), written once."""
        p = self._refetch_path()
        rows = json.loads(p.read_text()) if p.exists() else []
        d = pd.Timestamp(day).date().isoformat()
        if any(r["ticker"] == ticker and r["day"] == d and r["ok"] == ok for r in rows):
            return False
        rows.append({"ticker": ticker, "day": d, "ok": bool(ok), "reason": None if ok else reason})
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(rows, indent=1))
        return True

    def _retimes_path(self, day) -> Path:
        return self.root / "results" / f"{pd.Timestamp(day).date().isoformat()}.retimes.json"

    def stored_retimes(self, day, pack_hash: str | None = None) -> dict[str, dict]:
        """The day's retimed cards by card id (mca retime) for `pack_hash` (default: the day's current one), as
        PgStore."""
        p = self._retimes_path(day)
        rows = json.loads(p.read_text()) if p.exists() else {}
        h = pack_hash if pack_hash is not None else self.stored_pack_hash(day)
        return {r["card_id"]: r for r in rows.values() if h is not None and r.get("pack_hash") == h}

    def save_retime(self, row: dict) -> bool:
        """As PgStore.save_retime: written once per (card, pack_hash); False when it already has a row."""
        p = self._retimes_path(row["date"])
        got = json.loads(p.read_text()) if p.exists() else {}
        key = f"{row['card_id']}|{row['pack_hash']}"
        if key in got:
            return False
        got[key] = {**clean(row), "retimed_at": pd.Timestamp.now(tz="UTC").isoformat()}
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(got, indent=1))
        return True

    # ---- migration 1400, as files: written once, like PgStore's tables
    def has_library_tables(self) -> bool:
        return True

    def _json(self, name: str, default):
        p = self.root / "library" / name
        return json.loads(p.read_text()) if p.exists() else default

    def _mput(self, name: str, value) -> None:
        p = self.root / "morning" / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(value, indent=1, default=str))

    def _put(self, name: str, value) -> None:
        p = self.root / "library" / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(value, indent=1, default=str))

    def stored_library_versions(self) -> dict[tuple[str, int], dict]:
        return {(r["id"], int(r["version"])): r for r in self._json("versions.json", [])}

    def save_library_version(self, row: dict, created_at=None) -> bool:
        rows = self._json("versions.json", [])
        if any(r["id"] == row["id"] and int(r["version"]) == int(row["version"]) for r in rows):
            return False
        self._put("versions.json", [*rows, {**clean({c: row.get(c) for c in LIBRARY_VERSION_COLUMNS}),
                                            "created_at": _utc(created_at).isoformat()}])
        return True

    def supersede_library_version(self, id_: str, version: int, by: int) -> bool:
        rows = self._json("versions.json", [])
        keys = {(r["id"], int(r["version"])) for r in rows}
        hit = [r for r in rows if r["id"] == id_ and int(r["version"]) == version and r.get("superseded_by") is None]
        if not hit or by <= version or (id_, by) not in keys:
            return False
        hit[0]["superseded_by"] = by
        self._put("versions.json", rows)
        return True

    def save_board(self, table: str, row: dict) -> bool:
        assert table in BOARD_TABLES, table
        name = f"{table}.{pd.Timestamp(row['date']).date().isoformat()}.json"
        got = self._json(name, {})
        if row["pack_hash"] in got:
            return False
        got[row["pack_hash"]] = {**clean(row), "date": pd.Timestamp(row["date"]).date().isoformat(),
                                 "computed_at": pd.Timestamp.now(tz="UTC").isoformat()}
        self._put(name, got)
        return True

    def stored_board(self, table: str, day, pack_hash: str | None = None) -> dict | None:
        h = pack_hash if pack_hash is not None else self.stored_pack_hash(day)
        return self._json(f"{table}.{pd.Timestamp(day).date().isoformat()}.json", {}).get(h) if h else None

    def stored_first_prints(self) -> dict[str, pd.DataFrame]:
        return _first_print_frames(self._json("first_prints.json", []))

    def first_print_rows(self) -> list[dict]:
        """Every stored first print with its created_at (None on a row stored before rows were stamped)."""
        return [{**r, "created_at": created(r.get("created_at"))} for r in self._json("first_prints.json", [])]

    def first_prints_now(self) -> tuple[pd.Timestamp, list[dict]]:
        """(now, the first prints stored at or before it): a freeze's boundary and what it reads."""
        t = _utc(None)
        return t, [r for r in self.first_print_rows() if r["created_at"] is None or r["created_at"] <= t]

    def save_first_prints(self, rows: list[dict]) -> int:
        got = self._json("first_prints.json", [])
        have = {(r["series"], r["release_date"]) for r in got}
        new = []
        at = _utc(None).isoformat()
        for r in rows:
            k = (r["series"], pd.Timestamp(r["release_date"]).date().isoformat())
            if k in have:
                continue
            have.add(k)
            new.append({"series": r["series"], "release_date": k[1],
                        "period": pd.Timestamp(r["period"]).date().isoformat(), "value": float(r["value"]),
                        "vintage_date": pd.Timestamp(r["vintage_date"]).date().isoformat(), "created_at": at})
        if new:
            self._put("first_prints.json", [*got, *new])
        return len(new)

    def release_days(self, event_keys: list[str]) -> dict[str, set]:
        """The calendar's dates for each of `event_keys` (an event with none is absent)."""
        ev = self._read("events", ["id", *EVENT_COLS])
        ev = ev[ev["event_key"].isin(event_keys)]
        return {k: set(pd.to_datetime(g["date"]).dt.normalize()) for k, g in ev.groupby("event_key")}

    def nightly_unfinished(self, minutes: int = NIGHTLY_MINUTES) -> str | None:
        """A cache is one process's own: no nightly job writes to it alongside."""
        return None

    def month_spend(self, now=None) -> float:
        """What the writer spent this UTC month, over every stored brief's usage."""
        return round(sum(_spent_this_month(json.loads(p.read_text()).get("usage"), now)
                         for p in (self.root / "results").glob("*.brief.json")), 6)

    def stored_briefs(self) -> list[dict]:
        """Every stored rendered brief: date, rendered, usage, status (read-only; for mca causes)."""
        out = []
        for p in sorted((self.root / "results").glob("*.brief.json")):
            b, d = json.loads(p.read_text()), p.name.split(".")[0]
            if b.get("rendered") and b.get("pack_hash") == self.stored_pack_hash(d):   # as PgStore: current only
                out.append({"date": d, "rendered": b["rendered"], "usage": b.get("usage") or [],
                            "status": b.get("status")})
        return out

    # Past-case research (casestudies.py): one JSON file stands in for case_studies.
    def has_case_table(self) -> bool:
        return True

    def _cases(self) -> dict:
        p = self.root / "case_studies.json"
        return json.loads(p.read_text()) if p.exists() else {}

    def cases_done(self) -> set[tuple[str, str]]:
        return {tuple(k.split("|")) for k in self._cases()}

    def case_research(self) -> dict[tuple[str, str], dict]:
        return {tuple(k.split("|")): v for k, v in self._cases().items()}

    def save_case(self, row: dict) -> None:
        """As PgStore.save_case: written once, never replaced."""
        if not row.get("hindsight", True):
            raise ValueError("a case study is hindsight research")
        c = self._cases()
        k = f"{row['ticker']}|{row['day']}"
        if k in c:
            raise ValueError(f"case {k} is already researched; a case study is never rewritten")
        c[k] = {**clean(row), "hindsight": True}
        (self.root / "case_studies.json").write_text(json.dumps(c, indent=1))

    def research_ledger(self, now=None, all_time: bool = False) -> list[dict]:
        return [e for p in (self.root / "results").glob("*.brief.json")
                for e in effective_usage(json.loads(p.read_text()).get("usage"))
                if e.get("run") in RESEARCH_RUNS and (all_time or _this_month(e.get("at"), now))]

    def research_spend(self, now=None) -> float:
        return round(sum(float(v.get("cost_usd") or 0) for v in self._cases().values()
                         if _this_month(v.get("researched_at"), now)), 6)

    def total_month_spend(self, now=None) -> float:
        return month_spend_parts(self, now)["total"]

    # The morning briefing: two JSON files stand in for morning_briefs and morning_usage, with migration 1600's
    # rules on morning_usage kept here too (the tests run the same runs against both stores). The owner's chat: an
    # optional chat/usage.json of rows in chat_usage's shape (id, at, kind, reservation, cost_usd) stands in for it,
    # for tests. Both count in every guard (month_spend_parts).
    def has_morning_tables(self) -> bool:
        return True

    def events_between(self, start, end) -> pd.DataFrame:
        """Every stored calendar row dated from `start` to `end` (New York dates, inclusive), less each name's
        listing-day earnings rows (listing_cut)."""
        ev = self._read("events", ["id", *EVENT_COLS])
        if ev.empty:
            return ev
        d = pd.to_datetime(ev["date"]).dt.normalize()
        ev = ev[((d >= pd.Timestamp(start).normalize()) & (d <= pd.Timestamp(end).normalize())).to_numpy()]
        return without_listing_rows(ev, self.listing_cut()).reset_index(drop=True)

    def _mjson(self, name: str, default):
        p = self.root / "morning" / name
        return json.loads(p.read_text()) if p.exists() else default

    def _morning_usage(self) -> list[dict]:
        return self._mjson("usage.json", [])

    def record_morning_usage(self, row: dict) -> str:
        """Insert one morning_usage row; its id. gen is the store's: for a reservation, the date's released
        tries (a second_paid reservation's release does not count); for a settle or release, its reservation's.
        Raises MorningLockHeld when a reservation meets the lock, ValueError for any other rule migration 1600
        refuses."""
        import uuid

        rows = self._morning_usage()
        kind, day = row["kind"], pd.Timestamp(row["date"]).date().isoformat()
        cost, second = float(row.get("cost_usd") or 0), bool(row.get("second_paid"))
        if kind not in MORNING_KINDS or cost < 0:
            raise ValueError(f"morning_usage: kind {kind!r}, cost {cost}")
        by_id = {r["id"]: r for r in rows}
        if kind in ("settled", "released"):
            res = by_id.get(row.get("reservation"))
            if res is None or res["kind"] != "reserved" or res["date"] != day:
                raise ValueError(f"morning_usage: a {kind} row must close a reserved row of the same date")
            if any(r.get("reservation") == res["id"] for r in rows):
                raise ValueError("morning_usage: a reservation is closed once")
            gen = res["gen"]
        else:
            if row.get("reservation") is not None:
                raise ValueError(f"morning_usage: a {kind} row names no reservation")
            gen = sum(1 for r in rows if r["date"] == day and r["kind"] == "released"
                      and not by_id[r["reservation"]]["second_paid"]) if kind == "reserved" else 0
        if (kind in ("released", "code") and cost != 0) or (second and kind != "reserved"):
            raise ValueError(f"morning_usage: a {kind} row costs 0 and is never second_paid")
        if kind == "reserved" and not second and any(r["date"] == day and r["gen"] == gen and r["kind"] == "reserved"
                                                     and not r["second_paid"] for r in rows):
            raise MorningLockHeld(f"a paid morning run already holds {day}")
        rid = str(uuid.uuid4())
        rows.append({"id": rid, "date": day, "at": pd.Timestamp(row.get("at") or pd.Timestamp.now(tz="UTC")).isoformat(),
                     "kind": kind, "gen": gen, "second_paid": second, "reservation": row.get("reservation"),
                     "cost_usd": round(cost, 6), "entry": clean(row.get("entry") or {})})
        self._mput("usage.json", rows)
        return rid

    def morning_state(self, day) -> dict:
        """{edition: {status, written_by, reason, render, saved_at} or None, usage: the date's rows in order}."""
        d = pd.Timestamp(day).date().isoformat()
        return {"edition": self._mjson("briefs.json", {}).get(d),
                "usage": [r for r in self._morning_usage() if r["date"] == d]}

    def save_morning(self, day, render: dict, draft: dict | None, basis_date, basis_pack_hash: str | None) -> bool:
        """Upsert the date's edition (one per date); its columns mirror the render, as migration 1600 checks.
        False, writing nothing, when the stored edition is kept (morning_keeps)."""
        d = pd.Timestamp(day).date().isoformat()
        eds = self._mjson("briefs.json", {})
        cur = eds.get(d)
        if cur and morning_keeps(cur.get("status"), cur.get("written_by"), render["written_by"]):
            return False
        eds[d] = {"date": d, "status": render["status"], "written_by": render["written_by"],
                  "reason": (render.get("fallback") or {}).get("reason"), "version": render["version"],
                  "basis_date": pd.Timestamp(basis_date).date().isoformat(), "basis_pack_hash": basis_pack_hash,
                  "render": clean(render), "draft": clean(draft) if draft is not None else None,
                  "saved_at": pd.Timestamp.now(tz="UTC").isoformat()}
        self._mput("briefs.json", eds)
        return True

    def withhold_morning(self, day) -> bool:
        """Set the date's stored edition to withheld, in its row and its render alike, and change nothing else.
        False, writing nothing, when none is stored or it is withheld already."""
        d = pd.Timestamp(day).date().isoformat()
        eds = self._mjson("briefs.json", {})
        cur = eds.get(d)
        if not cur or cur["status"] == "withheld":
            return False
        eds[d] = {**cur, "status": "withheld", "render": {**cur["render"], "status": "withheld"}}
        self._mput("briefs.json", eds)
        return True

    def morning_spend(self, now=None) -> float:
        return morning_month(self._morning_usage(), now)

    def morning_rows(self) -> list[dict]:
        """Every morning_usage row, in time order."""
        return self._morning_usage()

    def withheld_mornings(self) -> list[dict]:
        """{date, written_by, render} of every withheld edition."""
        return [{k: e[k] for k in ("date", "written_by", "render")}
                for _, e in sorted(self._mjson("briefs.json", {}).items()) if e["status"] == "withheld"]

    def has_chat_tables(self) -> bool:
        return True

    def chat_spend(self, now=None) -> float:
        """This UTC month's chat spend, open reservations at their estimate (chat_month)."""
        p = self.root / "chat" / "usage.json"
        return chat_month(json.loads(p.read_text()) if p.exists() else [], now)


# ------------------------------------------------------------- Postgres store
class PgStore:
    """Supabase Postgres via a direct connection string (bypasses row level security)."""

    def __init__(self, url: str):
        import psycopg

        self.conn = psycopg.connect(url, autocommit=False)

    def close(self) -> None:
        self.conn.close()

    def _copy_upsert(self, table: str, cols: list[str], rows: Iterable[tuple], keys: list[str],
                     update: list[str] | None = None, keep_existing: list[str] | None = None,
                     update_where: str | None = None, written: bool = False) -> int:
        """COPY into a temp table, then INSERT ... ON CONFLICT. Fast for a million rows. Returns the rows sent, or
        with `written` the rows the insert wrote (a skipped conflict is not counted)."""
        update = [c for c in (update if update is not None else cols) if c not in keys]
        keep_existing = keep_existing or []
        tmp = f"_tmp_{table}"
        n = 0
        with self.conn.cursor() as cur:
            cur.execute(f"create temp table {tmp} (like {table} including defaults) on commit drop")
            for c in set(self._columns(table)) - set(cols):
                cur.execute(f"alter table {tmp} alter column {c} drop not null")
            with cur.copy(f"copy {tmp} ({', '.join(cols)}) from stdin") as cp:
                for r in rows:
                    cp.write_row(r)
                    n += 1
            sets = ", ".join(
                f"{c} = coalesce(excluded.{c}, {table}.{c})" if c in keep_existing else f"{c} = excluded.{c}"
                for c in update)
            conflict = f"do update set {sets}" if sets else "do nothing"
            if sets and update_where:
                conflict += f" where {update_where}"
            cur.execute(f"insert into {table} ({', '.join(cols)}) select {', '.join(cols)} from {tmp} "
                        f"on conflict ({', '.join(keys)}) {conflict}")
            if written:
                n = cur.rowcount
        self.conn.commit()
        return n

    def _columns(self, table: str) -> list[str]:
        """The columns of public.<table>, [] when it does not exist. Read from pg_catalog by the table's oid
        (to_regclass), which every role can read whatever its grants: information_schema shows only what the role
        holds a privilege on, so a role without one saw no table, and the spend reads built on it returned $0 (the
        reviewer, 2026-12-10, G1). Keep it on pg_catalog. Its own cursor, never _query: it is called inside writes
        (_copy_upsert's temp table, save_day) and must neither commit nor roll back their transaction."""
        with self.conn.cursor() as cur:
            cur.execute("select attname from pg_catalog.pg_attribute where attrelid = to_regclass(%s) "
                        "and attnum > 0 and not attisdropped order by attnum", (f"public.{table}",))
            return [r[0] for r in cur.fetchall()]

    def _spend_table(self, table: str) -> bool:
        """Whether public.<table> exists to read spend from (False: not there, so nothing was spent through it).
        Raises when row level security applies to it for this role: such a role may be shown no rows, or only
        some, with no error, and a month total read that way is $0 or short (the planner, 2026-12-10). The role
        that owns the tables (or has BYPASSRLS) reads every row. Known over-block: a role RLS applies to is
        refused even where a policy would in fact show it every row; the safe side, revisited if such a role is
        ever used. Its own cursor, never _query, so it neither commits nor rolls back: called by month_spend,
        research_ledger and research_spend, which the guards call before anything is reserved or written."""
        with self.conn.cursor() as cur:
            cur.execute("select t is not null, t is not null and row_security_active(t) "
                        "from (select to_regclass(%s) as t) r", (f"public.{table}",))
            exists, hidden = cur.fetchone()
        if hidden:
            raise RuntimeError(f"row level security applies to public.{table} for this role: rows may be hidden, "
                               "so the month's spend cannot be read")
        return bool(exists)

    @staticmethod
    def _rows(df: pd.DataFrame, cols: list[str]):
        for rec in df[cols].itertuples(index=False, name=None):
            yield tuple(_py(v) for v in rec)

    def upsert_instruments(self, df: pd.DataFrame) -> None:
        x = df.reset_index().rename(columns={"index": "ticker"})
        cols = ["ticker"] + [c for c in INSTRUMENT_COLS if c in x.columns]
        x = x.astype(object).where(x.notna(), None)
        # Sector and weight columns left empty in a partial update keep their stored values.
        self._copy_upsert("instruments", cols, self._rows(x, cols), ["ticker"],
                          keep_existing=["name", "sector", "industry", "index_weight", "stands_for"])

    def instruments(self, industry: bool = False) -> pd.DataFrame:
        """The lookup table; the industry funds' rows only if `industry` (only_pack_names)."""
        return only_pack_names(self._frame(f"select ticker, {', '.join(INSTRUMENT_COLS)} from instruments")
                               .set_index("ticker"), industry)

    def price_rows(self, tickers: list[str], start: str, end: str) -> pd.DataFrame:
        return self._frame(f"select {', '.join(PRICE_COLS)} from prices_daily "
                           "where ticker = any(%s) and date between %s and %s order by ticker, date",
                           (tickers, start, end))

    def upsert_prices(self, df: pd.DataFrame) -> None:
        x = df.copy()
        x["date"] = pd.to_datetime(x["date"]).dt.date
        self._copy_upsert("prices_daily", PRICE_COLS, self._rows(x, PRICE_COLS), ["ticker", "date"])

    def insert_prices_if_absent(self, df: pd.DataFrame) -> int:
        """New price rows only (on conflict do nothing): a stored (ticker, date) keeps every value. Returns rows
        written."""
        x = df.copy()
        x["date"] = pd.to_datetime(x["date"]).dt.date
        x = x.drop_duplicates(["ticker", "date"])
        return self._copy_upsert("prices_daily", PRICE_COLS, self._rows(x, PRICE_COLS), ["ticker", "date"], update=[],
                                 written=True)

    def upsert_intraday(self, ticker: str, df: pd.DataFrame) -> None:
        if df.empty:
            return
        x = df.copy()
        x.index.name = "ts"
        x = x.reset_index().assign(ticker=ticker)
        x["ts"] = pd.to_datetime(x["ts"]).dt.to_pydatetime()
        cols = ["ticker", "ts", "open", "high", "low", "close", "volume"]
        self._copy_upsert("prices_intraday", cols, self._rows(x, cols), ["ticker", "ts"])

    def upsert_macro(self, df: pd.DataFrame) -> None:
        x = df.copy()
        x["date"] = pd.to_datetime(x["date"]).dt.date
        self._copy_upsert("macro_series", MACRO_COLS, self._rows(x, MACRO_COLS), ["series", "date"])

    def insert_macro_if_absent(self, df: pd.DataFrame) -> int:
        """New macro rows only: a stored (series, date) keeps its value and source. Returns rows written."""
        x = df.copy()
        x["date"] = pd.to_datetime(x["date"]).dt.date
        x = x.drop_duplicates(["series", "date"])
        return self._copy_upsert("macro_series", MACRO_COLS, self._rows(x, MACRO_COLS), ["series", "date"], update=[],
                                 written=True)

    def macro_sources(self, prefix: str) -> dict[str, set[str]]:
        """Each stored series whose name starts with `prefix` (literally: % and _ are not wildcards), and the
        sources its rows came from."""
        pat = prefix.replace("\\", "\\\\").replace("%", r"\%").replace("_", r"\_") + "%"
        f = self._frame("select distinct series, source from macro_series where series like %s", (pat,))
        return {s: set(g["source"]) for s, g in f.groupby("series")} if not f.empty else {}

    def macro_stored(self, names) -> set[str]:
        """Which of `names` have at least one stored row (one index probe each)."""
        f = self._frame("select s from unnest(%s::text[]) as s "
                        "where exists (select 1 from macro_series m where m.series = s)", (list(names),))
        return set(f["s"]) if not f.empty else set()

    def upsert_events(self, df: pd.DataFrame) -> None:
        x = df.copy()
        for c in EVENT_COLS:
            if c not in x.columns:
                x[c] = None
        x["date"] = pd.to_datetime(x["date"]).dt.date
        x = x.astype(object).where(x.notna(), None)
        # A stored row from another source is left exactly as it is: one row never mixes two providers.
        self._copy_upsert("calendar_events", EVENT_COLS, self._rows(x, EVENT_COLS), ["event_key", "date"],
                          keep_existing=["actual", "expected", "prior", "time_et", "ticker", "unit"],
                          update_where="calendar_events.source is not distinct from excluded.source")

    def insert_events_if_absent(self, df: pd.DataFrame) -> int:
        """New calendar rows only: a row whose (event_key, date) is stored is left exactly as it is. Returns the
        number of rows written (a stored or repeated (event_key, date) is not counted)."""
        x = df.copy()
        for c in EVENT_COLS:
            if c not in x.columns:
                x[c] = None
        x["date"] = pd.to_datetime(x["date"]).dt.date
        x = x.drop_duplicates(["event_key", "date"])
        x = x.astype(object).where(x.notna(), None)
        return self._copy_upsert("calendar_events", EVENT_COLS, self._rows(x, EVENT_COLS), ["event_key", "date"],
                                 update=[], written=True)

    def stored_events(self) -> pd.DataFrame:
        """The stored company results (EARNINGS:* rows), without loading prices, less each name's listing-day rows
        (listing_cut)."""
        return without_listing_rows(self._earnings_rows(), self.listing_cut()).reset_index(drop=True)

    def _earnings_rows(self) -> pd.DataFrame:
        return self._frame(f"select id, {', '.join(EVENT_COLS)} from calendar_events "
                           "where event_key like 'EARNINGS:%%'")

    def listing_hidden(self) -> pd.DataFrame:
        """The stored EARNINGS:* rows the listing rule leaves out of every reader."""
        return listing_rows(self._earnings_rows(), self.listing_cut()).reset_index(drop=True)

    def listing_cut(self) -> dict[str, pd.Timestamp]:
        """listing_cut over each instrument's first two stored price dates (two index reads per instrument)."""
        return listing_cut(self._frame(
            "select i.ticker, x.date from instruments i cross join lateral "
            "(select p.date from prices_daily p where p.ticker = i.ticker order by p.date limit 2) x"))

    def _frame(self, sql: str, params=()) -> pd.DataFrame:
        with self.conn.cursor() as cur:
            cur.execute(sql, params)
            cols = [d.name for d in cur.description]
            return pd.DataFrame(cur.fetchall(), columns=cols)

    def load_panel(self, start: str | None = None, intraday_day=None, industry: bool = False) -> Panel:
        """The stored panel; `intraday` holds the 5-minute bars of `intraday_day` (default: the last date).
        The industry funds are left out unless `industry` (build_panel)."""
        where, params = ("where date >= %s", (start,)) if start else ("", ())
        prices = self._frame(f"select {', '.join(PRICE_COLS)} from prices_daily {where}", params)
        if prices.empty:
            raise RuntimeError("no prices in the database; run `mca bootstrap` first")
        macro = self._frame(f"select {', '.join(MACRO_COLS)} from macro_series {where}", params)
        meta = self.instruments(industry=True)       # build_panel drops the funds unless `industry`
        events = self._frame(f"select id, {', '.join(EVENT_COLS)} from calendar_events")
        for c in ("open", "high", "low", "close", "adj_close", "volume"):
            prices[c] = pd.to_numeric(prices[c])
        for c in ("actual", "expected", "prior"):
            events[c] = pd.to_numeric(events[c])
        panel = build_panel(prices, macro, meta, events, industry=industry,
                            cut=self.listing_cut() if start else None)
        last = pd.Timestamp(intraday_day).normalize() if intraday_day is not None else panel.last_date()
        intr = self._frame("select ticker, ts, open, high, low, close, volume from prices_intraday "
                           "where ts >= %s and ts < %s", (last.to_pydatetime(), (last + pd.Timedelta(days=1)).to_pydatetime()))
        if not intr.empty:
            intr["ts"] = pd.to_datetime(intr["ts"])
            panel.intraday = {t: g.set_index("ts").drop(columns="ticker") for t, g in intr.groupby("ticker")}
        panel.session_basis = session_basis(prices, last)
        self.conn.commit()  # end the read transaction: the panel is in memory, and the computation holds no lock
        return panel

    def load_sessions(self, day, tickers: list[str]) -> dict[str, dict]:
        d = pd.Timestamp(day).normalize()
        if not tickers:
            return {}
        intr = self._frame("select ticker, ts, open, high, low, close, volume from prices_intraday "
                           "where ticker = any(%s) and ts >= %s and ts < %s",
                           (list(tickers), d.to_pydatetime(), (d + pd.Timedelta(days=1)).to_pydatetime()))
        px = self._frame("select ticker, open, close from prices_daily where ticker = any(%s) and date = %s",
                         (list(tickers), d.date()))
        self.conn.commit()
        return _sessions(intr, px, tickers)

    def has_day(self, day) -> bool:
        """Whether the day is saved: save_day writes its anomalies, features and brief in one transaction."""
        with self.conn.cursor() as cur:
            cur.execute("select 1 from briefs where date = %s", (pd.Timestamp(day).date(),))
            return cur.fetchone() is not None

    def saved_days(self) -> list:
        """Every day with a saved pack, oldest first."""
        df = self._frame("select date from briefs where data_pack is not null order by date")
        self.conn.commit()
        return [pd.Timestamp(d).date() for d in df["date"]]

    def day_status(self, day) -> str | None:
        """None if no briefs row; else "complete" or "incomplete". The briefs row is committed last of the
        day's writes (save_day), so a row means the other tables were written before it."""
        with self.conn.cursor() as cur:
            cur.execute("select data_pack->'completeness' from briefs where date = %s", (pd.Timestamp(day).date(),))
            row = cur.fetchone()
        self.conn.commit()
        if row is None:
            return None
        c = row[0] if isinstance(row[0], dict) or row[0] is None else json.loads(row[0])
        return _status({"completeness": c})

    def load_pack(self, day) -> dict | None:
        """The day's saved data pack (briefs.data_pack), or None. Read-only."""
        with self.conn.cursor() as cur:
            cur.execute("select data_pack from briefs where date = %s", (pd.Timestamp(day).date(),))
            row = cur.fetchone()
        self.conn.commit()
        if row is None or row[0] is None:
            return None
        return row[0] if isinstance(row[0], dict) else json.loads(row[0])

    def save_day(self, result, report_text: str) -> tuple[str | None, bool]:
        """Save the day; returns (the pack_hash in force, whether a stored hash was kept). A pack the same by value
        as the stored one (same_pack) keeps the stored hash and brief: every later step of the run reads that hash
        back (stored_pack_hash), so one hash is in force per day. None: migration 0400 is not applied.

        A day stored complete whose new pack is not the same by value raises ResaveRefused before any of the day's
        rows is written (the planner, 2026-12-05, plan 2): the stored row is read, locked, first. Nothing lifts it:
        a pack is replaced only on a day stored incomplete."""
        try:
            return self._save_day(result, report_text)
        except BaseException:
            self.conn.rollback()   # nothing of a failed or refused save is kept
            raise

    def _save_day(self, result, report_text: str) -> tuple[str | None, bool]:
        d = result.date.date()
        from .brief import pack_hash

        pack_dict = result.data_pack()
        pack = json.dumps(pack_dict)
        hashed = self.has_brief_columns()
        # The stored row first, locked: a day stored complete is never re-saved with another pack, so nothing of the
        # day is deleted or written before that is known.
        with self.conn.cursor() as cur:
            cur.execute(f"select data_pack{', pack_hash' if hashed else ''} from briefs where date = %s for update",
                        (d,))
            row = cur.fetchone()
        stored = None if row is None or row[0] is None else row[0] if isinstance(row[0], dict) else json.loads(row[0])
        is_same = row is not None and same_pack(stored, pack_dict)
        if _status(stored) == "complete" and not is_same:
            raise ResaveRefused(refusal(d, stored, pack_dict), stored, pack_dict)
        # One transaction for every table the day writes, the briefs row last: a briefs row (has_day,
        # day_status) means every other table was written, and a crash leaves the day as it was.
        # The day's derived rows are deleted and reinserted, so a recompute leaves no row the new run
        # did not produce (as anomalies and analogs already were).
        rel = result.relationship_rows
        rx = pd.DataFrame()
        if not result.reactions.empty and "event_id" in result.reactions.columns:
            rx = result.reactions.dropna(subset=["event_id"]).copy()
            rx["event_id"] = rx["event_id"].astype(int)
        with self.conn.cursor() as cur:
            cur.execute("delete from relationships where date = %s", (d,))
            if not rel.empty:
                r2 = rel.rename(columns={"window": "window_days"})
                cols = ["date", "a", "b", "window_days", "correlation", "beta", "lead_a_to_b", "lead_b_to_a"]
                with cur.copy(f"copy relationships ({', '.join(cols)}) from stdin") as cp:
                    for r in self._rows(r2, cols):
                        cp.write_row(r)
            # Today's events, and any event the run measured (the prior session's, for r_next_day).
            ids = sorted(set(rx["event_id"])) if not rx.empty else []
            cur.execute("select r.event_id, r.ticker, r.timing, r.r_30m from event_reactions r "
                        "where r_30m is not null and (r.event_id = any(%s) or r.event_id in "
                        "(select id from calendar_events where date = %s))", (ids, d))
            # A 30-minute reaction once measured is kept: a recompute whose bars are missing (a failed
            # fetch, or the prior session's bars, which a day's panel does not load) must not null it.
            # Only while the reacting session is the same: same event (so the same date) and the same
            # timing, since 'post' reacts the next session and the others the event day's. A revised
            # time_et that changes the timing drops the old value.
            kept = {(e, t): (w, v) for e, t, w, v in cur.fetchall()}
            cur.execute("delete from event_reactions where event_id = any(%s) or event_id in "
                        "(select id from calendar_events where date = %s)", (ids, d))
            if not rx.empty:
                cols = ["event_id", "ticker", "timing", "r_30m", "r_close", "r_next_day"]
                rows = []
                for r in self._rows(rx, cols):
                    r = list(r)
                    old = kept.get((r[0], r[1]))
                    if r[3] is None and old is not None and old[0] == r[2]:
                        r[3] = old[1]
                    rows.append(tuple(r))
                with cur.copy(f"copy event_reactions ({', '.join(cols)}) from stdin") as cp:
                    for r in rows:
                        cp.write_row(r)
            cur.execute("delete from anomalies where date = %s", (d,))
            rows = _anomaly_rows(result)
            if rows:
                cols = list(rows[0])
                cur.executemany(f"insert into anomalies ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})",
                                [tuple(clean(r[c]) if c != "date" else r[c] for c in cols) for r in rows])
            cur.execute("insert into daily_features (date, features) values (%s, %s) "
                        "on conflict (date) do update set features = excluded.features",
                        (d, json.dumps(clean(result.features))))
            cur.execute("delete from analog_sets where date = %s", (d,))
            for r in _analog_rows(result):
                cur.execute("insert into analog_sets (date, method, subject, rule, matched, outcomes) "
                            "values (%(date)s, %(method)s, %(subject)s, %(rule)s, %(matched)s, %(outcomes)s)", r)
            # One decision, same_pack, as CacheStore makes it: a pack the same by value is the same pack. Its
            # stored hash is kept (when it has one), so a re-save never re-hashes a stored day (the planner,
            # 2026-12-03); otherwise hashed once, here, from the pack as saved, never recomputed to compare.
            kept = is_same and hashed and row[1] is not None
            h = row[1] if kept else pack_hash(pack_dict)
            # A brief rendered from an older pack no longer matches it: clear the render, keep the draft.
            same = "true" if is_same else "false"
            stale = (f"text_final = case when {same} then briefs.text_final end, "
                     f"validator = case when {same} then briefs.validator end, ")
            if hashed:
                stale += (f"rendered = case when {same} then briefs.rendered end, "
                          "pack_hash = excluded.pack_hash, "
                          f"status = case when {same} then briefs.status "
                          "when briefs.draft is not null then 'drafted' else 'stats_only' end, ")
            else:
                stale += f"status = case when {same} then briefs.status else 'stats_only' end, "
            cols, vals = ("date, status, data_pack, text_plain, pack_hash", (d, pack, report_text, h)) if hashed \
                else ("date, status, data_pack, text_plain", (d, pack, report_text))
            cur.execute(f"insert into briefs ({cols}) values (%s, 'stats_only', %s, %s{', %s' if hashed else ''}) "
                        "on conflict (date) do update set data_pack = excluded.data_pack, "
                        f"text_plain = excluded.text_plain, {stale}updated_at = now()", vals)
        self.conn.commit()
        return (h if hashed else None), kept


    def has_brief_columns(self) -> bool:
        """Whether migration 20261129000400 (briefs.draft, rendered, pack_hash, usage) has been applied."""
        return {"draft", "rendered", "pack_hash", "usage"} <= set(self._columns("briefs"))

    def stored_pack_hash(self, day) -> str | None:
        """The pack_hash stored with the day's pack (None: no row, no hash, or migration 0400 not applied)."""
        if not self.has_brief_columns():
            return None
        with self.conn.cursor() as cur:
            cur.execute("select pack_hash from briefs where date = %s", (pd.Timestamp(day).date(),))
            row = cur.fetchone()
        self.conn.rollback()
        return row[0] if row else None

    def record_usage(self, day, entry: dict) -> None:
        """Append one writer run's usage entry to the day's row, in its own transaction, before the brief is
        rendered or saved: what a paid call cost is kept even when the save after it fails."""
        if not self.has_brief_columns():
            raise RuntimeError("briefs.usage is missing: apply migration 20261129000400 first")
        try:
            with self.conn.cursor() as cur:
                cur.execute("update briefs set usage = coalesce(usage, '[]'::jsonb) || %s::jsonb where date = %s",
                            (json.dumps(clean([entry])), pd.Timestamp(day).date()))
                if cur.rowcount != 1:
                    raise KeyError(f"no data pack stored for {pd.Timestamp(day).date()}")
            self.conn.commit()
        except Exception:
            self.conn.rollback()
            raise

    def brief_state(self, day) -> dict | None:
        """The stored brief for `day`: status, whether a render for the pack stored now is there (save_day clears
        it when the pack changes), and its usage list. None if the day has no row or the columns are missing."""
        if not self.has_brief_columns():
            return None
        with self.conn.cursor() as cur:
            cur.execute("select status, rendered is not null, usage from briefs where date = %s",
                        (pd.Timestamp(day).date(),))
            row = cur.fetchone()
        self.conn.rollback()
        if not row:
            return None
        usage = row[2] if isinstance(row[2], list) or row[2] is None else json.loads(row[2])
        return {"status": row[0], "rendered": bool(row[1]), "usage": usage or []}

    def stored_render_head(self, day) -> dict | None:
        """The stored render's written_by and the pack_hash it was rendered from (both read from the render, the
        fields the page reads), with briefs.pack_hash, the pack stored now; None when no render is stored (no row,
        rendered null, or the brief columns missing). Read-only, one select."""
        if not self.has_brief_columns():
            return None
        rows = self._query("select rendered->>'written_by', rendered->>'pack_hash', pack_hash from briefs "
                           "where date = %s and rendered is not null", (pd.Timestamp(day).date(),))
        if not rows:
            return None
        w, rh, h = rows[0]
        return {"written_by": w, "pack_hash": rh, "stored_pack_hash": h}

    def stored_draft(self, day) -> dict | None:
        """The stored brief's draft, validator and status for `day` (read-only: one select; for mca revalidate),
        or None when the day has no row or the brief columns are missing."""
        if not self.has_brief_columns():
            return None
        with self.conn.cursor() as cur:
            cur.execute("select draft, validator, status from briefs where date = %s", (pd.Timestamp(day).date(),))
            row = cur.fetchone()
        self.conn.rollback()
        if not row:
            return None
        draft, v = (x if isinstance(x, dict) or x is None else json.loads(x) for x in row[:2])
        return {"draft": draft, "validator": v, "status": row[2]}

    RETIME_COLUMNS = ("date", "card_id", "ticker", "outcome", "timing", "cause_fit", "bars", "retime_version",
                      "pack_hash")

    def has_fund_refetch_table(self) -> bool:
        """Whether migration 1400 (fund_refetches) is applied."""
        cols = set(self._columns("fund_refetches"))
        self.conn.rollback()
        return {"ticker", "day", "ok", "reason"} <= cols

    def stale_funds(self, day) -> dict[str, dict]:
        """Industry funds whose stored closes are on an old basis on `day`: a re-fetch after a split or dividend
        failed and none has succeeded since. {} before migration 1400."""
        if not self.has_fund_refetch_table():
            return {}
        with self.conn.cursor() as cur:
            cur.execute("select ticker, day, ok, reason from fund_refetches where day <= %s",
                        (pd.Timestamp(day).date(),))
            rows = [{"ticker": t, "day": d.isoformat(), "ok": ok, "reason": r} for t, d, ok, r in cur.fetchall()]
        self.conn.rollback()
        return stale_from_refetches(rows, day)

    def save_fund_refetch(self, ticker: str, day, ok: bool, reason: str | None = None) -> bool:
        """Record one re-fetch of an industry fund's history after a split or dividend. Written once per
        (ticker, day, ok); False when already stored or before migration 1400."""
        if not self.has_fund_refetch_table():
            return False
        with self.conn.cursor() as cur:
            cur.execute("insert into fund_refetches (ticker, day, ok, reason) values (%s, %s, %s, %s) "
                        "on conflict (ticker, day, ok) do nothing",
                        (ticker, pd.Timestamp(day).date(), bool(ok), None if ok else reason))
            done = cur.rowcount == 1
        self.conn.commit()
        return done

    def has_retime_table(self) -> bool:
        """Whether migration 1300 (brief_retimes) is applied."""
        cols = set(self._columns("brief_retimes"))
        self.conn.rollback()
        return set(self.RETIME_COLUMNS) <= cols

    def stored_retimes(self, day, pack_hash: str | None = None) -> dict[str, dict]:
        """The day's retimed cards by card id for `pack_hash` (default: the day's current one; a retime of an
        earlier pack does not count) (read-only); {} before migration 1300."""
        if not self.has_retime_table():
            return {}
        h = pack_hash if pack_hash is not None else self.stored_pack_hash(day)
        if h is None:
            return {}
        with self.conn.cursor() as cur:
            cur.execute(f"select {', '.join(self.RETIME_COLUMNS)}, retimed_at from brief_retimes "
                        "where date = %s and pack_hash = %s", (pd.Timestamp(day).date(), h))
            rows = cur.fetchall()
        self.conn.rollback()
        out = {}
        for r in rows:
            d = dict(zip((*self.RETIME_COLUMNS, "retimed_at"), r))
            d["date"], d["retimed_at"] = d["date"].isoformat(), d["retimed_at"].isoformat()
            out[d["card_id"]] = d
        return out

    def save_retime(self, row: dict) -> bool:
        """Insert one retimed card. Written once (migration 1300 refuses an update): a card already retimed is
        left as it is and False returned."""
        vals = [json.dumps(clean(row[c])) if c in ("timing", "cause_fit") and row[c] is not None else row[c]
                for c in self.RETIME_COLUMNS]
        with self.conn.cursor() as cur:
            cur.execute(f"insert into brief_retimes ({', '.join(self.RETIME_COLUMNS)}) values "
                        f"({', '.join(['%s'] * len(self.RETIME_COLUMNS))}) on conflict (date, card_id, pack_hash) do nothing",
                        vals)
            done = cur.rowcount == 1
        self.conn.commit()
        return done

    # ---- migration 1400 (library_versions, library_board, industry_board, release_first_prints)
    def has_library_tables(self) -> bool:
        """Whether migration 1400 is applied."""
        ok = all(self._columns(t) for t in ("library_versions", *BOARD_TABLES, "release_first_prints"))
        self.conn.rollback()
        return ok

    def stored_library_versions(self) -> dict[tuple[str, int], dict]:
        df = self._frame(f"select {', '.join(LIBRARY_VERSION_COLUMNS)}, created_at from library_versions")
        self.conn.commit()
        return {(r["id"], int(r["version"])): r for r in df.to_dict("records")}

    def save_library_version(self, row: dict, created_at=None) -> bool:
        """Insert one version, written once; False when (id, version) is already stored. `created_at` (a freeze's
        boundary, library-versions --write) is stored as the row's created_at; else the column's default, now()."""
        cols = [*LIBRARY_VERSION_COLUMNS, *(["created_at"] if created_at is not None else [])]
        vals = [json.dumps(clean(row.get(c)), default=str) if c in LIBRARY_VERSION_JSON and row.get(c) is not None
                else row.get(c) for c in LIBRARY_VERSION_COLUMNS]
        vals += [_utc(created_at).to_pydatetime()] if created_at is not None else []
        with self.conn.cursor() as cur:
            cur.execute(f"insert into library_versions ({', '.join(cols)}) values "
                        f"({', '.join(['%s'] * len(cols))}) on conflict (id, version) do nothing", vals)
            done = cur.rowcount == 1
        self.conn.commit()
        return done

    def supersede_library_version(self, id_: str, version: int, by: int) -> bool:
        """Set superseded_by once, from null (the only change migration 1400 allows)."""
        with self.conn.cursor() as cur:
            cur.execute("update library_versions set superseded_by = %s where id = %s and version = %s "
                        "and superseded_by is null", (by, id_, version))
            done = cur.rowcount == 1
        self.conn.commit()
        return done

    def save_board(self, table: str, row: dict) -> bool:
        """Insert one board for (date, pack_hash), written once: a re-run keeps the first snapshot (False)."""
        assert table in BOARD_TABLES, table
        with self.conn.cursor() as cur:
            cur.execute(f"insert into {table} (date, pack_hash, version, board) values (%s, %s, %s, %s) "
                        "on conflict (date, pack_hash) do nothing",
                        (pd.Timestamp(row["date"]).date(), row["pack_hash"], row["version"],
                         json.dumps(clean(row["board"]), allow_nan=False)))
            done = cur.rowcount == 1
        self.conn.commit()
        return done

    def stored_board(self, table: str, day, pack_hash: str | None = None) -> dict | None:
        assert table in BOARD_TABLES, table
        h = pack_hash if pack_hash is not None else self.stored_pack_hash(day)
        if h is None:
            return None
        df = self._frame(f"select date, pack_hash, version, board, computed_at from {table} "
                         "where date = %s and pack_hash = %s", (pd.Timestamp(day).date(), h))
        self.conn.commit()
        return df.to_dict("records")[0] if len(df) else None

    def stored_first_prints(self) -> dict[str, pd.DataFrame]:
        df = self._frame(f"select {', '.join(FIRST_PRINT_COLUMNS)} from release_first_prints")
        self.conn.commit()
        return _first_print_frames(df.to_dict("records"))

    def first_print_rows(self) -> list[dict]:
        """Every stored first print with its created_at (the start of the transaction that inserted it)."""
        df = self._frame(f"select {', '.join(FIRST_PRINT_COLUMNS)}, created_at from release_first_prints")
        self.conn.commit()
        return [{**r, "created_at": created(r["created_at"])} for r in df.to_dict("records")]

    def first_prints_now(self) -> tuple[pd.Timestamp, list[dict]]:
        """(T, the first prints with created_at <= T), T the database clock read in the same statement: a freeze's
        boundary and exactly what it reads (the planner, 2026-12-03)."""
        cols = ", ".join(f"f.{c}" for c in FIRST_PRINT_COLUMNS)
        with self.conn.cursor() as cur:
            cur.execute(f"with t as (select now() as t) select t.t, {cols}, f.created_at from t "
                        "left join release_first_prints f on f.created_at <= t.t")
            got = cur.fetchall()
        self.conn.commit()
        keys = [*FIRST_PRINT_COLUMNS, "created_at"]
        rows = [dict(zip(keys, r[1:])) for r in got if r[1] is not None]
        return _utc(got[0][0]), [{**r, "created_at": created(r["created_at"])} for r in rows]

    def save_first_prints(self, rows: list[dict]) -> int:
        """Insert first prints, written once: a stored (series, release_date) is kept. Returns rows written."""
        n = 0
        with self.conn.cursor() as cur:
            for r in rows:
                cur.execute(f"insert into release_first_prints ({', '.join(FIRST_PRINT_COLUMNS)}) values "
                            "(%s, %s, %s, %s, %s) on conflict (series, release_date) do nothing",
                            (r["series"], pd.Timestamp(r["release_date"]).date(), pd.Timestamp(r["period"]).date(),
                             float(r["value"]), pd.Timestamp(r["vintage_date"]).date()))
                n += cur.rowcount
        self.conn.commit()
        return n

    def release_days(self, event_keys: list[str]) -> dict[str, set]:
        """The calendar's dates for each of `event_keys` (an event with none is absent)."""
        df = self._frame("select event_key, date from calendar_events where event_key = any(%s)", (list(event_keys),))
        self.conn.commit()
        return {k: set(pd.to_datetime(g["date"]).dt.normalize()) for k, g in df.groupby("event_key")}

    def nightly_unfinished(self, minutes: int = NIGHTLY_MINUTES) -> str | None:
        """The latest day saved (complete or not) in the last `minutes` whose pack has no library board yet: a Daily
        close that may be between its save and its boards step (which appends first prints), or None."""
        with self.conn.cursor() as cur:
            cur.execute("select b.date, b.updated_at from briefs b where b.pack_hash is not null "
                        "and b.updated_at > now() - make_interval(mins => %s) "
                        "and not exists (select 1 from library_board l where l.date = b.date "
                        "and l.pack_hash = b.pack_hash) order by b.updated_at desc limit 1", (int(minutes),))
            row = cur.fetchone()
        self.conn.commit()
        return None if row is None else (f"{row[0]} was saved at {_utc(row[1]).isoformat(timespec='seconds')} and "
                                         "has no library board yet")

    def month_spend(self, now=None) -> float:
        """What the writer spent this UTC month: the cost of every usage entry that ran this month."""
        if not self.has_brief_columns() or not self._spend_table("briefs"):   # not there: nothing spent through it
            return 0.0
        rows = self._query("select usage from briefs where usage is not null")   # a row a trading day
        return round(sum(_spent_this_month(r[0] if not isinstance(r[0], str) else json.loads(r[0]), now)
                         for r in rows), 6)

    def stored_briefs(self) -> list[dict]:
        """Every stored rendered brief: date, rendered, usage, status (read-only; for mca causes)."""
        if not self.has_brief_columns():
            return []
        with self.conn.cursor() as cur:   # a row a trading day
            cur.execute("select date, rendered, usage, status from briefs where rendered is not null order by date")
            rows = cur.fetchall()
        self.conn.rollback()
        load = lambda v: json.loads(v) if isinstance(v, str) else v
        return [{"date": str(d), "rendered": load(r), "usage": load(u) or [], "status": st} for d, r, u, st in rows]

    # Past-case research (casestudies.py), migration 20261130000700.
    def has_case_table(self) -> bool:
        cols = set(self._columns("case_studies"))
        self.conn.rollback()
        return {"ticker", "day", "research", "hindsight"} <= cols

    def _query(self, sql: str, args=()) -> list[tuple]:
        """A read in its own transaction, rolled back after it whether it worked or raised: an error (a missing
        grant, say) never leaves the connection aborted for the next statement."""
        try:
            with self.conn.cursor() as cur:
                cur.execute(sql, args)
                return cur.fetchall()
        finally:
            self.conn.rollback()

    def cases_done(self) -> set[tuple[str, str]]:
        if not self.has_case_table():
            return set()
        return {(t, str(d)) for t, d in self._query("select ticker, day from case_studies")}

    def case_research(self) -> dict[tuple[str, str], dict]:
        """Every stored case: research, sources, validator, when (read whole: one row per past case)."""
        if not self.has_case_table():
            return {}
        load = lambda v: json.loads(v) if isinstance(v, str) else v
        # superseded_at arrives with migration 20261201001000; until then no case is superseded.
        sup = "superseded_at" if "superseded_at" in self._columns("case_studies") else "null"
        rows = self._query("select ticker, day, research, sources, validator, research_version, researched_at, "
                           f"{sup} from case_studies")
        return {(t, str(d)): {"research": load(r), "sources": load(src), "validator": load(v), "research_version": rv,
                              "researched_at": str(at), "superseded_at": str(su) if su is not None else None}
                for t, d, r, src, v, rv, at, su in rows}

    def save_case(self, row: dict) -> None:
        """Insert one case's research. Written once: a case already stored is never updated (the reviewer,
        2026-11-30), and inserting it again raises."""
        cols = ["ticker", "day", "research", "sources", "model", "usage", "cost_usd", "validator",
                "research_version", "researched_at"]
        vals = [json.dumps(clean(row[c])) if c in ("research", "sources", "usage", "validator") else row[c]
                for c in cols]
        try:
            with self.conn.cursor() as cur:
                cur.execute(f"insert into case_studies ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})",
                            vals)
            self.conn.commit()
        except Exception:
            self.conn.rollback()
            raise

    def research_ledger(self, now=None, all_time: bool = False) -> list[dict]:
        """This month's research usage entries (run cases or episodes), over every day's row; all_time: every
        month's."""
        if not self.has_brief_columns() or not self._spend_table("briefs"):
            return []
        load = lambda v: json.loads(v) if isinstance(v, str) else v
        return [e for (u,) in self._query("select usage from briefs where usage is not null")
                for e in effective_usage(load(u))
                if e.get("run") in RESEARCH_RUNS and (all_time or _this_month(e.get("at"), now))]

    def research_spend(self, now=None) -> float:
        """This month's research cost as the research tables record it (case_studies, episodes, analogies)."""
        start = _utc(now).replace(day=1, hour=0, minute=0, second=0, microsecond=0, nanosecond=0)
        end = start + pd.offsets.MonthBegin(1)
        total = 0.0
        for table in ("case_studies", "episodes", "analogies"):
            if self._spend_table(table) and {"cost_usd", "researched_at"} <= set(self._columns(table)):
                total += float(self._query(f"select coalesce(sum(cost_usd), 0) from {table} "
                                           "where researched_at >= %s and researched_at < %s",
                                           (start.to_pydatetime(), end.to_pydatetime()))[0][0])
        return round(total, 6)

    def total_month_spend(self, now=None) -> float:
        return month_spend_parts(self, now)["total"]

    # The morning briefing (migration 20261209001600) and the owner's chat (migration 20261210001700). The jobs
    # read morning_usage and chat_usage as the tables' owner, as they read briefs; the browser has no grant on
    # either. Existence goes through _spend_table (to_regclass, so a role without grants is not told "absent",
    # the reviewer's G1), and the selects then raise for a role that cannot read every row: never $0.
    def has_morning_tables(self) -> bool:
        return self._spend_table("morning_briefs") and self._spend_table("morning_usage")

    def events_between(self, start, end) -> pd.DataFrame:
        """Every stored calendar row dated from `start` to `end` (inclusive), less each name's listing-day
        earnings rows (listing_cut)."""
        ev = self._frame(f"select id, {', '.join(EVENT_COLS)} from calendar_events where date between %s and %s",
                         (pd.Timestamp(start).date(), pd.Timestamp(end).date()))
        self.conn.rollback()
        return without_listing_rows(ev, self.listing_cut()).reset_index(drop=True)

    _MORNING_USAGE = "id, date, at, kind, gen, second_paid, reservation, cost_usd, entry"

    def _usage_rows(self, where: str = "", args=()) -> list[dict]:
        # In time order; at an equal time a reservation before what closes it (no insertion order is stored).
        rows = self._query(f"select {self._MORNING_USAGE} from morning_usage {where} "
                           "order by at, kind in ('settled', 'released'), id", args)
        return [{"id": str(i), "date": str(d), "at": a.isoformat(), "kind": k, "gen": g, "second_paid": sp,
                 "reservation": str(r) if r is not None else None, "cost_usd": float(c),
                 "entry": e if isinstance(e, dict) else json.loads(e)}
                for i, d, a, k, g, sp, r, c, e in rows]

    def record_morning_usage(self, row: dict) -> str:
        """Insert one morning_usage row in its own transaction; its id. gen is computed in the insert itself, so
        the trigger agrees with it: a reservation's is the date's released tries, a settle's or release's its
        reservation's, a code row's 0. A reservation that meets the lock raises MorningLockHeld."""
        import psycopg

        kind, day = row["kind"], pd.Timestamp(row["date"]).date()
        if kind == "reserved":
            gen = ("(select count(*) from morning_usage u join morning_usage res on res.id = u.reservation "
                   "where u.date = %(date)s and u.kind = 'released' and not res.second_paid)")
        elif kind in ("settled", "released"):
            gen = "(select gen from morning_usage where id = %(reservation)s)"
        else:
            gen = "0"
        args = {"date": day, "kind": kind, "second_paid": bool(row.get("second_paid")),
                "reservation": row.get("reservation"), "cost_usd": round(float(row.get("cost_usd") or 0), 6),
                "entry": json.dumps(clean(row.get("entry") or {})),
                "at": pd.Timestamp(row.get("at") or pd.Timestamp.now(tz="UTC")).floor("us").to_pydatetime()}
        try:
            with self.conn.cursor() as cur:
                cur.execute("insert into morning_usage (date, at, kind, gen, second_paid, reservation, cost_usd, entry) "
                            f"values (%(date)s, %(at)s, %(kind)s, coalesce({gen}, 0), %(second_paid)s, %(reservation)s, "
                            "%(cost_usd)s, %(entry)s::jsonb) returning id", args)
                rid = cur.fetchone()[0]
            self.conn.commit()
        except psycopg.errors.UniqueViolation as e:
            self.conn.rollback()
            if "morning_one_paid" in str(e):
                raise MorningLockHeld(f"a paid morning run already holds {day}") from e
            raise
        except Exception:
            self.conn.rollback()
            raise
        return str(rid)

    def morning_state(self, day) -> dict:
        """{edition: {status, written_by, reason, render, saved_at} or None, usage: the date's rows in order}."""
        d = pd.Timestamp(day).date()
        ed = self._query("select status, written_by, reason, render, saved_at from morning_briefs where date = %s", (d,))
        edition = None
        if ed:
            st, wb, rs, r, at = ed[0]
            edition = {"status": st, "written_by": wb, "reason": rs,
                       "render": r if isinstance(r, dict) else json.loads(r), "saved_at": at.isoformat()}
        return {"edition": edition, "usage": self._usage_rows("where date = %s", (d,))}

    def save_morning(self, day, render: dict, draft: dict | None, basis_date, basis_pack_hash: str | None) -> bool:
        """Upsert the date's edition in one statement; its columns are the render's own fields (migration 1600's
        mirror checks refuse any disagreement). The update's own condition keeps a withheld edition, and a model
        edition against code's (morning_keeps), as the row stands at the write, not as a run read it before its
        calls: False when it kept the stored edition."""
        args = (pd.Timestamp(day).date(), render["status"], render["written_by"],
                (render.get("fallback") or {}).get("reason"), render["version"], pd.Timestamp(basis_date).date(),
                basis_pack_hash, json.dumps(clean(render)), json.dumps(clean(draft)) if draft is not None else None)
        try:
            with self.conn.cursor() as cur:
                cur.execute("insert into morning_briefs (date, status, written_by, reason, version, basis_date, "
                            "basis_pack_hash, render, draft) values (%s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb) "
                            "on conflict (date) do update set status = excluded.status, written_by = excluded.written_by, "
                            "reason = excluded.reason, version = excluded.version, basis_date = excluded.basis_date, "
                            "basis_pack_hash = excluded.basis_pack_hash, render = excluded.render, "
                            "draft = excluded.draft, saved_at = now() "
                            "where morning_briefs.status <> 'withheld' "
                            "and not (morning_briefs.written_by = 'model' and excluded.written_by = 'code')", args)
                n = cur.rowcount
            self.conn.commit()
        except Exception:
            self.conn.rollback()
            raise
        return n == 1

    def withhold_morning(self, day) -> bool:
        """Set the date's stored edition to withheld: migration 1600's own statement, both fields in one update and
        nothing else. False, writing nothing, when none is stored or it is withheld already."""
        try:
            with self.conn.cursor() as cur:
                cur.execute("update morning_briefs set status = 'withheld', "
                            "render = jsonb_set(render, '{status}', '\"withheld\"') "
                            "where date = %s and status <> 'withheld'", (pd.Timestamp(day).date(),))
                n = cur.rowcount
            self.conn.commit()
        except Exception:
            self.conn.rollback()
            raise
        return n == 1

    def morning_spend(self, now=None) -> float:
        """This UTC month's morning spend (morning_month); 0 before migration 1600 is applied."""
        if not self.has_morning_tables():
            return 0.0
        start = _utc(now).replace(day=1, hour=0, minute=0, second=0, microsecond=0, nanosecond=0)
        # A reservation from late last month closed this month is read whole: the rows of the last 40 days.
        rows = self._usage_rows("where at >= %s", ((start - pd.Timedelta(days=40)).to_pydatetime(),))
        return morning_month(rows, now)

    def morning_rows(self) -> list[dict]:
        """Every morning_usage row, in time order. Raises for a role that may be shown only some (_spend_table)."""
        self._spend_table("morning_usage")
        return self._usage_rows()

    def withheld_mornings(self) -> list[dict]:
        """{date, written_by, render} of every withheld edition; raises as morning_rows does."""
        self._spend_table("morning_briefs")
        rows = self._query("select date, written_by, render from morning_briefs where status = 'withheld' order by date")
        return [{"date": str(d), "written_by": w, "render": r if isinstance(r, dict) else json.loads(r)}
                for d, w, r in rows]

    def has_chat_tables(self) -> bool:
        return self._spend_table("chat_usage")

    def chat_spend(self, now=None) -> float:
        """This UTC month's chat spend (chat_month); 0 before migration 1700 is applied. The rows of the last 40
        days before the month are read, as morning_spend reads its own, and so does month_spend_usd() in SQL."""
        if not self.has_chat_tables():
            return 0.0
        start = _utc(now).replace(day=1, hour=0, minute=0, second=0, microsecond=0, nanosecond=0)
        rows = self._query("select id, at, kind, reservation, cost_usd from chat_usage where at >= %s "
                           "order by at, kind in ('settled', 'released'), id",
                           ((start - pd.Timedelta(days=40)).to_pydatetime(),))
        return chat_month([{"id": str(i), "at": a.isoformat(), "kind": k,
                            "reservation": str(r) if r is not None else None, "cost_usd": float(c)}
                           for i, a, k, r, c in rows], now)

    def save_brief(self, date, draft: dict, usage: dict | None = None, source_dates=None,
                   searched_urls=None, passages=None, verified=None) -> dict:
        """Render and validate `draft` against the stored pack for `date` and store all of it at once.

        draft, rendered, text_final and validator come from one render of the
        pack in the row, so they cannot disagree. Status: validated or rejected.
        `usage` (one writer run: written_by, cost, tokens ...) is appended to the
        row's usage list, never replacing it. Returns the validator's findings. `passages`: the research's
        cited passages, which a brief-draft/5 consensus is checked against; the page's values for each
        explainer (consensus.recompute) are stored in the render. `verified`: the independent check's answers
        (verify.run) for a brief-draft/5 draft, applied to the findings (verify.apply); without them every sourced
        claim is dropped and every written explainer withheld (fail closed).
        """
        from .brief import render, validate

        if not self.has_brief_columns():
            raise RuntimeError("briefs.draft / rendered / pack_hash are missing: apply migration 20261129000400 first")
        instruments = self.instruments()  # company names typed by hand count as names (attribution.py)
        try:
            with self.conn.cursor() as cur:
                cur.execute("select data_pack, pack_hash from briefs where date = %s for update", (date,))
                row = cur.fetchone()
                if not row:
                    raise KeyError(f"no data pack stored for {date}")
                if row[1] is None:
                    raise RuntimeError(_NO_HASH.format(d=date))
                pack = row[0] if isinstance(row[0], dict) else json.loads(row[0])
                r = render(draft, pack, pack_hash=row[1], source_dates=source_dates)  # the stored hash, not a fresh one
                v = _verified(validate(draft, pack, r, instruments=instruments, searched_urls=searched_urls,
                                       passages=passages), r, pack, verified)
                cur.execute("update briefs set draft = %s, rendered = %s, text_final = %s, validator = %s, status = %s, "
                            "usage = coalesce(usage, '[]'::jsonb) || %s::jsonb, updated_at = now() where date = %s",
                            (json.dumps(draft), json.dumps(clean(_rendered(r, pack, v))), r.text(), json.dumps(clean(v)),
                             "validated" if v["ok"] else "rejected", json.dumps(clean([usage] if usage else [])),
                             date))
            self.conn.commit()
        except Exception:
            self.conn.rollback()  # never leave the row locked
            raise
        return v


def _verified(v: dict, r, pack: dict, verified: dict | None) -> dict:
    """brief-draft/5: the validator's findings with the independent check's answers applied (verify.apply)."""
    if r.explainers is None:
        return v
    from .brief import verify

    return verify.apply(v, verified, pack, [e["event"] for e in r.explainers])


def _rendered(r, pack: dict, v: dict) -> dict:
    """The render as stored. brief-draft/5: each explainer carries `code`, the page's values recomputed against a
    consensus the validator accepted, or the pack's own (consensus.recompute)."""
    d = r.to_dict()
    if r.explainers is None:
        return d
    from .brief import consensus

    return consensus.recompute(d, pack, v.get("sourced"), v.get("withheld_explainers"))


def open_store(database_url: str | None, cache_dir: str | Path) -> Store:
    return PgStore(database_url) if database_url else CacheStore(cache_dir)
