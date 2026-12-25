"""Hand-built morning editions for the page to build against (web/fixtures/morning-briefs.json).

Synthetic: the stories, publishers and links are invented (example.com, reserved for examples), so
nothing here reads as a real publication's report. The markets rows are the fixture packs' own display.glance rows
and the principles are the library's own, so those parts are what a real edition would carry. Each edition passes
contract.check.

  - a model edition on a trading day (2024-12-04, basis 2024-12-03): five stories, one with a watch on today's
    agenda, one unexplained, one with a background source behind its why; an undated quick hit; a source dated only
    to the hour;
  - a code edition (2024-10-15, reason writer_off) whose newest close (2024-10-14) is not saved, so markets.note
    names the older basis;
  - a model edition on a holiday (2023-12-25, Christmas Day) with two stories, so few_stories_note is set, and an
    agenda for the next trading day with the 5 trading days after it.

Run through web/scripts/make_fixtures.py, which passes the fixture packs (mca.brief.sample's days).
"""

from __future__ import annotations

import json
from pathlib import Path

import tomllib

from ..brief.render import segments
from ..brief.schema import READING_LABEL
from ..explainers import slug
from ..stats.earnings import source_info
from . import contract as C

EPS_LABEL = source_info(None)["estimate_note"]   # a stored EARNINGS row with no source is Finnhub's
LIBRARY = Path(__file__).resolve().parent.parent / "library.toml"
DAYS = {"model": ("2024-12-04", "2024-12-03"), "code": ("2024-10-15", "2024-10-11"),
        "holiday": ("2023-12-25", "2023-12-19")}


def _principles(*ids: str) -> list[dict]:
    lib = {p["id"]: p for p in tomllib.loads(LIBRARY.read_text())["principle"]}
    return [{"id": i, "version": lib[i]["version"], "statement": lib[i]["statement"]} for i in ids]


def _paras(texts: list[str], sources: list[dict], where: str) -> list[list[dict]]:
    problems: list[dict] = []
    out = [segments(t, {}, sources, where, problems) for t in texts]
    if problems:
        raise ValueError(f"{where}: {problems}")
    return out


def _source(n: int, publisher: str, title: str, published_at: str | None, precision: str | None, path: str,
            gist: str, background: bool = False) -> dict:
    return {"n": n, "publisher": publisher, "title": title, "published_at": published_at, "precision": precision,
            "url": f"https://example.com/{path}", "gist": gist, "background": background}


def _expectation(value: float, unit: str, basis: str, basis_label: str) -> dict:
    return {"value": value, "unit": unit, "basis": basis, "basis_label": basis_label,
            "text": C.expectation_text(value, unit)}


def _row_name(pack: dict, rid: str) -> dict:
    row = next(r for r in pack["display"]["glance"]["rows"] if r["id"] == rid)
    return {"key": rid, "label": row["name"]}


def _markets(pack: dict, basis: str, note: str | None = None) -> dict:
    return {"basis_date": basis, "basis_label": C.basis_label(basis), "rows": pack["display"]["glance"]["rows"],
            "note": note}


def _story(i: int, tag: str, headline: str, what: list[str], why: list[str] | None, chain: dict, sources: list[dict],
           reading: list[str] | None = None, principles: tuple = (), watch: dict | None = None) -> dict:
    w = f"stories.s{i}"
    s = {"key": f"s{i}", "tag": {"key": tag, "label": C.TAGS[tag]}, "headline": headline,
         "what_happened": _paras(what, sources, f"{w}.what_happened"),
         "why_state": "reported" if why else "unexplained",
         "why": _paras(why, sources, f"{w}.why") if why else None,
         "unexplained_text": None if why else C.UNEXPLAINED_TEXT,
         "reading": {"label": READING_LABEL, "paragraphs": _paras(reading, sources, f"{w}.reading")} if reading else None,
         "chain": {"cause_type": {"key": chain["cause_type"], "label": C.CAUSE_LABELS[chain["cause_type"]]},
                   "via": [{"key": v, "label": C.VIA_LABELS[v]} for v in chain.get("via", ())],
                   "channel": _paras([chain["channel"]], sources, f"{w}.chain.channel"),
                   "moved": chain.get("moved", [])},
         "principles": _principles(*principles)}
    if watch is not None:
        s["watch"] = watch
    return s


