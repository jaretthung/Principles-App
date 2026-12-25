"""What code knows on an edition's morning, from the store only (no network): the morning pack.

The basis is the last trading day before the edition's date that is saved complete. When the newest one is not
saved yet (a late Daily close), the edition says so in markets.note and uses the older basis; it never waits (the
planner's Q9). The markets rows are the basis pack's display.glance rows, verbatim.

The agenda is the edition's date on a trading day; on a closed day it is the next trading day (is_today false). Its
items are the stored calendar rows for that day (store.events_between): releases, company results and the FOMC,
each as stored. agenda.next lists the NEXT_DAYS trading days after agenda.day, one line each, written by code.

cut is the close of the last session before the edition's date (16:00 New York, 13:00 on a half day): every
freshness rule reads it.
"""

from __future__ import annotations

import math
from datetime import date, datetime, timedelta
from pathlib import Path

import pandas as pd
import tomllib

from .. import clock
from ..explainers import slug, when_words
from ..stats.earnings import source_info
from . import contract as C

LIBRARY = Path(__file__).resolve().parent.parent / "library.toml"
BASIS_LOOKBACK = 10   # trading days searched back for a saved-complete close; none: no edition
NO_EVENTS = "No scheduled releases stored."


class NoBasis(RuntimeError):
    """No trading day in the lookback is saved complete: there is no close to show, so no edition is written."""


def holiday_name(day) -> str | None:
    """The NYSE holiday `day` is, by the rules clock.nyse_holidays uses; None for a trading day or a weekend.
    A one-off closure (clock.SPECIAL_CLOSURES) is "a special closure"."""
    d = pd.Timestamp(day).date()
    if d.weekday() >= 5 or clock.is_trading_day(d):
        return None
    y = d.year
    names = {
        clock._observed(date(y, 1, 1)): "New Year's Day",
        clock._nth_weekday(y, 1, 0, 3): "Martin Luther King Jr. Day",
        clock._nth_weekday(y, 2, 0, 3): "Washington's Birthday",
        clock._easter(y) - timedelta(days=2): "Good Friday",
        clock._nth_weekday(y, 5, 0, -1): "Memorial Day",
        clock._observed(date(y, 6, 19)): "Juneteenth",
        clock._observed(date(y, 7, 4)): "Independence Day",
        clock._nth_weekday(y, 9, 0, 1): "Labor Day",
        clock._thanksgiving(y): "Thanksgiving Day",
        clock._observed(date(y, 12, 25)): "Christmas Day",
    }
    # New Year's Day on a Saturday is not observed on the Friday before (clock.nyse_holidays), so a December 31
    # closure is never New Year's Day: names holds only year y's own dates.
    return names.get(d, "a special closure")


def closed_info(day) -> dict | None:
    """null on a trading day, else {reason, holiday_name, text} (contract.CLOSED_TEXT)."""
    d = pd.Timestamp(day).date()
    if clock.is_trading_day(d):
        return None
    if d.weekday() >= 5:
        return {"reason": "weekend", "holiday_name": None, "text": C.CLOSED_TEXT["weekend"]}
    name = holiday_name(d)
    return {"reason": "holiday", "holiday_name": name, "text": C.CLOSED_TEXT["holiday"].format(name=name)}


def cut_for(day) -> pd.Timestamp:
    """The close of the last session before `day`, New York time with its offset."""
    prev = clock.previous_trading_day(day)
    c = clock.session_close(prev)
    return pd.Timestamp(datetime.combine(prev, c)).tz_localize(clock.EASTERN)


def iso_ny(t) -> str:
    return pd.Timestamp(t).tz_convert(clock.EASTERN).isoformat(timespec="seconds")


def find_basis(store, day) -> tuple[str, str | None]:
    """(basis date, note): the newest trading day before `day` saved complete, and, when that is not the newest
    trading day before `day`, the note saying which closes are not saved yet."""
    newest = clock.previous_trading_day(day)
    d, skipped = newest, []
    for _ in range(BASIS_LOOKBACK):
        if store.day_status(d) == "complete":
            break
        skipped.append(d)
        d = clock.previous_trading_day(d)
    else:
        raise NoBasis(f"no trading day in the {BASIS_LOOKBACK} before {pd.Timestamp(day).date()} is saved complete")
    if not skipped:
        return d.isoformat(), None
    wd = pd.Timestamp(d).day_name()
    if len(skipped) == 1:
        s = skipped[0]
        note = f"{pd.Timestamp(s).day_name()}'s close ({s.isoformat()}) is not saved yet, so this is {wd}'s."
    else:
        note = f"The closes after {wd} ({d.isoformat()}) are not saved yet, so this is {wd}'s."
    return d.isoformat(), note


def library() -> list[dict]:
    """Every principle as the library stores it: id, version, statement."""
    return [{"id": p["id"], "version": p["version"], "statement": p["statement"]}
            for p in tomllib.loads(LIBRARY.read_text())["principle"]]


def _num(x) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def _str(x) -> str | None:
    return x.strip() if isinstance(x, str) and x.strip() else None


