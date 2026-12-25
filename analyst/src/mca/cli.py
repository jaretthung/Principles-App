"""Command line: `mca <command>`. Run `mca -h` for the list."""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import re
import sys
from datetime import timedelta
from pathlib import Path

import pandas as pd

from . import config, jobs
from .pipeline import run_day
from .report import render
from .stats import history_test
from .stats.types import CHECK_LABELS, clean
from .store import CacheStore, open_store

ROOT = Path(__file__).resolve().parents[3]


def _store(s: config.Settings):
    return open_store(s.database_url, s.cache_dir)


def cmd_demo(a, s):
    from .synthetic import make_panel

    panel, plants = make_panel()
    day = pd.Timestamp(a.date) if a.date else plants.chip_crash
    print("SYNTHETIC DATA: a made-up market with planted shocks, for checking the engine.\n")
    print(render(run_day(panel, day, s)))
    return 0


def cmd_bootstrap(a, s):
    jobs.bootstrap(s, _store(s), years=a.years, tickers=a.tickers.split(",") if a.tickers else None)
    return 0


def cmd_run(a, s, env=os.environ):
    """With --date and --skip-if-saved (the gate's catch-up), writes saved_before=true|false to GITHUB_OUTPUT:
    the workflow then does nothing more for a day an earlier run saved complete."""
    day = pd.Timestamp(a.date).date() if a.date else None
    store = _store(s)
    if day is not None and a.skip_if_saved and env.get("GITHUB_OUTPUT"):
        before = store.day_status(day) == "complete"
        with open(env["GITHUB_OUTPUT"], "a") as f:
            f.write(f"saved_before={'true' if before else 'false'}\n")
    return jobs.run_daily(s, store, day, Path(a.reports), skip_if_saved=a.skip_if_saved, final=a.final)


def cmd_watchdog(a, s):
    from .brief import nightly

    return jobs.watchdog(_store(s), late_final=a.late_final, briefs=nightly.enabled())


def cmd_analyse(a, s):
    """Recompute a stored day from stored data and save it. A day stored complete is saved only when the pack is the
    same by value (a missing hash is filled); otherwise nothing is written, what differs is printed, exit 1."""
    from .store import ResaveRefused

    try:
        jobs.analyse(s, _store(s), pd.Timestamp(a.date), Path(a.reports))
    except ResaveRefused as e:
        print(f"::error::{e}")
        return 1
    return 0


def cmd_replay(a, s):
    store = _store(s)
    panel = store.load_panel()
    known = a.dates or list(jobs.KNOWN_DAYS)
    if a.compare_benchmark:
        from .data import fred

        jobs.compare_benchmark(panel, known, fred.series("SP500", s.fred_key), s)
        return 0
    dull = [d.date().isoformat() for d in jobs.dull_days(panel, a.dull)] if a.dull else []
    out = Path(a.reports)
    out.mkdir(parents=True, exist_ok=True)
    rows, bench_lines = [], []
    for d in known + dull:
        ts = pd.Timestamp(d)
        if ts not in panel.dates:
            print(f"{d}: not a trading day in the stored history")
            continue
        res = run_day(panel, ts, s)
        (out / f"replay-{d}.txt").write_text(render(res))
        (out / f"replay-{d}.json").write_text(json.dumps(res.data_pack(), indent=1))
        kind = "dull" if d in dull else ("known" if d in jobs.KNOWN_DAYS else "asked")
        # A known day must stand out. A single dull day may be "busy" by chance (with ~5 flags
        # expected, 10 or more turn up about 4% of the time); it must not be "unusual".
        # Any other date asked for is just reported: there is no expected verdict to hold it to.
        if kind == "asked":
            gate = "-"
        else:
            ok = res.chance.verdict == "unusual" if kind == "known" else res.chance.verdict != "unusual"
            gate = "PASS" if ok else "CHECK"
        rows.append((d, kind, res.chance.flags, res.chance.expected, res.chance.verdict, gate,
                     ", ".join(c["subject"] for c in res.cards[:4]), res.benchmark.get("state_today", "?")))
        bench_lines += [f"  {d}: {line}" for line in res.benchmark.get("lines", []) if f" on {d} (" in line]
    print(f"{'date':<11} {'kind':<6} {'flags':>5} {'chance':>6}  {'verdict':<8} {'gate':<5} {'bench day':<9} top cards")
    for d, k, f, e, v, g, top, b in rows:
        print(f"{d:<11} {k:<6} {f:>5} {e:>6.1f}  {v:<8} {g:<5} {b:<9} {top}")
    if bench_lines:
        print("\nbenchmark gaps on the replayed days (reported, not corrected):")
        print("\n".join(bench_lines))
    calm = [r for r in rows if r[1] == "dull"]
    calibrated = True
    if calm:
        # The real test of the 1% false-alarm rate: over ordinary days, flags average what chance predicts.
        got = sum(r[2] for r in calm) / len(calm)
        exp = sum(r[3] for r in calm) / len(calm)
        calibrated = got <= 1.5 * exp + 1
        print(f"\ndull days: {got:.1f} flags on average, {exp:.1f} expected by chance: "
              + ("PASS" if calibrated else "CHECK (more false alarms than the thresholds promise)"))
    print(f"\nReports written to {out}/replay-*.txt")
    return 0 if calibrated and all(r[5] != "CHECK" for r in rows) else 1


def cmd_calibrate(a, s):
    import time

    from . import calibration

    panel = _store(s).load_panel()
    dates = list(panel.dates[-a.days:])
    known = [pd.Timestamp(d) for d in jobs.KNOWN_DAYS if pd.Timestamp(d) in panel.dates]
    t0 = time.perf_counter()
    print(f"scoring {len(dates)} days ({dates[0].date()} to {dates[-1].date()}) and {len(known)} known days, "
          f"{a.workers or 'all'} workers")
    rows = calibration.score_days(panel, dates, s, a.workers or None)
    known_rows = calibration.score_days(panel, known, s, 1, log_fn=lambda *_: None)
    print(f"scored in {(time.perf_counter() - t0) / 60:.1f} minutes")
    rep = calibration.report(rows, known_rows, holdout=a.holdout)
    text = calibration.render(rep)
    print("\n" + text)
    out = Path(a.reports)
    out.mkdir(parents=True, exist_ok=True)
    (out / "calibration.txt").write_text(text)
    (out / "calibration.json").write_text(json.dumps({"report": clean(rep), "days": rows, "known": known_rows}, indent=1))
    if a.detail:
        t1 = time.perf_counter()
        ow = calibration.own_way_variants(panel, dates, s)
        print(f"own_way variants in {(time.perf_counter() - t1) / 60:.1f} minutes")
        det = calibration.detail_report(rows, known_rows, holdout=a.holdout)
        text = calibration.render_detail(det, ow)
        print("\n" + text)
        (out / "calibration-detail.txt").write_text(text)
        (out / "calibration-detail.json").write_text(json.dumps(clean({"detail": det, "own_way": ow}), indent=1))
    return 0


def cmd_gdelt(a, s):
    """Read-only GDELT probe; stores nothing. First the static GKG files (lastupdate.txt and the one GKG file it
    names: status, sizes, seconds, topic matches, daily cost), then a few spaced DOC API timeline requests,
    stopping at GDELT's rate notice. Exit 1 if the GKG file could not be fetched and read."""
    import time as _time

    from .data import gdelt, gkg_probe, http

    print("== static files (data.gdeltproject.org)")
    files = gkg_probe.probe(http.session(), gdelt.TOPICS)
    print("== DOC API (api.gdeltproject.org)")

    qs = [("tariffs, as configured", gdelt.TOPICS["tariffs"]),
          ("tariffs, OR in parentheses", f"({gdelt.TOPICS['tariffs']})"),
          ("inflation, no OR", gdelt.TOPICS["inflation"]),
          ("all topics in one query", "(" + " OR ".join(f"({q})" if " OR " in q else q
                                                        for q in gdelt.TOPICS.values()) + ")")]
    print(f"{len(gdelt.TOPICS)} topics; queries with an OR: "
          f"{', '.join(k for k, q in gdelt.TOPICS.items() if ' OR ' in q) or 'none'}")
    for i, (label, q) in enumerate(qs):
        if i:
            _time.sleep(a.gap)
        t0 = _time.monotonic()
        try:
            r = http.session().get(gdelt.URL, params={"query": q, "mode": "timelinevol", "format": "json",
                                                      "timespan": "3months"}, timeout=60)
            body = r.text.strip().replace("\n", " ")
            kind = "JSON" if body.startswith("{") else "text"
            print(f"{label}: HTTP {r.status_code}, {kind}, {len(body)} chars, {_time.monotonic() - t0:.1f}s: "
                  f"{gkg_probe.redact(body)[:160]!r}")
            if kind == "text" and gdelt.RATE_NOTICE.search(body):
                print("  GDELT's rate notice: no further DOC API request")
                break
        except Exception as e:  # noqa: BLE001 - a probe reports every failure
            print(f"{label}: {type(e).__name__}: {gkg_probe.redact(str(e))[:160]}")
    return files


def cmd_bulkcheck(a, s):
    """Read-only: which stored US names have no row for the day in EODHD's bulk file, and do the
    non-US instruments have a row by history? Prints the denominators, every missing name with what it
    looks like, and the stored event_reactions r_30m count. Writes nothing. Exit 1 if an in-universe
    name or a current S&P 500 member is missing."""
    from .data import eodhd, sp500

    day = pd.Timestamp(a.date).date()
    store = _store(s)
    meta = store.instruments()
    us = [t for t in meta.index if jobs.exchange(t) == "US"]
    flag = lambda c: meta[c].fillna(False).astype(bool) if c in meta.columns else pd.Series(False, meta.index)
    uni, spx = set(meta.index[flag("in_universe")]), set(meta.index[flag("is_sp500")])
    try:
        current = set(sp500.parse_members(http_get_text(sp500.MEMBERS_URL)).index)
    except Exception as e:  # noqa: BLE001 - a probe reports every failure
        print(f"current S&P 500 list: not fetched ({type(e).__name__}); 'current member' column unknown")
        current = None
    print(f"stored US instruments: {len(us)} ({len(set(us) & uni)} in_universe, {len(set(us) & spx)} flagged "
          f"is_sp500, {len(set(us) - uni - spx)} neither)"
          + (f"; current S&P 500 list: {len(current)} names, {len(spx - current)} flagged but no longer listed, "
             f"{len(current - set(meta.index))} listed but not stored" if current is not None else ""))
    bulk = eodhd.bulk_last_day(s.eodhd_key, day)
    print(f"bulk file for {day}: {len(bulk)} rows; SPY dated "
          f"{pd.Timestamp(bulk.at['SPY', 'date']).date() if 'SPY' in bulk.index else 'absent'}")
    dated = {t: pd.Timestamp(bulk.at[t, "date"]).date() for t in us if t in bulk.index}
    missing = sorted(t for t in us if dated.get(t) != day)
    last = store.price_rows(missing, str(day - timedelta(days=400)), str(day)) if missing else pd.DataFrame()
    last_by = (pd.to_datetime(last["date"]).groupby(last["ticker"]).max().dt.date.to_dict()
               if not last.empty else {})
    print(f"US names with no row dated {day}: {len(missing)} "
          f"({len(set(missing) & uni)} in_universe, {len(set(missing) & spx)} flagged is_sp500)")
    for t in missing:
        kind = "in_universe" if t in uni else "is_sp500" if t in spx else "neither"
        now = "" if current is None else ("; on the current S&P list" if t in current else "; NOT on the current S&P list")
        row = f"bulk row dated {dated[t]}" if t in dated else "no bulk row"
        print(f"  {t} ({kind}; {meta.at[t, 'name'] if 'name' in meta.columns else ''}): {row}; "
              f"last stored close {last_by.get(t, 'none in 400 days')}{now}")
    for t in [t for t in meta.index if jobs.exchange(t) != "US"]:
        try:
            h = eodhd.history(jobs.symbol(t), s.eodhd_key, day - timedelta(days=7), day)
            got = h.index.max().date() if len(h) else None
            print(f"  {t} by history: latest row {got}{'' if got == day else '  <- no row for the day'}")
        except Exception as e:  # noqa: BLE001
            print(f"  {t} by history: {type(e).__name__}: {str(e)[:120]}")
    conn = getattr(store, "conn", None)
    if conn is not None:
        with conn.cursor() as cur:
            cur.execute("select count(*), count(r_30m), count(distinct event_id) from event_reactions")
            n, filled, events = cur.fetchone()
        conn.rollback()
        print(f"event_reactions: {n} rows over {events} events; r_30m filled on {filled}")
    bad = [t for t in missing if t in uni or (current is not None and t in current) or (current is None and t in spx)]
    return 1 if bad else 0


def http_get_text(url: str) -> str:
    from .data import http

    return http.get(url, expect="text")


def cmd_calendar(a, s):
    """Check clock.is_trading_day against the dates SPY has stored closes for (read-only).
    Exit 1 on any disagreement: the daily job trusts the calendar to skip closed days."""
    from . import clock

    start, end = a.start, a.end or str(jobs.today_et() - pd.Timedelta(days=1))
    rows = _store(s).price_rows(["SPY"], start, end)
    have = set(pd.to_datetime(rows["date"]).dt.date) if not rows.empty else set()
    if not have:
        print("no stored SPY closes in the span")
        return 1
    span = pd.date_range(min(have), max(have), freq="D").date
    called_closed = sorted(d for d in have if not clock.is_trading_day(d))
    missing = sorted(d for d in span if clock.is_trading_day(d) and d not in have)
    print(f"SPY closes {min(have)} to {max(have)}: {len(have)} days stored, "
          f"{sum(clock.is_trading_day(d) for d in span)} trading days by the calendar")
    print(f"  stored but the calendar says closed: {', '.join(map(str, called_closed)) or 'none'}")
    print(f"  calendar says open but no SPY close: {', '.join(map(str, missing)) or 'none'}")
    return 1 if called_closed or missing else 0


def cmd_magnitude(a, s):
    """Replay a stored calibration.json for a second route to "unusual" by magnitude (read-only)."""
    from . import calibration

    data = json.loads(Path(a.file).read_text())
    m = calibration.magnitude_report(data["days"], data.get("known", []))
    print(calibration.render_magnitude(m))
    out = Path(a.reports)
    out.mkdir(parents=True, exist_ok=True)
    (out / "magnitude.json").write_text(json.dumps(clean(m), indent=1))
    return 0


def cmd_draft(a, s):
    """Render and validate a draft brief against its data pack (both JSON files). Exit 1 on errors."""
    from . import brief

    draft, pack = json.loads(Path(a.draft).read_text()), json.loads(Path(a.pack).read_text())
    r = brief.render(draft, pack)
    # Company names typed by hand count as names when the stored instruments table is there to say so.
    try:
        instruments = _store(s).instruments() if s.database_url or Path(s.cache_dir).exists() else None
    except Exception as e:  # noqa: BLE001 - a draft can be checked with no store at all
        print(f"(no instruments table: {type(e).__name__}; names come from the universe and the pack)")
        instruments = None
    v = brief.validate(draft, pack, r, instruments=instruments)
    print(r.text())
    for kind in ("errors", "warnings"):
        for e in v[kind]:
            print(f"{kind[:-1].upper():<7} {e['where']}: [{e['rule']}] {e['detail']}")
    print(f"\n{'OK' if v['ok'] else 'REJECTED'}: {len(v['errors'])} errors, {len(v['warnings'])} warnings, "
          f"{v['checked']['references']} references in {v['checked']['fields']} fields")
    return 0 if v["ok"] else 1


def _field_text(draft: dict, where: str) -> str:
    """The draft's own text at a validator `where` ("summary", "day_cause.reading", "cards.<id>.<f>",
    "explainers.<event>[.<f>]"), or ""."""
    parts = where.split(".")
    if parts[0] == "cards" and len(parts) > 2:
        c = next((c for c in draft.get("cards") or [] if isinstance(c, dict) and c.get("id") == parts[1]), {})
        return str(c.get(parts[2]) or "")
    if parts[0] == "day_cause" and len(parts) > 1:
        return str((draft.get("day_cause") or {}).get(parts[1]) or "")
    if parts[0] == "explainers" and len(parts) > 1:
        e = next((e for e in draft.get("explainers") or [] if isinstance(e, dict) and e.get("event") == parts[1]), {})
        return " ".join(str(e.get(f) or "") for f in ([parts[2]] if len(parts) > 2 else
                                                      ["what_happened", "why_it_mattered"]))
    v = draft.get(parts[0])
    return v if isinstance(v, str) else ""