def _hit(text: str, sources: list[dict], j: int) -> dict:
    paras = _paras([text], sources, f"quick_hits[{j}]")
    n = next(seg["value"] for p in paras for seg in p if seg.get("format") == "source")
    return {"paragraphs": paras, "undated": sources[n - 1]["precision"] not in C.TIMED}


def _next(lines: list[tuple[str, str]]) -> list[dict]:
    import pandas as pd

    return [{"day": d, "label": f"{pd.Timestamp(d).day_name()} {pd.Timestamp(d).strftime('%b')} {pd.Timestamp(d).day}",
             "text": t} for d, t in lines]


def _finish(r: dict) -> dict:
    r["reading_minutes"] = C.reading_minutes(r)
    problems = C.check(r)
    if problems:
        raise ValueError(f"sample edition {r['date']} breaks morning-render/1: {problems}")
    return r


def model_edition(pack: dict) -> dict:
    day, basis = DAYS["model"]
    src = [
        _source(1, "Example Statistics Agency", "Service-sector activity survey, November", "2024-12-04", "day",
                "stats/services-2024-11",
                "The agency's calendar has its services survey scheduled for 10:00 this morning."),
        _source(2, "Example Wire", "Fed governor says inflation progress is slowing", "2024-12-03T19:00:00-05:00",
                "hour", "wire/fed-governor-remarks", "A Fed governor said progress on inflation has slowed lately."),
        _source(3, "Example Central Bank", "Remarks on the economic outlook", "2024-12-03T18:30:00-05:00", "minute",
                "cb/speech-outlook", "The governor's prepared remarks on the outlook for rates and prices."),
        _source(4, "Example Business Daily", "Chipmaker cuts its sales forecast", "2024-12-03T16:45:00-05:00",
                "minute", "biz/chipmaker-forecast", "The chipmaker lowered its sales forecast after the close."),
        _source(5, "Example Energy Report", "Producers extend output curbs", "2024-12-04", "day",
                "energy/output-curbs", "A producer group said it will keep its output curbs in place for longer."),
        _source(6, "Example Wire", "Shipping rates fall for a third month", "2024-11-29", "day",
                "wire/shipping-rates", "Container shipping rates fell for a third straight month.", background=True),
        _source(7, "Example Policy Journal", "Lawmakers near a spending deal", "2024-12-04T01:15:00-05:00", "minute",
                "policy/spending-deal", "Negotiators said a short-term spending deal is close."),
        _source(8, "Example Markets Desk", "Asian shares mixed overnight", "2024-12-04T03:00:00-05:00", "hour",
                "markets/asia-overnight", "Asian stock markets ended mixed overnight."),
        _source(9, "Example Tech News", "Cloud firm sets results date", None, None, "tech/results-date",
                "A cloud software company set the date for its next results."),
    ]
    agenda_items = [
        {"key": slug("ISM_SERVICES", day), "name": "ISM services index, November", "time_et": "10:00",
         "kind": "release", "earnings_timing": None, "expectation": None},
        {"key": slug("FOMC_SPEAKER", day), "name": "Fed chair speaks", "time_et": "13:45", "kind": "other",
         "earnings_timing": None, "expectation": None},
        {"key": slug("EARNINGS:CRM", day), "name": "Salesforce (CRM) quarterly results", "time_et": "16:05",
         "kind": "earnings", "earnings_timing": C.EARNINGS_TIMING["amc"],
         "expectation": _expectation(2.44, C.EPS_UNIT, "provider_estimate", EPS_LABEL)},
    ]
    stories = [
        _story(1, "fed", "A Fed governor sounds less sure about inflation",
               ["A Fed governor said last evening that progress on inflation has slowed lately {{source:2}}.",
                "In prepared remarks, the governor said the path for rates depends on the coming data {{source:3}}."],
               ["The governor pointed to prices for services, which have been slow to cool {{source:3}}."],
               {"cause_type": "central_bank", "via": ["rates"], "moved": [_row_name(pack, "DGS2")],
                "channel": "Talk of slower progress on prices tends to reach stocks through short-term yields."},
               src, reading=["Traders may lean less on a cut at the next meeting after this."],
               principles=("cpi_hot_2y_up",),
               watch={"key": slug("FOMC_SPEAKER", day), "label": "Fed chair speaks", "time_et": "13:45"}),
        _story(2, "company", "A chipmaker trims its outlook after the bell",
               ["A large chipmaker cut its sales forecast after yesterday's close {{source:4}}."],
               None,
               {"cause_type": "own_results", "via": ["peer"], "moved": [_row_name(pack, "QQQ")],
                "channel": "A forecast cut at one chipmaker is often read across to its peers."},
               src),
        _story(3, "energy", "Oil producers keep the taps tight",
               ["A producer group said it will keep its output curbs in place for longer {{source:5}}."],
               ["Shipping demand has been soft for months {{source:6}}."],
               {"cause_type": "commodity", "via": ["oil"], "moved": [_row_name(pack, "USO")],
                "channel": "Tighter supply reaches stocks through energy prices."},
               src),
        _story(4, "policy", "Washington edges toward a spending deal",
               ["Negotiators said overnight that a short-term spending deal is close {{source:7}}."],
               ["The current funding runs out later this month {{source:7}}."],
               {"cause_type": "government_policy", "via": [], "moved": [],
                "channel": "A deal would take a shutdown off the table for now."},
               src),
        _story(5, "markets", "Asia ends mixed",
               ["Asian stock markets ended mixed overnight {{source:8}}."],
               None,
               {"cause_type": "flows", "via": [], "moved": [],
                "channel": "Overnight trading abroad sets the tone for the open."},
               src),
    ]
    r = {"version": C.VERSION, "date": day, "status": "ok", "written_at": "2024-12-04T05:12:40-05:00",
         "written_at_et": "05:12 ET", "cut": "2024-12-03T16:00:00-05:00", "written_by": "model",
         "fallback": None, "trading_day": True, "closed": None,
         "day_brief_exists": True,
         "opener": _paras([("A Fed governor's doubts about inflation lead the morning, and a services survey lands "
                            "at ten {{source:2}} {{source:1}}.")], src, "opener"),
         "few_stories_note": None, "markets": _markets(pack, basis), "stories": stories,
         "quick_hits": [_hit("A cloud software company set the date for its next results {{source:9}}.", src, 0),
                        _hit("The services survey is out at ten this morning {{source:1}}.", src, 1)],
         "sources": src,
         "agenda": {"day": day, "is_today": True, "items": agenda_items,
                    "next": _next([("2024-12-05", "Jobless claims at 8:30 a.m. ET."),
                                   ("2024-12-06", "The November jobs report at 8:30 a.m. ET."),
                                   ("2024-12-09", "No scheduled releases stored.")])},
         "removed": [{"where": "stories.s2.why", "why": "its one sentence was not supported by its source's passages"}]}
    return _finish(r)