def kind_of(event_key: str) -> str:
    k = str(event_key)
    return "earnings" if k.startswith("EARNINGS:") else "other" if k.startswith("FOMC") else "release"


def agenda_item(e: dict, day) -> dict:
    """One stored calendar row as an agenda item. An earnings row's time_et is bmo/amc (earnings_timing) or a
    clock time; Finnhub's "during market hours" (stored as 12:00) is no time at all. Only an earnings row has an
    expectation: the stored EPS estimate, labelled by its source as the events page labels it. A release's stored
    row has no expected figure (FRED gives none), so its expectation is null: code never presents its simple
    stand-in here."""
    kind = kind_of(e.get("event_key"))
    t = _str(e.get("time_et"))
    timing = None
    if kind == "earnings":
        if t in C.EARNINGS_TIMING:
            timing, t = C.EARNINGS_TIMING[t], None
        elif t == "12:00":
            t = None
    if t is not None and not C._HHMM.match(t):
        t = None
    exp = None
    v = _num(e.get("expected"))
    if kind == "earnings" and v is not None:
        exp = {"value": v, "unit": C.EPS_UNIT, "basis": "provider_estimate",
               "basis_label": source_info(e.get("source"))["estimate_note"], "text": C.expectation_text(v, C.EPS_UNIT)}
    return {"key": slug(e["event_key"], day), "name": _str(e.get("name")) or str(e["event_key"]), "time_et": t,
            "kind": kind, "earnings_timing": timing, "expectation": exp}


def _items(events: pd.DataFrame, day) -> list[dict]:
    if events is None or events.empty:
        return []
    d = pd.Timestamp(day).normalize()
    rows = events[pd.to_datetime(events["date"]).dt.normalize() == d]
    rows = rows.astype(object).where(rows.notna(), None).to_dict("records")
    items = [agenda_item(e, day) for e in rows]
    seen, out = set(), []
    for i in sorted(items, key=lambda i: (i["time_et"] is None, i["time_et"] or "", i["name"])):
        if i["key"] not in seen:
            seen.add(i["key"])
            out.append(i)
    return out


def next_line(items: list[dict]) -> str:
    """One day of agenda.next in code's words: the releases and the FOMC by time, then the count of company
    results. A time reads as the page shows the calendar rows' ("8:30 a.m. ET")."""
    if not items:
        return NO_EVENTS
    by_time: dict[str | None, list[str]] = {}
    for i in items:
        if i["kind"] != "earnings":
            by_time.setdefault(i["time_et"], []).append(i["name"])
    parts = []
    for t, names in sorted(by_time.items(), key=lambda kv: (kv[0] is None, kv[0] or "")):
        joined = names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]
        parts.append(f"{joined} at {when_words(t, 'release')}" if t else joined)
    n = sum(1 for i in items if i["kind"] == "earnings")
    if n:
        parts.append(f"{n} company {'result' if n == 1 else 'results'}")
    return "; ".join(parts) + "."


def day_label(day) -> str:
    t = pd.Timestamp(day)
    return f"{t.day_name()} {t.strftime('%b')} {t.day}"


def agenda(store, day) -> dict:
    """The agenda for an edition dated `day` (see the module docstring)."""
    d = pd.Timestamp(day).date()
    trading = clock.is_trading_day(d)
    aday = d if trading else clock.sessions_after(d, 1)
    nxt = [clock.sessions_after(aday, k) for k in range(1, C.NEXT_DAYS[trading] + 1)]
    ev = store.events_between(aday, nxt[-1])
    return {"day": aday.isoformat(), "is_today": trading, "items": _items(ev, aday),
            "next": [{"day": n.isoformat(), "label": day_label(n), "text": next_line(_items(ev, n))} for n in nxt]}


def build(store, day, now) -> dict:
    """The morning pack for the edition dated `day`, written at `now`. Raises NoBasis when no close is saved."""
    d = pd.Timestamp(day).date()
    basis, note = find_basis(store, d)
    bp = store.load_pack(basis) or {}
    state = store.brief_state(basis)
    rows = ((bp.get("display") or {}).get("glance") or {}).get("rows") or []
    return {
        "date": d.isoformat(),
        "written_at": iso_ny(now),
        "written_at_et": pd.Timestamp(now).tz_convert(clock.EASTERN).strftime("%H:%M") + " ET",
        "cut": iso_ny(cut_for(d)),
        "trading_day": clock.is_trading_day(d),
        "closed": closed_info(d),
        "basis_date": basis,
        "basis_pack_hash": store.stored_pack_hash(basis),
        "day_brief_exists": bool(state and state.get("rendered")),
        "markets": {"basis_date": basis, "basis_label": C.basis_label(basis), "rows": rows, "note": note},
        "agenda": agenda(store, d),
        "principles": library(),
        # For the research and write prompts only: the basis day's verdict and its cards' names, as stored.
        "basis_verdict": bp.get("verdict"),
        "basis_cards": [c.get("display") or c.get("ticker") for c in bp.get("cards") or [] if isinstance(c, dict)],
    }
