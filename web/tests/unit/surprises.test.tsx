import { withoutPopovers } from "./text";
import { stored } from "../stored";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import eventsDay from "@/fixtures/events-day-synthetic.json";
import links from "@/fixtures/library-links-synthetic.json";
import linksError from "@/fixtures/library-links-error-synthetic.json";
import linksSides from "@/fixtures/library-links-sides-synthetic.json";
import library from "@/fixtures/library.json";
import v5 from "@/fixtures/rendered-briefs-v5.json";
import type { Card, DataPack, EventExplainers } from "@/lib/types";
import type { BoardRow, LibraryBoard, LibraryVersion } from "@/lib/library";
import { checkWritten, type WrittenRow } from "@/lib/written";
import { cardId } from "@/lib/describe";
import { explainersOf, readEvent } from "@/lib/events";
import {
  DISAGREE_TEXT, SIZE_SCALE, SURPRISE_BASIS, SURPRISE_LEGEND, TICKS_LEGEND, basesDisagree, missingText, sizeText, surpriseRow, surpriseRows,
  surpriseText, surprisesOf, type SurpriseItem, type SurpriseRow,
} from "@/lib/surprises";
import { LINKS_ERROR_TEXT, LINKS_OLDER_TEXT, SIDES_RELEASE, linkResult, releaseLinksView, testedCount } from "@/lib/release-links";
import { EventsBand } from "@/components/EventsBand";

// The build session's day of releases (web/fixtures/events-day-synthetic.json): claims beyond 4 typical surprises,
// job openings with no size, PPI not fetched, the unemployment rate with no history, CPI with both series, and core
// CPI above the proxy but below a sourced consensus.
type Row = WrittenRow & { case: string; data_pack: DataPack };
const row = () => structuredClone((eventsDay as unknown as { briefs: Row[] }).briefs[0]!);
const day = row();
const pack = day.data_pack;
const s = surprisesOf(pack);
const item = (series: string) => s.items.find((i) => i.series === series)!;
const rowOf = (series: string) => surpriseRow(item(series), s.history) as Extract<SurpriseRow, { kind: "item" }>;
const text = (html: string) =>
  withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

describe("surprises: what the pack gives", () => {
  it("reads surprises/2 items, missing rows and the history", () => {
    expect(s.items.map((i) => i.series)).toEqual(["CPIAUCSL", "CPILFESL", "PAYEMS", "UNRATE", "ICSA", "JTSJOL"]);
    expect(s.missing.map((m) => [m.series, m.kind])).toEqual([["PPIFIS", "fetch_failed"]]);
    expect(s.history?.min_earlier).toBe(12);
  });

  it("a pack with no surprises or display gives nothing to draw", () => {
    const none = surprisesOf({});
    expect(none).toEqual({ items: [], missing: [], history: null });
    expect(surpriseRows("CPI", none)).toEqual([]);
  });
});

