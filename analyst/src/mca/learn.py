"""Scores what the owner wrote (migration 20261129000500): market views, and principles' history and forward
records. Runs after the day is saved and its brief written (`mca learn`, a step of the Daily close workflow).

Does nothing, and says so, while the migration is not applied or app_owner is empty. Reads and writes only the
owner's rows. Every value it writes is written once: the migration's triggers refuse a second write, so a
re-run only fills what is still empty.

- market_views: start_date and closes_at (clock.first_close_after, clock.sessions_after) as soon as a view
  exists; then, once the close of closes_at is in the stored prices, the move from the close of start_date
  (% return; for over/under, the instrument's return minus the benchmark's, in percentage points) and hit.
  A view whose prices are still missing VOID_AFTER sessions after closes_at is voided, with the reason.
- principles.in_sample: history_test as of the last close at or before created_at, once. A spec the test
  refuses is recorded as {"error": ...}: the spec cannot change, so neither can the verdict.
- predictions (kind "market"): a forward trigger for each day after created_at's last close on which the
  conditions held, at least min_gap (default: horizon) sessions apart, for principles not retired and not
  superseded. Scored like a view once due_date has closed.
"""

from __future__ import annotations

import json
from datetime import date

import pandas as pd

from . import clock
from .panel import Panel
from .stats import history_test
from .stats.types import clean

VOID_AFTER = 5   # sessions past the due close with no price for it: void


def owner(conn) -> tuple[str | None, str | None]:
    """The owner's user id, or None and why nothing is scored."""
    with conn.cursor() as cur:
        cur.execute("select to_regclass('public.market_views'), to_regclass('public.app_owner')")
        if not all(cur.fetchone()):
            return None, "migration 20261129000500 is not applied: nothing scored"
        cur.execute("select user_id::text from app_owner")
        row = cur.fetchone()
    if not row:
        return None, "app_owner is empty: nothing scored until the owner sets it (analyst/schema/README.md)"
    return row[0], None


def _close(p: Panel, ticker: str, day) -> float | None:
    if not p.has(ticker):
        return None
    v = p.close[ticker].get(pd.Timestamp(day))
    return None if v is None or pd.isna(v) else float(v)


def move(p: Panel, target: str, benchmark: str | None, start, end) -> tuple[float | None, dict]:
    """% return of target from the close of `start` to the close of `end`, less the benchmark's when given,
    with the values used; or None and why."""
    out: dict = {"units": "%" if not benchmark else "percentage points (target minus benchmark)"}
    total = 0.0
    for name, t, sign in (("target", target, 1), ("benchmark", benchmark, -1)):
        if not t:
            continue
        if not p.has(t):
            return None, {"void": f"no price history for {t}: views are scored on traded instruments"}
        a, b = _close(p, t, start), _close(p, t, end)
        if a is None or b is None:
            return None, {"missing": f"no close for {t} on {start if a is None else end}"}
        r = (b / a - 1) * 100
        out[name] = {"ticker": t, "start_close": a, "end_close": b, "return_pct": r}
        total += sign * r
    return total, out


def _hit(direction: str, m: float) -> bool:
    return m > 0 if direction in ("up", "over") else m < 0


def _overdue(p: Panel, due) -> bool:
    """VOID_AFTER sessions have closed after `due` with its price still missing."""
    return clock.sessions_after(due, VOID_AFTER) <= p.last_date().date()


def _views(cur, p: Panel, uid: str, now) -> dict:
    n = {"dated": 0, "scored": 0, "void": 0, "waiting": 0}
    cur.execute("select id, created_at, horizon from market_views where user_id = %s and start_date is null", (uid,))
    for vid, created, h in cur.fetchall():
        start = clock.first_close_after(created)
        cur.execute("update market_views set start_date = %s, closes_at = %s where id = %s",
                    (start, clock.sessions_after(start, h), vid))
        n["dated"] += 1
    last = p.last_date().date()
    cur.execute("select id, instrument, benchmark, direction, start_date, closes_at from market_views "
                "where user_id = %s and scored_at is null and closes_at <= %s order by id", (uid, last))
    for vid, inst, bench, direction, start, end in cur.fetchall():
        m, outcome = move(p, inst, bench, start, end)
        if m is None and "void" not in outcome and not _overdue(p, end):
            n["waiting"] += 1
            continue
        hit = None if m is None else _hit(direction, m)
        cur.execute("update market_views set move = %s, hit = %s, outcome = %s, scored_at = %s where id = %s",
                    (m, hit, json.dumps(clean(outcome)), now, vid))
        n["scored" if m is not None else "void"] += 1
    return n


def _asof(created) -> date:
    """The last close at or before `created`."""
    return clock.previous_trading_day(clock.first_close_after(created))