def _offending(draft: dict, e: dict) -> str | None:
    """The sentence of the field an error names that holds the word its detail quotes (else the field, cut)."""
    import re

    text = _field_text(draft, e["where"])
    if not text:
        return None
    word = re.search(r"“([^”]+)”", e.get("detail") or "")
    sents = [x for x in re.split(r"(?<=[.!?])\s+", text.strip()) if x]
    hit = next((x for x in sents if word and word.group(1).lower() in x.lower()), None)
    return (hit or text)[:300]


def cmd_chance(a, s) -> int:
    """Read-only: for each date, the stored pack's flags against chance, as the night's report printed them (the
    header line and the CHECKS RUN table). With --recompute, each day is also scored again on the store as it is
    now (the names the night held back held back again; no model call) and, per check, the tests whose history is
    too short to flag are counted with the number they add to the expected count. Writes nothing in either mode;
    a date with no stored pack says so. Exit 1 if any had none."""
    from .report import chance_header, checks_run

    store, missing = _store(s), 0
    panel = store.load_panel() if a.recompute else None
    for day in a.dates:
        pack = store.load_pack(day)
        ch = (pack or {}).get("chance")
        if not ch:
            print(f"\n=== {day}: no stored data pack" if pack is None else f"\n=== {day}: the stored pack has no chance")
            missing += 1
            continue
        print(f"\n=== {day}")
        print(chance_header(ch))
        print("\n".join(checks_run(ch)) if ch.get("by_check") else "(the stored pack has no CHECKS RUN table)")
        if panel is not None:
            print("\n".join(_recomputed(panel, pd.Timestamp(day), pack, ch, s)))
    return 1 if missing else 0


def _recomputed(panel, day: pd.Timestamp, pack: dict, ch: dict, s) -> list[str]:
    """`chance --recompute` for one day: the day scored again on today's store beside the stored totals, and per
    check the tests that cannot flag (fewer past values than the percentile test trusts: checks.py's
    short_history) with their share of the expected count."""
    from .report import _table, num

    if day not in panel.dates:
        return [f"not recomputed: today's store has no closes for {day.date()}"]
    res = run_day(panel, day, s, held_back=jobs.stored_held_back(pack))
    c = res.chance
    rows, short_t, short_e = [], 0, 0.0
    for k, v in c.by_check.items():
        short = [r for r in res.results if r.check == k and r.detail.get("short_history")]
        e = sum(r.alpha for r in short)
        short_t, short_e = short_t + len(short), short_e + e
        rows.append([CHECK_LABELS.get(k, k), str(v["tests"]), str(v["flags"]), num(v["expected"]), str(len(short)),
                     num(e)])
    head = (f"RECOMPUTED ON TODAY'S STORE: {c.flags} flags, {c.expected:.1f} expected ({c.tests} tests); "
            f"stored: {ch['flags']} flags, {ch['expected']:.1f} expected ({ch['tests']} tests). "
            f"Tests that cannot flag (short history): {short_t}, adding {short_e:.1f} to the expected count.")
    return [head] + ["  " + x for x in _table(rows, ["check", "tests", "flags", "expected", "cannot flag",
                                                     "their expected"])]


def cmd_revalidate(a, s) -> int:
    """Read-only: each stored brief's draft against its stored data pack with the current validator (code's gate
    only: no model call, no verifier, no passages, which are not stored). Prints, per date, the version, ok or not
    and every error with its field and the offending sentence, marking those the stored validator did not have;
    then the day's warnings the same way, and after the last day the warnings counted by rule. A warning never
    changes OK. Writes nothing. For checking a validator change against history."""
    from collections import Counter

    from . import brief

    store = _store(s)
    if getattr(a, "field", None) and not getattr(a, "show", False):
        print("--field needs --show")
        return 2
    if getattr(a, "show", False):
        return _show_briefs(a, store)
    try:
        instruments = store.instruments()
    except Exception as e:  # noqa: BLE001 - names then come from the universe and the pack
        print(f"(no instruments table: {type(e).__name__})")
        instruments = None
    by_rule: Counter[str] = Counter()
    for day in a.dates:
        b, pack = store.stored_draft(day), store.load_pack(day)
        if not b or not isinstance(b.get("draft"), dict):
            print(f"\n=== {day}: no stored draft")
            continue
        if pack is None:
            print(f"\n=== {day}: no stored data pack")
            continue
        draft = b["draft"]
        r = brief.render(draft, pack)
        v = brief.validate(draft, pack, r, instruments=instruments)
        before = {(e.get("where"), e.get("rule"), e.get("detail")) for e in (b.get("validator") or {}).get("errors") or []}
        print(f"\n=== {day}: {draft.get('version') or r.version}, written by {draft.get('written_by') or 'the model'}; "
              f"stored status {b.get('status')}, {len(before)} stored error(s)")
        if r.explainers is not None:
            print("  verifier not run (read-only, no model call); passages are not stored, so a sourced claim's "
                  "quote cannot be re-checked and is refused here")
        print(f"  now: {'OK' if v['ok'] else 'NOT OK'}, {len(v['errors'])} error(s)")
        for e in v["errors"]:
            new = "+" if (e["where"], e["rule"], e["detail"]) not in before else " "
            # stored model text: marked like --show's lines, so a line break in it cannot start a runner command
            _show("", f"  {new} [{e['rule']}] {e['where']}: {e['detail']}")
            sent = _offending(draft, e)
            if sent:
                _show("", f"      sentence: {sent}")
        # U1b (the planner, 2026-12-15): the warnings too, after the errors, marked the same way (stored text). The
        # lines above are unchanged, so a before/after diff of a run shows only these.
        print(f"  {len(v['warnings'])} warning(s)")
        for w in v["warnings"]:
            _show("", f"    warning [{w.get('rule')}] {w.get('where')}: {w.get('detail')}")
            sent = _offending(draft, w) if w.get("where") else None
            if sent:
                _show("", f"      sentence: {sent}")
        by_rule.update(str(w.get("rule")) for w in v["warnings"])
    totals = ", ".join(f"{rule} {n}" for rule, n in sorted(by_rule.items(), key=lambda x: (-x[1], x[0])))
    print(f"\nwarnings by rule, all days read: {totals or 'none'}")
    print("\n(+ marks an error the stored validator did not have; nothing was written)")
    return 0


SHOW_MARK = "| "   # every line --show prints starts with it, so no stored text can begin a runner command line
SHOW_FIELDS = ("headline", "summary", "day_cause", "cards", "watch_next", "sources")


_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


def _show(label: str, text) -> None:
    """The one way stored text reaches the log: split into physical lines on every line break Python knows
    (str.splitlines: LF, CRLF, a bare CR, NEL, U+2028, U+2029 and more, wider than the runner's own), each printed
    after SHOW_MARK, with any control character left (ESC, NUL, the rest of C0 and C1 but tab) shown as its
    backslash-x escape: stored text can neither start a workflow command nor hide or fake text in the log."""
    pieces = [_CONTROL.sub(lambda m: f"\\x{ord(m.group()):02x}", p)
              for p in str("" if text is None else text).splitlines()] or [""]
    print(SHOW_MARK + f"{label}{': ' if label else ''}{pieces[0]}".rstrip())
    for piece in pieces[1:]:
        print(SHOW_MARK + f"  {piece}".rstrip())


def _show_cause(label: str, c: dict) -> None:
    from .brief.render import _t

    for part in ("reported", "channel", "reading"):
        if c.get(part):
            _show(f"{label} {part}", _t(c[part]))
    _show(f"{label} basis", c.get("basis_text"))


def _show_briefs(a, store) -> int:
    """`revalidate --show`: each stored brief's rendered text as stored, read-only, from the store's existing reads
    (brief_state; stored_draft, for the validator's verdict only; stored_briefs, which holds only renders for the
    packs stored now): no pack, no model, no key, no write. Prints the text fields, written_by, the fallback
    reason, the verdict and the usage entries; never the pack, the draft, leads, notes or anything sent to a model."""
    from .brief.render import _t

    current = {b["date"]: b["rendered"] for b in store.stored_briefs()}   # renders for the packs stored now
    for day in a.dates:
        d = str(pd.Timestamp(day).date())
        state, sd = store.brief_state(d), store.stored_draft(d)
        if state is None or (not state.get("rendered") and not (sd or {}).get("draft") and not state.get("usage")):
            _show("", f"{d}: no stored brief")
            continue
        r = current.get(d)
        ok = ((sd or {}).get("validator") or {}).get("ok")
        draft = (sd or {}).get("draft")
        who = (r or {}).get("written_by") or (draft or {}).get("written_by") or ("model" if draft else None)
        why = (r or {}).get("fallback_reason")
        _show("", f"=== {d}: status {state.get('status')}, {f'written by {who}' if who else 'no draft stored'}"
                  f"{f', fallback reason {why}' if why else ''}, validator ok {ok}, "
                  f"{'rendered from the pack stored now' if r else 'no render for the pack stored now'}")
        if r:
            want = [a.field] if getattr(a, "field", None) else list(SHOW_FIELDS)
            for f in want:
                if f in ("headline", "summary", "watch_next"):
                    _show(f, _t(r.get(f) or []))
                elif f == "day_cause" and r.get("day_cause"):
                    _show_cause("day_cause", r["day_cause"])
                elif f == "cards":
                    for i, c in enumerate(r.get("cards") or [], 1):
                        label = f"card {i} {c.get('id')}"
                        _show(f"{label} title", _t(c.get("title") or []))
                        _show(f"{label} what_happened", _t(c.get("what_happened") or []))
                        _show_cause(label, c)
                elif f == "sources":
                    for i, src in enumerate(r.get("sources") or [], 1):
                        _show(f"source {i}", src.get("url"))
        for i, u in enumerate(state.get("usage") or [], 1):
            _show(f"usage {i}", f"at {u.get('at')}, run {u.get('run')}, written by {u.get('written_by')}, "
                                f"cost_usd {u.get('cost_usd')}, reservation {u.get('reservation') or '-'}, "
                                f"settles {u.get('settles') or '-'}")
    _show("", "(read-only: nothing was written, no model was called)")
    return 0


SEND_SWITCH = "MCA_WRITER_SEND"   # set to 1 only by the manual workflow's `send` input (off by default)


def _recomputed_pack(s, store, day) -> tuple[dict | None, str]:
    """The day's pack as today's code builds it from stored data (jobs.recompute), and where it came from;
    nothing is saved. A day never saved (an evaluation day) is built from the stored prices, if they have it."""
    import datetime as dt

    saved = store.day_status(dt.date.fromisoformat(day)) is not None or store.load_pack(day) is not None
    if not saved and store.price_rows(["SPY"], day, day).empty:
        return None, "no stored prices for the day"
    res = jobs.recompute(s, store, pd.Timestamp(day))
    how = ("recomputed in memory from stored data with today's code" if saved else
           "recomputed in memory with today's code from stored prices (the day was never saved)")
    return json.loads(json.dumps(res.data_pack())), how


def _no_facts(pack: dict) -> dict[str, list[str]]:
    """Per card, the facts of its kind's catalogue that do not exist for it today, and why."""
    from .brief import facts

    out: dict[str, list[str]] = {}
    for c in pack.get("cards") or []:
        missing = facts.missing(pack, c["id"])
        if missing:
            out[c["id"]] = missing
    return out


def cmd_write_send(a, s) -> int:
    """One day's two model calls (brief/send.py). Needs the switch and the key in the environment. The brief is
    not saved; what the run cost is: a usage entry (run "manual") in the report file always, and appended to the
    day's row when a store holds the day. With a store, the month-to-date guard reads the store's total, not
    --month-to-date. Writes reports/writer-run-<date>.json and .md, and the job summary."""
    import os

    import pandas as pd

    from .brief import nightly, send

    if os.environ.get(SEND_SWITCH) != "1":
        print(f"--send needs {SEND_SWITCH}=1, which only the manual workflow's `send` input sets. Nothing sent.")
        return 2
    if len(a.dates) != 1:
        print("--send takes exactly one date. Nothing sent.")
        return 2
    if not os.environ.get("ANTHROPIC_API_KEY"):
        print("::error::ANTHROPIC_API_KEY is empty: the repository secret is missing under that name. Nothing sent.")
        return 2
    day = a.dates[0]
    store = None if a.pack else _store(s)
    # The daily cap counts the day's spend so far, which only a store holds: without one every run would be checked
    # as if nothing were spent (the reviewer, 2026-12-01), so a paid run needs it.
    if store is None or not store.has_brief_columns():
        why = "--pack runs without a store" if store is None else "migration 20261129000400 is not applied"
        print(f"::error::{day}: --send needs the store's record of the day's spend, and {why}: the daily cap could "
              "not count earlier runs. Nothing sent.")
        return 2
    import anthropic

    if a.pack:
        pack, source = json.loads(Path(a.pack).read_text()), f"the pack file {a.pack}"
    elif a.recompute:
        pack, source = _recomputed_pack(s, store, day)
    else:
        pack, source = store.load_pack(day), "the stored pack"
    if pack is None:
        print(f"{day}: no data pack ({source if a.recompute else 'none saved'}). Nothing sent.")
        return 1
    print(f"{day}: pack: {source}")
    try:
        inst = store.instruments() if store is not None else None
    except Exception:  # noqa: BLE001 - names only; the validator falls back to the universe and the pack
        inst = None
    # The month total the nightly reads (briefs, research runs and tables), not the briefs' alone; one that cannot
    # be read stops the run before any call (P1), as it does the nightly (send parity, 2026-12-10).
    try:
        mtd, mtd_from = store.total_month_spend(), "the store's month total"
    except Exception as e:  # noqa: BLE001 - the store's error is shown; nothing was spent, so no usage entry
        _show("", f"month total could not be read: {type(e).__name__}: {e}")
        print(f"::error::{day}: the month's spend could not be read, so the month guard cannot run. Nothing sent.")
        return 2
    print(f"month to date: ${mtd:.4f} (from {mtd_from})")
    day_spent = 0.0
    if store is not None and store.has_brief_columns():
        from .store import effective_usage

        st = store.brief_state(day)
        day_spent = sum(float(u.get("cost_usd") or 0) for u in effective_usage((st or {}).get("usage")))
        print(f"spent on {day} so far: ${day_spent:.4f} (checked with this run against the daily cap)")
    client = anthropic.Anthropic(max_retries=2)   # reads ANTHROPIC_API_KEY itself; never printed
    now = pd.Timestamp.now(tz="UTC")
    out = Path(a.reports)
    out.mkdir(parents=True, exist_ok=True)
    try:
        result = send.run(client, pack, month_to_date_usd=mtd, instruments=inst, model=a.model, gist=True,
                          explainers=nightly.explainers_enabled(), day_spent_usd=day_spent,
                          pack_hash=store.stored_pack_hash(day) if source == "the stored pack" else None,
                          release_day=_release_day(pack))
    except send.SendError as e:
        entry = nightly.usage_entry("model", now, error=str(e), run="manual", partial=e,
                                    finished=pd.Timestamp.now(tz="UTC"))
        _record_manual(store, day, entry)
        (out / f"writer-run-{day}.json").write_text(json.dumps({"date": day, "error": str(e), "usage": entry},
                                                               indent=1, default=str) + "\n")
        print(f"::error::{day}: the run failed after spending ${e.spent_usd:.4f}: {e}")
        return 1
    result["month_to_date"] = {"usd": mtd, "from": mtd_from}
    if result["sent"]:
        result["usage"] = nightly.usage_entry("model", now, result, run="manual", finished=pd.Timestamp.now(tz="UTC"))
        result["usage_recorded"] = _record_manual(store, day, result["usage"])
    result["pack_source"] = source
    result["no_facts"] = _no_facts(pack)
    (out / f"writer-run-{day}.json").write_text(json.dumps(result, indent=1, ensure_ascii=False, default=str) + "\n")
    md = send.summary(result)
    (out / f"writer-run-{day}.md").write_text(md + "\n")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            f.write(md + "\n")
    print(md)
    for x in nightly.refused_lines(result.get("usage")):   # why each refused draft was refused, as the nightly says
        _show("", x)
    if not result["sent"]:
        return 0 if result.get("template") is not None else 1
    return 0 if result["ok"] else 1