describe("surprises: one series as a row", () => {
  it("prints first print and proxy in the release's units, and the difference in surprise_units, never converted", () => {
    expect(rowOf("CPILFESL").text).toBe("Core CPI, m/m 0.39%, stand-in 0.2%: 0.19% points above the stand-in");
    expect(rowOf("PAYEMS").text).toBe("Payrolls, monthly change 260 thousand, stand-in 166.2 thousand: 93.78 thousand above the stand-in");
    expect(rowOf("ICSA").text).toBe("Initial jobless claims 246,000 claims, stand-in 203,510 claims: 42,490 claims above the stand-in");
    expect(rowOf("JTSJOL").text).toBe("Job openings 7,400 thousand, stand-in 7,457 thousand: 57.47 thousand below the stand-in");
    for (const r of s.items.map((i) => surpriseRow(i, s.history))) expect(r.kind === "item" && r.text).not.toMatch(/\bpts?\b/);
  });

  it("before surprises/2 (no surprise_units) the difference is left out; the direction word and the size stay", () => {
    const old: SurpriseItem = { ...item("CPILFESL"), surprise_units: undefined };
    const r = surpriseRow(old, s.history) as Extract<SurpriseRow, { kind: "item" }>;
    expect(r.text).toBe("Core CPI, m/m 0.39%, stand-in 0.2%: above the stand-in");
    expect(r.badge).toBe("+4.2 typical");
  });

  it("formats a difference in its own unit only", () => {
    expect(surpriseText(0.187, "% points")).toBe("0.19% points");
    expect(surpriseText(-0.187, "%")).toBe("0.19%");
    expect(surpriseText(42490.062, "claims")).toBe("42,490 claims");
    expect(surpriseText(93.7777, "thousands")).toBe("93.78 thousand");
    expect(sizeText(-0.34)).toBe("−0.3 typical");
  });

  it("draws today's size from items, the earlier releases from the history minus today's row", () => {
    const core = rowOf("CPILFESL");
    expect(core.badge).toBe("+4.2 typical");
    expect(core.beyond).toBe(1);
    expect(core.tone).toBe("up");
    // 24 releases in the history, the last one today's: 23 ticks.
    expect(core.ticks).toHaveLength(23);
    expect(core.sentence).toBe(
      "Core CPI, m/m: 0.39% against a stand-in of 0.2%, 0.19% points above the stand-in. 4.2 typical surprises, past the drawn scale.");
  });

  it("a size past ±4 sits at the end with a break, and the badge keeps the stored value", () => {
    const claims = rowOf("ICSA");
    expect(claims.badge).toBe("+8.5 typical");
    expect(claims.beyond).toBe(1);
    expect(claims.x).toBeCloseTo(50 + (SIZE_SCALE / 4.3) * 50, 5);
    // Every row shares one scale: the same size sits at the same x on any row.
    expect(rowOf("CPILFESL").x).toBe(claims.x);
  });

  it("colour only at one typical surprise or more, blue above and orange below; grey under it", () => {
    const small = surpriseRow({ ...item("CPIAUCSL"), size: 0.6 }, s.history) as Extract<SurpriseRow, { kind: "item" }>;
    const below = surpriseRow({ ...item("CPIAUCSL"), size: -1.2, surprise: -0.06, direction: "below the proxy" }, s.history) as Extract<SurpriseRow, { kind: "item" }>;
    expect(small.tone).toBe("neutral");
    expect(below.tone).toBe("down");
    expect(rowOf("CPIAUCSL").tone).toBe("up");
  });

  it("no size: no dot, and the reason from n_history and the display's minimum", () => {
    const jolts = rowOf("JTSJOL");
    expect(jolts.x).toBeNull();
    expect(jolts.badge).toBeNull();
    expect(jolts.unsized).toBe("not sized: 6 earlier releases, 12 needed");
    // Its 8 earlier releases are all unsized, so no ticks either.
    expect(jolts.ticks).toEqual([]);
    // A pack stored before 2026-12-03 has no size_reason: on one with no display there is no minimum either, so too
    // few releases can't be shown to be the reason.
    const bare = surpriseRow({ ...item("JTSJOL"), size_reason: undefined }, null) as Extract<SurpriseRow, { kind: "item" }>;
    expect(bare.unsized).toBe("not sized");
  });

  it("no size: the pack's stored reason, as stored, wins over any count the page could make", () => {
    // The fixture's own: "6 earlier releases, 12 needed", printed even with no display minimum.
    expect((surpriseRow(item("JTSJOL"), null) as Extract<SurpriseRow, { kind: "item" }>).unsized)
      .toBe(`not sized: ${item("JTSJOL").size_reason}`);
    const zero = "most earlier releases came in exactly as expected, so there is no typical surprise to measure this one against";
    const flat = surpriseRow({ ...item("UNRATE"), size: null, n_history: 40, size_reason: zero }, s.history) as Extract<SurpriseRow, { kind: "item" }>;
    expect(flat.unsized).toBe(`not sized: ${zero}`);
    expect(flat.sentence).toContain(`Not sized: ${zero}.`);
    expect(flat.badge).toBeNull();
  });

  it("no size with a long history (a typical surprise of 0): just 'not sized', never 'N earlier releases, 12 needed'", () => {
    const flat = surpriseRow({ ...item("UNRATE"), size: null, n_history: 40 }, s.history) as Extract<SurpriseRow, { kind: "item" }>;
    expect(flat.unsized).toBe("not sized");
    expect(flat.sentence).toContain("Not sized.");
    expect(flat.sentence).not.toContain("needed");
    const atMin = surpriseRow({ ...item("JTSJOL"), n_history: 12, size_reason: undefined }, s.history) as Extract<SurpriseRow, { kind: "item" }>;
    expect(atMin.unsized).toBe("not sized");
  });

  it("a series in items with no history draws its dot and no ticks", () => {
    const u = rowOf("UNRATE");
    expect(u.x).not.toBeNull();
    expect(u.ticks).toEqual([]);
    expect(u.sentence).not.toMatch(/earlier releases? sized/);
  });

  it("a pack with no display: dot and size from items, no ticks anywhere", () => {
    const r = surpriseRow(item("CPILFESL"), null) as Extract<SurpriseRow, { kind: "item" }>;
    expect(r.ticks).toEqual([]);
    expect(r.badge).toBe("+4.2 typical");
  });
});

