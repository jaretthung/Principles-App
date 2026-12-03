"""The nightly boards step and the library's one-off tasks (analyst/schema/library_and_sectors.md, step v).

Nightly, `mca boards --today DAY`, last of the work (after retime): for a day saved complete, the day's first
prints are appended from the pack's own surprise table (no extra request), then the principles board and the
industries board are each written once for (day, pack_hash). The nightly step never writes a library_versions row
(the planner, 2026-12-02: a freeze is permanent, so it is a deliberate act; every version row is written by hand):
it lists each forward entry not frozen yet in the board's `missing` as "history not frozen yet". Each part is
isolated: one failing is logged and the others still run. Nothing here touches the pack, its hash, the brief or
the save's exit status; no model is called.

By hand, dispatched by the planner (manual.yml):
- `industry-history [--write]`: the 16 industry funds' lookup rows and full price history (16 EODHD calls), and the
  full FRED history of DFII10, SAHMREALTIME and DFEDTAR (3 calls). Stored values are never changed.
- `firstprints [--write] [--start YYYY-MM-DD]`: the first prints of the library's surprise series from ALFRED, one
  request per series per year from the series' own first release (library.FIRST_PRINT_STARTS), each period kept
  once at its earliest release. The log shows the coverage by year, a sample of rows with what `value` means, the
  gaps longer than one release cycle, and the rows on CHECK_DAYS, so values are checked before the write. Stored
  ones are kept.
- `macro-history --series A,B [--write]`: the earlier FRED history of stored macro series (one free call each), for
  one the nightly fetch first saw only two years back (DFEDTARU and DFEDTARL). Only rows dated before each series'
  first stored value are added; a stored value is never changed.
- `library-versions [--write]`: the only path that writes a library_versions row. A forward entry's history is
  frozen (at its `added`) only if it passes the freeze guard (library.freeze_refusal: depth, recency and
  completeness); the rest are refused and listed. The planner reads the dry run before any --write.
- `probe-industries --day D`: one bulk request; whether each fund has a row dated D. Writes nothing.
"""

from __future__ import annotations

from datetime import date
from itertools import pairwise

import pandas as pd

from . import industries, library, surprises
from .config import Settings
from .data import eodhd, fred
from .data.http import SourceError
from .panel import HISTORY_ONLY_SERIES, MACRO_SERIES
from .store import Store, macro_long, prices_long
from .universe import INDUSTRY_FUNDS, industry_meta

FIRST_PRINT_START = "1996-01-01"     # the backfill's start: 8 trailing years of sizes before the panel's 2005
BOARD_ONLY_HISTORY = ("DFII10", "SAHMREALTIME", *HISTORY_ONLY_SERIES)


def surprise_series(entries: list[dict] | None = None) -> list[str]:
    """The series the library's `surprise:` conditions read."""
    out = []
    for e in library.current(entries if entries is not None else library.load()):
        for c in (e.get("test_spec") or {}).get("conditions", []):
            if c["series"].startswith("surprise:"):
                out.append(c["series"].split(":", 1)[1])
    return sorted(set(out))


def pack_first_prints(pack: dict) -> list[dict]:
    """The day's first prints as the pack's surprise table read them (ALFRED's vintage dated the release day), as
    release_first_prints rows. The library and the pack therefore agree on every first print."""
    out = []
    for it in (pack.get("surprises") or {}).get("items") or []:
        if it.get("first_print") is None or not it.get("released") or not it.get("observed"):
            continue
        out.append({"series": it["series"], "release_date": it["released"], "period": it["observed"],
                    "value": float(it["first_print"]), "vintage_date": it["released"]})
    return out


