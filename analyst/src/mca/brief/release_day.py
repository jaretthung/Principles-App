"""The release-day brief (plan 5, the planner, 2026-12-07): a day with no cards whose release is worth a brief gets
one written by the model, from the pack alone, instead of the code template.

One pure function, release_day_trigger(pack), decides everything: nightly's routing, the stamp code stores on the
draft, and the validator's check all call it, and it reads the pack only. A release triggers when, on a day with no
card:
- "principle": it meets the whole condition of at least one principle. That is the explainer item's `principles`,
  written once at the day's first build with `fired` from library.fires (the board's own test) and carried
  unchanged on every re-build (pipeline.add_release_principles). A pack saved before plan 5 has none, so this never
  fires there.
- "size": otherwise, a surprise released that day of at least one typical surprise either way (|size| >= 1.0, the
  size's own unit). This skips a release markets rarely move much on: the explainer's stored glossary
  `usually_small` (explainers.toml), such as weekly claims. Those write only under "principle".
A release with no size (too few earlier releases, or a typical surprise of 0) never triggers by size. Such a day
keeps the template, which names the release and gives the stored reason it has no size.

Only with the repository variable MCA_RELEASE_DAY "on" (SWITCH); it does not need MCA_EXPLAINERS. The template's
release sentences are code's, free, and behind no switch (writer.template_draft).
"""

from __future__ import annotations

import os

from . import facts as facts_mod
from .schema import REASON_RELEASE_DAY

SWITCH = "MCA_RELEASE_DAY"
REASON_KEY = REASON_RELEASE_DAY
SIZE_UNIT = 1.0           # one typical surprise: the unit a size is measured in, not a tuned threshold
STAMPED = ("reason_key", "release_day")   # set by code on the stored draft after the reply, never by the model


def enabled(env=None) -> bool:
    """The repository variable MCA_RELEASE_DAY is "on" (daily.yml's writer step and manual.yml's write pass it)."""
    return (env if env is not None else os.environ).get(SWITCH, "").strip().lower() == "on"


def release_day_trigger(pack: dict) -> list[dict]:
    """The releases that call for the brief, in pack order: [{event_key, rule, principles_fired}], where rule is
    "principle" when principles_fired (the ids of the stored principles whose `fired` is true) is non-empty, otherwise
    "size". Only the session that traded on the release counts (state "reacted"). Empty on a day with cards (that
    day's model brief covers its releases) and on a day with no release worth one."""
    if pack.get("cards"):
        return []
    sized: dict = {}
    for _, it in facts_mod.released_today(pack):
        sized.setdefault(it.get("event_key"), []).append(it)
    out = []
    for _, x in facts_mod.release_items(pack):
        if x.get("state") != "reacted":
            continue
        fired = [p["id"] for p in x.get("principles") or []
                 if isinstance(p, dict) and isinstance(p.get("id"), str) and p.get("fired") is True]
        big = any(isinstance(it.get("size"), (int, float)) and not isinstance(it.get("size"), bool)
                  and abs(float(it["size"])) >= SIZE_UNIT for it in sized.get(x["event_key"], []))
        if fired:
            rule = "principle"
        elif big and not (x.get("glossary") or {}).get("usually_small"):
            rule = "size"
        else:
            continue
        out.append({"event_key": x["event_key"], "rule": rule, "principles_fired": fired})
    return out


def stamp(events: list[dict]) -> dict:
    """What code stores on a release-day draft, so the page never has to guess why it was written."""
    return {"reason_key": REASON_KEY, "release_day": {"events": events}}


def draft(reply: dict, events: list[dict]) -> dict:
    """The stored brief-draft/5 draft from the model's reply (writer.release_day_schema's fields): its words, then
    code's day cause, no cards and no sources, and the stamp. A field the schema does not hold is left out."""
    from .writer import RELEASE_DAY_FIELDS, UNRESEARCHED_RELEASE_DAY, unresearched_day_cause

    return {**{k: reply[k] for k in RELEASE_DAY_FIELDS if k in reply},
            "day_cause": unresearched_day_cause(UNRESEARCHED_RELEASE_DAY),
            "cards": [], "sources": [], **stamp(events)}