def _record_manual(store, day, entry: dict) -> bool:
    """Append a manual run's usage entry to the day's row, when a store holds the day; else say the month total
    will not count it. True when recorded."""
    why = None
    if store is None:
        why = "no store (--pack)"
    elif not store.has_brief_columns():
        why = "migration 20261129000400 is not applied"
    elif not store.has_day(day):
        why = "the store holds no row for the day (an evaluation day)"
    if why is None:
        try:
            store.record_usage(day, entry)
            print(f"{day}: usage entry recorded (${entry['cost_usd']:.4f})")
            return True
        except Exception as e:  # noqa: BLE001 - the entry is still in the report file
            why = f"{type(e).__name__}: {e}"[:300]
    print(f"::warning::{day}: this run's ${entry['cost_usd']:.4f} is in the report file only, not in the store's "
          f"month total: {why}")
    return False


def _model_wrote_stored_brief(store, day) -> bool:
    """True when the stored brief may be the model's: --force never replaces one (--template, the reviewer
    2026-12-02; --nightly, the reviewer 2026-12-10). The stored render decides, by its written_by, the field the
    page reads, not the usage list: a by-hand --send entry (run "manual") says "model" over code's brief, and a
    nightly whose save failed ("unsaved") leaves code's entry over the model's brief (send parity, 2026-12-10).
    No render, or code's: it can be forced. Model's, or a render that does not say who wrote it: refused, unless
    the render is shown to be of an earlier pack (its pack_hash differs from the one stored now), which the page
    does not show; when either hash is missing it is refused (in doubt). Known gap (the reviewer, record only): a
    model draft for an earlier pack whose render save_day cleared is not protected; --force writes over the stored
    draft, which the page does not show."""
    head = store.stored_render_head(day)
    if head is None or head.get("written_by") == "code":
        return False
    older = head.get("pack_hash") and head.get("stored_pack_hash") and head["pack_hash"] != head["stored_pack_hash"]
    return not older


def cmd_write_nightly(a, s) -> int:
    """The nightly writer (brief/nightly.py): off unless MCA_WRITER is "on"; writes and saves one day's brief."""
    import os

    from .brief import nightly, send

    if not nightly.enabled():
        print(f"{nightly.SWITCH} is not 'on': the nightly writer is off. Nothing sent, nothing saved.")
        return 0
    if len(a.dates) != 1:
        print("--nightly takes exactly one date.")
        return 2
    day = a.dates[0]
    store = _store(s)
    if a.force and _model_wrote_stored_brief(store, day):
        # The reviewer, 2026-12-10: a by-hand --force on a day the model wrote would pay for another attempt, and
        # two refused drafts would save code's fallback over the model's brief. Refused before any call.
        print(f"::error::{day}: the stored brief was written by the model: --nightly --force does not replace it; "
              "nothing sent, nothing saved")
        return 1

    def client():
        if not os.environ.get("ANTHROPIC_API_KEY"):
            raise RuntimeError("ANTHROPIC_API_KEY is empty in the writer step")
        import anthropic

        return anthropic.Anthropic(max_retries=2)   # reads the key itself; never printed

    try:
        inst = store.instruments()
    except Exception:  # noqa: BLE001 - names only
        inst = None
    before = store.brief_state(day) if a.force else None
    out = nightly.run(store, day, client, force=a.force, model=a.model, instruments=inst)
    if (forced := nightly.forced_line(day, before, out)) is not None:
        print(forced)
    rep = Path(a.reports)
    rep.mkdir(parents=True, exist_ok=True)
    (rep / f"writer-nightly-{day}.json").write_text(json.dumps(out, indent=1, ensure_ascii=False, default=str) + "\n")
    line = f"{day}: {out['action']}" + (f" ({out['note']})" if out.get("note") else "")
    if out.get("usage", {}).get("fallback_reason"):
        line += f": written by code because {nightly.REASONS[out['usage']['fallback_reason']]}"
    if out.get("usage"):
        line += f"; cost ${out['usage']['cost_usd']:.4f}"
    print(line)
    for x in nightly.refused_lines(out.get("usage")):   # why each refused draft was refused (also in the usage entry)
        print(x)
    for x in nightly.unpassed_lines(out):   # why the brief code wrote did not pass (stored as rejected; needs a person)
        print(x)
    md = send.summary(out["result"]) if out.get("result", {}).get("sent") else line
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            f.write(md + "\n")
    reason = (out.get("usage") or {}).get("fallback_reason")
    if out["action"] == "none":   # a holiday, closes not posted, nothing saved: the watchdog owns that day
        print(f"::notice::{line}")
        return 0
    spent = float((out.get("usage") or {}).get("cost_usd") or 0)
    if out["action"] == "unsaved" and not out.get("recorded") and spent > 0:
        held = out.get("reserved_usd")
        msg = (f"spend was not recorded: ${spent:.4f} was paid for {day} and the store did not take the usage "
               "entry; " + (f"the ${held:.4f} reserved before the run counts in its place" if held
                            else "add it to this month's total by hand"))
        print(f"::error::{msg}: {out.get('error')}")
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
                f.write(f"\n**{msg}.**\n")
        return 1
    if out["action"] in ("blocked", "unsaved"):
        print(f"::error::the {day} brief was not written: {line}" + (f": {out['error']}" if out.get("error") else ""))
        return 1
    if out.get("capped"):
        print(f"::error::{day}: {out['note']}; the brief was written by code")
        return 1
    if reason == "guard_unread" and out.get("error"):
        _show("", f"month total could not be read: {out['error']}")
    if reason in ("failed", "unreachable", "guard_unread") or not out["ok"]:
        print(f"::error::the {day} brief needs a person: {line}")
        return 1
    if reason:
        print(f"::warning::{line}")
    return 0


def cmd_write_template(a, s) -> int:
    """--template (the planner, 2026-12-02, option b): store the template brief for one saved, complete day with no
    cards (a quiet day: the template is the whole brief), as the nightly step would. No model, no key, no send; a
    day with cards, or one not saved complete, is refused. A kept brief stays unless --force, and --force never
    replaces one the model wrote."""
    from .brief import nightly

    if len(a.dates) != 1:
        print("--template takes exactly one date.")
        return 2
    day = a.dates[0]
    store = _store(s)
    status = store.day_status(day)
    pack = store.load_pack(day) if status is not None else None
    if pack is None:
        print(f"::error::{day}: no saved data pack: nothing written")
        return 1
    if status != "complete":
        print(f"::error::{day}: the day is saved {status}, not complete: the template is only for a complete day "
              "with no cards; nothing written")
        return 1
    if pack.get("cards"):
        print(f"::error::{day}: the pack has {len(pack['cards'])} card(s): the template is only for a day with no "
              "cards (a card needs the writer); nothing written")
        return 1

    if a.force and _model_wrote_stored_brief(store, day):
        print(f"::error::{day}: the stored brief was written by the model: --template --force does not replace "
              "it; nothing written")
        return 1

    def no_client():
        raise RuntimeError("--template never calls the model")

    before = store.brief_state(day) if a.force else None
    out = nightly.run(store, day, no_client, force=a.force)
    if (forced := nightly.forced_line(day, before, out)) is not None:
        print(forced)
    rep = Path(a.reports)
    rep.mkdir(parents=True, exist_ok=True)
    (rep / f"writer-template-{day}.json").write_text(json.dumps(out, indent=1, ensure_ascii=False, default=str)
                                                     + "\n")
    line = f"{day}: {out['action']}" + (f" ({out['note']})" if out.get("note") else "")
    print(line)
    if out["action"] == "kept":
        return 0
    if out["action"] != "template" or not out.get("ok"):
        print(f"::error::the {day} template brief was not stored: {line}"
              + (f": {out['error']}" if out.get("error") else ""))
        return 1
    return 0


def _month_total_line(store) -> float:
    """Print the month-to-date the nightly's guard will read (store.month_spend_parts, the sum total_month_spend
    returns) with its parts, or the error that would stop the nightly ("guard_unread"); return the total, or 0.0
    when it cannot be read. Read-only: no model call, no key. The dry run goes on at $0.00 after an error, as it
    sends nothing, and its line says so."""
    from .store import month_spend_parts

    if not store.has_brief_columns():
        print("month total: briefs.usage is missing (migration 20261129000400): the nightly is blocked; "
              "this dry run goes on at $0.00")
        return 0.0
    try:
        p = month_spend_parts(store)
    except Exception as e:  # noqa: BLE001 - shown, not hidden: the nightly would write code's brief (guard_unread)
        _show("", f"month total could not be read: {type(e).__name__}: {e}")
        print("the nightly would write code's brief (guard_unread) and send nothing; this dry run goes on at $0.00")
        return 0.0
    print(f"month total ${p['total']:.4f}, what the nightly's guard reads: usage entries ${p['usage']:.4f} "
          f"(research runs among them ${p['research_entries']:.4f}), research tables ${p['research_tables']:.4f}, "
          f"morning editions ${p['morning']:.4f}, chat ${p['chat']:.4f}")
    return p["total"]


SECOND_PAID_SWITCH = "MCA_SECOND_PAID"   # set to 1 only by manual.yml's second_paid box (with send, task morning)


def _own_date(a, flag: str) -> str | None:
    """The date `mca morning --withhold` or `--clear-stop` was given, or None (said why) when it is not one or when
    anything else was asked for too."""
    from datetime import date

    from .morning.runlog import plain

    name, other = {"withhold": ("--withhold", a.clear_stop), "clear_stop": ("--clear-stop", a.withhold)}[flag]
    if a.date or a.send or a.force or a.second_paid or a.probe or other is not None:
        print(f"{name} takes its own date and stands alone: no --date, --send, --force, --second-paid, --probe, "
              "--withhold or --clear-stop beside it. Nothing changed.")
        return None
    try:
        return date.fromisoformat(getattr(a, flag)).isoformat()
    except ValueError:
        print(plain(f"{name} needs a date as YYYY-MM-DD, not {getattr(a, flag)!r}. Nothing changed."))
        return None


def _clear_stop(a, s) -> int:
    """`mca morning --clear-stop DATE`: record that a person has looked at what stopped the paid editions on DATE
    (mca.morning.stop). One free row; no model or provider call."""
    from .morning import stop
    from .morning.runlog import plain

    day = _own_date(a, "clear_stop")
    if day is None:
        return 2
    store = _store(s)
    if not store.has_morning_tables():
        print(f"::error::{day}: migration 20261209001600 is not applied. Nothing written.")
        return 1
    out = stop.clear(store, day)
    for x in out["clears"]:
        print(plain(f"{day}: cleared {x['reason']} ({x['source']})"))
    if not out["ok"]:
        print(f"::error::{day}: {plain(out['note'])}.")
        return 1
    left = stop.why(store)
    print(plain(f"{day}: {out['note']}. " + (f"Other dates still stand. {left}" if left else "No stop stands now.")))
    return 0


def _withhold_morning(a, s) -> int:
    """`mca morning --withhold DATE`: hide the date's stored edition from the page. One update of its status; no model
    or provider call, nothing deleted. It fails when there is nothing to hide, so no one believes a date is held
    when it is not."""
    from .morning.runlog import plain, render_hash

    day = _own_date(a, "withhold")
    if day is None:
        return 2
    store = _store(s)

    def row() -> dict | None:
        ed = store.morning_state(day)["edition"] if store.has_morning_tables() else None
        print(plain(f"{day}: " + (f"stored edition: status {ed['status']}, written by {ed['written_by']}, saved "
                                  f"{ed['saved_at']}, {render_hash(ed['render'])}" if ed else "no edition is stored")))
        return ed

    before = row()
    if not before:
        print(f"::error::{day}: nothing to withhold. An edition saved later will be shown.")
        return 1
    if before["status"] == "withheld":
        print(f"{day}: withheld already. Nothing changed.")
        return 0
    changed = store.withhold_morning(day)
    after = row()
    if not changed or not after or {after["status"], after["render"].get("status")} != {"withheld"}:
        print(f"::error::{day}: this press did not withhold it as it should. A person must look now.")
        return 1
    print(f"{day}: withheld. The page no longer shows it, and no run replaces it.")
    return 0


def cmd_morning(a, s) -> int:
    """The morning edition (mca.morning.run). Without --send a dry run: the two requests, the estimate and the
    plan written to --reports; nothing sent, nothing saved. --send writes and saves the date's edition (paid at
    most once a date unless --second-paid); it needs MCA_WRITER_SEND=1, which only manual.yml's send box sets.
    --probe writes no edition (mca.morning.probe): free without the send box, paid with it. --withhold DATE hides a
    stored edition (_withhold_morning), and --clear-stop DATE lets paid editions go on after a person has looked
    (_clear_stop)."""
    if a.withhold is not None:
        return _withhold_morning(a, s)
    if a.clear_stop is not None:
        return _clear_stop(a, s)
    import os

    import pandas as pd

    from .clock import EASTERN
    from .morning import leads as L
    from .morning import run as M
    from .morning.runlog import plain

    now = pd.Timestamp.now(tz="UTC")
    if a.probe and (a.send or a.force or a.second_paid or not a.date):
        print("--probe goes with --date (a day with no trading, which its cost is booked under) and with none of --send, "
              "--force and --second-paid. Nothing sent.")
        return 2
    day = a.date or now.tz_convert(EASTERN).date().isoformat()
    store = _store(s)
    rep = Path(a.reports)
    rep.mkdir(parents=True, exist_ok=True)

    feeds: dict = {}

    def leads_fn(cut, at):
        return L.fetch(s, cut, at, say=print, counts=feeds)

    def client():
        if not os.environ.get("ANTHROPIC_API_KEY"):
            raise RuntimeError("ANTHROPIC_API_KEY is empty in the morning step")
        import anthropic

        return anthropic.Anthropic(max_retries=2)   # reads the key itself; never printed

    if a.probe:
        from .morning import probe

        out = probe.run(store, day, client, send=os.environ.get(SEND_SWITCH) == "1", now=now, leads_fn=leads_fn,
                        say=print)
        print(plain(f"{day}: morning probe: {out['action']}" + (f" ({out['note']})" if out.get("note") else "")
                    + (f"; cost ${out['spent_usd']:.4f}" if "spent_usd" in out else "")))
        if out.get("error"):
            print(f"::error::the morning probe needs a person: {plain(out['error'])}")
        return 0 if out["ok"] else 1

    if not a.send:
        out = M.dry_run(store, day, rep, now=now, leads_fn=leads_fn, say=print, feeds=feeds)
        print(f"{day}: dry run, nothing sent; {out['searches']} searches, estimate ${out['estimate_usd']['low']:.2f}"
              f"-${out['estimate_usd']['high']:.2f}; " + ("would send" if out["plan"]["send"] else
                                                           f"would not send: {out['plan']['note']}"))
        for f in out["files"]:
            print(f"  {f}")
        return 0
    if os.environ.get(SEND_SWITCH) != "1":
        print(f"--send needs {SEND_SWITCH}=1, which only the manual workflow's `send` input sets. Nothing sent.")
        return 2
    if a.second_paid and os.environ.get(SECOND_PAID_SWITCH) != "1":
        print(f"--second-paid needs {SECOND_PAID_SWITCH}=1, which only the manual workflow's second_paid box sets. "
              "Nothing sent.")
        return 2

    out = M.run(store, day, client, force=a.force, second_paid=a.second_paid, now=now, leads_fn=leads_fn, say=print,
                feeds=feeds)
    (rep / f"morning-{day}.json").write_text(json.dumps(out, indent=1, ensure_ascii=False, default=str) + "\n")
    line = f"{day}: {out['action']}" + (f" ({out['note']})" if out.get("note") else "")
    if out.get("reason"):
        line += f": written by code ({out['reason']})"
    if out.get("usage"):
        line += f"; cost ${out['usage'].get('cost_usd', 0):.4f}"
        if out["usage"].get("pages"):
            n = out["usage"]["pages"]
            line += (f"; pages: {n['pages_found']} found, {n['tried']} tried, {n['read']} read, {n['readable']} "
                     f"readable, too_few {'yes' if n['too_few'] else 'no'}")
        if out["usage"].get("gists"):
            n = out["usage"]["gists"]
            why = ", ".join(f"{k} {n[k]}" for k in ("check", "no_passage", "figure_or_copy", "no_room", "over_ceiling")
                            if n[k])
            line += f"; gists: {n['asked']} asked, {n['not_printed']} not printed" + (f" ({why})" if why else "")
    line = plain(line)   # a removed sentence or an error can quote the model or the database (runlog's rules)
    print(line)
    for x in out.get("removed") or []:
        print(f"  removed {plain(x['where'])}: {plain(x['why'])}"[:400])
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            f.write(line + "\n")
    if out["action"] in ("blocked", "unsaved") or out.get("error"):
        print(f"::error::the {day} morning edition needs a person: {line}" +
              (f": {plain(out['error'])}" if out.get("error") else ""))
        return 1
    if out.get("reason") in ("failed", "unreachable") or not out.get("ok"):
        print(f"::warning::{line}")
    return 0


