"""Hand-written sample drafts for the synthetic fixture days. No model is called.

The reading view needs rendered briefs to build against before the writer
exists. `sample_draft(pack)` writes one in code, in the shape the writer will
return (schema.py): plain sentences with references wherever a number goes,
chosen by each card's check. The synthetic market has no news, so every
card's reading says so ("unexplained"), except on the chip-crash day, where one
card carries an example source, clearly marked synthetic, so the view has a
citation to show.

`write_fixtures(path)` renders the drafts for the days the reading view's
fixtures use and writes them, with the validator's findings, as JSON. The
shape is documented in analyst/schema/README.md.
"""

from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

from .. import clock
from .render import pack_hash, render
from .schema import VERSION
from .validate import validate

SYNTHETIC_NOTE = "This is a made-up market used for testing, so there is no news to explain it."
EXAMPLE_SOURCE = {"url": "https://example.com/synthetic/chip-export-rules",
                  "title": "Example story: new export rules for chips",
                  "publisher": "Example News", "synthetic": True}
INFERRED_NOTE = ("In this made-up market, the move is consistent with the rest of its group moving the same way, "
                 "but no source says why.")


def card_text(card: dict, pack: dict | None = None) -> dict:
    """A card's title and what_happened from its facts. `pack`: for a kind whose lead may have no fact on this
    card (facts.lead_name falls back to rarity)."""
    from .facts import lead_name

    cid, chk = card["id"], card["check"]
    det = (card.get("lead") or {}).get("detail") or {}
    r = f"card:{cid}"
    d = f"{r}.lead.detail"
    subj = f"{{{{{r}.display}}}}"

    def f(name):
        return f"{{{{fact:{cid}.{name}}}}}"

    if chk == "size":
        title = f("move")
        what = f"{f('move')}; {f('rarity')}. {f('typical')}."
        if (card.get("split") or {}).get("relation") == "explains_flag":
            what += f" {f('split')}."
    elif chk == "volume":
        title = f"Heavy trading in {subj}"
        what = f"{f('volume')}; {f('rarity')}."
    elif chk == "own_way":
        title = f"{subj} broke from {{{{{d}.driver}}}}"
        what = f"{f('move')}, while {f('expected')}. {f('gap')}; {f('rarity')}."
    elif chk == "broken_pair":
        title = f"{{{{{d}.a}}}} and {{{{{d}.b}}}} broke their usual pattern"
        what = f"{f('usual')}. {f('moves')}; {f('rarity')}."
    elif chk == "streak" and det.get("measure") == "run length":
        title = f("run")
        what = f"{f('run')}; {f('rarity')}."
    elif chk == "streak":
        title = f("distance")
        what = f"{f('distance')}; {f('rarity')}."
    elif chk == "fear_gauge":
        title = f("move")
        what = f"{f('move')}, while {f('expected')}; {f('rarity')}."
    elif chk == "under_surface" and pack is not None and lead_name(card, pack) == f"{cid}.measure":
        title = f"{subj}: {{{{{r}.label}}}}"
        what = f"{f('measure')}; {f('rarity')}."
    else:
        # data_surprise, news_spike, under_surface led by its rarity, and any kind without a branch of its own: the
        # rarity fact alone, which names the subject. "{subject}: {label}." has no verb, and the elliptical check
        # refuses it in what_happened (the planner, 2026-12-19: code's brief on a results card failed every night).
        title = f"{subj}: {{{{{r}.label}}}}"
        what = f"{f('rarity')}."
    return {"id": cid, "title": title, "what_happened": what, "reported": "", "reading": SYNTHETIC_NOTE,
            "basis": "unexplained", "cause_type": "none_found", "channel": "", "channel_sourced": False, "via": [],
            "relation_to_day": "no_day_driver"}