def code_edition(pack: dict) -> dict:
    day, basis = DAYS["code"]
    r = {"version": C.VERSION, "date": day, "status": "ok", "written_at": "2024-10-15T05:10:58-04:00",
         "written_at_et": "05:10 ET", "cut": "2024-10-14T16:00:00-04:00", "written_by": "code",
         "fallback": {"reason": "writer_off", "text": C.REASONS["writer_off"]}, "trading_day": True, "closed": None,
         "day_brief_exists": True, "opener": None, "few_stories_note": None,
         "markets": _markets(pack, basis, note="Monday's close (2024-10-14) is not saved yet, so this is Friday's."),
         "stories": [], "quick_hits": [], "sources": [],
         "agenda": {"day": day, "is_today": True,
                    "items": [{"key": slug("EARNINGS:JNJ", day), "name": "Johnson & Johnson (JNJ) quarterly results",
                               "time_et": "06:45", "kind": "earnings", "earnings_timing": C.EARNINGS_TIMING["bmo"],
                               "expectation": _expectation(2.21, C.EPS_UNIT, "provider_estimate", EPS_LABEL)},
                              {"key": slug("EMPIRE_STATE", day), "name": "Empire State manufacturing survey",
                               "time_et": "08:30", "kind": "release", "earnings_timing": None, "expectation": None}],
                    "next": _next([("2024-10-16", "No scheduled releases stored."),
                                   ("2024-10-17", "Retail sales and jobless claims at 8:30 a.m. ET."),
                                   ("2024-10-18", "Housing starts at 8:30 a.m. ET.")])},
         "removed": []}
    return _finish(r)