def _release_day(pack: dict) -> list[dict] | None:
    """The release-day brief's events for a manual write (plan 5): as the nightly step reads them, with
    MCA_RELEASE_DAY "on" and a day with no card whose release calls for it; None otherwise."""
    from .brief import release_day

    return (release_day.release_day_trigger(pack) or None) if release_day.enabled() else None


def cmd_write(a, s):
    """The writer. --dry-run: build the two requests for each day, write them, and estimate the cost; nothing
    is sent. --send: one day's calls (cmd_write_send)."""
    from .brief import cost, nightly, release_day, send, writer

    if a.send:
        return cmd_write_send(a, s)
    if a.nightly:
        return cmd_write_nightly(a, s)
    if getattr(a, "template", False):
        return cmd_write_template(a, s)
    if not a.dry_run:
        print("Give --dry-run (build and estimate, sends nothing) or --send (one day, paid; manual workflow only).")
        return 2
    if a.pack and len(a.dates) > 1:
        print("--pack goes with one date")
        return 2
    store = None if a.pack else _store(s)
    requests, packs = [], []
    explainers = nightly.explainers_enabled()
    mtd = _month_total_line(store) if store is not None else 0.0
    if explainers:
        print(f"{nightly.EXPLAINERS_SWITCH} is on: brief-draft/5 where the pack has an explainer and it fits the "
              f"stops (month to date ${mtd:.2f})")
    if release_day.enabled():
        print(f"{release_day.SWITCH} is on: the release-day brief on a day with no card whose release calls for it "
              f"(month to date ${mtd:.2f})")
    for day in a.dates:
        if a.pack:
            pack, how = json.loads(Path(a.pack).read_text()), f"the pack file {a.pack}"
        elif a.recompute:
            pack, how = _recomputed_pack(s, store, day)
        else:
            pack, how = store.load_pack(day), "the stored pack"
        if pack is None:
            print(f"{day}: no data pack ({how if a.recompute else 'none saved'}); skipped")
            continue
        print(f"{day}: pack: {how}")
        events = _release_day(pack)
        if explainers or events:
            req, est, pl = send.plan_requests(pack, mtd, model=a.model, explainers=explainers, release_day=events)
            path = Path(a.reports) / f"writer-request-{pack['date']}.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(req, indent=1, ensure_ascii=False) + "\n")
            ep = req["explainers_plan"]
            if req["calls"]:
                print(f"{day}: {req['version']}; explainers {', '.join(req['explainers']) or 'none'}"
                      + (f" ({ep['why']})" if ep["why"] else "")
                      + f"; searches {req['search_cap']['used']}; estimate ${est['low']['usd']['total']:.2f} low, "
                        f"${est['high']['usd']['total']:.2f} high; "
                      + ("would be sent" if pl["send"] else f"would not be sent: {pl['note']}"))
        else:
            path, req = writer.dry_run(pack, a.reports, model=a.model)
        requests.append(req)
        packs.append(pack)
        if not req["calls"]:
            print(f"{day}: no cards: the template draft, no model call (wrote {path})")
            continue
        z = req["sizes"]
        print(f"{day}: {len(pack.get('cards') or [])} cards; wrote {path} (sent nothing)")
        for step, parts in z.items():
            print(f"  {step:<9} " + ", ".join(f"{k} {v:,} chars" for k, v in parts.items()))
        print(f"  {len(req['client_checks'])} schema constraints left to code after the reply")
    if not requests:
        return 1
    rep = cost.report(requests)
    with_cards = [(r, p) for r, p in zip(requests, packs) if r["calls"] and p.get("cards")]
    if with_cards:
        rep["table_from"] = with_cards[0][0]["date"]
        rep["table"] = cost.table(with_cards[0][1])
    out = Path(a.reports)
    (out / "writer-cost.json").write_text(json.dumps(rep, indent=1))
    text = cost.render(rep)
    (out / "writer-cost.txt").write_text(text + "\n")
    print()
    print(text)
    return 0


def _candidate_lines(pack: dict) -> list[str]:
    """One line per card: its same-day cause candidates (stats/candidates.py), as listed in the pack."""
    out = []
    for c in pack.get("cards") or []:
        cc = c.get("cause_candidates")
        if cc is None:
            continue
        items = [f"{i['kind']} {i.get('event_key') or i.get('ticker')}" + (f" ({i['when']})" if i.get("when") else "")
                 for i in cc.get("items") or []]
        peers = f"peers: {cc.get('peers_by')} {cc.get('peer_group')} ({cc.get('peers')})" if cc.get("peers_by") else "no peers"
        more = f" +{cc['more']} more" if cc.get("more") else ""
        name = c.get("display") or c.get("ticker") or c.get("id")
        out.append(f"{name}: {'; '.join(items) or 'none'}{more} | {peers}")
    return out


def cmd_evalpacks(a, s) -> int:
    """Each evaluation day's pack, rebuilt in memory with today's code from stored data (_recomputed_pack), to
    reports/evalpacks/<date>.json with an index. Read-only on the store: an evaluation day is never saved, so
    it never shows in the reading view. A pack file feeds `mca write DATE --pack FILE`."""
    from .brief import evaluate, pack_hash

    store = _store(s)
    days = a.dates or [d for d, _ in evaluate.DAYS]
    why = dict(evaluate.DAYS)
    out = Path(a.reports) / "evalpacks"
    out.mkdir(parents=True, exist_ok=True)
    index, missing = [], 0
    for day in days:
        pack, how = _recomputed_pack(s, store, day)
        if pack is None:
            print(f"{day}: no pack ({how})")
            index.append({"date": day, "pack": None, "how": how, "why": why.get(day)})
            missing += 1
            continue
        path = out / f"{day}.json"
        path.write_text(json.dumps(pack, indent=1) + "\n")
        timing: dict[str, int] = {}
        for c in pack.get("cards") or []:
            t = c.get("timing") or {}
            k = t.get("status") if t.get("applicable") else "not_applicable"
            timing[k] = timing.get(k, 0) + 1
        no_facts = _no_facts(pack)
        row = {"date": day, "pack": path.name, "how": how, "why": why.get(day), "pack_hash": pack_hash(pack),
               "verdict": (pack.get("chance") or {}).get("verdict"), "cards": len(pack.get("cards") or []),
               "timing": timing, "complete": (pack.get("completeness") or {}).get("complete"),
               "facts_missing": {k: len(v) for k, v in no_facts.items()}}
        index.append(row)
        print(f"{day}: {row['cards']} cards, {row['verdict']}, timing {timing or '-'}; {how}")
        for line in _candidate_lines(pack):
            print(f"  {line}")
        if a.log_packs:   # the run's artifact may be out of reach; the log is not
            print(f"PACK {day} {json.dumps(pack, separators=(',', ':'))}")
    (out / "index.json").write_text(json.dumps({"days": index}, indent=1) + "\n")
    print(f"wrote {len(days) - missing} of {len(days)} packs to {out} (nothing saved to the store)")
    return 0 if missing < len(days) else 1


def cmd_causes(a, s) -> int:
    """What followed each stored cause (stats/causes.py): brief labels and scheduled releases, from stored briefs
    and closes. Read-only on the store. Prints the table; writes reports/causes.json."""
    from .stats import causes

    store = _store(s)
    panel = store.load_panel()
    labels, seen = causes.brief_labels(store.stored_briefs())
    if not a.no_releases:
        labels += causes.release_labels(panel.events)
    t = causes.table(labels, panel)
    print(causes.render(t, seen))
    out = Path(a.reports)
    out.mkdir(parents=True, exist_ok=True)
    keys = ("source", "version", "cause_type", "via", "relation", "on", "direction", "size")
    late = [{k: (str(v.date()) if k == "date" else v) for k, v in r.items()} for r in t["late"]]
    (out / "causes.json").write_text(json.dumps(clean({
        "asof": t["asof"], "seen": seen, "chance": t["chance"], "unmeasured": t["unmeasured"],
        "cells": [{**dict(zip(keys, k)), **v} for k, v in t["cells"].items()], "late": late}), indent=1) + "\n")
    print(f"wrote {out / 'causes.json'} (nothing saved to the store)")
    return 0


def cmd_cases(a, s) -> int:
    """Past-case research (casestudies.py). --dry-run: the day's pending cases, one case's requests and the
    estimates, nothing sent. --nightly: off unless MCA_CASES is "on"; researches within the slots and limits."""
    import os

    from . import casestudies as cs

    store = _store(s)
    day = a.date
    rep = Path(a.reports)
    rep.mkdir(parents=True, exist_ok=True)
    pack = store.load_pack(day)
    if a.dry_run:
        if not pack:
            print(f"{day}: no stored pack")
            return 0
        todo = cs.pending(pack, store.cases_done() if store.has_case_table() else set())
        cases = [cs.case_input(i) for i in todo]
        est = [cs.estimate(cs.requests(c, a.model), a.model) for c in cases]
        (rep / f"cases-dry-run-{day}.json").write_text(json.dumps(
            {"date": day, "cases": cases, "estimates": est,
             "requests": cs.requests(cases[0], a.model) if cases else None}, indent=1, ensure_ascii=False) + "\n")
        state = store.brief_state(day) if store.has_brief_columns() else None
        high = max((e["high"] for e in est), default=0.0)
        print(f"{day}: {len(cases)} past case(s) to research; per case ${min((e['low'] for e in est), default=0):.2f}"
              f" to ${high:.2f}; slots today {cs.slots(cs._day_spent(state), high) if high else 0}; "
              f"month to date ${store.total_month_spend():.2f} (cases run within ${cs.MONTH_LIMIT_USD:.0f})")
        for c in cases:
            print(f"  {c['ticker']} {c['date']} {c['move']['return_pct']}%")
        return 0
    if not a.nightly:
        print("give --dry-run (nothing sent) or --nightly (the daily job's step)")
        return 2
    if not cs.enabled():
        print(f"{cs.SWITCH} is not 'on': past-case research is off. Nothing sent, nothing saved.")
        return 0
    from .brief import nightly

    if not nightly.enabled():
        # Cases wait for the day's kept brief, and only the writer keeps one: with it off they would never run.
        print(f"::warning::{nightly.SWITCH} is not 'on': no brief is written, and past cases are researched only "
              f"after the day's brief is kept, so none is. Nothing reserved, nothing sent.")
        return 0
    if not os.environ.get("ANTHROPIC_API_KEY"):
        # Checked before anything is reserved: a reservation then a $0 settle would only add ledger noise.
        print("::warning::no model key reached this step (on a Manual task: the send box is unticked). "
              "Nothing reserved, nothing sent; '--dry-run' shows the day's cases without a key.")
        return 0

    def client():
        if not os.environ.get("ANTHROPIC_API_KEY"):
            raise RuntimeError("ANTHROPIC_API_KEY is empty in the cases step")
        import anthropic

        return anthropic.Anthropic(max_retries=2)   # reads the key itself; never printed

    try:
        names = store.instruments()["name"].dropna().to_dict()
    except Exception:  # noqa: BLE001 - names only
        names = None
    out = cs.run(store, day, client, model=a.model, names=names)
    (rep / f"cases-{day}.json").write_text(json.dumps(out, indent=1, ensure_ascii=False, default=str) + "\n")
    spent = sum(d["cost_usd"] for d in out.get("done", []))
    line = (f"{day}: {out['action']}; {len(out.get('done', []))} researched "
            f"({sum(d['ok'] for d in out.get('done', []))} passed), ${spent:.4f}"
            + (f"; {out['note']}" if out.get("note") else ""))
    print(line)
    for sk in out.get("skipped", []):
        print(f"  not sent {sk['case']}: {sk['why']}")
    if out.get("overrun"):
        o = out["overrun"]
        print(f"::warning::past case {o['case'][0]} {o['case'][1]} cost ${o['spent_usd']:.4f}, over its high "
              f"estimate ${o['high_usd']:.4f}; no further case researched tonight")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            f.write(line + "\n")
    if out["action"] in ("blocked", "unreachable") or not out["ok"]:
        print(f"::error::past-case research for {day}: {line}" + (f": {out['error']}" if out.get("error") else ""))
        return 1
    return 0


def cmd_learn(a, s) -> int:
    """Score the owner's market views and principles (learn.py). Does nothing, and exits 0, while migration
    20261129000500 is not applied or app_owner is empty. --dry-run computes everything and rolls it back."""
    from . import learn
    from .stats import causes

    store = _store(s)
    conn = getattr(store, "conn", None)
    if conn is None:
        print("learn: no database (DATABASE_URL is not set): nothing scored")
        return 0
    uid, why = learn.owner(conn)
    conn.rollback()
    if uid is None:
        print(f"learn: {why}")
        return 0
    labels, _ = causes.brief_labels(store.stored_briefs())
    out = learn.run(conn, store.load_panel(), labels, write=not a.dry_run)
    print(json.dumps(out, indent=1))
    Path(a.reports).mkdir(parents=True, exist_ok=True)
    (Path(a.reports) / "learn.json").write_text(json.dumps(out, indent=1) + "\n")
    return 0


def cmd_alfred(a, s) -> int:
    """Read-only probe: does each release's first print reach FRED's vintages on the release day? About 30 free
    FRED requests; writes reports/alfred.json; nothing to the store."""
    from .data import alfred

    if not s.fred_key:
        print("alfred: FRED_API_KEY is not set")
        return 1
    res = alfred.probe(s.fred_key, n=a.n)
    print(alfred.render(res))
    Path(a.reports).mkdir(parents=True, exist_ok=True)
    (Path(a.reports) / "alfred.json").write_text(json.dumps(res, indent=1) + "\n")
    return 0


def cmd_earnprobe(a, s) -> int:
    """Read-only probe: how far back EODHD and Finnhub serve EPS actuals and estimates (1 EODHD call, and 20
    Finnhub calls, one per name and window; nothing stored). Writes reports/earnprobe.json."""
    from .data import earnprobe as ep
    from .data import eodhd, finnhub

    res: dict = {"names": list(ep.NAMES)}
    try:
        raw = eodhd.earnings_calendar([f"{t}.US" for t in ep.NAMES], s.eodhd_key, ep.EODHD_FROM)
        res["eodhd"] = ep.summarise(ep.eodhd_rows(raw))
    except Exception as e:  # noqa: BLE001 - a refused endpoint is the answer
        res["eodhd"] = {"error": f"{type(e).__name__}: {e}"}
    fin = {}
    for start, end in ep.FINNHUB_WINDOWS:
        frames, errors = [], {}
        for t in ep.NAMES:
            try:
                frames.append(finnhub.earnings(s.finnhub_key, start, end, symbol=t))
            except Exception as e:  # noqa: BLE001 - report and keep probing
                errors[t] = f"{type(e).__name__}: {e}"[:200]
        rows = pd.concat([f for f in frames if f is not None and not f.empty], ignore_index=True) if any(
            f is not None and not f.empty for f in frames) else pd.DataFrame()
        fin[f"{start}..{end}"] = {**ep.summarise(ep.finnhub_rows(rows)), "errors": errors}
    res["finnhub"] = fin
    print(json.dumps(res, indent=1))
    Path(a.reports).mkdir(parents=True, exist_ok=True)
    (Path(a.reports) / "earnprobe.json").write_text(json.dumps(res, indent=1) + "\n")
    return 0