describe("surprises: a series with no number tonight", () => {
  it("keys the words on kind: a failed fetch is 'not available tonight', never the exception", () => {
    const ppi = surpriseRows("PPI", s);
    expect(ppi).toEqual([{ kind: "missing", series: "PPIFIS", name: "PPI final demand, m/m", text: "PPI final demand, m/m: not available tonight", sentence: "PPI final demand, m/m: not available tonight." }]);
    expect(JSON.stringify(ppi)).not.toContain("ConnectionError");
  });

  it("other kinds print the analyst's reason; packs without kind fall back to the prefix", () => {
    expect(missingText({ series: "X", name: "X", reason: "no proxy yet", kind: "no_proxy" })).toBe("no proxy yet");
    expect(missingText({ series: "X", name: "X", reason: "fetch failed: Timeout" })).toBe("not available tonight");
    expect(missingText({ series: "X", name: "X", reason: "too few earlier prints for the proxy" })).toBe("too few earlier prints for the proxy");
  });

  it("a release's rows come in the pack's order: today's items, then the missing", () => {
    expect(surpriseRows("CPI", s).map((r) => r.series)).toEqual(["CPIAUCSL", "CPILFESL"]);
    expect(surpriseRows("JOBS", s).map((r) => r.series)).toEqual(["PAYEMS", "UNRATE"]);
  });
});

describe("surprises: the consensus and the proxy", () => {
  it("disagree only when both stored directions are directions and differ", () => {
    expect(basesDisagree("below", "above")).toBe(true);
    expect(basesDisagree("inline", "above")).toBe(true);
    expect(basesDisagree("above", "above")).toBe(false);
    expect(basesDisagree("above", "mixed")).toBe(false);
    expect(basesDisagree(null, "above")).toBe(false);
  });
});

// ---------- The band ----------

function readings(r: Row) {
  const section = explainersOf(r.data_pack)!;
  const ids = section.items.filter((e) => e.status === "pass").map((e) => e.id);
  const w = checkWritten(r, r.date, r.data_pack.cards.map((c: Card) => cardId(c)), r.pack_hash, ids);
  if (w.state !== "shown") throw new Error("the events day's brief should show");
  return new Map(section.items.map((e) => [e.id, readEvent(e, section, { explainer: w.byEvent.get(e.id), refused: w.refused.get(e.id) })]));
}
const section = explainersOf(pack)! as EventExplainers;
const band = (props: Partial<Parameters<typeof EventsBand>[0]> = {}) =>
  renderToStaticMarkup(<EventsBand section={section} date={day.date} readings={readings(day)} surprises={s} {...props} />);
const rowHtml = (html: string, id: string) => html.split(`data-event="${id}"`)[1]!.split(/<\/li>\s*<li class="event-row"|<\/ul><\/section>|<\/ul><p/)[0]!;