def sample_draft(pack: dict, example_source: bool = False, inferred: bool = False, watch_next: bool = False) -> dict:
    ch = pack["chance"]
    cards = [card_text(c, pack) for c in pack.get("cards", [])]
    # A sentence with a fact holds only facts (attribution rule 1), so the verdict stands alone and
    # the leading card is named in a sentence of its own.
    headline = "{{fact:pack.verdict}}."
    if cards and ch["verdict"] != "quiet":
        first = pack["cards"][0]
        headline += f" {{{{card:{first['id']}.display}}}} led the day's flags."
    summary = ""
    if any(g.get("ticker") == "SPY" for g in pack.get("glance", [])):
        summary = "{{fact:pack.glance.SPY.move}}. "
    if ch["verdict"] == "quiet":
        summary += "Nothing today stood out from what chance alone would produce. "
    elif cards:
        summary += f"The strongest signal is {{{{card:{pack['cards'][0]['id']}.display}}}}. "
    summary += "This is a made-up market used for testing."
    sources = []
    if example_source and cards:
        cards[0]["reported"] = ("In this synthetic example, a story about new export rules for chips "
                                "is the cited cause {{source:1}}.")
        cards[0]["reading"] = ""
        cards[0]["basis"] = "reported"
        cards[0]["cause_type"] = "government_policy"
        cards[0]["channel"] = "In this synthetic example, the rules would cut what chip makers can sell abroad."
        # The story ran the evening before (18:30 Eastern on the prior trading day), so the move it
        # explains can start at the open: the cause-fit check reads it as before the open.
        evening = pd.Timestamp(pack["session"]["prior_date"]) + pd.Timedelta(hours=18, minutes=30)
        sources = [{**EXAMPLE_SOURCE, "published": pack["session"]["prior_date"]}]
        cards[0]["cause_time"] = {"source": 1, "at": clock.iso(evening), "precision": "minute"}
    if inferred and cards:
        cards[0]["reading"] = INFERRED_NOTE
        cards[0]["basis"] = "inferred"
        cards[0]["cause_type"] = "peer_read_through"
        cards[0]["channel"] = "In this made-up market, the group's move would carry the stock with it."
        cards[0]["via"] = ["peer"]
    nxt = ""
    if watch_next:
        nxt = "{{fact:pack.verdict}}. Another day well above chance would say more than this one."
    day = {"reported": "", "reading": "This is a made-up market used for testing, so no news drove the day.",
           "basis": "unexplained", "cause_type": "none_found", "channel": "", "channel_sourced": False, "via": []}
    return {"date": pack["date"], "headline": headline, "summary": summary, "day_cause": day, "cards": cards,
            "watch_next": nxt, "sources": sources}


# The full shape's other two sources: one dated only by its link, one with no date at all.
LINK_DATED = "https://example.com/synthetic/{y}/{m}/{d}/funds-rebalance-holdings"
UNDATED = "https://example.com/synthetic/rebalancing-explainer"
RELATIONS_SHOWN = ("with_day", "against_day", "unrelated")


def full_shape_draft(pack: dict) -> tuple[dict, dict]:
    """The chip-crash brief with every part of the shape filled, for the reading view's fixtures: a reported
    day's cause with a sourced channel and its time; the first card's cause reported with a sourced channel;
    the cards' relation to the day cycling through with_day, against_day and unrelated; three sources, one
    for each date status (confirmed by the search results, from the link, not confirmed). Returns the draft
    and the source dates to render it with."""
    d = sample_draft(pack, example_source=True)
    prior = pd.Timestamp(pack["session"]["prior_date"])
    evening = prior + pd.Timedelta(hours=18, minutes=30)
    link = LINK_DATED.format(y=f"{prior:%Y}", m=f"{prior:%m}", d=f"{prior:%d}")
    d["sources"] = [d["sources"][0],
                    {"url": link, "title": "Example story: funds rebalance their holdings", "publisher": "Example Wire",
                     "synthetic": True},
                    {"url": UNDATED, "title": "Example explainer: how funds rebalance", "publisher": "Example Desk",
                     "synthetic": True}]
    d["day_cause"] = {
        "reported": "In this synthetic example, new export rules for chips were announced the evening before "
                    "{{source:1}}.",
        "reading": "", "basis": "reported", "cause_type": "government_policy",
        "channel": "In this synthetic example, the rules hit the chip makers that lead the index {{source:1}}.",
        "channel_sourced": True, "via": ["index"],
        "cause_time": {"source": 1, "at": clock.iso(evening), "precision": "minute"}}
    c0 = d["cards"][0]
    c0["channel"] = "In this synthetic example, the rules cut what chip makers can sell abroad {{source:1}}."
    c0["channel_sourced"] = True
    if len(d["cards"]) > 1:
        c1 = d["cards"][1]
        c1.update(reported="In this synthetic example, funds rebalanced their holdings that day {{source:2}}.",
                  reading="", basis="reported", cause_type="flows",
                  channel="In this synthetic example, the rebalancing showed up as heavy trading, as the explainer "
                          "describes {{source:3}}.", channel_sourced=True, via=["peer"])
    for i, c in enumerate(d["cards"]):
        c["relation_to_day"] = RELATIONS_SHOWN[i % len(RELATIONS_SHOWN)]
    return d, {EXAMPLE_SOURCE["url"]: pack["session"]["prior_date"]}