def cmd_fredterms(a, s) -> int:
    """Read-only: each FRED series' notes and release notes, with every sentence about copyright, permission or
    licences, and FRED's API terms page (data/fredterms.py). About 3 free FRED calls a series; nothing stored.
    Writes reports/fredterms.json and reports/fredterms_api_terms.txt."""
    from .data import fredterms

    if not s.fred_key:
        print("fredterms: FRED_API_KEY is not set: nothing read")
        return 0
    res = fredterms.report(s.fred_key)
    status, text = fredterms.read_api_terms()
    res["api_terms"] = status
    for r in res["series"]:
        print(f"{r['id']}: {r.get('title')} | release: {(r.get('release') or {}).get('name')}")
        for line in r.get("terms_in_series_notes", []) + r.get("terms_in_release_notes", []):
            print(f"    {line}")
        if "error" in r:
            print(f"    error: {r['error']}")
    print(f"series with terms wording: {', '.join(res['with_terms_wording']) or 'none'}")
    print(f"API terms page: {status}")
    out = Path(a.reports)
    out.mkdir(parents=True, exist_ok=True)
    (out / "fredterms.json").write_text(json.dumps(res, indent=1) + "\n")
    (out / "fredterms_api_terms.txt").write_text((text or status) + "\n")
    return 0


def cmd_earnbackfill(a, s) -> int:
    """Older company results from Alpha Vantage into calendar_events (earnbackfill.py). Dry run unless --write:
    up to --limit calls (the free key allows 25 a day), nothing stored. Writes reports/earnbackfill.json."""
    from . import earnbackfill as eb
    from .data import earnhist

    if not s.alphavantage_key:
        print("earnbackfill: ALPHAVANTAGE_API_KEY is not set: nothing fetched")
        return 0
    if getattr(a, "compare", False) and a.write:
        print("earnbackfill: --compare is read-only and cannot be combined with --write. Nothing fetched.")
        return 2
    if getattr(a, "compare", False) and getattr(a, "names", None):
        print("earnbackfill: --compare picks its own names and cannot be combined with --names. Nothing fetched.")
        return 2
    store = _store(s)
    if a.write and not hasattr(store, "insert_events_if_absent"):
        print("earnbackfill: --write needs Store.insert_events_if_absent (INSERT ... ON CONFLICT DO NOTHING), "
              "which this version does not have; see analyst/schema/earnings_backfill.md. Nothing fetched.")
        return 2
    meta = store.instruments()
    stocks = meta[meta["asset_class"].eq("stock") & meta["in_universe"].fillna(False).astype(bool)].index
    stored = store.stored_events() if hasattr(store, "stored_events") else store.load_panel().events
    today = pd.Timestamp(jobs.today_et())
    if getattr(a, "compare", False):
        return _earnbackfill_compare(a, s, store, list(stocks), stored, today)
    asof = pd.Timestamp(a.asof) if a.asof else today - pd.Timedelta(days=eb.FINNHUB_HORIZON_DAYS)
    names = getattr(a, "names", None)
    if names:   # exactly these tracked names (e.g. the ones a dry run was read for), in this order, up to --limit
        wanted = list(dict.fromkeys(n.strip() for n in names.split(",") if n.strip()))   # each name once
        untracked = [n for n in wanted if n not in set(stocks)]
        if untracked:
            print(f"earnbackfill: not tracked names, nothing fetched: {', '.join(untracked)}")
            return 2
        chosen = wanted[:max(0, a.limit)]
    else:
        chosen = eb.pick(list(stocks), stored, a.limit, day=today)
    fetched, asked, errors = eb.fetch_many(
        chosen,
        lambda t: earnhist.av_rows(earnhist.av_fetch(t, s.alphavantage_key), t, asof), eb.PAUSE)
    if not fetched.empty:
        fetched = fetched[pd.to_datetime(fetched["date"]) <= asof]
    cut = store.listing_cut() if hasattr(store, "listing_cut") else None
    fetched, listing = eb.listing_day_rows(fetched, cut)
    fetched, unconfirmed = eb.unconfirmed_date_rows(fetched, stored)
    add, skipped = eb.plan(fetched, stored, list(stocks))
    # Timing is kept only where the prices support it (earncheck.timing_rule), in a dry run too, so the
    # decisions can be read before anything is written. No further provider call. The summary is built after
    # the rule, so each name's `timed` share is what would be stored.
    from . import earncheck

    year = getattr(a, "timing_from", None)
    closes = _closes(store, asked, fetched, today) if not fetched.empty else None
    add, decisions = earncheck.timing_rule(add, fetched, closes, year)
    res = eb.summary(add, skipped, asked, errors, listing, unconfirmed)
    # Which tracked names the listing rule applies to at all (a run with --limit 0 makes no call and shows it).
    res["listing_cut"] = {t: str(d.date()) for t, d in sorted((cut or {}).items()) if t in set(stocks)}
    print("listing cut (tracked names whose first stored price is later than the history's first date; their "
          "reports through the date shown are left out): "
          + (", ".join(f"{t} through {d}" for t, d in res["listing_cut"].items()) or "none"))
    # The stored rows the rule hides, per name in the cut: expected only the listing-day rows (one each).
    hidden = store.listing_hidden() if hasattr(store, "listing_hidden") else None
    res["listing_hidden"] = {t: [] for t in res["listing_cut"]}
    if hidden is not None and not hidden.empty:
        tk = hidden["event_key"].astype(str).str.split(":", n=1).str[1]
        for t, d in sorted(zip(tk, pd.to_datetime(hidden["date"]).dt.date.astype(str), strict=True)):
            if t in res["listing_hidden"]:
                res["listing_hidden"][t].append(d)
    for t, cut_day in res["listing_cut"].items():
        days = res["listing_hidden"][t]
        print(f"  {t}: cut {cut_day}; hides {len(days)} stored row{'' if len(days) == 1 else 's'}"
              + (f": {', '.join(days)}" if days else ""))
    res["asof"], res["written"] = str(asof.date()), 0
    res["timing_from"] = year
    res["timing"] = decisions
    res["timed"] = int(add["time_et"].notna().sum()) if not add.empty else 0
    for t, decs in decisions.items():
        print(f"{t}: " + "; ".join(f"{d} {'kept' if v['kept'] else 'not known'} ({v['reason']})"
                                   for d, v in decs.items()))
    if a.write and not add.empty:
        store.insert_events_if_absent(add)
        res["written"] = len(add)
    print(json.dumps(res, indent=1))
    Path(a.reports).mkdir(parents=True, exist_ok=True)
    (Path(a.reports) / "earnbackfill.json").write_text(json.dumps(res, indent=1) + "\n")
    return 0


def _closes(store, names, fetched, today):
    """Stored adjusted closes, dates x tickers, for `names` and the benchmark, from just before the first report."""
    from .earncheck import BENCH

    start = str((pd.to_datetime(fetched["date"]).min() - pd.Timedelta(days=10)).date())
    px = store.price_rows(sorted({*names, BENCH}), start, str(pd.Timestamp(today).date()))
    if px is None or px.empty:
        return None
    return (px.assign(adj_close=pd.to_numeric(px["adj_close"]), date=pd.to_datetime(px["date"]))
            .pivot_table(index="date", columns="ticker", values="adj_close"))


def _earnbackfill_compare(a, s, store, stocks, stored, today) -> int:
    """`mca earnbackfill --compare`: fetch as of today, names with stored Finnhub rows first, and check Alpha
    Vantage against Finnhub and against prices (earncheck.py). Writes nothing but reports/earnbackfill_compare.json."""
    from . import earnbackfill as eb
    from . import earncheck
    from .data import earnhist

    fin = stored[stored["source"].astype(str).eq("finnhub")] if stored is not None and not stored.empty else stored
    prefer = set(fin["ticker"].dropna()) if fin is not None and not fin.empty else set()
    names = eb.pick(stocks, None, a.limit, day=today, prefer=prefer)
    fetched, asked, errors = eb.fetch_many(
        names, lambda t: earnhist.av_rows(earnhist.av_fetch(t, s.alphavantage_key), t, today), eb.PAUSE)
    res: dict = {"asked": asked, "errors": errors, "asof": str(today.date()), "written": 0,
                 "reports_fetched": len(fetched)}
    res["finnhub"] = earncheck.compare_finnhub(fetched, stored)
    if not fetched.empty:
        res["prices"] = earncheck.timing_check(fetched, _closes(store, asked, fetched, today))
    print(json.dumps(res, indent=1))
    Path(a.reports).mkdir(parents=True, exist_ok=True)
    (Path(a.reports) / "earnbackfill_compare.json").write_text(json.dumps(res, indent=1) + "\n")
    return 0


def cmd_gkg(a, s) -> int:
    """News coverage by GKG theme (data/gkg.py) for UTC days START..END: 24 files a day. Dry run unless --write,
    which inserts the shares as macro series 'news:<topic>' (source gdelt_gkg) and never changes a stored value,
    and never stores a UTC day still open (jobs.news_day_closed; listed in not_stored_open); it refuses while any
    stored 'news:' row has another source. Writes reports/gkg.json."""
    from .data import gkg
    from .store import macro_long

    store = None
    if a.write:
        store = _store(s)
        if not (hasattr(store, "insert_macro_if_absent") and hasattr(store, "macro_sources")):
            print("gkg: --write needs Store.insert_macro_if_absent (INSERT ... ON CONFLICT DO NOTHING) and "
                  "Store.macro_sources, which this version does not have; see analyst/schema/news_gkg.md. "
                  "Nothing fetched.")
            return 2
        other = gkg.foreign_sources(store.macro_sources("news:"))
        if other:
            print(f"gkg: --write refused: stored news series come from another source ({other}); GKG shares are a "
                  "different measure and are not added beside them. Nothing fetched.")
            return 2
    days = pd.date_range(a.start, a.end or a.start, freq="D")
    cov = gkg.coverage(list(days))
    res = {"days": cov.attrs["days"], "refused": cov.attrs["refused"], "not_covered": cov.attrs["not_covered"],
           "values": {str(d.date()): {t: round(float(v), 4) for t, v in r.items()} for d, r in cov.iterrows()},
           "written": 0, "citation": dict(gkg.CITATION)}
    if store is not None and not cov.empty:
        from .jobs import news_day_closed, utc_now

        now = utc_now()
        closed = [d for d in cov.index if news_day_closed(d, (cov.attrs["days"].get(str(d.date())) or {}).get(
            "files_read"), now)]
        res["not_stored_open"] = [str(d.date()) for d in cov.index if d not in closed]   # still open in UTC
        if closed:
            res["written"] = store.insert_macro_if_absent(
                macro_long(cov.loc[closed].rename(columns=lambda c: f"news:{c}"), gkg.SOURCE))
    print(json.dumps(res, indent=1))
    Path(a.reports).mkdir(parents=True, exist_ok=True)
    (Path(a.reports) / "gkg.json").write_text(json.dumps(res, indent=1) + "\n")
    return 0


def cmd_evaluate(a, s):
    """Score drafts (DIR/<date>.draft.json, optional DIR/<date>.search_urls.json) on the fixed days. No model."""
    from .brief import evaluate

    src = Path(a.drafts)
    store = _store(s)
    days = a.days.split(",") if a.days else [d for d, _ in evaluate.DAYS]
    drafts, packs, urls = {}, {}, {}
    for d in days:
        f = src / f"{d}.draft.json"
        if f.exists():
            drafts[d] = json.loads(f.read_text())
            pk = store.load_pack(d)
            if pk is not None:
                packs[d] = pk
        u = src / f"{d}.search_urls.json"
        if u.exists():
            urls[d] = set(json.loads(u.read_text()))
    rep = evaluate.run(drafts, packs, urls, days, instruments=store.instruments())
    path = evaluate.write(rep, a.reports)
    print(path.read_text())
    return 0


def cmd_exdiv(a, s):
    """On SPY's ex-dividend days, does the benchmark check read "gap"? (Read-only.)"""
    from .data import eodhd
    from .stats import benchmark

    panel = _store(s).load_panel()
    start = (panel.last_date() - pd.Timedelta(days=int(a.years * 365))).date()
    rows = eodhd.dividends("SPY.US", s.eodhd_key, start)
    ex = [pd.Timestamp(d) for d in rows.index if pd.Timestamp(d) in panel.dates]
    print(f"SPY ex-dividend days since {start} (EODHD): {len(ex)}")
    # FRED's S&P 500 for the whole span: the store keeps only recent levels.
    lvl = jobs._index_twin("SPY", s.fred_key, start - pd.Timedelta(days=10))
    if not lvl.empty:
        macro = panel.macro.copy() if not panel.macro.empty else pd.DataFrame(index=panel.dates)
        macro = macro.reindex(macro.index.union(lvl.index))
        macro["SP500"] = macro.get("SP500", pd.Series(dtype=float)).combine_first(lvl)
        from dataclasses import replace
        panel = replace(panel, macro=macro)
    print(f"{'ex-date':<11} {'dividend':>8} {'today':>9}  SPY vs members        SPY vs FRED SP500")
    gaps = 0
    for d in ex:
        b = benchmark.check(panel.asof(d), d, members_from=panel)
        cells = []
        for against in ("members", "SP500"):
            c = next((c for c in b["comparisons"] if c["fund"] == "SPY" and c["against"] == against), None)
            if not c or c["state_today"] == "unchecked":
                cells.append(f"{'unchecked':<20}")
                continue
            g = next((g for g in c["gaps"] if g["date"] == d.date().isoformat()), None)
            spy = panel.close["SPY"].pct_change(fill_method=None).get(d)
            cells.append(f"{c['state_today']:<4} SPY {spy:+.2%}" + (f" gap {g['gap']:+.2%}" if g else ""))
        gaps += b["state_today"] == "gap"
        print(f"{d.date()!s:<11} {float(rows.loc[d.date().isoformat(), 'value']):>8.3f} {b['state_today']:>9}  "
              + "  ".join(cells))
    print(f"\n{gaps} of {len(ex)} ex-dividend days read 'gap' (line {0.005:.1%}).")
    return 0


def _miss_window(stale_at: list, on_at: list) -> str:
    """Where a name's unapplied action lies, from the reference dates it reads stale and on basis at."""
    last = max(stale_at)
    later = sorted(r for r in on_at if r > last)
    return f"between {last} and {later[0]}" if later else f"after {last}"


def cmd_rebase(a, s) -> int:
    """Re-base named instruments' stored adjusted closes on EODHD's present basis (rebase.py). Run it only as a
    Manual tasks run, never while a Daily close is running or queued. Per name: its dividend and split lists after
    --ref R and one per-symbol history; one bulk-file read at R and at the session before each listed ex-date. A
    name is refused unless the provider history agrees with the bulk file at each of those dates and every shared
    raw close agrees within rounding. A dry run unless --write, which writes only the adjusted closes of dates
    already stored; no pack, brief, first print or board. Both name the saved pack days whose one-day return would
    change. --write (the planner, 2026-12-16): never on a weekday before 23:00Z or before the previous night's late
    entries have all run, since the retime and late entries read the stored adjusted closes; never while a Daily
    close is running or queued; never without the owner's decision on the dry run's output. A dry run is not bound
    by this."""
    from . import rebase

    names = list(dict.fromkeys(t.strip() for t in a.names.split(",") if t.strip()))
    return rebase.run(s, _store(s), names, pd.Timestamp(a.ref).date(), write=a.write, max_calls=a.max_calls)


