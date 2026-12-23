"""The nightly boards step and the library's one-off tasks (analyst/schema/library_and_sectors.md, step v).

Nightly, `mca boards --today DAY`, last of the work (after retime): for a day saved complete, the day's first prints
are appended from the pack's own surprise table (no extra request), and so are the earlier releases its page history
read (display.surprise_history), which fills a release no run stored (a missed night, a failed read) insert-only,
then the principles board and the industries board are each written once for (day, pack_hash). The nightly step never
writes a library_versions row (the planner, 2026-12-02: a freeze is permanent, so it is a deliberate act; every
version row is written by hand): it lists each forward entry not frozen yet in the board's `missing` as "history not
frozen yet". Each part is isolated: one failing is logged and the others still run. Nothing here touches the pack,
its hash, the brief or the save's exit status; no model is called.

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
  completeness); the rest are refused and listed. The planner reads the dry run before any --write. A --write reads
  the first prints and the database clock T in one statement, reads only rows created at or before T, and stores
  every version row of the run with created_at = T: the board recomputes each frozen history on exactly those rows.
  Never run it while a Daily close or any job that writes first prints is running or queued (FREEZE_RULE).
- `first-prints-freeze-check`: read-only; whether each stored version's history reproduces on the first prints its
  freeze read, and on complete data (freeze_check). Exits 1 on anything the planner must decide.
- `first-prints-freeze-check --rounding`: read-only; what rounding first prints to surprises.PRINT_DP decimals (P2b),
  and each surprise as well (P2b'), would change in each frozen history, each change with its kind
  (residue surprise, residue typical, real crossing); the stored sizes near a condition's bar or moved across it; and
  the stored releases with a surprise of 0.0 and a non-zero size, or a typical of 0.0 (rounding_check). Exits 1 if a
  rounding changes any frozen history or moves a stored size across a bar.
- `probe-industries --day D`: one bulk request; whether each fund has a row dated D. Writes nothing.
"""

from __future__ import annotations

from collections import Counter
from contextlib import contextmanager
from datetime import date
from itertools import pairwise

import pandas as pd

from . import industries, library, surprises
from .config import Settings
from .data import eodhd, fred
from .data.http import SourceError
from .panel import HISTORY_ONLY_SERIES, MACRO_SERIES
from .stats import history_test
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


def history_first_prints(pack: dict) -> list[dict]:
    """The earlier releases the pack's page history read (display.surprise_history: the last HISTORY_N of each series
    released that day, each first print as ALFRED published it on its own release day), as release_first_prints rows
    at the pack's 4-dp precision."""
    out = []
    series = (((pack.get("display") or {}).get("surprise_history") or {}).get("series") or {})
    for sid, h in sorted(series.items()):
        for r in (h or {}).get("releases") or []:
            if r.get("first_print") is None or not r.get("released") or not r.get("observed"):
                continue
            out.append({"series": sid, "release_date": r["released"], "period": r["observed"],
                        "value": round(float(r["first_print"]), 4), "vintage_date": r["released"]})
    return out


def _day(d) -> str:
    return pd.Timestamp(d).date().isoformat()