def run(s: Settings, store: Store, day, log_fn=print, issues: list[str] | None = None) -> dict:
    """The nightly step for `day`. Returns what was written; a part that fails is logged and listed in `issues`."""
    from .jobs import stored_held_back

    issues = issues if issues is not None else []
    day = pd.Timestamp(day).date()
    done: dict = {"day": str(day), "first_prints": 0, "not_frozen": None, "library_board": None,
                  "industry_board": None}
    if not store.has_library_tables():
        log_fn("boards: the library tables are not there yet (migration 1400); nothing done")
        return done | {"note": "no tables"}
    status = store.day_status(day)
    if status != "complete":
        log_fn(f"boards {day}: the day is {status or 'not saved'}; a board is written only for a day saved complete")
        return done | {"note": f"day {status or 'not saved'}"}
    pack, h = store.load_pack(day), store.stored_pack_hash(day)
    if not pack or not h:
        log_fn(f"boards {day}: no stored pack_hash; nothing written")
        return done | {"note": "no pack_hash"}

    failed: dict[str, str] = {}

    def part(name, fn):
        try:
            return fn()
        except Exception as e:  # noqa: BLE001 - one part failing never stops the others
            log_fn(f"boards {day} {name}: failed: {type(e).__name__}: {e}")
            issues.append(f"{name}: {type(e).__name__}")
            failed[name] = type(e).__name__
            return None

    done["first_prints"] = part("first prints", lambda: store.save_first_prints(pack_first_prints(pack))) or 0
    panel = part("panel", lambda: store.load_panel(industry=True))
    if panel is None:
        return done
    asof = pd.Timestamp(day)
    if asof not in panel.dates:
        log_fn(f"boards {day}: the day is not in the stored prices; nothing written")
        return done | {"note": "day not in prices"}

    fps = store.stored_first_prints()
    refused: dict[str, str] = {}
    # Read only: no library_versions row is ever written here. A forward entry not frozen yet waits for the manual
    # library-versions --write and is listed in the board's missing.
    stored = part("library versions", store.stored_library_versions)
    read = None if stored is None else part("library versions", lambda: library_versions(
        store, write=False, log_fn=log_fn, panel=panel.asof(asof), fps=fps, refused=refused, forward=False,
        stored=stored, issues=issues))
    if read is None:
        # No forward entry drops off the page silently (the reviewer, 2026-12-02). If the stored versions could not
        # be read, each is listed as NOT_READ. If anything else failed, each one not stored yet is listed as
        # NOT_FROZEN; the frozen ones keep their scorecards.
        fwd = part("library entries", lambda: [e for e in library.current(library.load()) if e["kind"] == "forward"])
        for e in fwd or []:
            if stored is None:
                refused[e["id"]] = NOT_READ
            elif (e["id"], int(e["version"])) not in stored:
                refused.setdefault(e["id"], NOT_FROZEN)
    done["not_frozen"] = len(refused)

    def lib():
        # The links are a reading aid: one that cannot be built is null on the board, with its type in *_error, and is
        # flagged here; the board is still written (the planner, 2026-12-03).
        releases = part("release links", lambda: release_keys(pack))
        # Today's surprise sizes are the pack's (the planner, 2026-12-03); if they cannot be read, the stored first
        # prints' are used and the night is flagged.
        today_sizes = part("surprise sizes", lambda: library.pack_sizes_today(pack, day)) or {}
        b = library.board(library.load(), panel.asof(asof), h, fps, refused=refused, stored=stored,
                          cards=pack.get("cards"), releases=releases, release_error=failed.get("release links"),
                          today_sizes=today_sizes, names=(pack.get("display") or {}).get("names"))
        for line in part("surprise sizes", lambda: library.size_pairs(today_sizes, fps, asof)) or []:
            log_fn(f"boards {day} {line}")
        for name, key in (("card links", "card_links_error"), ("release links", "release_links_error")):
            if b[key] and name not in failed:
                log_fn(f"boards {day} {name}: failed: {b[key]}")
                issues.append(f"{name}: {b[key]}")
        return store.save_board("library_board", {"date": day, "pack_hash": h, "version": library.VERSION,
                                                  "board": b})

    def ind():
        b = industries.board(panel, asof, h, held_back=stored_held_back(pack), basis_stale=store.stale_funds(day),
                             glance=(pack.get("display") or {}).get("glance"))
        return store.save_board("industry_board", {"date": day, "pack_hash": h, "version": industries.VERSION,
                                                   "board": b})

    done["library_board"] = part("library board", lib)
    done["industry_board"] = part("industry board", ind)
    log_fn(f"boards {day}: first prints +{done['first_prints']}; forward entries not frozen {done['not_frozen']}; "
           f"library board "
           f"{_said(done['library_board'])}; industry board {_said(done['industry_board'])}")
    return done