def _in_sample(cur, p: Panel, uid: str, labels, now) -> dict:
    n = {"scored": 0, "refused": 0, "waiting": 0}
    cur.execute("select id, created_at, test_spec from principles where user_id = %s and in_sample is null "
                "and test_spec is not null order by id", (uid,))
    for pid, created, spec in cur.fetchall():
        asof = pd.Timestamp(_asof(created))
        if asof > p.last_date():
            n["waiting"] += 1
            continue
        asof = p.dates[p.dates <= asof][-1]           # a day the market closed and the panel did not
        try:
            res = history_test.run(p, spec, asof, labels=labels if history_test.uses_labels(spec) else None)
            n["scored"] += 1
        except (history_test.SpecError, KeyError, TypeError) as e:
            res = {"error": str(e)[:300], "asof": asof.date().isoformat()}
            n["refused"] += 1
        cur.execute("update principles set in_sample = %s where id = %s",
                    (json.dumps(clean({**res, "computed_at": pd.Timestamp(now).isoformat()})), pid))
    return n


def _new_triggers(p: Panel, days: pd.DatetimeIndex, first: date, existing: set[date], gap: int) -> list[date]:
    """Condition days from `first` on, kept at least `gap` sessions from every trigger kept before (existing
    triggers always stay: predictions are never removed)."""
    pos = {d.date(): i for i, d in enumerate(p.dates)}
    cands = {d.date() for d in days if d.date() >= first}
    kept, new = sorted(d for d in existing if d in pos), []
    for d in sorted(cands - existing):
        i = pos[d]
        if all(abs(i - pos[k]) >= max(gap, 1) for k in kept):
            kept.append(d)
            new.append(d)
    return new


def _predictions(cur, p: Panel, uid: str, labels, now) -> dict:
    n = {"added": 0, "scored": 0, "void": 0, "waiting": 0, "refused": 0}
    cur.execute("select p.id, p.created_at, p.test_spec from principles p where p.user_id = %s "
                "and p.test_spec is not null and p.status <> 'retired' "
                "and not exists (select 1 from principles q where q.supersedes_id = p.id) order by p.id", (uid,))
    for pid, created, spec in cur.fetchall():
        try:
            spec = history_test.validate(dict(spec))
            days = history_test.condition_days(p, spec, labels if history_test.uses_labels(spec) else None)
        except (history_test.SpecError, KeyError, TypeError):
            n["refused"] += 1
            continue
        cur.execute("select trigger_date from predictions where principle_id = %s and kind = 'market'", (pid,))
        existing = {r[0] for r in cur.fetchall()}
        h = spec["horizon"]
        for d in _new_triggers(p, days, clock.first_close_after(created), existing, spec.get("min_gap", h)):
            cur.execute("insert into predictions (user_id, principle_id, kind, trigger_date, due_date, spec) "
                        "values (%s, %s, 'market', %s, %s, %s) on conflict do nothing",
                        (uid, pid, d, clock.sessions_after(d, h), json.dumps(spec)))
            n["added"] += cur.rowcount
    last = p.last_date().date()
    cur.execute("select id, trigger_date, due_date, spec from predictions where user_id = %s and kind = 'market' "
                "and status = 'open' and due_date <= %s order by id", (uid, last))
    for prid, trig, due, spec in cur.fetchall():
        m, outcome = move(p, spec["target"], spec.get("benchmark"), trig, due)
        if m is None and "void" not in outcome and not _overdue(p, due):
            n["waiting"] += 1
            continue
        if m is None:
            cur.execute("update predictions set status = 'void', scored_at = %s where id = %s", (now, prid))
            n["void"] += 1
        else:
            cur.execute("update predictions set outcome_value = %s, hit = %s, status = 'scored', scored_at = %s "
                        "where id = %s", (m, _hit(spec["expect"], m), now, prid))
            n["scored"] += 1
    return n


def run(conn, panel: Panel, labels: list[dict] | None, now=None, write: bool = True) -> dict:
    """Score everything due, in one transaction (rolled back when `write` is false). Returns counts."""
    now = pd.Timestamp(now) if now is not None else pd.Timestamp.now(tz="UTC")
    uid, why = owner(conn)
    if uid is None:
        conn.rollback()
        return {"action": "none", "note": why}
    try:
        with conn.cursor() as cur:
            out = {"action": "scored" if write else "dry_run", "through": panel.last_date().date().isoformat(),
                   "views": _views(cur, panel, uid, now),
                   "in_sample": _in_sample(cur, panel, uid, labels, now),
                   "predictions": _predictions(cur, panel, uid, labels, now)}
    except Exception:
        conn.rollback()
        raise
    if write:
        conn.commit()
    else:
        conn.rollback()
    return out