describe("the band with surprises", () => {
  const html = band();

  it("says once what the scale is, and the tick sentence only when ticks are drawn", () => {
    const t = text(html);
    expect(t).toContain(SURPRISE_LEGEND);
    expect(t).toContain(TICKS_LEGEND);
    expect(html.match(/data-testid="surprise-legend"/g)).toHaveLength(1);
    const bare = text(band({ surprises: { ...s, history: null } }));
    expect(bare).toContain(SURPRISE_LEGEND);
    expect(bare).not.toContain(TICKS_LEGEND);
  });

  it("no legend for missing rows only; an unsized figure still says what it is measured against, with no dot legend", () => {
    const onlyMissing = band({ surprises: { items: [], missing: s.missing, history: s.history } });
    expect(onlyMissing).not.toContain("surprise-legend");
    expect(text(onlyMissing)).toContain("PPI final demand, m/m: not available tonight.");
    // A figure against the stand-in prints, so the line saying it is not a consensus prints too (never popover-only);
    // nothing is drawn, so the dot and tick legend does not.
    const onlyUnsized = band({ surprises: { items: s.items.filter((i) => i.series === "JTSJOL"), missing: [], history: s.history } });
    const legend = onlyUnsized.match(/data-testid="surprise-legend"[^>]*>([\s\S]*?)<\/p>/)![1]!;
    expect(text(legend).trim()).toBe(`Surprise ${SURPRISE_BASIS}`);
    expect(text(onlyUnsized)).not.toContain("Dot:");
    expect(text(onlyUnsized)).toContain("not sized: 6 earlier releases, 12 needed");
  });

  it("each release: the consensus lead first, then one row per series against the proxy", () => {
    const cpi = text(rowHtml(html, "cpi-2026-02-25"));
    expect(cpi).toMatch(/^.*Cooler than expected \(consensus 0\.6% for Core CPI, m\/m\) The consensus and the stand-in read this release different ways\./);
    expect(cpi).toContain("CPI, m/m 0.34%, stand-in 0.24%: 0.1% points above the stand-in");
    expect(cpi).toContain("Core CPI, m/m 0.39%, stand-in 0.2%: 0.19% points above the stand-in");
    // The old outcome line (first print and previous) is replaced; previous stays in the panel.
    expect(cpi).not.toContain("previous");
    expect(rowHtml(html, "cpi-2026-02-25").match(/data-testid="surprise-row"/g)).toHaveLength(2);
  });

  it("the disagreement sentence only where the two stored directions differ", () => {
    expect(html.match(/data-testid="event-disagree"/g)).toHaveLength(1);
    expect(text(rowHtml(html, "cpi-2026-02-25"))).toContain(DISAGREE_TEXT);
    expect(text(rowHtml(html, "jobs-2026-02-25"))).toMatch(/^.*Mixed Payrolls/);
  });

  it("unsized, missing and history-less series", () => {
    expect(text(rowHtml(html, "jolts-2026-02-25"))).toContain("; not sized: 6 earlier releases, 12 needed");
    expect(rowHtml(html, "jolts-2026-02-25")).not.toContain("surprise-dot");
    expect(text(rowHtml(html, "ppi-2026-02-25"))).toContain("PPI final demand, m/m: not available tonight.");
    expect(html).not.toContain("ConnectionError");
    const jobs = rowHtml(html, "jobs-2026-02-25");
    const unrate = jobs.split('data-series="UNRATE"')[1]!;
    expect(unrate).toContain("surprise-dot");
    expect(unrate).not.toContain("surprise-tick");
  });

  it("the other rows are a name, a time and one line", () => {
    expect(text(rowHtml(html, "fomc-2026-02-25"))).toContain("Fed rate decision (FOMC) · 2:00 p.m. ET More hawkish than expected , as the news read the Fed’s tone");
    expect(text(rowHtml(html, "earnings-adi-2026-02-24"))).toContain("Beat Finnhub's estimate : EPS $2.10 ; guidance raised");
    expect(text(rowHtml(html, "earnings-txn-2026-02-25"))).toContain("after the close, reacts next trading day EPS not out yet");
  });

  it("the track is drawing only; each series is said in one sentence", () => {
    expect(html).toMatch(/<svg class="srow__svg" aria-hidden="true"/);
    expect(html).toContain('<span class="visually-hidden">Initial jobless claims: 246,000 claims against a stand-in of 203,510 claims, 42,490 claims above the stand-in. 8.5 typical surprises, past the drawn scale.</span>');
  });

  it("a pack with no surprises keeps the release's outcome line and draws no legend", () => {
    const old = renderToStaticMarkup(<EventsBand section={section} date={day.date} surprises={surprisesOf({})} />);
    expect(old).not.toContain("surprise-legend");
    expect(text(old)).toContain("Core CPI, m/m: 0.39% (previous 0.2%, revised to 0.26%)");
  });
});

// ---------- Principles tested ----------

const versions = (library as unknown as { library_versions: LibraryVersion[] }).library_versions;
const boardRow = (board: unknown, date = day.date): BoardRow<LibraryBoard> =>
  ({ date, pack_hash: "sha256:x", version: "library/2", board: structuredClone(board) as LibraryBoard });
const linksBoard = (links as unknown as { library_board: LibraryBoard }).library_board;
const errorBoard = (linksError as unknown as { library_board: LibraryBoard }).library_board;
const sidesBoard = (linksSides as unknown as { library_board: LibraryBoard }).library_board;
/** The board's stored reason a release did not fire a principle: the page prints it verbatim after "Not fired: ". */
const reasonOf = (claim: string) => stored(linksBoard.release_links!.find((l) => l.claim === claim)!.reason, `release_links ${claim}.reason`);

