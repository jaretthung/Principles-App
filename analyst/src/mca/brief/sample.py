"""Hand-written sample drafts for the synthetic fixture days. No model is called.

The reading view needs rendered briefs to build against before the writer
exists. `sample_draft(pack)` writes one in code, in the shape the writer will
return (schema.py): plain sentences with references wherever a number goes,
chosen by each card's check. The synthetic market has no news, so every
explanation says so ("unexplained"), except on the chip-crash day, where one
card carries an example source, clearly marked synthetic, so the view has a
citation to show.

`write_fixtures(path)` renders the drafts for the days the reading view's
fixtures use and writes them, with the validator's findings, as JSON. The
shape is documented in analyst/schema/README.md.
"""

from __future__ import annotations

import json
from pathlib import Path

from .render import pack_hash, render
from .schema import VERSION
from .validate import validate

SYNTHETIC_NOTE = "This is a made-up market used for testing, so there is no news to explain it."
EXAMPLE_SOURCE = {"url": "https://example.com/synthetic/chip-export-rules",
                  "title": "Example story: new export rules for chips",
                  "publisher": "Example News", "synthetic": True}
INFERRED_NOTE = ("In this made-up market, the move is consistent with the rest of its group moving the same way, "
                 "but no source says why.")


def _rarity(cid: str, lead: dict) -> str:
    """A phrase that follows a noun: "a move <rarity>", "a level <rarity>"."""
    c = f"card:{cid}.lead"
    if lead.get("n_as_extreme") == 0:
        return (f"more extreme than on any of the {{{{{c}.n_history}}}} days on record, "
                f"since {{{{{c}.detail.history_since|year}}}}")
    return (f"matched or exceeded on only {{{{{c}.n_as_extreme}}}} of the past {{{{{c}.n_history}}}} days, "
            f"since {{{{{c}.detail.history_since|year}}}}")


def card_text(card: dict) -> dict:
    cid, chk, lead = card["id"], card["check"], card["lead"]
    det = lead.get("detail") or {}
    r = f"card:{cid}"
    d = f"{r}.lead.detail"
    subj = f"{{{{{r}.display}}}}"
    rare = _rarity(cid, lead)
    if chk == "size":
        title = f"{subj} {{{{{d}.return|dir}}}} {{{{{d}.return|abs_pct}}}}"
        what = (f"{subj} {{{{{d}.return|dir}}}} {{{{{d}.return|abs_pct}}}}, a move {rare}. "
                f"On a typical day it moves about {{{{{d}.typical|abs_pct}}}}.")
        split = card.get("split") or {}
        if split.get("relation") == "explains_flag":
            what += (f" Of the move, the market accounted for {{{{{r}.split.market}}}}, its sector for "
                     f"{{{{{r}.split.sector}}}} and the company itself for {{{{{r}.split.leftover}}}}.")
    elif chk == "volume":
        title = f"Heavy trading in {subj}"
        what = (f"Trading volume in {subj} was {{{{{d}.ratio_to_20d|times}}}} its average over the past month, "
                f"a level {rare}.")
    elif chk == "own_way":
        title = f"{subj} broke from {{{{{d}.driver}}}}"
        what = (f"{subj} {{{{{d}.actual|dir}}}} {{{{{d}.actual|abs_pct}}}}. Its usual link to {{{{{d}.driver}}}} "
                f"pointed to {{{{{d}.expected}}}}, so it moved {{{{{d}.residual|abs_pct}}}} "
                f"{{{{{d}.residual|abovebelow}}}} what that link implied, a gap {rare}.")
    elif chk == "broken_pair":
        a, b = f"{{{{{d}.a}}}}", f"{{{{{d}.b}}}}"
        usually = "usually move in opposite directions" if det.get("usually") == "opposite" else "usually move together"
        title = f"{a} and {b} broke their usual pattern"
        what = (f"{a} and {b} {usually}: their correlation over recent months is {{{{{d}.rho_60d}}}}. "
                f"Today {a} {{{{{d}.return_a|dir}}}} {{{{{d}.return_a|abs_pct}}}} and {b} "
                f"{{{{{d}.return_b|dir}}}} {{{{{d}.return_b|abs_pct}}}}, a break {rare}.")
    elif chk == "streak" and det.get("measure") == "run length":
        title = f"{subj} {{{{{d}.run|dir}}}} {{{{{d}.run|abs_int}}}} days in a row"
        what = f"{subj} {{{{{d}.run|dir}}}} for {{{{{d}.run|abs_int}}}} trading days in a row, a run {rare}."
    elif chk == "streak":
        title = f"{subj} far {{{{{d}.distance|abovebelow}}}} its 200-day average"
        what = (f"{subj} closed {{{{{d}.distance|abs_pct}}}} {{{{{d}.distance|abovebelow}}}} its 200-day average, "
                f"a distance {rare}.")
    else:
        title = f"{{{{{r}.label}}}}: {subj}"
        what = (f"{{{{{r}.label}}}} for {subj}: {{{{{r}.lead.z|abs_num1}}}} typical moves from normal, "
                f"a reading {rare}.")
    return {"id": cid, "title": title, "what_happened": what, "explanation": SYNTHETIC_NOTE, "basis": "unexplained"}