def cmd_dividend(a, s) -> int:
    """Apply one listed cash dividend to one name's stored adjusted closes (dividend.py; unit U-A, the planner and
    the reviewer, 2026-12-23). Run it only as a Manual tasks run, never while a Daily close is running or queued.
    Two calls (the name's dividend and split lists) and one to three bulk-file reads at R. A dry run unless --write,
    which writes only the adjusted closes before the ex-date, and only with --amount equal to the list's and
    --source naming the basischeck --lists run the reviewer read. --write: never on a weekday before 23:00Z or
    before the previous night's late entries have all run; never without the owner's decision on a dry run the
    reviewer has read. A dry run is not bound by this."""
    from . import dividend

    return dividend.run(s, _store(s), a.ticker.strip(), pd.Timestamp(a.ex).date(), amount=a.amount,
                        ref=pd.Timestamp(a.ref).date() if a.ref else None, source=a.source or "", write=a.write)


def cmd_basischeck(a, s) -> int:
    """Read-only: is each stored US name's and industry fund's price history on EODHD's present basis (basis.py)?
    One bulk-file read for each --ref date R: the stored adjusted close at R against the provider's present one.
    --lists START:END also reads EODHD's split and dividend lists for each trading day in the range (2 calls a
    day), to explain a ratio and to tell a step too small to see from rounding, and prints the smallest step they
    list. Each R prints the full distribution of |ratio - 1| by decade and its 20 largest and 20 smallest non-zero
    values with prices: the measurement a tolerance is to be chosen from. The labels use a provisional tolerance:
    max(rounding, 1e-4) by default (basis.step_tolerance), or --tolerance X for every name. --premise NAMES: names whose history is known to
    be freshly fetched; any of them stale prints PREMISE CHECK FAILED and exits 1. Refuses (exit 1, no call) when
    the planned calls exceed --max-calls. Writes nothing."""
    from . import basis, clock
    from .data import eodhd
    from .data.http import SourceError

    refs = sorted({pd.Timestamp(x).date() for x in a.ref})
    days: list = []
    if a.lists:
        lo, _, hi = a.lists.partition(":")
        days = [d for d in pd.date_range(lo, hi or lo).date if clock.is_trading_day(d)]
    premise = [t.strip() for t in (a.premise or "").split(",") if t.strip()]
    planned = len(refs) + 2 * len(days)
    print(f"planned EODHD calls: {planned} ({len(refs)} bulk-file read{'s' if len(refs) != 1 else ''} for --ref "
          f"{', '.join(map(str, refs))}; {2 * len(days)} list reads for {len(days)} trading day"
          f"{'s' if len(days) != 1 else ''} in --lists); --max-calls {a.max_calls}")
    if planned > a.max_calls:
        print(f"::error::basischeck refused: {planned} calls planned, more than --max-calls {a.max_calls}; "
              "nothing was asked")
        return 1
    store = _store(s)
    meta = store.instruments(industry=True)
    names = sorted(t for t in meta.index if jobs.exchange(t) == "US")
    others = sorted(t for t in meta.index if jobs.exchange(t) != "US")
    funds = set(meta.index[meta["asset_class"].astype(str) == jobs.INDUSTRY]) if "asset_class" in meta.columns else set()
    calls = 0
    notes: list[str] = []
    acts_by_day = {}
    for d in days:
        calls += 2
        try:
            acts_by_day[d] = eodhd.corporate_actions(s.eodhd_key, d)
        except SourceError as e:
            notes.append(f"lists for {d}: not read ({e})")
    listed = basis.listed_actions(acts_by_day, set(names))
    close_before: dict[str, dict] = {}
    if listed:
        exs = [x["ex"] for acts in listed.values() for x in acts]
        pr = store.price_rows(sorted(listed), (min(exs) - timedelta(days=14)).isoformat(), max(exs).isoformat())
        for t, g in pr.groupby("ticker"):
            g = g.assign(date=pd.to_datetime(g["date"]).dt.date).sort_values("date")
            for x in listed[t]:
                before = g[g["date"] < x["ex"]]
                if len(before):
                    close_before.setdefault(t, {})[x["ex"]] = float(before["close"].iloc[-1])
    results: dict = {}
    for r in refs:
        calls += 1
        try:
            bulk = eodhd.bulk_last_day(s.eodhd_key, r)
        except SourceError as e:
            notes.append(f"R = {r}: the bulk file was not read ({e})")
            continue
        bulk = bulk[~bulk.index.duplicated(keep="first")]
        dated = bulk[pd.to_datetime(bulk["date"]).dt.date == r] if not bulk.empty else bulk
        present = {t: dated.at[t, "adj_close"] for t in names if t in dated.index}
        rows = store.price_rows(names, r.isoformat(), r.isoformat())
        stored = {x["ticker"]: x["adj_close"] for x in rows.to_dict("records") if pd.Timestamp(x["date"]).date() == r}
        expected = {}
        for t, acts in listed.items():
            after = [x for x in acts if x["ex"] > r]
            v = basis.implied_ratio(after, close_before.get(t, {})) if after else None
            if v is not None:
                expected[t] = v
        results[r] = (basis.stale_since(stored, present, names, expected, fixed=a.tolerance), expected)

    failed = []
    for r, (df, _) in results.items():
        got = df.set_index("ticker")
        for t in premise:
            if t in got.index and got.at[t, "verdict"] == basis.STALE:
                failed.append(f"{t} at {r} (ratio {got.at[t, 'ratio']:.6f})")
    missing = [t for t in premise if t not in names]
    if failed:
        print(f"PREMISE CHECK FAILED: {len(failed)} of the names given as freshly fetched read stale: "
              f"{'; '.join(failed)}. The check rests on the bulk file for a past date carrying the present basis; "
              "until this is explained, read no verdict below as settled.")
    elif premise:
        print(f"premise check: the {len(premise) - len(missing)} stored names given read on basis or have no row at "
              "every R read" + (f"; not stored: {', '.join(missing)}" if missing else ""))
    for n in notes:
        print(n)
    if a.tolerance is None:
        print("labels: provisional; a name is stale when |ratio - 1| is above its rounding tolerance or "
              f"{basis.STEP_FLOOR:g}, whichever is larger (the default; the rounding tolerance is half a unit in the "
              "last decimal of each side, relative to each value, summed). --tolerance X sets one number for every "
              "name instead")
    else:
        print(f"labels: provisional; a name is stale when |ratio - 1| is above --tolerance {a.tolerance:g}, one "
              "number for every name (the rounding tolerance, the default, is shown at each R for comparison)")
    print("not covered: the US bulk file has no FX, index, crypto, futures or FRED macro series; stored instruments "
          f"not on a US exchange, not read ({len(others)}): "
          + (", ".join(f"{t} ({jobs.exchange(t)})" for t in others) or "none"))
    if days:
        steps = basis.listed_steps(listed, close_before)
        known = [x for x in steps if x["step"] is not None]
        print(f"listed steps (--lists {a.lists}): {len(steps)} split or dividend row{'s' if len(steps) != 1 else ''} "
              f"for stored names, {len(steps) - len(known)} with no amount or no prior close; smallest step "
              "(a dividend over the close before its ex-date, a split's |factor - 1|):")
        for x in known[:5]:
            close = f", close before {x['close']:.10g}" if x["close"] is not None else ""
            print(f"  {x['ticker']} {x['step']:.2e}: {x['text']} ex {x['ex']}{close}")

    def acts_text(t: str, after) -> str:
        acts = [x for x in listed.get(t, []) if x["ex"] > after]
        return "; ".join(f"{x['text']} ex {x['ex']}" for x in acts) if acts else "none in --lists range"

    stale_by: dict[str, dict] = {}
    for r, (df, expected) in results.items():
        counts = df["verdict"].value_counts()
        print(f"\nR = {r}: {len(df)} names read; " + ", ".join(f"{v} {int(counts.get(v, 0))}" for v in basis.VERDICTS))
        tols = df["rounding"].dropna()
        if len(tols):
            print(f"  rounding tolerance at R: median {tols.median():.1e}, largest {tols.max():.1e}: half a unit in "
                  f"the last decimal of each value, at its own decimals (at least {basis.MIN_DECIMALS}; at most "
                  f"{df.attrs['stored_decimals']} for stored adjusted closes and {df.attrs['bulk_decimals']} for the "
                  "bulk file's, each side's most common count), each relative to its value, summed; a step below a "
                  "name's rounding tolerance cannot be told from rounding")
        both = df[df["ratio"].notna()].assign(dev=lambda f: (f["ratio"].astype(float) - 1).abs())
        print(f"  |ratio - 1| by decade, {len(both)} names with both values: "
              + "; ".join(f"{k}: {n}" for k, n in basis.decade_counts(both["dev"])))
        nonzero = both[both["dev"] > 0]
        for label, part in (("largest", nonzero.sort_values(["dev", "ticker"], ascending=[False, True])),
                            ("smallest non-zero", nonzero.sort_values(["dev", "ticker"]))):
            print(f"  {label} |ratio - 1| ({min(20, len(part))} of {len(part)}):")
            for _, x in part.head(20).iterrows():
                print(f"    {x['ticker']} {x['dev']:.2e}: stored {x['stored']:.10g}, bulk {x['bulk']:.10g}, "
                      f"{x['verdict']}")
        on = df[df["verdict"] == basis.ON_BASIS]
        if len(on):
            print(f"  largest |ratio - 1| among names on basis: {(on['ratio'] - 1).abs().max():.1e}")
        for _, x in df[df["verdict"] == basis.STALE].iterrows():
            t = x["ticker"]
            e = expected.get(t)
            why = ("" if e is None else f", implies {e:.6f}, "
                   + ("explained" if abs(x["ratio"] - e) <= max(x["tol"], 0.1 * abs(e - 1)) else "not explained"))
            fund = " (industry fund)" if t in funds else ""
            print(f"  stale: {t}{fund} ratio {x['ratio']:.6f} (tolerance {x['tol']:.1e}); listed: {acts_text(t, r)}{why}")
            stale_by.setdefault(t, {})[r] = x["ratio"]
        for _, x in df[df["verdict"] == basis.TOO_SMALL].iterrows():
            print(f"  too small to tell: {x['ticker']} ratio {x['ratio']:.6f}, tolerance {x['tol']:.1e}; listed: "
                  f"{acts_text(x['ticker'], r)}, implies {expected[x['ticker']]:.8f}")
        for v in (basis.NO_STORED, basis.NO_BULK):
            ts = df.loc[df["verdict"] == v, "ticker"].tolist()
            if ts:
                print(f"  {v} ({len(ts)}): {', '.join(ts)}")

    print(f"\ntotals: {len(stale_by)} stale name{'s' if len(stale_by) != 1 else ''} at any R read; EODHD calls "
          f"made: {calls}")
    if stale_by:
        print("stale names, with the day and the ratio:")
        for t in sorted(stale_by):
            on_at = [r for r, (df, _) in results.items()
                     if not df.empty and df.set_index("ticker").at[t, "verdict"] == basis.ON_BASIS]
            last = max(stale_by[t])
            acts = [x for x in listed.get(t, []) if x["ex"] > last]
            day = (", ".join(f"ex {x['ex']} ({x['text']})" for x in acts) if acts
                   else f"unlisted action {_miss_window(list(stale_by[t]), on_at)}")
            ratios = ", ".join(f"{v:.6f} at R {r}" for r, v in sorted(stale_by[t].items()))
            print(f"  {t}: {day}; ratio {ratios}")
    print("Nothing was written.")
    return 1 if failed else 0


def cmd_retime(a, s) -> int:
    """Time again the saved cards whose 5-minute bars were not served when their day was saved (jobs.retime).
    Fetches those days' bars from EODHD and writes brief_retimes; the pack, its hash and the brief are not
    changed, and no model is called. Exit 0 whatever was found: a failed fetch is reported, not fatal."""
    from . import jobs

    if not s.eodhd_key:
        print("retime: no EODHD key; nothing done")
        return 0
    today = pd.Timestamp(a.today).date() if a.today else pd.Timestamp.now(tz="America/New_York").date()
    issues: list[str] = []
    rows = jobs.retime(s, _store(s), today, a.sessions, print, issues)
    print(f"retime: {len(rows)} card(s) written" + (f"; issues: {'; '.join(issues)}" if issues else ""))
    return 0


def cmd_boards(a, s) -> int:
    """The principles and industries boards for a day saved complete (boards.run), last of the nightly work. Exit 0
    whatever happened: a board failing is logged and never fails the run; no model is called."""
    from . import boards

    today = pd.Timestamp(a.today).date() if a.today else pd.Timestamp.now(tz="America/New_York").date()
    issues: list[str] = []
    boards.run(s, _store(s), today, print, issues)
    if issues:
        print(f"boards: issues: {'; '.join(issues)}")
    return 0


def cmd_library_versions(a, s) -> int:
    """library_versions rows not yet stored, each history frozen at `added`: the only path that writes a version
    row (the nightly step never does). A forward entry that fails the freeze guard is refused and listed. A --write
    refused while a Daily close may be between its save and its boards step exits 1 (boards.FREEZE_RULE)."""
    from . import boards

    try:
        boards.library_versions(_store(s), write=a.write)
    except boards.FreezeRefused as e:
        print(f"::error::{e}")
        return 1
    return 0


def cmd_freeze_check(a, s) -> int:
    """Read-only: whether each stored version's frozen history reproduces on the first prints its freeze read
    (boards.freeze_check). Exits 1 on anything the planner must decide. --rounding: what rounding the first prints
    to 4 dp, and each surprise too, would change instead (boards.rounding_check)."""
    from . import boards

    if getattr(a, "rounding", False):
        return boards.rounding_check(_store(s))
    return boards.freeze_check(_store(s))


def _freeze_rule() -> str:
    from .boards import FREEZE_RULE

    return FREEZE_RULE.replace("%", "%%")


def cmd_firstprints(a, s) -> int:
    """The first-print backfill for the library's surprise series (ALFRED, free; one request a series a year)."""
    from . import boards

    if not s.fred_key:
        print("firstprints: FRED_API_KEY is not set: nothing read")
        return 0
    n = boards.backfill_first_prints(s, _store(s), write=a.write, start=a.start)
    print(f"firstprints: {n} first prints " + ("written" if a.write else "found (dry run: nothing written)"))
    return 0


def cmd_industry_history(a, s) -> int:
    """The industry funds' lookup rows and history, and DFII10, SAHMREALTIME and DFEDTAR (by hand, once)."""
    from . import boards

    boards.industry_history(s, _store(s), write=a.write)
    return 0


def cmd_macro_history(a, s) -> int:
    """The earlier history of stored FRED series (by hand): only rows before each series' first stored value are
    added; a stored value is never changed. A dry run unless --write."""
    from . import boards

    try:
        boards.macro_history(s, _store(s), [x.strip() for x in a.series.split(",") if x.strip()], write=a.write)
    except ValueError as e:
        print(f"macro-history: {e}")
        return 2
    return 0


def cmd_probe_industries(a, s) -> int:
    """Read-only: one bulk request; does each industry fund have a row dated the day?"""
    from . import boards

    if not s.eodhd_key:
        print("probe-industries: no EODHD key; nothing read")
        return 0
    boards.probe_industries(s, a.day)
    return 0


