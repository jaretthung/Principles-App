import { describe, expect, it } from "vitest";
import { openedByPlainLink } from "@/lib/panel-history";

const DAY = "https://app.test/days/2023-12-19";
const CARD = `${DAY}?card=own-way-xlv`;
/** A card tapped on the day before its code ran, in the same tab: every sign there. */
const early = { type: "navigate", loadedAt: CARD, url: CARD, referrer: DAY, entries: 3 };

describe("openedByPlainLink: a card's page load, one deep over the day it was tapped on", () => {
  it("every sign there: yes, whatever else the day's address carries", () => {
    expect(openedByPlainLink(early)).toBe(true);
    expect(openedByPlainLink({ ...early, referrer: `${DAY}?note=1` })).toBe(true);
    // The address on screen may gain a past case or a place in the page; it is still the panel that was loaded.
    expect(openedByPlainLink({ ...early, url: `${CARD}&case=XLV-2022-05-04#detail` })).toBe(true);
  });

  it.each([
    ["a reload", { type: "reload" }],
    ["Back or Forward", { type: "back_forward" }],
    ["a browser that doesn't say how the page was reached", { type: "" }],
    ["a new tab: nothing behind it", { entries: 1 }],
    ["a shared link, or a referrer withheld", { referrer: "" }],
    ["another site", { referrer: "https://elsewhere.test/days/2023-12-19" }],
    ["a referrer cut to its origin", { referrer: "https://app.test/" }],
    ["another day", { referrer: "https://app.test/days/2023-12-18" }],
    ["another card of the day", { referrer: `${DAY}?card=own-way-xlf` }],
    ["an event of the day", { referrer: `${DAY}?event=cpi` }],
    ["a document loaded at another page, this one reached from it without a load", { loadedAt: "https://app.test/morning" }],
    ["a document loaded at another card, this one reached from it without a load", { loadedAt: `${DAY}?card=own-way-xlf` }],
  ])("%s: no", (_what, sign) => {
    expect(openedByPlainLink({ ...early, ...sign })).toBe(false);
  });
});