def holiday_edition(pack: dict) -> dict:
    day, basis = DAYS["holiday"]
    src = [
        _source(1, "Example Wire", "Holiday trading thin across Asia", "2023-12-25T02:00:00-05:00", "hour",
                "wire/holiday-asia", "Most Asian markets traded thinly, and several were closed."),
        _source(2, "Example Energy Report", "Shipping detours lift freight costs", "2023-12-24", "day",
                "energy/shipping-detours", "Ships rerouting around a conflict zone pushed freight costs up."),
    ]
    stories = [
        _story(1, "markets", "A quiet holiday morning",
               ["Most Asian markets traded thinly overnight, and several were closed {{source:1}}."],
               ["Many markets close or shorten trading for the holiday {{source:1}}."],
               {"cause_type": "flows", "via": [], "moved": [],
                "channel": "Thin holiday trading tends to mean small moves."}, src),
        _story(2, "geopolitics", "Shipping detours push freight costs up",
               ["Ships rerouting around a conflict zone pushed freight costs up {{source:2}}."],
               None,
               {"cause_type": "geopolitical", "via": ["oil"], "moved": [_row_name(pack, "USO")],
                "channel": "Longer routes raise the cost of moving oil and goods."}, src),
    ]
    r = {"version": C.VERSION, "date": day, "status": "ok", "written_at": "2023-12-25T05:14:02-05:00",
         "written_at_et": "05:14 ET", "cut": "2023-12-22T16:00:00-05:00", "written_by": "model",
         "fallback": None, "trading_day": False,
         "closed": {"reason": "holiday", "holiday_name": "Christmas Day",
                    "text": C.CLOSED_TEXT["holiday"].format(name="Christmas Day")},
         "day_brief_exists": True,
         "opener": _paras(["US markets are shut for the holiday, and overseas trading was thin {{source:1}}."], src,
                          "opener"),
         "few_stories_note": C.few_stories(2),
         "markets": _markets(pack, basis, note="The closes after Tuesday (2023-12-19) are not saved yet, so this is "
                                               "Tuesday's."),
         "stories": stories, "quick_hits": [], "sources": src,
         "agenda": {"day": "2023-12-26", "is_today": False, "items": [],
                    "next": _next([("2023-12-27", "No scheduled releases stored."),
                                   ("2023-12-28", "Jobless claims at 8:30 a.m. ET."),
                                   ("2023-12-29", "No scheduled releases stored."),
                                   ("2024-01-02", "No scheduled releases stored."),
                                   ("2024-01-03", "Job openings at 10:00 a.m. ET.")])},
         "removed": []}
    return _finish(r)


def editions(packs: dict[str, dict]) -> dict:
    """The three sample editions, newest first, from the fixture packs by date."""
    out = [model_edition(packs[DAYS["model"][1]]), code_edition(packs[DAYS["code"][1]]),
           holiday_edition(packs[DAYS["holiday"][1]])]
    return {"synthetic": True, "version": C.VERSION,
            "note": ("Synthetic: invented stories and example.com sources; the markets rows are the fixture packs' "
                     "display.glance rows and the principles the library's own (mca.morning.sample)."),
            "editions": sorted(out, key=lambda e: e["date"], reverse=True)}


def write_fixtures(path, packs: dict[str, dict]) -> None:
    Path(path).write_text(json.dumps(editions(packs), indent=1, ensure_ascii=False, allow_nan=False) + "\n")