def cmd_intraday(a, s):
    """What prices_intraday holds, whether flagged instruments have bars, and what EODHD serves (read-only)."""
    from .data import eodhd
    from .store import PgStore

    st = _store(s)
    if isinstance(st, PgStore):
        q = st._frame
        tot = q("select count(*) n, count(distinct ticker) tickers, count(distinct ts::date) days, "
                "min(ts) first, max(ts) last from prices_intraday")
        print("prices_intraday:", tot.to_dict("records")[0])
        by = q("select ts::date as day, count(distinct ticker) tickers, count(*) bars, "
               "string_agg(distinct ticker, ',') names from prices_intraday group by 1 order by 1 desc limit 60")
        print(by.to_string(index=False) if not by.empty else "  no bars stored")
        fl = q("select a.date, a.check_type, a.subject, a.cluster, "
               "(select count(*) from prices_intraday i where i.ticker = split_part(a.subject, ':', 1) "
               " and i.ts >= a.date and i.ts < a.date + 1) bars "
               "from anomalies a where a.flagged order by a.date desc, a.cluster nulls last limit 200")
        print(f"\nflagged rows in anomalies: {len(fl)}")
        if not fl.empty:
            print(fl.to_string(index=False))
        b = q("select date, status from briefs order by date desc limit 20")
        print("\nbriefs:", b.to_dict("records"))
        if a.brief:
            row = q("select data_pack, pack_hash, updated_at from briefs where date = %s", (a.brief,)) \
                if st.has_brief_columns() else q("select data_pack, null as pack_hash, updated_at from briefs "
                                                 "where date = %s", (a.brief,))
            if row.empty:
                print(f"\nno brief stored for {a.brief}")
            else:
                pk = row.iloc[0]["data_pack"]
                pk = pk if isinstance(pk, dict) else json.loads(pk)
                ch, bm = pk["chance"], pk.get("benchmark") or {}
                print(f"\nBRIEF {a.brief} (updated {row.iloc[0]['updated_at']}, pack_hash {row.iloc[0]['pack_hash']})")
                print(f"  {ch['flags']} flags, {ch['expected']:.2f} expected, {ch['tests']} tests, verdict {ch['verdict']}; "
                      f"benchmark {bm.get('state')} / today {bm.get('state_today')}; {len(pk['cards'])} cards")
                # For comparing two runs of the same date: row counts and a digest of each stored section.
                # The digests are of the stored JSON, for this comparison only; pack_hash is never recomputed.
                n = q("select (select count(*) from prices_daily where date = %(d)s) prices, "
                      "(select count(*) from prices_intraday where ts >= %(d)s::date and ts < %(d)s::date + 1) bars, "
                      "(select count(*) from anomalies where date = %(d)s) anomalies, "
                      "(select count(*) from anomalies where date = %(d)s and flagged) flagged, "
                      "(select count(*) from briefs where date = %(d)s) briefs, "
                      "(select count(*) from daily_features where date = %(d)s) features", {"d": a.brief})
                print("  rows for the date:", n.to_dict("records")[0])
                dig = {k: hashlib.sha256(json.dumps(v, sort_keys=True, default=str).encode()).hexdigest()[:12]
                       for k, v in sorted(pk.items())}
                print("  section digests:", dig)
                for c in pk["cards"]:
                    t = c.get("timing") or {}
                    how = (t.get("status") or "n/a") if t.get("applicable") else "not applicable"
                    extra = t.get("reason") or ""
                    if t.get("status") == "ok":
                        extra = (f"half {t['reached']['p50']}, overnight {t['shares']['overnight']:.0%}, "
                                 f"{t['path']['shape']}, {t['bars']}/{t['bars_expected']} bars")
                    print(f"  {c['id']:<28} {c['check']:<12} {str(c.get('display')):<18} timing {how}: {extra}")
                # Stored event reactions whose window touches the date (the events a run of it scores),
                # with how many 5-minute bars each panel ticker has on the event's own day.
                rx = q("select e.event_key, e.date, e.time_et, r.ticker, r.timing, r.r_30m, r.r_close, "
                       "(select count(*) from prices_intraday i where i.ticker = r.ticker and i.ts >= e.date "
                       " and i.ts < e.date + 1) bars_that_day "
                       "from event_reactions r join calendar_events e on e.id = r.event_id "
                       "where e.date between %(d)s::date - 4 and %(d)s::date order by e.date, e.event_key, r.ticker",
                       {"d": a.brief})
                print(f"  event_reactions rows for events {a.brief} and the 4 days before: {len(rx)}")
                for (k, d, tm), g in rx.groupby(["event_key", "date", "time_et"], dropna=False, sort=False):
                    r30 = g["r_30m"].dropna()
                    tm = tm if isinstance(tm, str) else ''
                    print(f"    {d} {k} {tm} ({g['timing'].iloc[0]}): {len(g)} tickers, r_30m set for {len(r30)}, "
                          f"bars that day {int(g['bars_that_day'].min())}-{int(g['bars_that_day'].max())}"
                          + (f"; r_30m {', '.join(f'{t} {v:+.4f}' for t, v in zip(g.loc[r30.index, 'ticker'], r30))}"
                             if len(r30) else ""))
    else:
        print("no DATABASE_URL: the local cache is not checked")
    if a.time:
        _time_probe(a.time, s)
    if not a.probe:
        return 0
    print("\nEODHD 5-minute bars served (nothing stored):")
    for spec in a.probe.split(","):
        t, d = spec.split("@")
        try:
            bars = eodhd.intraday(jobs.symbol(t), s.eodhd_key, d)
        except Exception as e:  # noqa: BLE001 - report and keep probing
            print(f"  {t} {d}: {type(e).__name__}: {e}")
            continue
        if bars.empty:
            print(f"  {t} {d}: none")
            continue
        idx = pd.DatetimeIndex(bars.index)
        tod = idx.hour * 60 + idx.minute
        reg = bars[(tod >= 570) & (tod < 960)]
        print(f"  {t} {d}: {len(bars)} bars {idx[0]} .. {idx[-1]} (Eastern); "
              f"{len(reg)} start 09:30-15:55, last regular {reg.index[-1] if len(reg) else None}, "
              f"first open {reg['open'].iloc[0] if len(reg) else None}, last close {reg['close'].iloc[-1] if len(reg) else None}")
    return 0


def _time_probe(specs: str, s) -> None:
    """Time a day's move from EODHD bars and daily prices, as a size card would be (nothing stored)."""
    from .data import eodhd
    from .report import timing_line
    from .stats import timing

    print("\nTiming from EODHD bars (nothing stored):")
    for spec in specs.split(","):
        t, d = spec.split("@")
        day = pd.Timestamp(d)
        try:
            daily = eodhd.history(jobs.symbol(t), s.eodhd_key, (day - pd.Timedelta(days=120)).date(), day.date())
            bars = eodhd.intraday(jobs.symbol(t), s.eodhd_key, day.date())
        except Exception as e:  # noqa: BLE001 - report and keep going
            print(f"  {t} {d}: {type(e).__name__}: {e}")
            continue
        if day not in daily.index:
            print(f"  {t} {d}: no daily bar")
            continue
        adj = daily["adj_close"].pct_change(fill_method=None)
        row = daily.loc[day]
        sess = {t: {"bars": bars, "open": float(row["open"]), "close": float(row["close"])}}
        card = {"check": "size", "ticker": t, "subject": t, "lead": {"detail": {}}}
        typ = float(adj.iloc[-61:-1].abs().median())
        out = timing.for_card(card, day, sess, {t: float(adj.loc[day])}, {t: typ})
        print(f"  {t} {d} ({adj.loc[day]:+.2%}): {timing_line(out)}")
        if out.get("status") == "ok":
            print("    " + json.dumps({k: out[k] for k in ("reached", "path", "bars", "bars_expected", "session")}))


def cmd_verify(a, s):
    return jobs.verify(_store(s), a.tickers.split(","), a.days, fred_key=s.fred_key, tiingo_key=s.tiingo_key)


def cmd_check(a, s):
    from . import keycheck

    return keycheck.run(s)


def cmd_prices(a, s):
    """Stored rows next to a fresh EODHD fetch: is a bad bar in the store, or still at the source?"""
    from .data import eodhd

    tickers = a.tickers.split(",")
    lo = (pd.Timestamp(a.start) - pd.Timedelta(days=7)).date().isoformat()
    rows = _store(s).price_rows(tickers, lo, a.end)
    for t in tickers:
        mine = rows[rows["ticker"] == t].copy()
        mine["date"] = pd.to_datetime(mine["date"])
        mine = mine.set_index("date").sort_index()
        for c in ("close", "adj_close", "volume"):
            mine[c] = pd.to_numeric(mine[c])
        try:
            fresh = eodhd.history(jobs.symbol(t), s.eodhd_key, lo, a.end) if s.eodhd_key else pd.DataFrame()
        except Exception as e:  # noqa: BLE001
            print(f"{t}: fresh fetch failed ({type(e).__name__})")
            fresh = pd.DataFrame()
        df = pd.DataFrame({
            "close": mine["close"], "adj": mine["adj_close"], "volume": mine["volume"],
            "ret_close": mine["close"].pct_change(), "ret_adj": mine["adj_close"].pct_change(),
        })
        if not fresh.empty:
            df["fresh_close"] = fresh["close"].reindex(df.index)
            df["fresh_adj"] = fresh["adj_close"].reindex(df.index)
        if t in jobs.FRED_TWIN and s.fred_key:
            from .data import fred

            twin = fred.series(jobs.FRED_TWIN[t], s.fred_key, lo)
            df[f"{jobs.FRED_TWIN[t]}_ret"] = twin.reindex(df.index).pct_change(fill_method=None)
        df = df.loc[pd.Timestamp(a.start):]
        print(f"\n{t}")
        print(df.to_string(float_format=lambda v: f"{v:,.6f}" if abs(v) < 1 else f"{v:,.2f}"))
    return 0


def cmd_history_test(a, s):
    spec = json.loads(Path(a.spec).read_text() if Path(a.spec).exists() else a.spec)
    store = _store(s)
    labels = None
    if history_test.uses_labels(spec):
        from .stats import causes

        labels, _ = causes.brief_labels(store.stored_briefs())
    res = history_test.run(store.load_panel(), spec, a.asof, labels=labels)
    print(json.dumps(res, indent=1, default=str))
    return 0


def cmd_sectors(a, s):
    """Rebuild the lookup table; with --dry-run, print what the rebuild would change and write nothing."""
    try:
        (jobs.preview_instruments if a.dry_run else jobs.save_instruments)(_store(s), jobs.build_instruments())
    except jobs.MembershipError as e:
        print(f"sectors: {e}")
        return 1
    return 0