def sample_draft(pack: dict, example_source: bool = False, inferred: bool = False, watch_next: bool = False) -> dict:
    ch = pack["chance"]
    cards = [card_text(c) for c in pack.get("cards", [])]
    word = {"quiet": "A quiet day", "busy": "A busy day", "unusual": "An unusual day"}[ch["verdict"]]
    headline = f"{word}: {{{{pack.chance.flags}}}} flags against {{{{pack.chance.expected}}}} expected by chance"
    if cards and ch["verdict"] != "quiet":
        first = pack["cards"][0]
        headline += f", led by {{{{card:{first['id']}.display}}}}"
    headline += "."
    summary = ""
    if any(g.get("ticker") == "SPY" for g in pack.get("glance", [])):
        summary = ("The S&P 500 fund SPY {{pack.glance[ticker=SPY].return|dir}} "
                   "{{pack.glance[ticker=SPY].return|abs_pct}}. ")
    if ch["verdict"] == "quiet":
        summary += "Nothing today stood out from what chance alone would produce. "
    elif cards:
        summary += f"The strongest signal: {cards[0]['title']}. "
    summary += "This is a made-up market used for testing."
    sources = []
    if example_source and cards:
        cards[0]["explanation"] = ("In this synthetic example, a story about new export rules for chips "
                                   "is the cited cause {{source:1}}.")
        cards[0]["basis"] = "reported"
        sources = [{**EXAMPLE_SOURCE, "published": pack["date"]}]
    if inferred and cards:
        cards[0]["explanation"] = INFERRED_NOTE
        cards[0]["basis"] = "inferred"
    nxt = ""
    if watch_next:
        nxt = ("On an ordinary day, {{pack.chance.expected}} flags would turn up by chance alone; "
               "a second day well above that would say more than this one.")
    return {"date": pack["date"], "headline": headline, "summary": summary, "cards": cards,
            "watch_next": nxt, "sources": sources}


def fixture_days(plants) -> list:
    """The days web/scripts/make_fixtures.py uses, in its order."""
    return [plants.chip_crash, plants.stock_bond_break, "2024-10-11", plants.volume_spike, plants.quiet[0]]


def _packs():
    from ..pipeline import run_day
    from ..synthetic import make_panel

    panel, plants = make_panel()
    return plants, [(d, run_day(panel, d).data_pack()) for d in fixture_days(plants)]


def _brief(draft: dict, pack: dict) -> dict:
    # The hash of the pack as stored, computed once here, as save_day computes it once for a live day.
    h = pack_hash(pack)
    r = render(draft, pack, pack_hash=h)
    return {"date": pack["date"], "pack_hash": h, "draft": draft, "rendered": r.to_dict(), "text_final": r.text(),
            "validator": validate(draft, pack, r)}


def build_fixtures(packs=None) -> dict:
    plants, packs = packs or _packs()
    rows = []
    for i, (d, pack) in enumerate(packs):
        # Across the five days: a cited cause, an inferred one, and a watch-next line with a value in it.
        draft = sample_draft(pack, example_source=(str(d) == str(plants.chip_crash)),
                             inferred=(str(d) == str(plants.stock_bond_break)), watch_next=(str(d) == "2024-10-11"))
        rows.append(_brief(draft, pack))
    rows.sort(key=lambda x: x["date"], reverse=True)
    return {"synthetic": True, "version": VERSION, "briefs": rows}


def build_invalid_fixtures(packs=None) -> dict:
    """Two briefs that must be withheld, for the reading view's withheld path: one the renderer
    could not finish (problems), one that rendered but fails the validator (ok false)."""
    plants, packs = packs or _packs()
    pack = dict(packs)[plants.chip_crash]
    broken = sample_draft(pack)
    broken["headline"] = "A day led by {{card:no-such-card.display}}."
    broken["cards"] = broken["cards"][1:]                       # the first card is not written
    typed = sample_draft(pack)
    typed["summary"] = "Chip stocks fell 7.8% after a 25 basis point surprise. This is a made-up market."
    rows = []
    for why, d in (("render_problems", broken), ("validator_errors", typed)):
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