def append_first_prints(store: Store, pack: dict, calendar: dict | None, log_fn=print, day=None,
                        issues: list[str] | None = None) -> dict:
    """The nightly write: the pack's own first prints (its surprise items), then the earlier releases its page history
    read, insert-only (a stored (series, release_date) is kept; the table's trigger refuses any change). Logs three
    lines every night: the rows filled, the pack values that differ from a stored row for the same period (a count;
    nothing is overwritten), and the filled rows dated on a day that is not a calendar release day of their event
    (stored as is, vintage-dated like every other row). `calendar`: {"days": {...}} or {"error": type}.

    The day's own rows do not depend on the read of the table (the planner, 2026-12-05): if that read fails they are
    still written, and only the fill and its two checks are skipped, said in the three lines and in `issues`."""
    tag = f"boards {day} " if day is not None else ""
    today = pack_first_prints(pack)
    try:
        before = store.first_print_rows()
    except Exception as e:  # noqa: BLE001 - the fill is a repair; it never costs the day its own first prints
        written = store.save_first_prints(today)
        why = f"the stored first prints could not be read: {type(e).__name__}: {e}"
        log_fn(f"{tag}first prints filled: skipped ({why})")
        log_fn(f"{tag}first prints differing from stored: not checked (the stored first prints could not be read)")
        log_fn(f"{tag}first prints filled on a non-calendar day: not checked (nothing filled)")
        if issues is not None:
            issues.append(f"first prints read: {type(e).__name__}")
        return {"first_prints": written, "filled": None, "differing": None, "filled_off_calendar": None}
    have = {(r["series"], _day(r["release_date"])) for r in before}
    by_period: dict = {}
    for r in before:
        by_period.setdefault((r["series"], _day(r["period"])), []).append(r)
    own = {(r["series"], _day(r["release_date"])) for r in today}
    hist = [r for r in history_first_prints(pack) if (r["series"], _day(r["release_date"])) not in own]
    gaps = []
    for r in today + hist:
        for s in by_period.get((r["series"], _day(r["period"])), []):
            gap = abs(round(float(s["value"]), 4) - round(float(r["value"]), 4))
            if gap > 1e-9:
                gaps.append((gap, r["series"], _day(r["release_date"]), _day(r["period"])))
    written = store.save_first_prints(today)
    fill, seen = [], set(have)
    for r in hist:
        k = (r["series"], _day(r["release_date"]))
        if k not in seen:
            seen.add(k)
            fill.append(r)
    filled = store.save_first_prints(fill) if fill else 0
    names = [f"{r['series']} {_day(r['release_date'])}" for r in fill]
    log_fn(f"{tag}first prints filled: {filled}" + (f" ({', '.join(names)})" if fill else ""))
    if gaps:
        g = max(gaps)
        log_fn(f"{tag}first prints differing from stored: {len(gaps)} (largest gap {g[0]:g} at {g[1]} {g[2]}, "
               f"period {g[3]})")
    else:
        log_fn(f"{tag}first prints differing from stored: 0")
    off: list[str] | None = []
    if fill and (calendar is None or calendar.get("error")):
        off = None
        why = (calendar or {}).get("error") or "not read"
        log_fn(f"{tag}first prints filled on a non-calendar day: not checked (the release calendar was not read: "
               f"{why})")
    else:
        days = (calendar or {}).get("days") or {}
        off = [n for r, n in zip(fill, names)
               if pd.Timestamp(r["release_date"]).normalize() not in days.get(library.EVENT_OF.get(r["series"]), set())]
        log_fn(f"{tag}first prints filled on a non-calendar day: {len(off)}" + (f" ({', '.join(off)})" if off else ""))
    return {"first_prints": written, "filled": filled, "differing": len(gaps),
            "filled_off_calendar": None if off is None else len(off)}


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

    # The release calendar, once: the fill's third log line and the board's late-print check (library.late_print).
    days = part("release calendar", lambda: store.release_days(sorted(set(library.EVENT_OF.values()))))
    calendar = {"error": failed["release calendar"]} if days is None else {"days": days}
    got = part("first prints", lambda: append_first_prints(store, pack, calendar, log_fn, day, issues)) or {}
    done |= {"first_prints": got.get("first_prints", 0), "filled": got.get("filled"),
             "differing": got.get("differing"), "filled_off_calendar": got.get("filled_off_calendar")}
    panel = part("panel", lambda: store.load_panel(industry=True))
    if panel is None:
        return done
    asof = pd.Timestamp(day)
    if asof not in panel.dates:
        log_fn(f"boards {day}: the day is not in the stored prices; nothing written")
        return done | {"note": "day not in prices"}

    # Each row with its created_at: a frozen history is recomputed on the rows its freeze read (history_block).
    fp_rows = part("first prints read", store.first_print_rows)
    fps = library._frames(fp_rows) if fp_rows is not None else store.stored_first_prints()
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
                          today_sizes=today_sizes, names=(pack.get("display") or {}).get("names"),
                          first_print_rows=fp_rows, calendar=calendar)
        for line in part("surprise sizes", lambda: library.size_pairs(today_sizes, fps, asof)) or []:
            log_fn(f"boards {day} {line}")
        for name, key in (("card links", "card_links_error"), ("release links", "release_links_error")):
            if b[key] and name not in failed:
                log_fn(f"boards {day} {name}: failed: {b[key]}")
                issues.append(f"{name}: {b[key]}")
        return store.save_board("library_board", {"date": day, "pack_hash": h, "version": library.VERSION,
                                                  "board": b})

    def ind():
        stale = store.stale_funds(day)
        log_fn(f"boards {day} {not_ok_line(stale, day)}")
        b = industries.board(panel, asof, h, held_back=stored_held_back(pack), basis_stale=stale,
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


def not_ok_line(stale: dict[str, dict], day) -> str:
    """The boards step's nightly line (print only; the planner, 12-23): each industry fund whose re-fetch record is
    not ok, with its first failed night and its reason, and whether it is past refetch.RETRY_SESSIONS, so no
    longer retried and left for a repair by hand. Funds are parted by " | ", as a reason holds "; " itself."""
    from . import refetch

    if not stale:
        return "industry funds not ok: none"
    out = []
    for t, x in sorted(stale.items()):
        n = refetch.nights(x["since"], pd.Timestamp(day).date())
        cap = (f", beyond the {refetch.RETRY_SESSIONS}-session retry cap: for a repair by hand"
               if n > refetch.RETRY_SESSIONS else "")
        out.append(f"{t} since {x['since']}, night {n}{cap}: {x['reason']}")
    return f"industry funds not ok: {len(out)}: " + " | ".join(out)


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
FREEZE_RULE = ("Never run library-versions --write while a Daily close, or any job that writes first prints (boards, "
               "firstprints --write), is running or queued: a first print committed while the freeze reads would be "
               "dated before the freeze without having been read by it. In Actions both run in the daily-close "
               "concurrency group; a run from a terminal is not serialised with them.")


class FreezeRefused(RuntimeError):
    """library-versions --write refused: a Daily close may be between its save and its boards step."""


def library_versions(store: Store, write: bool = False, log_fn=print, panel=None, fps=None,
                     refused: dict | None = None, forward: bool = True, stored: dict | None = None,
                     issues: list[str] | None = None) -> list[dict]:
    """The version rows not yet stored (each history frozen at `added`), and superseded_by set on older versions.
    Writes only with `write`. Returns the new rows. A forward entry that fails the freeze guard
    (library.freeze_refusal) gets no row, now or in a dry run: its reason goes to `refused`. Without `forward` (the
    nightly step, which also passes write=False) a forward entry not stored yet goes to `refused` as NOT_FROZEN,
    unchecked. A forward entry refused for its `added` date also logs its depth and recency findings. An entry whose
    version row cannot be computed goes to `refused` with that reason, and to `issues` if given; the others go on.
    `stored` is the stored versions, if already read.

    With `write`, the first prints are read with the database clock T in one statement (store.first_prints_now), only
    rows created at or before T, and every version row of the run is stored with created_at = T; each forward
    history records how many first prints of each series it reads the freeze read (library.FIRST_PRINTS_READ). It
    refuses (FreezeRefused) while a Daily close may be between its save and its boards step (FREEZE_RULE)."""
    boundary, read = None, None
    if write:
        busy = store.nightly_unfinished()
        if busy:
            raise FreezeRefused(f"library-versions --write refused: {busy}, so a Daily close may still be appending "
                                f"first prints. Run it once that night's boards step has finished. {FREEZE_RULE}")
        boundary, read = store.first_prints_now()
        fps = library._frames(read)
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
            log_fn(f"  {e['id']} v{e['version']}: history depth not checked: {type(err).__name__}: {err}"[:300])
            why = library.HISTORY_UNCHECKED
        if why:
            refused[e["id"]] = why
            log_fn(f"  {e['id']} v{e['version']}: not frozen: {why}")
            if e["kind"] == "forward" and why.startswith("added "):
                log_fn(f"    history checks in the stored data: {history_preview(e, panel, fps)}")
            continue
        try:
            row = library.version_row(e, entries, panel, fps) | {"engine_version": library.VERSION}
        except Exception as err:  # noqa: BLE001 - one entry's failure is that entry's alone (the planner, 2026-12-02)
            refused[e["id"]] = library.VERSION_NOT_COMPUTED
            log_fn(f"  {e['id']} v{e['version']}: version not computed: {type(err).__name__}: {err}"[:300])
            if issues is not None:              # the nightly summary flags it (the planner, 2026-12-02)
                issues.append(f"library version {e['id']}: {type(err).__name__}")
            continue
        if read is not None and row["history"] is not None and (sids := library.first_print_series(e)):
            row["history"][library.FIRST_PRINTS_READ] = library.first_print_counts(read, sids)
        new.append(row)
        h = row["history"]
        log_fn(f"  {e['id']} v{e['version']}: " + (f"n={h['n']}" if h else row["history_error"] or e["kind"]))
        if write:
            store.save_library_version(row, created_at=boundary)
    if write:
        keys = set(store.stored_library_versions())
        for (i, v) in sorted(keys):
            later = [w for (j, w) in keys if j == i and w > v]
            if later:
                store.supersede_library_version(i, v, min(later))
    if forward and not write:
        for line in versions_dry_run(store, entries, stored, panel, fps):
            log_fn(line)
    if forward:
        log_fn("library-versions: daily series, fewest values in a full calendar year (DAILY_MIN "
               f"{library.DAILY_MIN}):")
        for line in library.daily_coverage(entries, panel):
            log_fn("    " + line)
    log_fn(f"library-versions: {len(new)} new version(s), {len(refused)} not frozen"
           + (f" (frozen at {boundary.isoformat()}, the database clock)" if write else " (dry run: nothing written)"))
    return new


def _counts(c: dict) -> str:
    return c["error"] if "error" in c else f"n {c['n']}, hits {c['hits']}, hit_rate {c['hit_rate']}"


def _versus(v: dict, ver: int, now: dict) -> str:
    fh = v.get("history") or {}
    if not fh:
        return f"stored v{ver} has no history"
    if {k: fh.get(k) for k in library.CHECKED} == now:
        return f"same as stored v{ver}"                    # every CHECKED figure equal (the planner, 2026-12-05)
    if "error" in now:
        return f"differs from stored v{ver} (stored: n {fh.get('n')}, hits {fh.get('hits')}; tonight: {now['error']})"
    moved = [k for k in library.CHECKED if fh.get(k) != now.get(k)]
    return (f"differs from stored v{ver} (stored: n {fh.get('n')}, hits {fh.get('hits')}; tonight: n {now['n']}, "
            f"hits {now['hits']}; differs: " + ", ".join(f"{k} {fh.get(k)} -> {now.get(k)}" for k in moved) + ")")


def versions_dry_run(store: Store, entries: list[dict], stored: dict, panel, fps) -> list[str]:
    """The dry run's line per forward claim (the planner, 2026-12-05, P2v), recomputed on tonight's code: the version
    library.toml declares, its n, hits and hit_rate, and whether it is the same as the stored version, differs from
    it, or is not stored yet (then against the latest stored version of the id). A stored version is recomputed on
    the first prints created at or before its freeze, as the nightly board reads it; one not stored yet on every
    stored first print, as --write would freeze it. Writes nothing."""
    rows = store.first_print_rows()
    out = ["library-versions: per claim, recomputed on tonight's code (dry run: nothing written):"]
    for e in library.current(entries):
        if e["kind"] != "forward":
            continue
        ver = int(e["version"])
        if (e["id"], ver) in stored:
            v = stored[(e["id"], ver)]
            now = _checked(e, panel, library._frames(library.first_prints_until(rows, v.get("created_at"))))
            out.append(f"  {e['id']} v{ver}: {_counts(now)}; {_versus(v, ver, now)}")
            continue
        now = _checked(e, panel, fps)
        older = sorted((w for (i, w) in stored if i == e["id"]), reverse=True)
        out.append(f"  {e['id']} v{ver}: {_counts(now)}; not stored yet: would be frozen"
                   + (f"; {_versus(stored[(e['id'], older[0])], older[0], now)}" if older else ""))
    return out


# ---------------------------------------------------------------- the freeze check (read-only)

FREEZE_WINDOW = pd.Timedelta(hours=1)
REPRODUCES = "reproduces"
FILTER_CHANGES = "filter changes inputs"
REFREEZE = "complete data differs (re-freeze candidate)"
ROUNDING_SAME = "rounding changes nothing"
NEAR_BAR = 0.01   # a stored size this close to a condition's bar could cross it when its first prints are rounded


def _checked(e: dict, panel, fps) -> dict:
    try:
        tonight, _ = library._history_cases(e, panel, fps)
    except library.ERRORS as err:
        return {"error": f"{type(err).__name__}: {err}"[:200]}
    return {k: tonight.get(k) for k in library.CHECKED}


def _said_checked(c: dict) -> str:
    return c["error"] if "error" in c else ", ".join(f"{k} {c[k]}" for k in library.CHECKED)


def complete_first_prints(store: Store, rows: list[dict]) -> list[dict]:
    """`rows` with what the nightly fill would add from every saved pack (its surprise items and page history),
    insert-only, in memory: the complete data a re-freeze would read. Nothing is written."""
    out, have = list(rows), {(r["series"], _day(r["release_date"])) for r in rows}
    for d in store.saved_days():
        pack = store.load_pack(d) or {}
        for r in pack_first_prints(pack) + history_first_prints(pack):
            k = (r["series"], _day(r["release_date"]))
            if k not in have:
                have.add(k)
                out.append({**r, "created_at": None})
    return out


def freeze_check(store: Store, log_fn=print, panel=None) -> int:
    """Read-only, by hand: for every stored version with a frozen history, recompute it (a) on the first prints
    created at or before the version's created_at (what the board reads), (b) on every stored first print, and
    (c) on complete data (complete_first_prints), and compare each with the frozen figures (library.CHECKED). Lists
    the rows that (a) leaves out, and for a version frozen before the boundary existed (no FIRST_PRINTS_READ: the
    2026-12-02 freezes, created_at = insert time) the rows of its series created in the hour before it, which a
    concurrent write could have put there unread. Each version ends with one line: "reproduces", or what the planner
    must decide. Returns 1 if (a) does not give the frozen figures, a row is listed in that hour, or a frozen count
    differs; else 0."""
    entries = {(e["id"], int(e["version"])): e for e in library.load()}
    stored = store.stored_library_versions()
    rows = store.first_print_rows()
    panel = panel if panel is not None else store.load_panel(industry=True)
    full = library._frames(rows)
    complete = library._frames(complete_first_prints(store, rows))
    failing, checked = 0, 0
    for key in sorted(stored):
        v = stored[key]
        fh = v.get("history")
        if not fh:
            continue
        name = f"{key[0]} v{key[1]}"
        e = entries.get(key)
        if e is None:
            log_fn(f"{name}: not in library.toml: not checked")
            continue
        checked += 1
        at = v.get("created_at")
        sids = library.first_print_series(e)
        seen = library.first_prints_until(rows, at)
        frozen = {k: fh.get(k) for k in library.CHECKED}
        a, b, c = (_checked(e, panel, library._frames(seen)), _checked(e, panel, full), _checked(e, panel, complete))
        t = None if at is None else library._created(at)
        log_fn(f"{name}: frozen at {t.isoformat() if t is not None else 'an unknown time'}; first prints read: "
               f"{', '.join(sids) or 'none'}")
        log_fn(f"  frozen:        {_said_checked(frozen)}")
        log_fn(f"  (a) filtered:  {_said_checked(a)}")
        log_fn(f"  (b) all rows:  {_said_checked(b)}")
        log_fn(f"  (c) complete:  {_said_checked(c)}")
        mine = [r for r in rows if r["series"] in sids]
        later = [r for r in mine if t is not None and r.get("created_at") is not None
                 and library._created(r["created_at"]) > t]
        for r in later:
            log_fn(f"    left out by the filter: {r['series']} {_day(r['release_date'])} created "
                   f"{library._created(r['created_at']).isoformat()}")
        tags, bad = [], False
        if a != frozen:
            tags.append("filter does not reproduce the freeze" if a != b else
                        "does not reproduce the freeze, with or without the filter")
            bad = True
        counts = fh.get(library.FIRST_PRINTS_READ)
        if counts:
            now = library.first_print_counts(seen, sorted(counts))
            off = [f"{s} {now[s]} vs {n}" for s, n in sorted(counts.items()) if now[s] != n]
            if off:
                tags.append(f"{library.FIRST_PRINTS_DIFFER}: {'; '.join(off)}")
                bad = True
        elif t is not None:
            window = [r for r in mine if r.get("created_at") is not None
                      and t - FREEZE_WINDOW < library._created(r["created_at"]) <= t]
            for r in window:
                log_fn(f"    created in the hour before the freeze: {r['series']} {_day(r['release_date'])} created "
                       f"{library._created(r['created_at']).isoformat()}")
            if window:
                tags.append(f"{len(window)} first print(s) created in the hour before the freeze: decide")
                bad = True
        if later:
            tags.append(FILTER_CHANGES)
        if c != frozen:
            tags.append(REFREEZE)
        failing += bad
        log_fn(f"{name}: {'; '.join(tags) or REPRODUCES}")
    log_fn(f"first-prints-freeze-check: {checked} frozen histories checked, {failing} to decide (exit "
           f"{1 if failing else 0}); nothing written")
    return 1 if failing else 0


def as_stored_frames(rows: list[dict]) -> dict[str, pd.DataFrame]:
    """First-print frames (as store._first_print_frames builds them) with each value exactly as stored, never
    rounded at read: the rounding check compares these with rounded_frames, so it measures the same difference
    whether or not P2's rounding at read is in the code that runs it."""
    out: dict[str, list] = {}
    for r in rows:
        out.setdefault(r["series"], []).append({"observed": pd.Timestamp(r["period"]),
                                                "released": pd.Timestamp(r["release_date"]),
                                                "value": float(r["value"])})
    return {k: pd.DataFrame(v).sort_values("released", kind="stable").reset_index(drop=True)
            for k, v in sorted(out.items())}


def rounded_frames(frames: dict[str, pd.DataFrame]) -> dict[str, pd.DataFrame]:
    """First-print frames with every value as P2 would keep it (surprises.rounded_print)."""
    return {k: v.assign(value=v["value"].map(surprises.rounded_print)) for k, v in frames.items()}


@contextmanager
def _surprise_rounding(on: bool):
    """surprises.ROUND_SURPRISE set to `on` for the block (P2b' measured, or not, whatever the code's own setting)."""
    was = surprises.ROUND_SURPRISE
    surprises.ROUND_SURPRISE = on
    try:
        yield
    finally:
        surprises.ROUND_SURPRISE = was


# The two roundings measured against the first prints as stored (the planner, 2026-12-05): P2b rounds the prints;
# P2b' also keeps each surprise to PRINT_DP decimals, its typical the median of those (surprises.sized).
PRINTS = "prints rounded"
PRINTS_SURPRISE = "prints and surprise rounded"
LEGS = ((PRINTS, False), (PRINTS_SURPRISE, True))
# What a change is, from the operands of the releases on its day as stored, unrounded (the planner, 2026-12-05): the
# frozen number was float residue, or rounding moved a real size across a bar.
RESIDUE_SURPRISE = "residue surprise"     # an unrounded surprise below surprises.RESIDUE: a repeat, not a surprise
RESIDUE_TYPICAL = "residue typical"       # an unrounded typical below surprises.RESIDUE: no size was measurable
REAL = "real crossing"
KINDS = (RESIDUE_SURPRISE, RESIDUE_TYPICAL, REAL)


def _residue(x) -> bool:
    return x is not None and pd.notna(x) and abs(x) < surprises.RESIDUE


def _kind(ops) -> str:
    """The kind of a change whose releases had the unrounded operands `ops`, (series, surprise, typical) each. Residue
    only if EVERY release on the day is (the reviewer and the planner, 2026-12-05: one repeat must not hide another
    series' real crossing on the same session): a residue surprise if every surprise is residue; else a residue
    typical if each release is residue of one kind or the other; otherwise, and on a day with no operand to read,
    a real crossing."""
    ops = list(ops)
    if not ops:
        return REAL
    if all(_residue(s) for _, s, _t in ops):
        return RESIDUE_SURPRISE
    if all(_residue(s) or _residue(t) for _, s, t in ops):
        return RESIDUE_TYPICAL
    return REAL


def _g(x) -> str:
    return "none" if x is None or pd.isna(x) else f"{float(x):.3g}"


def _said_kind(ops) -> str:
    """A day's kind with the operands it was read from, so the reader can see why."""
    ops = list(ops)
    said = "; ".join(f"{sid} surprise {_g(s)}, typical {_g(t)}" for sid, s, t in ops)
    return f"{_kind(ops)}: {said}" if said else f"{_kind(ops)}: no operand read"


def _operands(e: dict, panel, fps: dict) -> dict:
    """{session: [(series, surprise, typical)]}: the unrounded operands, as stored, of every release of a series `e`'s
    surprise conditions read, on the session the resolver lands it on (history_test.surprise_series)."""
    idx, out = panel.dates, {}
    sids = dict.fromkeys(c["series"].split(":", 1)[1] for c in (e.get("test_spec") or {}).get("conditions", [])
                         if c["series"].startswith("surprise:"))
    for sid in sids:
        if fps.get(sid) is None or fps[sid].empty:
            continue
        t = surprises.size_table(fps[sid], surprises.SERIES_STAT[sid], round_surprise=False)
        for day, row in t.iterrows():
            pos = int(idx.searchsorted(day))
            if pos < len(idx) and (idx[pos] - day).days <= 4:
                out.setdefault(idx[pos], []).append((sid, row["surprise"], row["typical"]))
    return out


def _cases_of(e: dict, panel, fps):
    """(history_test.cases for `e` as of its `added` on `fps`, None) or (None, the error in words)."""
    try:
        return history_test.cases(panel, e["test_spec"], asof=pd.Timestamp(e["added"]), first_prints=fps), None
    except library.ERRORS as err:
        return None, f"{type(err).__name__}: {err}"[:200]


def _days(ds, kind=None) -> str:
    ds = sorted(ds)
    return ", ".join(pd.Timestamp(d).date().isoformat() + (f" ({kind(d)})" if kind else "") for d in ds[:10]) + (
        " ..." if len(ds) > 10 else "")


def _said_kinds(n: Counter) -> str:
    return ", ".join(f"{k} {n[k]}" for k in KINDS)


def _rounding_changes(e: dict, panel, fps: dict, r4: dict, a: dict, b: dict, on: bool,
                      ops: dict) -> tuple[list[str], Counter, str | None]:
    """What a rounding changes in `e`'s history (`fps` as stored against `r4` rounded, surprise rounding `on`): its
    CHECKED figures (`a` as stored, `b` rounded), the days every condition holds and the case dates, each day with its
    kind; the count of changed days by kind; and the days that become evaluable or stop being (the planner,
    2026-12-05: P2b' gives a repeat against a zero typical size 0.0 where it was null). That last is said, not
    counted: no CHECKED figure counts evaluable days, so it moves no frozen figure."""
    out = [f"{k} {a.get(k)} -> {b.get(k)}" for k in (*library.CHECKED, "error") if a.get(k) != b.get(k)]
    with _surprise_rounding(False):
        c0, err0 = _cases_of(e, panel, fps)
    with _surprise_rounding(on):
        c1, err1 = _cases_of(e, panel, r4)
    kinds: Counter = Counter()
    if c0 is None or c1 is None:
        if err0 != err1:
            out.append(f"cases not computed: as stored {err0 or 'computed'}, rounded {err1 or 'computed'}")
        return out, kinds, None
    def kind(d) -> str:
        return _said_kind(ops.get(pd.Timestamp(d), []))

    m0, m1 = c0.mask & c0.evaluable, c1.mask & c1.evaluable
    ix = m0.index.union(m1.index)
    moved = ix[m0.reindex(ix, fill_value=False).to_numpy(bool) != m1.reindex(ix, fill_value=False).to_numpy(bool)]
    if len(moved):
        out.append(f"the conditions hold on {len(moved)} day(s) differently: {_days(moved, kind)}")
    gone, new = set(c0.dates) - set(c1.dates), set(c1.dates) - set(c0.dates)
    if gone or new:
        out.append(f"case dates: {len(gone)} dropped ({_days(gone, kind) or 'none'}), {len(new)} added "
                   f"({_days(new, kind) or 'none'})")
    for d in set(pd.DatetimeIndex(moved)) | {pd.Timestamp(d) for d in gone | new}:
        kinds[_kind(ops.get(pd.Timestamp(d), []))] += 1
    if out and not kinds:
        kinds[REAL] += 1                  # a figure moved with no day named: never read as residue
    ev = c0.evaluable.index.union(c1.evaluable.index)
    e0 = c0.evaluable.reindex(ev, fill_value=False).to_numpy(bool)
    e1 = c1.evaluable.reindex(ev, fill_value=False).to_numpy(bool)
    became, lost = ev[~e0 & e1], ev[e0 & ~e1]
    note = None
    if len(became) or len(lost):
        note = (f"evaluable days (no frozen figure counts them): {len(became)} became evaluable, were null "
                f"({_days(became, kind) or 'none'}); {len(lost)} became null ({_days(lost, kind) or 'none'})")
    return out, kinds, note


def _fires(op: str, x, bar: float) -> bool:
    """Whether a size meets a condition: a missing size never does (the day is not evaluable)."""
    if x is None or pd.isna(x):
        return False
    return bool({">=": x >= bar, ">": x > bar, "<=": x <= bar, "<": x < bar}[op])


def _size(x) -> str:
    return "none" if x is None or pd.isna(x) else f"{x:g}"


def _zero_counts(full: dict) -> list[str]:
    """Per series, on every stored first print as stored: releases whose surprise prints as 0.0 (to PRINT_DP) with a
    non-zero size, and releases whose typical prints as 0.0 (the planner, 2026-12-05: counted outright)."""
    out = []
    for sid in sorted(full):
        stat = surprises.SERIES_STAT.get(sid)
        if stat is None or full[sid].empty:
            continue
        t = surprises.size_table(full[sid], stat, round_surprise=False)
        zs = t["surprise"].map(lambda x: pd.notna(x) and round(float(x), surprises.PRINT_DP) == 0)
        zt = t["typical"].map(lambda x: pd.notna(x) and round(float(x), surprises.PRINT_DP) == 0)
        n_zs = int((zs & t["size"].notna() & (t["size"] != 0)).sum())
        if n_zs or zt.any():
            out.append(f"{sid}: {n_zs} release(s) with surprise 0.0 and a non-zero size, {int(zt.sum())} with typical "
                       "0.0")
    return out


def rounding_check(store: Store, log_fn=print, panel=None) -> int:
    """Read-only, by hand (the planner, 2026-12-05: P2a). For every stored version with a frozen history, recompute
    it on the first prints its freeze read (freeze_check's (a)) three ways: exactly as stored; with every value rounded
    to surprises.PRINT_DP decimals, as P2b keeps a first print where it is derived and where a stored one is read; and
    with each surprise kept to PRINT_DP decimals as well (P2b', surprises.sized). For each rounding:
    whether it gives the frozen figures (library.CHECKED) and what it changes (n, hits and the other figures, the days
    every condition holds, the case dates), each changed day with its kind: a residue surprise, a residue typical
    (the frozen number was float residue), or a real crossing. Then, on all stored first prints, every release whose
    size under any of the three is within NEAR_BAR of the bar of a `surprise:` condition of a checked version, or that
    a rounding moves across it, with its kind; and per series the releases whose surprise prints as 0.0 with a
    non-zero size, and whose typical prints as 0.0. Returns 1 if a rounding changes any frozen history or moves a
    stored size across a bar; else 0. Writes nothing."""
    entries = {(e["id"], int(e["version"])): e for e in library.load()}
    stored = store.stored_library_versions()
    rows = store.first_print_rows()
    panel = panel if panel is not None else store.load_panel(industry=True)
    checked, bars = 0, {}
    changed = {leg: 0 for leg, _ in LEGS}
    kinds = {leg: Counter() for leg, _ in LEGS}
    for key in sorted(stored):
        v = stored[key]
        fh = v.get("history")
        if not fh:
            continue
        name = f"{key[0]} v{key[1]}"
        e = entries.get(key)
        if e is None:
            log_fn(f"{name}: not in library.toml: not checked")
            continue
        checked += 1
        for c in (e.get("test_spec") or {}).get("conditions", []):
            if c["series"].startswith("surprise:"):
                bars.setdefault(c["series"].split(":", 1)[1], set()).add((c["op"], float(c["value"])))
        fps = as_stored_frames(library.first_prints_until(rows, v.get("created_at")))
        r4 = rounded_frames(fps)
        ops = _operands(e, panel, fps)
        frozen = {k: fh.get(k) for k in library.CHECKED}
        with _surprise_rounding(False):
            a = _checked(e, panel, fps)
        got = {}
        for leg, on in LEGS:
            with _surprise_rounding(on):
                got[leg] = _checked(e, panel, r4)
        log_fn(f"{name}: first prints read: {', '.join(library.first_print_series(e)) or 'none'}")
        log_fn(f"  frozen:     {_said_checked(frozen)}")
        log_fn(f"  as stored:  {_said_checked(a)}")
        for leg, _ in LEGS:
            log_fn(f"  {leg}:  {_said_checked(got[leg])}")
        log_fn("  reproduces the freeze: " + "; ".join(f"{leg} {'yes' if got[leg] == frozen else 'no'}" for leg, _ in LEGS)
               + ("" if a == frozen else " (nor as stored: freeze_check's question, not rounding's)"))
        for leg, on in LEGS:
            diffs, k, note = _rounding_changes(e, panel, fps, r4, a, got[leg], on, ops)
            changed[leg] += bool(diffs)
            kinds[leg] += k
            log_fn(f"{name}: {leg}: " + (f"rounding changes: {'; '.join(diffs)}" if diffs else ROUNDING_SAME))
            if note:
                log_fn(f"{name}: {leg}: {note}")
    full = as_stored_frames(rows)
    full4 = rounded_frames(full)
    near = 0
    crossing = {leg: Counter() for leg, _ in LEGS}
    log_fn(f"stored sizes within {NEAR_BAR:g} of a condition's bar, or moved across it, on every stored first print: "
           f"{', '.join(sorted(bars)) or 'no surprise condition in a checked version'}")
    for sid in sorted(bars):
        fp = full.get(sid)
        if fp is None or fp.empty:
            log_fn(f"sizes near a bar: {sid}: no stored first prints")
            continue
        stat = surprises.SERIES_STAT[sid]
        t0 = surprises.size_table(fp, stat, round_surprise=False)
        legs = {leg: surprises.sizes(full4[sid], stat, round_surprise=on) for leg, on in LEGS}
        for day in t0.index:
            x = t0.at[day, "size"]
            ys = {leg: s.get(day) for leg, s in legs.items()}
            for op, bar in sorted(bars[sid]):
                close = any(z is not None and pd.notna(z) and abs(z - bar) <= NEAR_BAR + 1e-9 for z in (x, *ys.values()))
                across = [leg for leg, y in ys.items() if _fires(op, x, bar) != _fires(op, y, bar)]
                if not close and not across:
                    continue
                one = [(sid, t0.at[day, "surprise"], t0.at[day, "typical"])]
                kind = _said_kind(one)
                near += close
                for leg in across:
                    crossing[leg][_kind(one)] += 1
                log_fn(f"  near the bar: {sid} released {day.date().isoformat()}: size {_size(x)} as stored, "
                       + ", ".join(f"{_size(ys[leg])} {leg}" for leg, _ in LEGS) + f"; condition {op} {bar:g}"
                       + (f"; moved across it by {' and '.join(across)} ({kind})" if across else ""))
    zeros = _zero_counts(full)
    log_fn("as stored, on every stored first print: " + ("; ".join(zeros) if zeros else
                                                         "no surprise 0.0 with a non-zero size, no typical 0.0"))
    code = 1 if any(changed.values()) or any(sum(c.values()) for c in crossing.values()) else 0
    log_fn(f"first-prints-freeze-check --rounding: {checked} frozen histories checked; "
           + "; ".join(f"{leg}: {changed[leg]} changed (days by kind: {_said_kinds(kinds[leg])}), "
                       f"{sum(crossing[leg].values())} stored size(s) moved across a bar ({_said_kinds(crossing[leg])})"
                       for leg, _ in LEGS)
           + f"; {near} stored size(s) within {NEAR_BAR:g} of a bar (exit {code}); nothing written")
    return code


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