class NoReleaseKeys(LookupError):
    """The pack explains releases that reacted today, but no release key was found for them: release_links is null
    with this as its error, since [] means looked and found none (the planner, 2026-12-03)."""


def release_keys(pack: dict) -> list[str]:
    """The event_keys of the day's releases, in the pack's order: the events with no ticker that the
    cause-candidates rule allows for the day's move (stats.candidates.in_window: not after the close, not stale), so
    the same releases every card's cause candidates list. The key is the pack's events_today / events_prior
    `event_key`. Raises NoReleaseKeys when none is found while the pack's event_explainers hold a release or rate
    decision that reacted today (state "reacted"; a "pending" one reacts after the close, so none found is right).
    It raises on the synthetic 2023-12-19 packs in web/fixtures events-day-synthetic.json, rendered-briefs-v5.json
    and rendered-briefs-causes.json (explainers for an older day than the pack's events), which no served path
    passes here (the reviewer, 2026-12-03; pinned in test_web_fixtures)."""
    from .stats import candidates

    keys = list(dict.fromkeys(e["event_key"] for e in candidates.in_window(pack) if not e.get("ticker")))
    if not keys:
        reacted = [i.get("event_key") for i in (pack.get("event_explainers") or {}).get("items") or []
                   if isinstance(i, dict) and i.get("kind") in ("release", "fomc") and i.get("state") == "reacted"]
        if reacted:
            raise NoReleaseKeys(f"no release key found, but the pack explains {', '.join(map(str, reacted))}")
    return keys


def _said(v) -> str:
    return "written" if v is True else "kept (already stored for this pack)" if v is False else "failed"


# ---------------------------------------------------------------- one-off tasks, by hand


NOT_FROZEN = "history not frozen yet"
NOT_READ = "frozen histories not read tonight"


def library_versions(store: Store, write: bool = False, log_fn=print, panel=None, fps=None,
                     refused: dict | None = None, forward: bool = True, stored: dict | None = None,
                     issues: list[str] | None = None) -> list[dict]:
    """The version rows not yet stored (each history frozen at `added`), and superseded_by set on older versions.
    Writes only with `write`. Returns the new rows. A forward entry that fails the freeze guard
    (library.freeze_refusal) gets no row, now or in a dry run: its reason goes to `refused`. Without `forward` (the
    nightly step, which also passes write=False) a forward entry not stored yet goes to `refused` as NOT_FROZEN,
    unchecked. A forward entry refused for its `added` date also logs its depth and recency findings. An entry whose
    version row cannot be computed goes to `refused` with that reason, and to `issues` if given; the others go on.
    `stored` is the stored versions, if already read."""
    entries = library.load()
    stored = stored if stored is not None else store.stored_library_versions()
    panel = panel if panel is not None else store.load_panel(industry=True)
    fps = fps if fps is not None else store.stored_first_prints()
    refused = refused if refused is not None else {}
    new = []
    for e in library.current(entries):
        if (e["id"], int(e["version"])) in stored:
            continue
        if e["kind"] == "forward" and not forward:
            refused[e["id"]] = NOT_FROZEN
            continue
        try:
            why = library.freeze_refusal(e, panel, fps)
        except Exception as err:  # noqa: BLE001 - one entry's bad spec never stops the others freezing
            why = f"history depth not checked: {type(err).__name__}: {err}"[:200]
        if why:
            refused[e["id"]] = why
            log_fn(f"  {e['id']} v{e['version']}: not frozen: {why}")
            if e["kind"] == "forward" and why.startswith("added "):
                log_fn(f"    history checks in the stored data: {history_preview(e, panel, fps)}")
            continue
        try:
            row = library.version_row(e, entries, panel, fps) | {"engine_version": library.VERSION}
        except Exception as err:  # noqa: BLE001 - one entry's failure is that entry's alone (the planner, 2026-12-02)
            refused[e["id"]] = f"version not computed: {type(err).__name__}: {err}"[:200]
            log_fn(f"  {e['id']} v{e['version']}: {refused[e['id']]}")
            if issues is not None:              # the nightly summary flags it (the planner, 2026-12-02)
                issues.append(f"library version {e['id']}: {type(err).__name__}")
            continue
        new.append(row)
        h = row["history"]
        log_fn(f"  {e['id']} v{e['version']}: " + (f"n={h['n']}" if h else row["history_error"] or e["kind"]))
        if write:
            store.save_library_version(row)
    if write:
        keys = set(store.stored_library_versions())
        for (i, v) in sorted(keys):
            later = [w for (j, w) in keys if j == i and w > v]
            if later:
                store.supersede_library_version(i, v, min(later))
    if forward:
        log_fn("library-versions: daily series, fewest values in a full calendar year (DAILY_MIN "
               f"{library.DAILY_MIN}):")
        for line in library.daily_coverage(entries, panel):
            log_fn("    " + line)
    log_fn(f"library-versions: {len(new)} new version(s), {len(refused)} not frozen"
           + ("" if write else " (dry run: nothing written)"))
    return new