describe("principles tested: the join", () => {
  it("groups the board's release_links by event_key, worded with the entry's statement and the board's own 'fired'", () => {
    const v = releaseLinksView(day.date, boardRow(linksBoard), versions);
    expect(v.state).toBe("links");
    if (v.state !== "links") return;
    expect([...v.byKey.keys()]).toEqual(["JOBLESS_CLAIMS", "CPI"]);
    expect(v.byKey.get("CPI")!.map((l) => [l.statement, l.result])).toEqual([
      ["A core CPI print well above its recent trend lifts the 2-year Treasury yield on the day.", `Not fired: ${reasonOf("cpi_hot_2y_up")}`],
      ["A core CPI print well above its recent trend pushes the S&P 500 down on the day.", `Not fired: ${reasonOf("cpi_hot_spx_down")}`],
    ]);
    expect(v.byKey.get("JOBLESS_CLAIMS")![0]!.result).toBe("Fired (may not count as a new case)");
  });

  it("null with release_links_error: could not look; [] looked and found none", () => {
    expect(releaseLinksView(day.date, boardRow(errorBoard), versions)).toEqual({ state: "error" });
    const empty = releaseLinksView(day.date, boardRow({ ...linksBoard, release_links: [] }), versions);
    expect(empty.state === "links" && empty.byKey.size).toBe(0);
  });

  it("a board for a later day: the day is older; for an earlier day, or none, nothing is said", () => {
    expect(releaseLinksView("2023-12-19", boardRow(linksBoard, "2024-12-03"), versions)).toEqual({ state: "older" });
    expect(releaseLinksView("2024-12-04", boardRow(linksBoard, "2024-12-03"), versions)).toEqual({ state: "none" });
    expect(releaseLinksView(day.date, null, versions)).toEqual({ state: "none" });
    // A read that failed says so only on the latest day.
    expect(releaseLinksView(day.date, null, [], true, true)).toEqual({ state: "error" });
    expect(releaseLinksView(day.date, null, [], true, false)).toEqual({ state: "none" });
  });

  it("a library/1 board has no links: nothing is said", () => {
    const b = structuredClone(linksBoard) as unknown as Record<string, unknown>;
    delete b.release_links; delete b.release_links_error;
    expect(releaseLinksView(day.date, boardRow(b), versions)).toEqual({ state: "none" });
  });

  it("a claim the library can't word is left out, never shown by its id", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const b = { ...linksBoard, release_links: [{ claim: "no_such_claim", key: "CPI", fired: true, reason: null }] };
    const v = releaseLinksView(day.date, boardRow(b), versions);
    expect(v.state === "links" && v.byKey.size).toBe(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("one row it can't read costs the list, never the board: not available, said in the server log", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const good = linksBoard.release_links![0]!;
    for (const bad of [{ ...good, key: 7 }, { ...good, claim: null }, { ...good, fired: "yes" }, null]) {
      const b = { ...linksBoard, release_links: [good, bad] };
      expect(releaseLinksView(day.date, boardRow(b), versions)).toEqual({ state: "error" });
    }
    expect(warn).toHaveBeenCalledTimes(4);
    warn.mockRestore();
  });

  it("words", () => {
    expect(linkResult({ claim: "a", key: "CPI", fired: true, reason: null }, null)).toBe("Fired");
    expect(linkResult({ claim: "a", key: "CPI", fired: false, reason: "too small." }, null)).toBe("Not fired: too small");
    expect(testedCount(1)).toBe("1 principle tested by this release.");
    expect(testedCount(2)).toBe("2 principles tested by this release.");
  });
});

describe("principles tested: on the band", () => {
  it("held behind the count and Show (the cards' reveal), the lines in the gate's body", () => {
    const html = band({ links: releaseLinksView(day.date, boardRow(linksBoard), versions) });
    const cpi = rowHtml(html, "cpi-2026-02-25");
    expect(cpi).toContain('data-why-key="release:CPI"');
    expect(text(cpi)).toContain("2 principles tested by this release. Show the principles this release tested");
    expect(cpi).toMatch(/<button[^>]*data-why-show=""[^>]*data-why-focus="tested-cpi"/);
    expect(text(cpi)).toContain(`Principle tested: A core CPI print well above its recent trend lifts the 2-year Treasury yield on the day . Not fired: ${reasonOf("cpi_hot_2y_up")}.`);
    expect(text(cpi)).not.toContain("day. .");
    expect(cpi).toContain('href="/principles?claim=cpi_hot_2y_up"');
    expect(text(rowHtml(html, "jobless-claims-2026-02-25"))).toContain("1 principle tested by this release.");
    expect(text(rowHtml(html, "jobless-claims-2026-02-25"))).toContain("Fired (may not count as a new case).");
    // A release whose key has no link, and every non-release row, shows no principle line.
    expect(rowHtml(html, "jobs-2026-02-25")).not.toContain("tested-gate");
    expect(rowHtml(html, "fomc-2026-02-25")).not.toContain("tested-gate");
  });

  it("today's figure decided: said on each such line, and the board's rule once, inside that release's gate", () => {
    const html = band({ links: releaseLinksView(day.date, boardRow(sidesBoard), versions) });
    // The whole row, up to the next one (rowHtml stops at the first paragraph after a list).
    const cpi = html.split('data-event="cpi-2026-02-25"')[1]!.split("data-event=")[0]!;
    expect(cpi.match(/data-testid="sides-differ"/g)).toHaveLength(2);
    expect(text(cpi)).toContain(SIDES_RELEASE);
    expect(html.match(/data-testid="today-size-text"/g)).toHaveLength(1);
    expect(cpi).toContain('data-testid="today-size-text"');
    expect(text(cpi)).toContain(stored(sidesBoard.today_size_text, "today_size_text"));
    // Behind the same gate as the lines: the body follows the Show button.
    expect(cpi.indexOf("today-size-text")).toBeGreaterThan(cpi.indexOf("data-why-show"));
    expect(rowHtml(html, "jobless-claims-2026-02-25")).not.toContain("sides-differ");
    // A board where none differs: neither.
    const plain = band({ links: releaseLinksView(day.date, boardRow(linksBoard), versions) });
    expect(plain).not.toContain("sides-differ");
    expect(plain).not.toContain("today-size-text");
  });

  it("two releases with such a line: each gate carries the rule, so either opened alone explains its line", () => {
    const both = structuredClone(sidesBoard);
    for (const l of both.release_links ?? []) if (l.key === "JOBLESS_CLAIMS") l.sides_differ = true;
    const html = band({ links: releaseLinksView(day.date, boardRow(both), versions) });
    const rowOf = (id: string) => html.split(`data-event="${id}"`)[1]!.split("data-event=")[0]!;
    expect(html.match(/data-testid="today-size-text"/g)).toHaveLength(2);
    for (const id of ["cpi-2026-02-25", "jobless-claims-2026-02-25"]) {
      const row = rowOf(id);
      expect(row.match(/data-testid="today-size-text"/g)).toHaveLength(1);
      expect(row.indexOf("today-size-text")).toBeGreaterThan(row.indexOf("data-why-show"));
    }
  });

  it("could not look: one quiet legend line, never the error, no row empty state", () => {
    const html = band({ links: releaseLinksView(day.date, boardRow(errorBoard), versions) });
    expect(html.match(/data-testid="links-error"/g)).toHaveLength(1);
    expect(text(html)).toContain(LINKS_ERROR_TEXT);
    expect(html).not.toContain("KeyError");
    expect(html).not.toContain("tested-gate");
  });

  it("an older day: one sentence that the links are kept for the latest day", () => {
    const html = band({ links: { state: "older" } });
    expect(text(html)).toContain(LINKS_OLDER_TEXT);
    expect(html).not.toContain("tested-gate");
  });

  it("a day with no release says nothing about principles", () => {
    const noReleases = { ...section, items: section.items.filter((e) => e.kind !== "release") };
    const html = renderToStaticMarkup(<EventsBand section={noReleases} date={day.date} links={{ state: "error" }} />);
    expect(html).not.toContain("links-error");
  });
});

describe("the v5 sample day: no surprises in its pack", () => {
  it("draws no surprise rows and keeps each release's outcome line", () => {
    const r = (v5 as unknown as { briefs: Row[] }).briefs.find((b) => b.case === "ordinary")!;
    const sec = explainersOf(r.data_pack)!;
    const html = renderToStaticMarkup(<EventsBand section={sec} date={r.date} surprises={surprisesOf(r.data_pack)} />);
    expect(html).not.toContain("surprise-row");
  });
});
