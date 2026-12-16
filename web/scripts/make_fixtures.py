"""Write web/fixtures/briefs.json from the analyst's synthetic market.

Each fixture mirrors a row of the `briefs` table (date, status, pack_hash,
data_pack, text_plain), so swapping the fixture for the live query changes one module.
Run from the repo root with the analyst's virtualenv:

    analyst/.venv/bin/python web/scripts/make_fixtures.py

Synthetic data: a made-up market with planted shocks. It exercises the
reading view; nothing in it describes real markets.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from mca.brief import pack_hash, sample
from mca.morning import sample as morning_sample
from mca.brief.sample_explainers import (
    causes_fixtures,
    events_day_fixture,
    release_day_fixtures,
    explainers_example,
    v5_fixtures,
)
from mca.pipeline import attach_timing, run_day
from mca.report import render
from mca.stats.types import clean
from mca.stats import timing
from mca.synthetic import intraday_sessions, make_panel

OUT = Path(__file__).resolve().parents[1] / "fixtures" / "briefs.json"
EARNINGS_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "past-case-earnings.json"
EXPLAINERS_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "event-explainers.json"
# brief-draft/5 over the explainer day (mca.brief.sample_explainers.v5_fixtures): the page's /5 reading.
V5_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "rendered-briefs-v5.json"
# Model-written briefs that name causes, and a no-cards day as code writes it, for the page that hides a model's cause
# text and shows code's (mca.brief.sample_explainers.causes_fixtures; the planner, 2026-12-03). Its no-display case
# is rendered over the frozen briefs-no-display.json day, read here, never rewritten.
CAUSES_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "rendered-briefs-causes.json"
NO_DISPLAY = Path(__file__).resolve().parents[1] / "fixtures" / "briefs-no-display.json"
# The release-day brief (plan 5): a model brief with no cards, stamped reason_key release_day, and the same brief
# withheld by the validator (mca.brief.sample_explainers.release_day_fixtures; the front end, 2026-12-07).
RELEASE_DAY_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "rendered-briefs-release-day.json"
# The Principles page: library_versions rows and the library_board row for the latest fixture brief's day and
# pack_hash (analyst/schema/library_and_sectors.md, C.1).
LIBRARY_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "library.json"
# The same board where a stored version row's note and the board entry's `note` differ, and where the board has
# none for a stored row that has one, so the page's precedence (the board's note, else the stored one) is tested
# both ways (the front end, via the planner, 2026-12-03).
LIBRARY_NOTES_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "library-notes-synthetic.json"
# In library-notes-synthetic.json: the entry whose stored row keeps the wording frozen before the board note was
# reworded, and the entry whose note library.toml no longer has (its stored row keeps one).
NOTE_REWORDED, NOTE_DROPPED = "cpi_hot_2y_up", "claims_up_2y_down"
OLDER_NOTE = "Surprise is against a naive proxy (the mean of the last 3 first prints), not a consensus forecast."
# A library/2 board with every kind of link (mca.library_sample.links_example, the tests' own): synthetic market and
# made-up cards, for the page's link tests. Not tied to any brief.
LIBRARY_LINKS_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "library-links-synthetic.json"
# The same board when neither link list could be built: both null, each with its error (the planner, 2026-12-03).
LIBRARY_LINKS_ERROR_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "library-links-error-synthetic.json"
# The same day when the pack's core CPI size and the stored first prints' fall on opposite sides of the CPI claims'
# threshold: sides_differ true on their release links and readings (the planner, 2026-12-03).
LIBRARY_LINKS_SIDES_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "library-links-sides-synthetic.json"
# One served day (a rendered-briefs-v5.json row) for the page's events band: surprises with every case the band
# draws, the day's surprise history, and a /5 brief whose consensus differs from the proxy (the planner, 2026-12-03).
EVENTS_DAY_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "events-day-synthetic.json"
# The principles lines on that day: library_versions and a library/2 board for the events day's date and pack_hash,
# with release_links joining its event keys, and the same board when release_links could not be built (the planner,
# 2026-12-03).
EVENTS_LIBRARY_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "events-day-library-synthetic.json"
# The Industries & commodities page: the industry_board row for the latest fixture brief's day and pack_hash
# (analyst/schema/library_and_sectors.md, C.2).
INDUSTRIES_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "industries.json"
# The same board as industries/4 (the driver view's fields), for the front end to build against while the main
# fixture stays on /3 (the planner, 2026-12-03).
INDUSTRIES_V4_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "industries-v4.json"
# The latest fixture day rerun on a panel without that day's 10-year yield or RSP close: the glance strip's stale and
# missing rows as they happen live (the planner, 2026-12-03). Regenerated with the others.
STALE_MISSING_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "briefs-glance-stale-missing.json"
STALE_ID, MISSING_ID = "DGS10", "RSP"
# The latest fixture day rerun on a panel without the 10-year yield for the session before it: that day's DGS10 and
# 2s10s changes cover two sessions (spans 2, with spans_reason and spans_caveat), DGS2's one; and the industries/4
# board built from that pack's glance strip, whose y10 driver carries the same (the planner, 2026-12-03). Regenerated
# with the others; no other fixture changes.
SPANS_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "briefs-glance-spans-synthetic.json"
INDUSTRIES_SPANS_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "industries-spans-synthetic.json"
SPANS_ID = "DGS10"
# The latest fixture day rerun with no VIX close the session before it and the day's close at the close two sessions
# back x VIX_PLANT: a VIX change over 2 sessions, set against SPY's one-day return, that fires fear_gauge (the card's
# "over 2 sessions" facts, page-only spans keys and its vix_change_covers marker) and the library's VIX claims on
# feature:vix_chg_1d (that reading's page-only spans keys). The pack, its sample brief rendered, and the library board
# for that pack (the planner, 2026-12-03). Regenerated with the others; no other fixture changes.
VIX_SPANS_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "briefs-vix-spans-synthetic.json"
VIX_SPANS_RENDERED_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "rendered-briefs-vix-spans-synthetic.json"
LIBRARY_VIX_SPANS_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "library-vix-spans-synthetic.json"
VIX_PLANT = 1.30
# Hand-written brief_retimes rows (the front end's): each row retimed against its day's pack carries that day's
# current pack_hash, which moves whenever the pack does, so it is rewritten here and never by hand.
RETIMES = Path(__file__).resolve().parents[1] / "fixtures" / "brief-retimes.json"
MORNING_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "morning-briefs.json"
# The latest fixture day rerun as a run for a past day: one made-up release before the open, the reaction panel's
# 5-minute bars, and REBASED_ID re-based for a split or dividend dated after the day (as jobs.update_day finds one),
# so its reactions row has no 30-minute reaction, with r_30m_reason_key r_30m_rebased and r_30m_reason (the front
# end, via the planner, 2026-12-08). No card is on REBASED_ID that day. The panel's events are only that release, so
# the file is for the reactions row: it is not a second 2024-12-03 day (the reviewer). Regenerated with the others;
# no other fixture changes.
REBASED_OUT = Path(__file__).resolve().parents[1] / "fixtures" / "briefs-reactions-rebased-synthetic.json"
REBASED_ID = "TLT"
REBASED_EVENT = {"id": 1, "event_key": "INDUSTRIAL_PRODUCTION", "name": "Industrial Production and Capacity Utilization",
                 "time_et": "09:15", "actual": None, "expected": None, "prior": None, "unit": None, "ticker": None,
                 "source": "synthetic", "source_url": None}
# A row retimed against a different pack (it must never show): its hash is this, and it is never rewritten.
OTHER_PACK = "sha256:" + "0" * 64
_PACK_HASH = re.compile(r'("pack_hash": ")([^"]*)(")')


def library_example(latest: dict, notes: bool = False) -> dict:
    """library_versions and one library_board on the synthetic market, `added` moved to 2022-06-30 so both
    panels have cases. The board is for the latest fixture brief's date, keyed by that brief's pack_hash (the
    front end reads the board whose pack_hash equals the day's current briefs.pack_hash). `notes`: NOTE_REWORDED's
    stored row keeps OLDER_NOTE (the board carries library.toml's), and NOTE_DROPPED has no note in library.toml
    (the board carries none; its stored row keeps one)."""
    import pandas as pd

    from mca import boards, library
    from mca.library_sample import SAMPLE_ADDED, sample_entries, sample_first_prints, sample_panel

    from dataclasses import replace

    import numpy as np

    p = sample_panel(rates_noise=True)
    fps = sample_first_prints(p)
    entries = sample_entries()
    day = pd.Timestamp(latest["date"])
    # One entry the freeze guard keeps out tonight (its series do not reach back to their expected starts, with
    # the real depth table): no library_versions row, and listed in the board's `missing` with the reason.
    held = "real_yields_up_gold_down"
    refused = {held: library.freeze_refusal(next(e for e in entries if e["id"] == held), p, fps)}
    versions = [library.version_row(e, entries, p, fps) for e in library.current(entries) if e["id"] not in refused]
    if notes:
        for v in versions:
            if v["id"] == NOTE_REWORDED:
                v["note"] = OLDER_NOTE
                if v.get("history"):
                    v["history"]["note"] = OLDER_NOTE
        entries = [dict(e, note=None) if e["id"] == NOTE_DROPPED else e for e in entries]
    # Every state the page shows: initial claims released the day far above trend while DGS2 for the day is not on
    # FRED yet (claims_up_2y_down fired and is due today, "pending" with a reason), and DFII10 has no value for
    # the day (today's reading is carried, with carried_from).
    macro = p.macro.copy()
    macro.loc[day, ["DGS2", "DFII10"]] = np.nan
    rel = fps["ICSA"]
    board_fps = dict(fps, ICSA=pd.concat([rel[rel["released"] < day], pd.DataFrame(
        {"observed": [day - pd.Timedelta(days=5)], "released": [day], "value": [rel["value"].max() * 2]})],
        ignore_index=True))
    stored = {(v["id"], v["version"]): json.loads(json.dumps(v, default=str)) for v in versions}
    # Every board and card goes through clean, as the store writes it (no -0.0: the planner, 2026-12-03).
    board = library.board(entries, replace(p, macro=macro).asof(day), latest["pack_hash"], board_fps,
                          refused=refused, stored=stored, cards=(latest.get("data_pack") or {}).get("cards"),
                          releases=boards.release_keys(latest.get("data_pack") or {}),
                          names=((latest.get("data_pack") or {}).get("display") or {}).get("names"))
    said = (f" The notes case: {NOTE_REWORDED}'s stored row keeps the wording frozen before its note was reworded "
            f"and the board carries library.toml's; {NOTE_DROPPED} has no note in library.toml here, so the board "
            "carries none and its stored row keeps one." if notes else "")
    return {"synthetic": True,
            "note": f"Synthetic market; `added` moved to {SAMPLE_ADDED}. The 2-year yield has daily noise "
                    "(library_sample.sample_panel(rates_noise=True)): without it the synthetic yield is a smooth wave "
                    "and a 2-year claim's base rate is exactly 0 or 1 (that case is kept on purpose in "
                    "events-day-library-synthetic.json). Nothing here describes real markets." + said,
            "library_versions": versions, "library_board": [{"date": latest["date"],
                                                              "pack_hash": latest["pack_hash"],
                                                              "version": library.VERSION, "board": clean(board),
                                                              "computed_at": f"{latest['date']}T22:41:07Z"}]}


def library_links_example(link_errors: bool = False, sides_differ: bool = False) -> dict:
    """mca.library_sample.links_example's board: card_links of both kinds (a target fired today, a target whose window
    opened sessions earlier, condition links) and release_links fired and not fired, with the reason. With
    `link_errors`, the same board when neither list could be built (both null, with their errors)."""
    from mca.library_sample import SIDES_CPI_SIZE, links_example

    ex = links_example(link_errors, sides_differ)
    note = ("Synthetic market and made-up cards (synthetic-spy, -xle, -uso, -gld) and releases, built by "
            "mca.library_sample.links_example for the page's link tests. A card_links row's name stands in for the "
            "pack's display name: USO and GLD carry made-up names, SPY and XLE have none and show the ticker. Not "
            "tied to any brief; nothing here describes real markets.")
    if link_errors:
        note = ("Synthetic, built by mca.library_sample.links_example(link_errors=True): the same board as "
                "library-links-synthetic.json when neither link list could be built: card_links and release_links "
                "are null, each with its error (the exception's type). Nothing here describes real markets.")
    if sides_differ:
        note = ("Synthetic, built by mca.library_sample.links_example(sides_differ=True): the same board as "
                f"library-links-synthetic.json with the pack's core CPI size ({SIDES_CPI_SIZE:g} typical surprises) "
                "passed as today's. It is above the CPI claims' threshold of 1 while the stored first prints size "
                "the same print below it, so both CPI claims fire today with sides_differ true on their release "
                "links and on their core CPI reading, and the page prints today_size_text. Nothing here describes "
                "real markets.")
    return {"synthetic": True, "note": note, "cards": ex["cards"], "releases": ex["releases"],
            "library_board": ex["board"]}


# A claim in this file's library only: core CPI at 5 typical surprises or more, so on the day's reading (the pack's
# 4.19) the two sample CPI claims (1 or more) fire and this one does not; every sample CPI claim reads the same
# condition, so without it CPI could not show both.
HIGH_CPI = "cpi_very_hot_2y_up"
HIGH_CPI_STATEMENT = ("(Synthetic, this file only.) A core CPI print far above its recent trend lifts the 2-year "
                      "Treasury yield on the day.")
HIGH_CPI_BAR = 5.0
# A release key with no event that day, so one link's key joins nothing on the page.
NO_EVENT_KEY = "RETAIL_SALES"
# The events day's "links_sides" case (the planner, 2026-12-03): the board's own first prints for core CPI and
# payrolls sized below their claims' threshold of 1, while the pack sizes them above it (4.19 and 2.98), so both
# releases' links and readings carry sides_differ true; jobless claims stays on one side (no sides line).
SIDES_DAY_BOARD_SIZE = {"CPILFESL": 0.5, "PAYEMS": 0.5}


def _print_for_size(fps: dict, sid: str, day, size: float) -> float:
    """The first print for `sid` released on `day` that the board sizes at `size` typical surprises: the proxy and
    the typical surprise are surprises.score's over the first prints the board reads (the 8 years before `day`),
    which do not depend on the day's own print."""
    import pandas as pd
    from mca import surprises

    fp = fps[sid]
    fp = fp[(fp["released"] > day - pd.DateOffset(years=surprises.YEARS)) & (fp["released"] < day)]
    probe = pd.concat([fp, pd.DataFrame({"observed": [day - pd.Timedelta(days=5)], "released": [day], "value": [0.0]})],
                      ignore_index=True)
    s = surprises.score(probe, day, surprises.SERIES_STAT[sid])
    return s["proxy"] + size * s["typical"]


def events_day_library(ev: dict) -> dict:
    """library_versions and a library/2 board for the events day (`ev`, the events-day-synthetic.json row): its date
    and pack_hash, on the synthetic market cut at that date. Built by library.version_row and library.board; hand-set:
    the release keys (the pack's events_today is empty, so boards.release_keys reads none: they are its event_explainers
    releases in order, plus NO_EVENT_KEY), the day's first prints (library_sample.released_today), each set so the
    board sizes it as the pack's surprises item does, and HIGH_CPI. The second row is the same board when the release
    keys could not be read (release_links null, release_links_error KeyError); the third ("links_sides") the same
    board with the day's stored core CPI and payrolls prints sized below their claims' threshold
    (SIDES_DAY_BOARD_SIZE) while the pack's sizes are above it, so two releases carry a sides line."""
    import pandas as pd
    from mca import library
    from mca.library_sample import (
        SAMPLE_ADDED,
        released_today,
        sample_entries,
        sample_first_prints,
        sample_panel,
    )

    pack, day = ev["data_pack"], pd.Timestamp(ev["date"])
    p = sample_panel()
    fps = sample_first_prints(p)
    entries = sample_entries()
    hot = next(e for e in entries if e["id"] == "cpi_hot_2y_up")
    entries = entries + [dict(hot, id=HIGH_CPI, statement=HIGH_CPI_STATEMENT, test_spec=dict(
        hot["test_spec"], conditions=[dict(hot["test_spec"]["conditions"][0], value=HIGH_CPI_BAR)]))]
    versions = [library.version_row(e, entries, p, fps) for e in library.current(entries)]
    stored = {(v["id"], v["version"]): json.loads(json.dumps(v, default=str)) for v in versions}
    at = p.asof(day)
    # The day's prints, each set so the board's size equals the pack's surprises item for that series: one release,
    # one size on the page.
    board_fps = sides_fps = fps
    for it in pack["surprises"]["items"]:
        if it["series"] in fps and it["size"] is not None:
            board_fps = released_today(board_fps, at, it["series"], _print_for_size(fps, it["series"], day, it["size"]))
            size = SIDES_DAY_BOARD_SIZE.get(it["series"], it["size"])
            sides_fps = released_today(sides_fps, at, it["series"], _print_for_size(fps, it["series"], day, size))
    keys = [i["event_key"] for i in pack["event_explainers"]["items"] if i["kind"] in ("release", "fomc")]
    keys.append(NO_EVENT_KEY)

    # Today's sizes are the pack's items (library.pack_sizes_today on a live night; here hand-set as today's, since the
    # explainer day's items carry their own synthetic release dates).
    today_sizes = {it["series"]: it for it in pack["surprises"]["items"]}

    def row(case: str, first_prints=board_fps, **kw) -> dict:
        board = library.board(entries, at, ev["pack_hash"], first_prints, stored=stored, cards=pack.get("cards"),
                              today_sizes=today_sizes, names=(pack.get("display") or {}).get("names"), **kw)
        return {"case": case, "date": ev["date"], "pack_hash": ev["pack_hash"], "version": library.VERSION,
                "board": clean(board), "computed_at": f"{ev['date']}T22:41:07Z"}

    return {"synthetic": True,
            "note": "Synthetic market (`added` moved to " + SAMPLE_ADDED + ") cut at the events day, for the principle "
                    "lines on that day (events-day-synthetic.json: same date and pack_hash). Built by "
                    "library.version_row and library.board (real code). Hand-set: the release keys (the events "
                    "pack's events_today is empty, so they are its event_explainers releases in order, plus "
                    f"{NO_EVENT_KEY}, which has no event that day); the board's first prints for the day, each set so "
                    "the board's size equals the pack's surprises item (initial claims, core CPI and payrolls: "
                    "the same number on the page from both), and the pack's surprises items passed as today's sizes "
                    "(their own release dates are the explainer day's); and "
                    f"{HIGH_CPI}, a claim in this file's library only (core CPI at {HIGH_CPI_BAR:g} or more), so two "
                    "CPI claims fire and one does not. Case links_error: the same board when the release keys could "
                    "not be read. Case links_sides: the same board with the day's stored first prints for core CPI "
                    "and payrolls sized at 0.5 typical surprises, below the claims' threshold of 1, while the pack "
                    "sizes them at 4.19 and 2.98: those two releases' links and readings carry sides_differ true, and "
                    "jobless claims, sized the same by both, does not. Kept on purpose on the plain synthetic market (no noise on the 2-year yield, unlike "
                    "library.json): the 2-year claims' since-added base rates are exactly 0 or 1, so p_value_vs_base "
                    "is null with its p_value_reason (claims_up_2y_down: a base rate of 0 with enough cases). "
                    "Nothing here describes real markets.",
            "release_keys": keys,
            "library_versions": versions,
            "library_board": [row("links", releases=keys), row("links_error", release_error="KeyError"),
                              row("links_sides", first_prints=sides_fps, releases=keys)]}


def industries_example(latest: dict, v4: bool = False) -> dict:
    """One industry_board row on the synthetic market for the latest fixture brief's day and pack_hash. It draws
    every state the page shows: a fund listed 100 sessions ago (too few for the 250-session fits, no year-to-date
    return), a fund with no close today and a ratio that needs it, a fund the pack held back, and a fund whose
    re-fetch after a dividend failed two sessions ago (basis_stale).

    The board is written as industries/3 (industries.json, the page's main fixture until the front end's driver view
    reads /4: the planner, 2026-12-03), with every /3 number as that version computed it. With `v4`
    (industries-v4.json) it is the current board, and the pack's glance strip, which the driver view's head line
    reads, was built before the day's 10-year yield was published (stale: the session before) and without the
    dollar fund's close (missing), so the head line's three states are all there; the fits read the panel, which
    has both. Its panel also lacks 110 sessions of the 10-year yield before the 60-session window, so the y10
    driver's 250-session typical is too_few, with its cells."""
    from dataclasses import replace

    import numpy as np
    import pandas as pd

    from mca import display, industries
    from mca.library_sample import board_panel

    day = pd.Timestamp(latest["date"])
    p = board_panel()
    p = board_panel(listed={"HACK": str(p.dates[p.dates.get_loc(day) - 99].date())})
    close = p.close.copy()
    close.loc[day, "CPER"] = np.nan
    glance = None
    if v4:
        early = replace(p, close=close.assign(UUP=close["UUP"].where(close.index != day)),
                        macro=p.macro.assign(DGS10=p.macro["DGS10"].where(p.macro.index != day))).asof(day)
        glance = display.glance(early, early.returns(), day)
        # 110 sessions without a 10-year yield, all before the 60-session window: the y10 driver has too few changes
        # in the 250-session window, under its 150, so that head-line typical is too_few ("N sessions, 150 needed")
        # and so is every fund's w250 y10 cell. No ratio, fund or glance row reads these days' DGS10.
        i = p.dates.get_loc(day)
        macro = p.macro.copy()
        macro.loc[p.dates[i - 240]:p.dates[i - 131], "DGS10"] = np.nan
        p = replace(p, macro=macro)
    panel = replace(p, close=close)
    board = industries.board(panel, day, latest["pack_hash"], glance=glance, held_back={
        "XOP": "history not re-fetched after a split or dividend; adjusted closes are on the old basis"},
        basis_stale={"KRE": {"since": str(p.dates[p.dates.get_loc(day) - 2].date()),
                             "reason": "history not re-fetched after a split or dividend (EODHD: 503)"}})
    if not v4:
        board = industries_v3(board, panel, day)
    return {"synthetic": True, "note": "Synthetic market. Nothing here describes real markets.",
            "industry_board": [{"date": latest["date"], "pack_hash": latest["pack_hash"],
                                "version": board["version"], "board": clean(board),
                                "computed_at": f"{latest['date']}T22:41:09Z"}]}


def industries_v3(board: dict, panel, day) -> dict:
    """The industries/3 board the same inputs gave before industries/4: without the /4 keys, and with each
    sensitivity's per_typical for its own fitted days' typical move (industries.fit without a size)."""
    from mca import industries

    p = panel.asof(day)
    i = p.dates.get_loc(day)
    drv, daily = industries.drivers(p), p.returns() * 100
    out = {k: v for k, v in board.items() if k not in industries.V4_BOARD} | {"version": "industries/3"}
    out["units"] = {k: v for k, v in board["units"].items() if k not in industries.V4_BOARD} | industries.UNITS_V3
    out["funds"] = [{k: v for k, v in r.items() if k not in industries.V4_FUND}
                    | {"sens": industries.sensitivities(daily[r["ticker"]], drv, i)} for r in board["funds"]]
    return out


def earnings_example(panel, plants) -> dict:
    """One card's past cases and chart with stored earnings reports on its own case days: the shape of
    event.earnings (EPS against Finnhub's estimate, and the reaction) and of chart.history. The synthetic market
    has no calendar, so the reports are planted here: a beat before the open and a miss after the prior close."""
    from dataclasses import replace

    import pandas as pd

    from mca.stats import past_cases as pc

    asof = plants.chip_crash
    p0 = panel.asof(asof)
    own = [c for c in pc.select(p0, {"ticker": "NVDA", "members": ["NVDA"]}, asof, pc.Cache(p0))
           if c["relation"] == "own"]
    dates = list(p0.dates)
    plant = [("bmo", 0, 1.10, 1.00), ("amc", -1, 0.80, 0.95)]
    ev = pd.DataFrame([{"event_key": "EARNINGS:NVDA", "name": f"NVDA earnings (Q{i + 1} 20xx)",
                        "date": dates[dates.index(c["date"]) + shift], "time_et": t, "ticker": "NVDA",
                        "actual": a, "expected": e} for i, (c, (t, shift, a, e)) in enumerate(zip(own, plant))])
    p = replace(panel, events=ev).asof(asof)
    past, chart = pc.for_card(p, {"ticker": "NVDA", "members": ["NVDA"]}, asof, pc.Cache(p))
    return {"synthetic": True,
            "note": "Synthetic market; the earnings reports are planted. The shape of past_cases.items[].event.earnings "
                    "and chart.history (analyst/schema/past_cases.md).",
            "date": str(asof.date()), "card": clean({"ticker": "NVDA", "past_cases": past, "chart": chart})}


def retimes_following(text: str, hashes: dict[str, str]) -> str:
    """brief-retimes.json's text with each row's pack_hash set to its day's current one (`hashes`: date ->
    pack_hash). The OTHER_PACK row and a day with no pack keep theirs; nothing else in the file changes."""
    rows = json.loads(text)["rows"]
    found = list(_PACK_HASH.finditer(text))
    assert len(found) == len(rows), "one pack_hash line per brief_retimes row"
    new = [r["pack_hash"] if r["pack_hash"] == OTHER_PACK or r["date"] not in hashes else hashes[r["date"]]
           for r in rows]
    out, at = [], 0
    for m, h in zip(found, new, strict=True):
        out += [text[at:m.start(2)], h]
        at = m.end(2)
    out = "".join(out) + text[at:]
    before, after = json.loads(text), json.loads(out)
    assert [r["pack_hash"] for r in after["rows"]] == new
    assert [{**r, "pack_hash": None} for r in after["rows"]] == [{**r, "pack_hash": None} for r in before["rows"]]
    assert {k: v for k, v in after.items() if k != "rows"} == {k: v for k, v in before.items() if k != "rows"}
    return out


def brief_row(panel, d, i: int, rebased: dict[str, str] | None = None) -> dict:
    """One briefs-table row for fixture day `d` (index `i` in sample.fixture_days), with the same synthetic 5-minute
    timing attached as mca.brief.sample._packs. `rebased`: as run_day's, for a run for a past day."""
    res = run_day(panel, d, rebased=rebased)
    need = timing.tickers_needed(res.cards)
    missing = (need[-1],) if str(d) == "2024-10-11" and need else ()
    attach_timing(res, panel, intraday_sessions(panel, d, need, sample.GAP_SHARE[i], missing))
    pack = res.data_pack()
    return {
        "date": res.date.date().isoformat(),
        "status": "stats_only",
        # Hashed once, here, as the analyst does when it saves a pack (briefs.pack_hash).
        "pack_hash": pack_hash(pack),
        "data_pack": pack,
        "text_plain": render(res),
    }


def stale_missing_example(panel, plants, latest: str) -> dict:
    """The latest fixture day rerun on the panel without that day's DGS10 value and RSP close, so the whole pack is
    consistent with it: the glance strip's DGS10 row is stale (yesterday's value), its 2s10s row too (the curve needs
    both yields on one date), and its RSP row missing."""
    from dataclasses import replace

    import pandas as pd

    days = [str(pd.Timestamp(d).date()) for d in sample.fixture_days(plants)]
    i = days.index(latest)
    day = pd.Timestamp(latest)
    macro, close = panel.macro.copy(), panel.close.copy()
    macro.loc[day, STALE_ID] = float("nan")
    close.loc[day, MISSING_ID] = float("nan")
    row = brief_row(replace(panel, macro=macro, close=close), sample.fixture_days(plants)[i], i)
    return {"synthetic": True,
            "note": (f"Synthetic market. The fixture day {latest} rerun with no {STALE_ID} value and no {MISSING_ID} "
                     f"close for that day, by web/scripts/make_fixtures.py. Three glance rows differ from briefs.json: "
                     f"{STALE_ID} is stale (the prior day's value, stale true), 2s10s is stale too (the curve needs both "
                     f"yields on one date, so it falls back with the 10-year), and {MISSING_ID} is missing (no return "
                     f"for the day). The rest of the pack is computed on the same altered panel. Nothing here "
                     f"describes real markets."),
            "briefs": [row]}


def rebased_reactions_example(panel, plants, latest: str) -> dict:
    """The latest fixture day rerun as a run for a past day would find it: REBASED_EVENT that morning, the reaction
    panel's synthetic 5-minute bars, and REBASED_ID re-based for a split or dividend dated after the day
    (run_day's `rebased`, with jobs' reason). The pack is the code's: REBASED_ID's reactions row has r_30m null with
    r_30m_reason_key and r_30m_reason (events.no_30m), and the other rows a 30-minute reaction and no reason keys.
    A card on REBASED_ID would not be timed (timing.REBASED); none is on it that day."""
    from dataclasses import replace

    import pandas as pd
    from mca.jobs import REBASED_BY_ACTION
    from mca.stats.events import REACTION_PANEL

    days = [str(pd.Timestamp(d).date()) for d in sample.fixture_days(plants)]
    i = days.index(latest)
    day = pd.Timestamp(latest)
    bars = intraday_sessions(panel, day, REACTION_PANEL, sample.GAP_SHARE[i])
    events = pd.DataFrame([{**REBASED_EVENT, "date": day}])
    row = brief_row(replace(panel, events=events, intraday={t: b["bars"] for t, b in bars.items()}),
                    sample.fixture_days(plants)[i], i, rebased={REBASED_ID: REBASED_BY_ACTION})
    return {"synthetic": True,
            "note": (f"Synthetic market. The fixture day {latest} rerun as a run for a past day, by "
                     f"web/scripts/make_fixtures.py: one made-up release that morning ({REBASED_EVENT['event_key']} "
                     f"at {REBASED_EVENT['time_et']}, no figures), synthetic 5-minute bars for the reaction panel, "
                     f"and {REBASED_ID} re-based for a split or dividend dated after the day. {REBASED_ID}'s "
                     f"reactions row has no 30-minute reaction (r_30m null, r_30m_reason_key r_30m_rebased, "
                     f"r_30m_reason); the other rows have one and carry no reason keys. The rest of the pack is "
                     f"computed on the same altered panel, whose only event is that release, so use this file for the "
                     f"reactions row: it is not a second {latest} day. Nothing here describes real markets."),
            "briefs": [row]}


def spans_example(panel, plants, latest: str) -> dict:
    """The latest fixture day rerun on the panel without the session before it's DGS10 value, so the whole pack is
    consistent with it: the glance strip's DGS10 and 2s10s changes run from two sessions back to the day (spans 2,
    with the reason naming the session with no 10-year yield, and the caveat), DGS2's covers one session."""
    from dataclasses import replace

    import pandas as pd

    days = [str(pd.Timestamp(d).date()) for d in sample.fixture_days(plants)]
    i = days.index(latest)
    day = pd.Timestamp(latest)
    gap = panel.dates[panel.dates.get_loc(day) - 1]
    macro = panel.macro.copy()
    # The synthetic 10-year yield sits at its 6.0 cap for the last decade, so its changes are all 0 and its z is
    # null. Here it is the uncapped yield instead, rebuilt from IEF, which the synthetic market builds from the
    # same daily rate changes (IEF's return is -8 x the change in percentage points / 100, plus a sliver of noise):
    # its change on the day is a real move, with a z, against a history that moves (the planner, 2026-12-03).
    macro[SPANS_ID] = 2.5 + (-12.5 * panel.returns()["IEF"]).fillna(0).cumsum()
    macro.loc[gap, SPANS_ID] = float("nan")
    row = brief_row(replace(panel, macro=macro), sample.fixture_days(plants)[i], i)
    return {"synthetic": True,
            "note": (f"Synthetic market. The fixture day {latest} rerun with {SPANS_ID} as the uncapped synthetic "
                     f"10-year yield (rebuilt from IEF) and no {SPANS_ID} value for the session "
                     f"before it ({gap.date()}), by web/scripts/make_fixtures.py. The glance strip's {SPANS_ID} and "
                     f"2s10s changes run from {panel.dates[panel.dates.get_loc(day) - 2].date()} to {latest}, so they "
                     f"cover 2 sessions (spans 2, with spans_reason and spans_caveat); DGS2 and every other dated row "
                     f"cover 1. The rest of the pack is computed on the same altered panel. Nothing here describes "
                     f"real markets."),
            "briefs": [row]}


def industries_spans_example(spans: dict) -> dict:
    """The industries/4 board for the spans sample's day and pack, built as the nightly boards step builds it (the
    pack's display.glance for drivers_today), on the synthetic industry market: drivers_today.y10 and
    driver_moves.y10 carry spans 2 with its reason and caveat."""
    import pandas as pd

    from mca import industries
    from mca.library_sample import board_panel

    row = spans["briefs"][0]
    day = pd.Timestamp(row["date"])
    board = industries.board(board_panel(), day, row["pack_hash"], glance=row["data_pack"]["display"]["glance"])
    return {"synthetic": True,
            "note": (f"Synthetic market. The industries/4 board for briefs-glance-spans-synthetic.json's day and "
                     f"pack, by web/scripts/make_fixtures.py: the y10 driver's change covers 2 sessions. Nothing here "
                     f"describes real markets."),
            "industry_board": [{"date": row["date"], "pack_hash": row["pack_hash"], "version": board["version"],
                                "board": clean(board), "computed_at": f"{row['date']}T22:41:09Z"}]}


def vix_gap(p, day):
    """`p` with no VIX close the session before `day` and `day`'s at the close two sessions back x VIX_PLANT (the
    price feed and FRED's VIXCLS alike, so Panel.vix() reads the same whichever it uses)."""
    from dataclasses import replace

    i = p.dates.get_loc(day)
    gap, before = p.dates[i - 1], p.dates[i - 2]
    close, macro = p.close.copy(), p.macro.copy()
    for df, col in ((close, "VIX"), (macro, "VIXCLS")):
        if col in df.columns:
            df.loc[day, col] = df.at[before, col] * VIX_PLANT
            df.loc[gap, col] = float("nan")
    return replace(p, close=close, macro=macro)


def vix_spans_example(panel, plants, latest: str) -> tuple[dict, dict, dict]:
    """(the pack, its sample brief rendered, the library board) for the latest fixture day on vix_gap's panel."""
    import pandas as pd

    from mca import boards, library
    from mca.library_sample import sample_entries, sample_first_prints, sample_panel

    days = [str(pd.Timestamp(d).date()) for d in sample.fixture_days(plants)]
    i = days.index(latest)
    day = pd.Timestamp(latest)
    gap, before = panel.dates[panel.dates.get_loc(day) - 1], panel.dates[panel.dates.get_loc(day) - 2]
    row = brief_row(vix_gap(panel, day), sample.fixture_days(plants)[i], i)
    pack = row["data_pack"]
    said = (f"Synthetic market. The fixture day {latest} rerun with no VIX close for the session before it "
            f"({gap.date()}) and its close set to {before.date()}'s x {VIX_PLANT:g}, by web/scripts/make_fixtures.py: "
            f"the VIX change covers 2 sessions while SPY's return covers one.")
    briefs = {"synthetic": True,
              "note": said + (" The fear_gauge card fires: its move and rarity facts say \"over 2 sessions\", it "
                              "carries spans, spans_reason and spans_caveat for the page and vix_change_covers for the "
                              "model. Nothing here describes real markets."),
              "briefs": [row]}
    rendered = {"synthetic": True, "version": sample.VERSION,
                "note": "The sample brief for briefs-vix-spans-synthetic.json's pack, rendered and validated as "
                        "analyst/fixtures/rendered-briefs.json's are. Nothing here describes real markets.",
                "briefs": [sample._brief(sample.sample_draft(pack), pack)]}
    p = vix_gap(sample_panel(rates_noise=True), day)
    board = library.board(sample_entries(), p.asof(day), row["pack_hash"], sample_first_prints(p),
                          cards=pack.get("cards"), releases=boards.release_keys(pack),
                          names=(pack.get("display") or {}).get("names"))
    lib = {"synthetic": True,
           "note": said + (" The library board for that pack (library_sample's market, the same VIX): the VIX claims "
                           "on feature:vix_chg_1d fire, and that reading carries spans, spans_reason and spans_caveat "
                           "for the page. Nothing here describes real markets."),
           "library_board": [{"date": latest, "pack_hash": row["pack_hash"], "version": library.VERSION,
                              "board": clean(board), "computed_at": f"{latest}T22:41:07Z"}]}
    return briefs, rendered, lib


def main() -> None:
    # The analyst's sample days, with the same synthetic 5-minute timing attached as
    # mca.brief.sample._packs, so each pack equals the one its sample brief was rendered
    # from and hashes the same (analyst/fixtures/rendered-briefs.json).
    panel, plants = make_panel()
    rows = [brief_row(panel, d, i) for i, d in enumerate(sample.fixture_days(plants))]
    rows.sort(key=lambda r: r["date"], reverse=True)
    OUT.write_text(json.dumps({"synthetic": True, "briefs": rows}, indent=1) + "\n")
    EARNINGS_OUT.write_text(json.dumps(earnings_example(panel, plants), indent=1) + "\n")
    EXPLAINERS_OUT.write_text(json.dumps(explainers_example(), indent=1) + "\n")
    V5_OUT.write_text(json.dumps(v5_fixtures(), indent=1, ensure_ascii=False) + "\n")
    no_display = json.loads(NO_DISPLAY.read_text())["briefs"][0]["data_pack"]
    CAUSES_OUT.write_text(json.dumps(causes_fixtures(no_display), indent=1, ensure_ascii=False) + "\n")
    RELEASE_DAY_OUT.write_text(json.dumps(release_day_fixtures(), indent=1, ensure_ascii=False) + "\n")
    LIBRARY_OUT.write_text(json.dumps(library_example(rows[0]), indent=1, ensure_ascii=False, default=str, allow_nan=False) + "\n")
    LIBRARY_NOTES_OUT.write_text(json.dumps(library_example(rows[0], notes=True), indent=1, ensure_ascii=False,
                                            default=str, allow_nan=False) + "\n")
    LIBRARY_LINKS_OUT.write_text(json.dumps(library_links_example(), indent=1, ensure_ascii=False, allow_nan=False)
                                 + "\n")
    LIBRARY_LINKS_ERROR_OUT.write_text(json.dumps(library_links_example(link_errors=True), indent=1, ensure_ascii=False,
                                                  allow_nan=False) + "\n")
    LIBRARY_LINKS_SIDES_OUT.write_text(json.dumps(library_links_example(sides_differ=True), indent=1,
                                                  ensure_ascii=False, allow_nan=False) + "\n")
    events_day = events_day_fixture()
    EVENTS_DAY_OUT.write_text(json.dumps(events_day, indent=1, ensure_ascii=False) + "\n")
    EVENTS_LIBRARY_OUT.write_text(json.dumps(events_day_library(events_day["briefs"][0]), indent=1, ensure_ascii=False,
                                             default=str, allow_nan=False) + "\n")
    INDUSTRIES_OUT.write_text(json.dumps(industries_example(rows[0]), indent=1, ensure_ascii=False, allow_nan=False)
                              + "\n")
    INDUSTRIES_V4_OUT.write_text(json.dumps(industries_example(rows[0], v4=True), indent=1, ensure_ascii=False,
                                            allow_nan=False) + "\n")
    STALE_MISSING_OUT.write_text(json.dumps(stale_missing_example(panel, plants, rows[0]["date"]), indent=1) + "\n")
    REBASED_OUT.write_text(json.dumps(rebased_reactions_example(panel, plants, rows[0]["date"]), indent=1) + "\n")
    spans = spans_example(panel, plants, rows[0]["date"])
    SPANS_OUT.write_text(json.dumps(spans, indent=1) + "\n")
    INDUSTRIES_SPANS_OUT.write_text(json.dumps(industries_spans_example(spans), indent=1, ensure_ascii=False,
                                               allow_nan=False) + "\n")
    vix_briefs, vix_rendered, vix_library = vix_spans_example(panel, plants, rows[0]["date"])
    VIX_SPANS_OUT.write_text(json.dumps(vix_briefs, indent=1) + "\n")
    VIX_SPANS_RENDERED_OUT.write_text(json.dumps(vix_rendered, indent=1, ensure_ascii=False) + "\n")
    LIBRARY_VIX_SPANS_OUT.write_text(json.dumps(vix_library, indent=1, ensure_ascii=False, default=str,
                                                allow_nan=False) + "\n")
    RETIMES.write_text(retimes_following(RETIMES.read_text(), {r["date"]: r["pack_hash"] for r in rows}))
    morning_sample.write_fixtures(MORNING_OUT, {r["date"]: r["data_pack"] for r in rows})
    for r in rows:
        ch = r["data_pack"]["chance"]
        print(r["date"], ch["verdict"], ch["flags"], len(r["data_pack"]["cards"]))


if __name__ == "__main__":
    main()