def history_preview(e: dict, panel, fps) -> str:
    """The depth and recency findings for an entry refused for its `added` date, so the whole guard can be read
    before the day it applies (the planner, 2026-12-02)."""
    try:
        gaps = library.history_gaps(e, panel, fps)
    except Exception as err:  # noqa: BLE001 - a preview never stops the dry run
        return f"not checked: {type(err).__name__}: {err}"[:200]
    return "; ".join(gaps) or "none failing"


def fred_today(now=None) -> date:
    """FRED's "today": the date in US Central time. A realtime_end after it is refused (400) unless it is
    9999-12-31, and at 05:50Z New York or UTC may already be on the next day while FRED is not."""
    now = pd.Timestamp.now(tz="UTC") if now is None else pd.Timestamp(now)
    return (now if now.tzinfo else now.tz_localize("UTC")).tz_convert("America/Chicago").date()


def alfred_year(key: str, sid: str, year: int, today: date | None = None) -> list[dict]:
    """One ALFRED request: every vintage of `sid` that started in `year` (up to FRED's today), with three years of
    observations. A year that has not started yet in Central time is no request."""
    today = today or fred_today()
    if date(year, 1, 1) > today:
        return []
    end = min(date(year, 12, 31), today)
    return fred._get("series/observations", key, series_id=sid, observation_start=f"{year - 3}-01-01",
                     realtime_start=f"{year}-01-01", realtime_end=str(end)).get("observations", [])


# Release days the planner checks the dry run's values against (2026-12-02).
CHECK_DAYS = {"PAYEMS": ["2023-02-03", "2020-05-08"], "CPILFESL": ["2022-07-13"], "RSAFS": ["2020-05-15"],
              "ICSA": ["2020-03-26"]}


def backfill_first_prints(s: Settings, store: Store, write: bool = False, start: str = FIRST_PRINT_START,
                          series: list[str] | None = None, fetch=None, log_fn=print, today: date | None = None) -> int:
    """First prints of the library's surprise series from `start` (or, if later, the series' own first release in
    ALFRED, library.FIRST_PRINT_STARTS) to today, one ALFRED request per series per year (surprises.first_prints
    reads each year's vintages; vintages clipped to the year's start are not releases). Each period is kept once,
    at its earliest release: surprises.first_prints starts each year afresh, so a revision-only vintage early in a
    year could otherwise repeat a period already released the year before. Stored ones are kept. Returns the rows
    written (or, in a dry run, found)."""
    today = today or fred_today()
    fetch = fetch or (lambda sid, y: alfred_year(s.fred_key, sid, y, today))
    end = today.year
    total = 0
    for sid in series or surprise_series():
        stat = surprises.SERIES_STAT[sid]
        first = max(pd.Timestamp(start), pd.Timestamp(library.FIRST_PRINT_STARTS.get(sid, start)))
        rows = []
        for y in range(first.year, end + 1):
            try:
                fp = surprises.first_prints(fetch(sid, y), stat, pd.Timestamp(f"{y}-01-01"))
            except SourceError as e:
                log_fn(f"  {sid} {y}: {e}")
                continue
            rows += [{"series": sid, "release_date": r["released"], "period": r["observed"], "value": r["value"],
                      "vintage_date": r["released"]} for r in fp.to_dict("records")
                     if r["released"] >= pd.Timestamp(start)]
        rows, dropped = first_release_per_period(rows)
        n = store.save_first_prints(rows) if write else len(rows)
        total += n
        log_fn(f"  {sid}: {len(rows)} first prints found" + (f", {n} new written" if write else "")
               + f"; dropped as repeats: {dropped}")
        log_fn("    " + coverage(sid, rows))
        for line in sample(sid, rows):
            log_fn("    " + line)
    return total