def cmd_db_init(a, s):
    import psycopg

    if not s.database_url:
        print("DATABASE_URL is not set")
        return 1
    with psycopg.connect(s.database_url, autocommit=True) as c:
        exists = c.execute("select to_regclass('public.instruments')").fetchone()[0]
        if exists and not a.force:
            print("tables already exist; nothing to do")
            return 0
        # db-init re-applies every file in supabase/migrations, including ones the owner has not applied. A
        # database holding market data is the live one (or a copy of it): refused unless it is named.
        rows = c.execute("select count(*) from instruments").fetchone()[0] if exists else 0
        name = c.execute("select current_database()").fetchone()[0]
        if rows and a.database != name:
            print(f"::error::refused: this database holds {rows} instruments, and db-init would apply every "
                  "migration file, including ones not yet applied. Apply a migration by hand in the Supabase SQL "
                  "editor instead. To run it anyway against this database, pass --force --database "
                  "<its name> (the name is not printed here).")
            return 1
        for m in sorted((ROOT / "supabase" / "migrations").glob("*.sql")):
            print(f"applying {m.name}")
            c.execute(m.read_text())
    return 0


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    p = argparse.ArgumentParser(prog="mca", description="Market Close Analyst: data job and statistics engine")
    sub = p.add_subparsers(dest="cmd", required=True)

    d = sub.add_parser("demo", help="print a report for a synthetic market (no keys needed)")
    d.add_argument("--date")
    d.set_defaults(fn=cmd_demo)

    b = sub.add_parser("bootstrap", help="Phase 0: load the sector table and 20-30 years of history")
    b.add_argument("--years", type=int, default=30)
    b.add_argument("--tickers", help="comma-separated subset (default: universe + S&P 500)")
    b.set_defaults(fn=cmd_bootstrap)

    r = sub.add_parser("run", help="the daily job: fetch today's data, analyse, save, write the report")
    r.add_argument("--date", help="YYYY-MM-DD (default: today, US/Eastern)")
    r.add_argument("--reports", default="reports")
    r.add_argument("--skip-if-saved", action="store_true",
                   help="do nothing if the day is already saved (scheduled runs; a manual re-run omits it)")
    r.add_argument("--final", action="store_true",
                   help="no later schedule entry runs today (the last entry, or a run by hand): an incomplete "
                        "day's last log line says nothing retries")
    r.set_defaults(fn=cmd_run)

    wd = sub.add_parser("watchdog", help="exit 1 with an ::error:: if the previous NYSE trading day is not saved "
                                         "complete (the last step of every Daily close run; read-only)")
    wd.add_argument("--late-final", action="store_true",
                    help="this run is the last schedule entry and started after midnight in New York")
    wd.set_defaults(fn=cmd_watchdog)

    an = sub.add_parser("analyse", help="analyse a stored day without fetching anything")
    an.add_argument("date")
    an.add_argument("--reports", default="reports")
    an.set_defaults(fn=cmd_analyse)

    gp = sub.add_parser("gdelt", help="probe GDELT from this machine: its static GKG file, then a few spaced API requests; nothing stored")
    gp.add_argument("--gap", type=float, default=8.0, help="seconds between requests (GDELT asks for 5 or more)")
    gp.set_defaults(fn=cmd_gdelt)

    bc = sub.add_parser("bulkcheck", help="stored US names against a day's EODHD bulk file, and the non-US rows (read-only)")
    bc.add_argument("--date", required=True, help="YYYY-MM-DD, a trading day")
    bc.set_defaults(fn=cmd_bulkcheck)
    cal = sub.add_parser("calendar", help="check the NYSE calendar against stored SPY dates (read-only)")
    cal.add_argument("--start", default="2000-01-01")
    cal.add_argument("--end")
    cal.set_defaults(fn=cmd_calendar)

    mg = sub.add_parser("magnitude", help="replay a stored calibration.json for a magnitude route to unusual")
    mg.add_argument("file")
    mg.add_argument("--reports", default="reports")
    mg.set_defaults(fn=cmd_magnitude)

    rp = sub.add_parser("replay", help="Phase 1's gate: replay known days and dull days")
    rp.add_argument("dates", nargs="*", help=f"default: {', '.join(jobs.KNOWN_DAYS)}")
    rp.add_argument("--dull", type=int, default=5, help="also replay this many calm recent days")
    rp.add_argument("--reports", default="reports")
    rp.add_argument("--compare-benchmark", action="store_true",
                    help="run each date twice, SPY as traded and SPY following FRED's S&P 500 on days they part")
    rp.set_defaults(fn=cmd_replay)

    cb = sub.add_parser("calibrate", help="measure realised flag rates and the verdict cut-offs over many days (read-only)")
    cb.add_argument("--days", type=int, default=750, help="trading days to score, ending at the latest")
    cb.add_argument("--holdout", type=int, default=250, help="most recent days kept out of fitting cut-offs")
    cb.add_argument("--workers", type=int, default=0, help="processes (0: one per CPU)")
    cb.add_argument("--reports", default="reports")
    cb.add_argument("--detail", action="store_true",
                    help="also split by period, leave own_way out, and test own_way's beta window and rule halves")
    cb.set_defaults(fn=cmd_calibrate)
    dr = sub.add_parser("draft", help="render and validate a Phase 2 draft brief against its data pack")
    dr.add_argument("draft")
    dr.add_argument("pack")
    dr.set_defaults(fn=cmd_draft)
    rv = sub.add_parser("revalidate", help="read-only: stored briefs' drafts against their stored packs with the "
                                           "current validator (no model call, writes nothing)")
    rv.add_argument("dates", nargs="+")
    rv.add_argument("--show", action="store_true",
                    help="print each stored brief's text as stored instead (read-only; every line starts '| ')")
    rv.add_argument("--field", choices=SHOW_FIELDS, help="with --show: only this field")
    rv.set_defaults(fn=cmd_revalidate)
    ce = sub.add_parser("chance", help="read-only: each stored pack's flags against chance and its CHECKS RUN "
                                       "table, as the night's report printed them (writes nothing)")
    ce.add_argument("dates", nargs="+")
    ce.add_argument("--recompute", action="store_true",
                    help="also score each day again on the store as it is now (read-only, no model call) and count, "
                         "per check, the tests whose history is too short to flag and their expected. The recomputed "
                         "totals can differ from the stored ones with nothing wrong: the store has changed since that "
                         "night (a close stored later for a name held back with no close, re-fetched history), and "
                         "the day is rebuilt on today's store, not on that night's")
    ce.set_defaults(fn=cmd_chance)
    wr = sub.add_parser("write", help="the Phase 2 writer: --dry-run builds the two requests and estimates "
                                      "the cost (sends nothing); --send runs one day's calls (paid)")
    wr.add_argument("dates", nargs="+")
    mode = wr.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="build the requests and stop")
    mode.add_argument("--send", action="store_true",
                      help=f"send one day's calls; needs {SEND_SWITCH}=1 and ANTHROPIC_API_KEY (manual workflow)")
    mode.add_argument("--nightly", action="store_true",
                      help="write and save the day's brief (daily.yml); off unless MCA_WRITER is 'on'")
    mode.add_argument("--template", action="store_true",
                      help="one complete day with no cards: store the template brief (no model call, no key)")
    wr.add_argument("--force", action="store_true", help="with --nightly or --template: write again over a kept brief")
    wr.add_argument("--month-to-date", type=float, default=0.0, help="spend so far this month, USD, for the guard; used only without a store "
                    "(with one, the store's usage entries give it)")
    wr.add_argument("--recompute", action="store_true",
                    help="with --send: rebuild the day's pack in memory with today's code (nothing saved)")
    wr.add_argument("--pack", help="a data pack JSON file instead of the stored pack (one date)")
    wr.add_argument("--model", default="claude-opus-5-5", choices=["claude-opus-5-5", "claude-sonnet-5-5"])
    wr.add_argument("--reports", default="reports")
    wr.set_defaults(fn=cmd_write)
    mo = sub.add_parser("morning", help="the morning edition: a dry run (the requests and the estimate; nothing sent "
                                        "or saved) unless --send (paid at most once a date)")
    mo.add_argument("--date", help="the edition's date, YYYY-MM-DD (default: today in New York)")
    mo.add_argument("--send", action="store_true", help=f"write and save it; needs {SEND_SWITCH}=1 (manual workflow)")
    mo.add_argument("--force", action="store_true", help="write again over a stored model edition (never a withheld "
                                                          "one); does not lift the one-paid-edition lock")
    mo.add_argument("--second-paid", action="store_true",
                    help=f"a second paid edition for the date; needs {SECOND_PAID_SWITCH}=1 (manual second_paid box)")
    mo.add_argument("--probe", action="store_true",
                    help="no edition: one small research call and the reading of the pages it found, printed as counts "
                         f"and shapes. Free (the estimate only) unless {SEND_SWITCH}=1; needs --date, a day with no "
                         "trading, which its cost is booked under")
    mo.add_argument("--withhold", metavar="DATE",
                    help="hide the stored edition of DATE from the page: one change of its status, no model call, "
                         "nothing deleted; alone on the line. It is done only when the run is green and prints the "
                         "row read back as withheld: a waiting run can be replaced by a newer one")
    mo.add_argument("--clear-stop", metavar="DATE",
                    help="clear what stopped the paid editions on DATE, after a person has read that edition and the "
                         "owner has said yes: one free row naming what it clears; alone on the line")
    mo.add_argument("--reports", default="reports")
    mo.set_defaults(fn=cmd_morning)
    ep = sub.add_parser("evalpacks", help="the evaluation days' packs, rebuilt in memory from stored data, to "
                                          "reports/evalpacks/ (read-only on the store)")
    ep.add_argument("dates", nargs="*", help="YYYY-MM-DD (default: the fixed evaluation days)")
    ep.add_argument("--reports", default="reports")
    ep.add_argument("--log-packs", action="store_true", help="also print each pack as one JSON line (PACK <date> ...)")
    ep.set_defaults(fn=cmd_evalpacks)
    cs = sub.add_parser("causes", help="what followed each stored cause: brief labels and scheduled releases "
                                       "against same-size moves (read-only on the store)")
    cs.add_argument("--reports", default="reports")
    cs.add_argument("--no-releases", action="store_true", help="brief labels only")
    cs.set_defaults(fn=cmd_causes)
    ca = sub.add_parser("cases", help="research the causes of a stored day's past cases (off unless MCA_CASES is "
                                      "on; --dry-run sends nothing)")
    ca.add_argument("date", help="YYYY-MM-DD: a saved day")
    ca.add_argument("--nightly", action="store_true", help="the daily job's step")
    ca.add_argument("--dry-run", action="store_true", help="pending cases, requests and estimates; nothing sent")
    ca.add_argument("--model", default="claude-opus-5-5", choices=["claude-opus-5-5", "claude-sonnet-5-5"])
    ca.add_argument("--reports", default="reports")
    ca.set_defaults(fn=cmd_cases)
    le = sub.add_parser("learn", help="score the owner's market views and principles (needs migration "
                                      "20261129000500 and app_owner; does nothing without them)")
    le.add_argument("--reports", default="reports")
    le.add_argument("--dry-run", action="store_true", help="compute everything, write nothing")
    le.set_defaults(fn=cmd_learn)
    al = sub.add_parser("alfred", help="probe: do release first prints reach FRED's vintages on the release day "
                                       "(read-only, free)")
    al.add_argument("--n", type=int, default=12, help="release dates per series")
    al.add_argument("--reports", default="reports")
    al.set_defaults(fn=cmd_alfred)
    ep = sub.add_parser("earnprobe", help="probe: how far back EODHD and Finnhub serve EPS actuals and estimates "
                                          "(read-only, about 21 calls)")
    ep.add_argument("--reports", default="reports")
    ep.set_defaults(fn=cmd_earnprobe)
    ft = sub.add_parser("fredterms", help="read-only: each FRED series' copyright and licence notes, and FRED's "
                                          "API terms page (about 3 free calls a series)")
    ft.add_argument("--reports", default="reports")
    ft.set_defaults(fn=cmd_fredterms)
    eb = sub.add_parser("earnbackfill", help="older company results from Alpha Vantage (dry run unless --write; "
                                             "up to --limit calls, 25 a day on the free key)")
    eb.add_argument("--limit", type=int, default=25)
    eb.add_argument("--asof", default=None, help="last report date to keep (default: 35 days before today, ET, "
                                                 "outside Finnhub's free one-month calendar)")
    eb.add_argument("--write", action="store_true", help="insert new rows; never changes a stored one")
    eb.add_argument("--names", default=None, metavar="A,B,...",
                    help="fetch exactly these tracked names (in order, up to --limit) instead of the daily rotation")
    eb.add_argument("--compare", action="store_true", help="read-only: check Alpha Vantage against stored Finnhub "
                                                           "rows and against prices (as of today; writes nothing)")
    eb.add_argument("--timing-from", type=int, default=None, metavar="YYYY",
                    help="leave the time (bmo/amc) not known for reports before this year; after it, a name-decade "
                         "keeps its times only where prices support them (earncheck.timing_rule)")
    eb.add_argument("--reports", default="reports")
    eb.set_defaults(fn=cmd_earnbackfill)
    gk = sub.add_parser("gkg", help="news coverage by GDELT GKG theme for UTC days (24 files a day, free; dry run "
                                    "unless --write)")
    gk.add_argument("start", help="first UTC day, YYYY-MM-DD")
    gk.add_argument("end", nargs="?", default=None, help="last UTC day (default: start)")
    gk.add_argument("--write", action="store_true", help="insert as macro series news:<topic>; never changes a "
                                                         "stored value")
    gk.add_argument("--reports", default="reports")
    gk.set_defaults(fn=cmd_gkg)

    ev = sub.add_parser("evaluate", help="score writer drafts on the fixed evaluation days (no model)")
    ev.add_argument("drafts", help="a directory of <date>.draft.json files")
    ev.add_argument("--days", help="comma-separated dates instead of the fixed list")
    ev.add_argument("--reports", default="reports")
    ev.set_defaults(fn=cmd_evaluate)
    ed = sub.add_parser("exdiv", help="the benchmark check on SPY's ex-dividend days (read-only)")
    ed.add_argument("--years", type=float, default=2.0)
    ed.set_defaults(fn=cmd_exdiv)
    bk = sub.add_parser("basischeck", help="is each stored name's price history on EODHD's present basis? one "
                                           "bulk-file read per --ref date (read-only)")
    bk.add_argument("--ref", nargs="+", required=True, help="one or more dates R, YYYY-MM-DD (trading days)")
    bk.add_argument("--lists", help="START:END: read EODHD's split and dividend lists for each trading day in the "
                                    "range (2 calls a day), to explain each ratio")
    bk.add_argument("--premise", help="comma-separated names known to be freshly fetched: any read stale prints "
                                      "PREMISE CHECK FAILED and exits 1")
    bk.add_argument("--max-calls", type=int, default=40, help="refuse, asking nothing, above this many EODHD calls")
    bk.add_argument("--tolerance", type=float, help="provisional: label a name stale when |ratio - 1| is above this, "
                                                    "for every name (default: each name's rounding tolerance or "
                                                    "1e-4, whichever is larger)")
    bk.set_defaults(fn=cmd_basischeck)

    rb = sub.add_parser("rebase", help="re-base named instruments' stored adjusted closes on EODHD's present basis "
                                       "(a dry run unless --write; writes prices_daily adjusted closes only). Run "
                                       "only as a Manual tasks run, never while a Daily close is running or queued")
    rb.add_argument("names", help="comma-separated stored US instruments, e.g. ADI,JNJ")
    rb.add_argument("--ref", required=True, help="R, YYYY-MM-DD: the trading day the provider history is checked at "
                                                 "against the bulk file, with the session before each ex-date the "
                                                 "name's lists give after R")
    rb.add_argument("--write", action="store_true", help="write the adjusted closes of the names not refused; never "
                                                          "on a weekday before 23:00Z or before the previous night's "
                                                          "late entries have all run, and only on the owner's decision "
                                                          "on the dry run's output")
    rb.add_argument("--max-calls", type=int, default=20, help="refuse, asking nothing, above this many EODHD calls")
    rb.set_defaults(fn=cmd_rebase)

    dv = sub.add_parser("dividend", help="apply one listed cash dividend to one name's stored adjusted closes (a dry "
                                         "run unless --write; writes prices_daily adjusted closes only). Run only as "
                                         "a Manual tasks run, never while a Daily close is running or queued")
    dv.add_argument("ticker", help="one stored US instrument, e.g. UUP")
    dv.add_argument("--ex", required=True, help="the ex-date, YYYY-MM-DD, as the provider's dividend list gives it")
    dv.add_argument("--amount", type=float, help="the listed amount the reviewer read (needed with --write; refused "
                                                 "unless it equals the list's at that moment)")
    dv.add_argument("--ref", help="R, YYYY-MM-DD, a stored session before the ex-date where the payout must explain "
                                  "the provider's factor (default: 5 sessions before; up to 2 earlier in a hole)")
    dv.add_argument("--source", help="the basischeck --lists run the reviewer read for this payout (needed with "
                                     "--write)")
    dv.add_argument("--write", action="store_true", help="write the adjusted closes; never on a weekday before 23:00Z "
                                                          "or before the previous night's late entries have all run, "
                                                          "and only on the owner's decision on the dry run's output")
    dv.set_defaults(fn=cmd_dividend)

    rt = sub.add_parser("retime", help="time again the saved cards of the last sessions whose 5-minute bars were "
                                       "published after the day was saved (writes brief_retimes; no model call)")
    rt.add_argument("--sessions", type=int, default=2, help="trading sessions before today to look at (default 2)")
    rt.add_argument("--today", help="the run's New York date (default: now)")
    rt.set_defaults(fn=cmd_retime)
    bo = sub.add_parser("boards", help="the principles and industries boards for a day saved complete (written "
                                       "once per day and pack; no model call; never fails the run)")
    bo.add_argument("--today", help="the saved day, YYYY-MM-DD (default: today in New York)")
    bo.set_defaults(fn=cmd_boards)
    lv = sub.add_parser("library-versions", help="library_versions rows not yet stored, histories frozen at `added` "
                                                 "(a dry run unless --write; the only path that freezes; guard-checked; "
                                                 "no provider calls). --write: " + _freeze_rule(),
                        description="A dry run unless --write. --write: " + _freeze_rule())
    lv.add_argument("--write", action="store_true")
    lv.set_defaults(fn=cmd_library_versions)
    fc = sub.add_parser("first-prints-freeze-check",
                        help="read-only: does each frozen history reproduce on the first prints its freeze read, and "
                             "on complete data? (exit 1: decide)")
    fc.add_argument("--rounding", action="store_true",
                    help="instead: what rounding first prints to 4 dp (P2b), and each surprise too (P2b'), "
                         "would change in each frozen history, and the stored sizes near a condition's bar "
                         "(read-only; exit 1: rounding changes something)")
    fc.set_defaults(fn=cmd_freeze_check)
    fp = sub.add_parser("firstprints", help="backfill the library's first prints from ALFRED (a dry run unless "
                                            "--write; free FRED calls; stored ones are kept)")
    fp.add_argument("--write", action="store_true")
    fp.add_argument("--start", default="1996-01-01")
    fp.set_defaults(fn=cmd_firstprints)
    ih = sub.add_parser("industry-history", help="the 16 industry funds' lookup rows and history, and DFII10, "
                                                 "SAHMREALTIME, DFEDTAR (a dry run unless --write; 16 EODHD + 3 FRED)")
    ih.add_argument("--write", action="store_true")
    ih.set_defaults(fn=cmd_industry_history)
    mh = sub.add_parser("macro-history", help="the earlier FRED history of stored macro series, e.g. "
                                              "'--series DFEDTARU,DFEDTARL' (a dry run unless --write; one free FRED "
                                              "call each; only rows before the first stored value are added)")
    mh.add_argument("--series", required=True)
    mh.add_argument("--write", action="store_true")
    mh.set_defaults(fn=cmd_macro_history)
    pi = sub.add_parser("probe-industries", help="read-only: one bulk request; whether each industry fund has a row "
                                                 "dated the day")
    pi.add_argument("--day", required=True)
    pi.set_defaults(fn=cmd_probe_industries)
    it = sub.add_parser("intraday", help="intraday bar coverage in the database, and an optional EODHD probe (read-only)")
    it.add_argument("--probe", default="", help="TICKER@YYYY-MM-DD,... to fetch from EODHD and describe (not stored)")
    it.add_argument("--brief", default="", help="YYYY-MM-DD: summarise the stored brief's cards and their timing")
    it.add_argument("--time", default="", help="TICKER@YYYY-MM-DD,... to time from EODHD bars, as a size card (not stored)")
    it.set_defaults(fn=cmd_intraday)

    v = sub.add_parser("verify", help="Phase 0's gate: compare stored returns with a second source")
    v.add_argument("--tickers", default="SPY,QQQ,AAPL,NVDA,TLT")
    v.add_argument("--days", type=int, default=250)
    v.set_defaults(fn=cmd_verify)

    ck = sub.add_parser("check", help="test each API key and the database connection (prints no keys)")
    ck.set_defaults(fn=cmd_check)

    pr = sub.add_parser("prices", help="print stored price rows beside a fresh EODHD fetch, to inspect a suspect bar")
    pr.add_argument("tickers")
    pr.add_argument("start")
    pr.add_argument("end")
    pr.set_defaults(fn=cmd_prices)

    h = sub.add_parser("history-test", help="score a principle spec (JSON file or string) against history")
    h.add_argument("spec")
    h.add_argument("--asof")
    h.set_defaults(fn=cmd_history_test)

    sc = sub.add_parser("sectors", help="rebuild the sector and index-weight lookup table")
    sc.add_argument("--dry-run", action="store_true",
                    help="print the flag changes, every sector or industry change and the weight changes; write nothing")
    sc.set_defaults(fn=cmd_sectors)

    di = sub.add_parser("db-init", help="create the tables in DATABASE_URL (or use the Supabase CLI)")
    di.add_argument("--force", action="store_true")
    di.add_argument("--database", help="the connected database's name: needed to run against one holding data")
    di.set_defaults(fn=cmd_db_init)

    a = p.parse_args(argv)
    return a.fn(a, config.load())


if __name__ == "__main__":
    sys.exit(main())