def fixture_days(plants) -> list:
    """The days web/scripts/make_fixtures.py uses, in its order."""
    return [plants.chip_crash, plants.stock_bond_break, "2024-10-11", plants.volume_spike, plants.quiet[0]]


# How much of each fixture day's move is in place at the open (synthetic bars): the chip crash gaps
# down on news from the evening before; the stock-bond break happens during the session.
GAP_SHARE = {0: 0.65, 1: 0.2, 2: 0.4, 3: 0.3, 4: 0.45}


def _packs():
    from ..pipeline import attach_timing, run_day
    from ..stats import timing
    from ..synthetic import intraday_sessions, make_panel

    panel, plants = make_panel()
    out = []
    for i, d in enumerate(fixture_days(plants)):
        res = run_day(panel, d)
        need = timing.tickers_needed(res.cards)
        # One instrument on 2024-10-11 gets no bars, so the fixtures show "unavailable" too.
        missing = (need[-1],) if str(d) == "2024-10-11" and need else ()
        attach_timing(res, panel, intraday_sessions(panel, d, need, GAP_SHARE[i], missing))
        out.append((d, res.data_pack()))
    return plants, out


def _brief(draft: dict, pack: dict, source_dates=None) -> dict:
    # The hash of the pack as stored, computed once here, as save_day computes it once for a live day.
    h = pack_hash(pack)
    r = render(draft, pack, pack_hash=h, source_dates=source_dates)
    return {"date": pack["date"], "pack_hash": h, "draft": draft, "rendered": r.to_dict(), "text_final": r.text(),
            "validator": validate(draft, pack, r)}


def build_fixtures(packs=None) -> dict:
    plants, packs = packs or _packs()
    rows = []
    for i, (d, pack) in enumerate(packs):
        # Across the five days: every part of the shape (full_shape_draft), an inferred cause, a watch-next
        # line with a value in it, and a brief written by code (the spending guard stopped the model).
        if str(d) == str(plants.chip_crash):
            draft, dates = full_shape_draft(pack)
            rows.append(_brief(draft, pack, source_dates=dates))
            continue
        if str(d) == str(plants.volume_spike):
            from .nightly import fallback_draft

            rows.append(_brief(fallback_draft(pack, "guard"), pack))
            continue
        draft = sample_draft(pack, inferred=(str(d) == str(plants.stock_bond_break)),
                             watch_next=(str(d) == "2024-10-11"))
        rows.append(_brief(draft, pack))
    rows.sort(key=lambda x: x["date"], reverse=True)
    return {"synthetic": True, "version": VERSION, "briefs": rows}


def build_invalid_fixtures(packs=None) -> dict:
    """Briefs that must be withheld, for the reading view's withheld path: one the renderer could not
    finish (problems), one that rendered but fails the validator (ok false), and one whose reported
    cause came after the close (a cause_time error)."""
    plants, packs = packs or _packs()
    pack = dict(packs)[plants.chip_crash]
    broken = sample_draft(pack)
    broken["headline"] = "A day led by {{card:no-such-card.display}}."
    broken["cards"] = broken["cards"][1:]                       # the first card is not written
    typed = sample_draft(pack)
    typed["summary"] = "Chip stocks fell 7.8% after a 25 basis point surprise. This is a made-up market."
    # A reported cause timed after the day's close: it cannot explain the move (cause_fit after_close).
    late = sample_draft(pack, example_source=True)
    nxt = pd.Timestamp(pack["date"]) + pd.Timedelta(days=1, hours=8)
    late["cards"][0]["cause_time"] = {"source": 1, "at": clock.iso(nxt), "precision": "minute"}
    rows = []
    for why, d in (("render_problems", broken), ("validator_errors", typed), ("cause_after_close", late)):
        b = _brief(d, pack)
        b["withheld_because"] = why
        rows.append(b)
    return {"synthetic": True, "version": VERSION, "invalid": True, "briefs": rows}


def write_fixtures(path: str | Path, invalid_path: str | Path | None = None) -> dict:
    """Write the good fixtures to `path` and, beside it, the withheld ones (rendered-briefs-invalid.json)."""
    packs = _packs()
    data = build_fixtures(packs)
    Path(path).write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n")
    bad = Path(invalid_path) if invalid_path else Path(path).with_name("rendered-briefs-invalid.json")
    bad.write_text(json.dumps(build_invalid_fixtures(packs), indent=1, ensure_ascii=False) + "\n")
    return data