def coverage(sid: str, rows: list[dict]) -> str:
    """One line for the log: the earliest and latest release found and the count in each year, so the first-print
    starts in library.FIRST_PRINT_STARTS are set from what ALFRED holds."""
    if not rows:
        return f"{sid}: none"
    rel = pd.to_datetime(pd.Series([r["release_date"] for r in rows]))
    per = rel.dt.year.value_counts().sort_index()
    return (f"{sid}: earliest {rel.min().date()}, latest {rel.max().date()}; per year "
            + " ".join(f"{y}:{n}" for y, n in per.items()))


def first_release_per_period(rows: list[dict]) -> tuple[list[dict], int]:
    """Each period once, at its earliest release date, in release order; and how many rows were dropped."""
    best: dict = {}
    for r in rows:
        k = pd.Timestamp(r["period"])
        if k not in best or pd.Timestamp(r["release_date"]) < pd.Timestamp(best[k]["release_date"]):
            best[k] = r
    kept = sorted(best.values(), key=lambda r: pd.Timestamp(r["release_date"]))
    return kept, len(rows) - len(kept)


def value_meaning(sid: str) -> str:
    """What a stored first print's `value` is for `sid` (surprises.SERIES_STAT and the release's units)."""
    units = next((u for rels in surprises.RELEASES.values() for s, _n, u, _t in rels if s == sid), "")
    return {"mom": "percent change from the prior month, as first published",
            "change": f"change from the prior month, in {units}, as first published",
            "level": f"level, in {units}, as first published"}[surprises.SERIES_STAT[sid]]


def sample(sid: str, rows: list[dict]) -> list[str]:
    """For the dry run, so values can be checked against published numbers before the write-once table is
    written: the first and last 3 rows, every gap between releases longer than one cycle plus slack, and the
    rows on CHECK_DAYS."""
    def show(r):
        return (f"released {pd.Timestamp(r['release_date']).date()} period {pd.Timestamp(r['period']).date()} "
                f"value {round(float(r['value']), 4)}")

    out = [f"{sid} value = {value_meaning(sid)}"]
    out += ["first: " + show(r) for r in rows[:3]] + ["last: " + show(r) for r in rows[-3:]]
    slack = library.FIRST_PRINT_CADENCE.get(sid, library.MONTHLY_CADENCE)[0]
    rel = [pd.Timestamp(r["release_date"]) for r in rows]
    out += [f"gap: {a.date()} to {b.date()} ({(b - a).days} days, more than {slack})"
            for a, b in pairwise(rel) if (b - a).days > slack]
    for d in CHECK_DAYS.get(sid, []):
        hit = [r for r in rows if pd.Timestamp(r["release_date"]) == pd.Timestamp(d)]
        out += ["check: " + show(r) for r in hit] or [f"check: no first print released {d}"]
    return out


def industry_history(s: Settings, store: Store, write: bool = False, log_fn=print) -> dict:
    """The industry funds' lookup rows and price history, and the board-only FRED series' full history."""
    from .jobs import INDUSTRY_START, exchange, symbol

    got: dict = {"prices": {}, "macro": {}}
    meta = industry_meta()
    meta["stands_for"] = [i.stands_for for i in INDUSTRY_FUNDS]
    meta["exchange"] = [exchange(t) for t in meta.index]
    if write:
        store.upsert_instruments(meta)
    for i in INDUSTRY_FUNDS:
        try:
            bars = eodhd.history(symbol(i.ticker), s.eodhd_key, INDUSTRY_START)
        except SourceError as e:
            log_fn(f"  {i.ticker}: {e}")
            continue
        got["prices"][i.ticker] = (str(bars.index.min().date()) if len(bars) else None, len(bars))
        if write and len(bars):
            store.upsert_prices(prices_long(i.ticker, bars))
    for sid in BOARD_ONLY_HISTORY:
        try:
            x = fred.series(sid, s.fred_key)
        except SourceError as e:
            log_fn(f"  FRED {sid}: {e}")
            continue
        got["macro"][sid] = (str(x.dropna().index.min().date()) if x.notna().any() else None, int(x.notna().sum()))
        if write:
            got["macro"][sid] += (store.insert_macro_if_absent(macro_long(x.to_frame(sid), "fred")),)
    for t, v in got["prices"].items():
        log_fn(f"  {t}: from {v[0]}, {v[1]} rows")
    for t, v in got["macro"].items():
        log_fn(f"  {t}: from {v[0]}, {v[1]} values" + (f", {v[2]} new" if len(v) > 2 else ""))
    log_fn("industry-history: " + ("written" if write else "dry run: nothing written"))
    return got


def macro_history(s: Settings, store: Store, series: list[str], write: bool = False, log_fn=print, fetch=None,
                  panel=None) -> dict:
    """The earlier history of stored FRED series (one free call each), for a series the nightly fetch first saw
    only FIRST_SIGHT_DAYS back: DFEDTARU and DFEDTARL from 2008-12-16 (the planner's library-versions dry run,
    2026-12-02). Only rows dated before the series' first stored value are added, and a stored (series, date) is
    never changed (insert_macro_if_absent). Writes only with `write`; logs how many rows it would add and their
    first and last dates. Returns {series: rows added (written, or in a dry run, found)}."""
    unknown = [x for x in series if x not in MACRO_SERIES and x not in HISTORY_ONLY_SERIES]
    if unknown:
        raise ValueError(f"not a stored FRED series: {', '.join(unknown)}")
    fetch = fetch or (lambda sid: fred.series(sid, s.fred_key))
    panel = panel if panel is not None else store.load_panel(industry=True)
    out: dict[str, int] = {}
    for sid in series:
        try:
            x = fetch(sid).dropna()
        except SourceError as e:
            log_fn(f"  FRED {sid}: {e}")
            continue
        have = panel.macro_series(sid)
        first = have.index.min() if len(have) else None
        old = x[x.index < first] if first is not None else x
        n = store.insert_macro_if_absent(macro_long(old.to_frame(sid), "fred")) if write and len(old) else len(old)
        out[sid] = n
        log_fn(f"  {sid}: FRED {len(x)} values"
               + (f" from {x.index.min().date()} to {x.index.max().date()}" if len(x) else "")
               + f"; stored from {first.date() if first is not None else 'nothing'}; {len(old)} earlier rows"
               + (f" ({old.index.min().date()} to {old.index.max().date()})" if len(old) else "")
               + (f", {n} written" if write else " to add"))
    log_fn("macro-history: " + ("written" if write else "dry run: nothing written"))
    return out


def probe_industries(s: Settings, day, log_fn=print) -> list[dict]:
    """One bulk request for `day`: does each industry fund have a row dated that day? Writes nothing."""
    d = pd.Timestamp(day).normalize()
    bulk = eodhd.bulk_last_day(s.eodhd_key, d.date())
    out = []
    for i in INDUSTRY_FUNDS:
        row = bulk.loc[i.ticker] if i.ticker in bulk.index else None
        dated = row is not None and pd.Timestamp(row["date"]).normalize() == d
        out.append({"ticker": i.ticker, "label": i.stands_for, "row_dated_day": bool(dated),
                    "close": float(row["close"]) if dated else None,
                    "volume": float(row["volume"]) if dated and pd.notna(row.get("volume")) else None})
        log_fn(f"  {i.ticker:5} {i.stands_for:34} " + (f"close {out[-1]['close']}, volume {out[-1]['volume']}"
                                                         if dated else "no row dated the day"))
    log_fn(f"probe-industries {d.date()}: {sum(r['row_dated_day'] for r in out)} of {len(out)} have a row")
    return out
