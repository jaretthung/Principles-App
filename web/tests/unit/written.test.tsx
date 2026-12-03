import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CAUSE_TYPES, CAUSE_TYPE_TEXT, GIST_MAX, KNOWN_VERSIONS, RELATIONS, RELATION_TEXT, checkWritten, citedSource, sourceDate, writtenByCode,
  type Rendered, type Segment, type WrittenCard, type WrittenRow,
} from "@/lib/written";
import { Segments } from "@/components/Segments";
import { BriefEnd, BriefTop, WrittenWhy } from "@/components/WrittenBrief";
import { CardDetail, CardTile } from "@/components/CardView";
import { cardId } from "@/lib/describe";
import type { Card } from "@/lib/types";
import packs from "@/fixtures/briefs.json";
import rendered from "@/fixtures/rendered-briefs.json";
import invalid from "@/fixtures/rendered-briefs-invalid.json";

const ROOT = join(__dirname, "..", "..");
const file = rendered as unknown as { synthetic: boolean; briefs: WrittenRow[] };
const invalidFile = invalid as unknown as { briefs: (WrittenRow & { withheld_because: string })[] };
const packOf = (date: string) => packs.briefs.find((b) => b.date === date)!.data_pack;
/** The pack's stored hash, as saved with it (web/fixtures/briefs.json, from make_fixtures.py). */
const hashOf = (date: string) => (packs.briefs.find((b) => b.date === date) as { pack_hash?: string }).pack_hash;
const idsOf = (date: string) => (packOf(date).cards as unknown as Card[]).map(cardId);
const rowOf = (date: string): WrittenRow => structuredClone(file.briefs.find((b) => b.date === date)!);
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
/** What a reader sees: the markup with its tags removed. */
const textOf = (markup: string) => markup.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("the sample written briefs", () => {
  it.each(["rendered-briefs.json", "rendered-briefs-invalid.json"])(
    "%s is a byte-for-byte copy of the analyst's (npm run fixtures:rendered)",
    (name) => {
      const ours = readFileSync(join(ROOT, "fixtures", name));
      const theirs = readFileSync(join(ROOT, "..", "analyst", "fixtures", name));
      expect(ours.equals(theirs)).toBe(true);
    },
  );

  it("cover the same days as the data packs, and every one passes and joins by card id", () => {
    expect(file.briefs.map((b) => b.date).sort()).toEqual(packs.briefs.map((b) => b.date).sort());
    for (const b of file.briefs) {
      const w = checkWritten(b, b.date, idsOf(b.date), hashOf(b.date));
      expect(w.state, `${b.date}: ${w.state === "withheld" ? w.reasons.join("; ") : ""}`).toBe("shown");
    }
  });

  it("carry the hash of the very pack each was rendered from", () => {
    for (const b of file.briefs) {
      expect(hashOf(b.date)).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(b.rendered!.pack_hash).toBe(hashOf(b.date));
    }
  });

  it.each([
    ["render_problems", /renderer reported problems/],
    ["validator_errors", /validator did not pass/],
  ])("the invalid sample withheld because of %s is withheld for that reason", (because, reason) => {
    const b = invalidFile.briefs.find((x) => x.withheld_because === because)!;
    const w = checkWritten(b, b.date, idsOf(b.date), hashOf(b.date));
    expect(w.state).toBe("withheld");
    expect(w.state === "withheld" ? w.reasons.join("; ") : "").toMatch(reason);
  });
});

describe("whether a written brief may be shown", () => {
  const date = "2023-12-19";
  const ids = () => idsOf(date);
  const withheld = (row: WrittenRow | null, packIds = ids()) => {
    const w = checkWritten(row, date, packIds, hashOf(date));
    expect(w.state).toBe("withheld");
    return w.state === "withheld" ? w.reasons.join("; ") : "";
  };

  it("no row, or no rendered brief, is simply no brief", () => {
    expect(checkWritten(null, date, ids(), hashOf(date))).toEqual({ state: "none" });
    expect(checkWritten({ ...rowOf(date), rendered: null }, date, ids(), hashOf(date))).toEqual({ state: "none" });
  });

  it("withheld when it was rendered from another pack, or the pack's hash is missing", () => {
    const other = rowOf(date);
    other.rendered!.pack_hash = `sha256:${"0".repeat(64)}`;
    expect(withheld(other)).toMatch(/rendered\.pack_hash differs from the pack's/);
    const none = rowOf(date);
    delete none.rendered!.pack_hash;
    expect(withheld(none)).toMatch(/rendered\.pack_hash differs from the pack's/);
    for (const stored of [undefined, null, "", "sha256:short"]) {
      const w = checkWritten(rowOf(date), date, ids(), stored);
      expect(w.state === "withheld" ? w.reasons.join("; ") : w.state).toMatch(/the pack has no stored hash/);
    }
  });

  it.each([
    ["the renderer reported problems", (r: WrittenRow) => { r.rendered!.problems = ["unknown reference"]; }, /renderer reported problems/],
    ["the validator failed it", (r: WrittenRow) => { r.validator = { ok: false, errors: ["x"] }; }, /validator did not pass/],
    ["there is no validator verdict", (r: WrittenRow) => { r.validator = null; }, /validator did not pass/],
    ["it is for another day", (r: WrittenRow) => { r.rendered!.date = "2023-12-18"; }, /another day/],
    ["its shape version is unknown", (r: WrittenRow) => { r.rendered!.version = "brief-draft/2"; }, /version/],
    ["a segment rendered as [?]", (r: WrittenRow) => { r.rendered!.summary.push({ text: "[?]", ref: "{{pack.x}}", error: "no such field" }); }, /did not render/],
    ["a segment carries an error", (r: WrittenRow) => { r.rendered!.cards[0]!.what_happened[0] = { text: "+1.00%", error: "bad" }; }, /did not render/],
    ["a citation counts from 0", (r: WrittenRow) => { citations(r)[0]!.value = 0; }, /cites a source that is not listed/],
    ["a citation points past the last source", (r: WrittenRow) => { citations(r)[0]!.value = r.rendered!.sources.length + 1; }, /cites a source that is not listed/],
    ["a source link is not a web link", (r: WrittenRow) => { r.rendered!.sources[0]!.url = "javascript:alert(1)"; }, /not a web link/],
    ["a card's basis is unknown", (r: WrittenRow) => { (r.rendered!.cards[0] as { basis: string }).basis = "guessed"; }, /unknown basis/],
    ["a card has no basis label", (r: WrittenRow) => { r.rendered!.cards[0]!.basis_text = " "; }, /no basis label/],
    ["the headline is empty", (r: WrittenRow) => { r.rendered!.headline = []; }, /headline is empty/],
    ["a card appears twice", (r: WrittenRow) => { r.rendered!.cards.push(structuredClone(r.rendered!.cards[0]!)); }, /appears twice/],
    ["a card is null", (r: WrittenRow) => { (r.rendered!.cards as unknown[]).push(null); }, /a card is not an object/],
    ["a card is a string", (r: WrittenRow) => { (r.rendered!.cards as unknown[]).push("card"); }, /a card is not an object/],
  ])("withheld when %s", (_name, mutate, reason) => {
    const row = rowOf(date);
    mutate(row);
    expect(withheld(row)).toMatch(reason);
  });

  it("withheld when the brief has a card the pack lacks, or the reverse", () => {
    expect(withheld(rowOf(date), ids().slice(1))).toMatch(/is not in the data pack/);
    expect(withheld(rowOf(date), [...ids(), "size-xyz"])).toMatch(/pack card size-xyz has no written card/);
  });
});

function citations(r: WrittenRow): Segment[] {
  return r.rendered!.cards.flatMap((c) => c.reported).filter((s) => s.format === "source");
}

describe("segments", () => {
  const sources = [
    { url: "https://example.com/a", title: "First story", publisher: "Wire One", published: "2023-12-19" },
    { url: "https://example.com/b", title: "Second story", publisher: null },
  ];

  it("show the renderer's text exactly, never reformatting the value", () => {
    const segs: Segment[] = [
      { text: "SPY " },
      { text: "fell", ref: "{{pack.x|dir}}", path: "pack.glance[].return", value: -0.0401, format: "dir" },
      { text: " " },
      { text: "4.01%", ref: "{{pack.x|abs_pct}}", path: "pack.glance[].return", value: -0.0401, format: "abs_pct" },
      { text: " (a value as text: " },
      { text: "2.7 percent", path: "pack.y", value: 0.027, format: "pct" },
      { text: ")." },
    ];
    const out = html(<p><Segments segs={segs} sources={sources} /></p>);
    expect(out).toBe(
      '<p>SPY <span class="seg-value" data-path="pack.glance[].return">fell</span> ' +
        '<span class="seg-value" data-path="pack.glance[].return">4.01%</span> (a value as text: ' +
        '<span class="seg-value" data-path="pack.y">2.7 percent</span>).</p>',
    );
    expect(out).not.toContain("0.0401");
  });

  it("number citations from 1: [1] is the first source, [2] the second", () => {
    const one: Segment = { text: "[1]", ref: "{{source:1}}", path: "source", value: 1, format: "source" };
    const two: Segment = { text: "[2]", ref: "{{source:2}}", path: "source", value: 2, format: "source" };
    expect(citedSource(one, sources)).toBe(sources[0]);
    expect(citedSource(two, sources)).toBe(sources[1]);
    expect(citedSource({ ...one, value: 0 }, sources)).toBeUndefined();
    expect(citedSource({ ...one, value: 3 }, sources)).toBeUndefined();
    expect(citedSource({ ...one, value: 1.5 }, sources)).toBeUndefined();
  });

  it("make a citation a link named for its publisher and title, opened safely", () => {
    const out = html(<Segments segs={[{ text: "[2]", value: 2, format: "source" }, { text: "[1]", value: 1, format: "source" }]} sources={sources} />);
    expect(out).toContain('<a class="cite" href="https://example.com/b" rel="noopener noreferrer" aria-label="[2] “Second story”">[2]</a>');
    expect(out).toContain('<a class="cite" href="https://example.com/a" rel="noopener noreferrer" aria-label="[1] Wire One: “First story”">[1]</a>');
  });
});

describe("basis", () => {
  const base = rowOf("2023-12-19").rendered!.cards[0]!;
  it.each([
    ["reported", "Cause reported by a cited source"],
    ["inferred", "Cause inferred from the data"],
    ["unexplained", "No cause found"],
  ] as const)("%s shows its words beside a shape, in the same neutral style", (basis, words) => {
    const out = html(<WrittenWhy card={{ ...base, basis, basis_text: words }} sources={[]} headingId="w" />);
    expect(out).toContain(`data-basis="${basis}"`);
    // Each card's "Why" heading names its card, for a screen reader's list of headings.
    expect(out).toContain('<h3 id="w" class="why__head"><span aria-hidden="true">Why</span><span class="visually-hidden">Why: SMH broke from QQQ</span></h3>');
    expect(out).toMatch(new RegExp(`<p class="basis"[^>]*><svg[^>]*aria-hidden="true"[^>]*>.*</svg>${words}</p>`));
    // "No cause found" is an honest outcome, not an error: no alert, no warning style.
    expect(out).not.toMatch(/role="alert"|notice|field__error/);
  });
});

describe("the written brief on the page", () => {
  const row = rowOf("2023-12-19");
  const r = row.rendered as Rendered;

  it("tops the day with the headline and summary", () => {
    const out = html(<BriefTop brief={r} date="2024-10-11" />);
    const plain = (segs: Segment[]) => segs.map((x) => x.text).join("");
    expect(out).toContain('<h2 id="brief-headline" class="brief__headline" tabindex="-1">');
    expect(textOf(out).replace(/&#x27;/g, "'")).toContain(plain(r.headline));
    expect(textOf(out).replace(/&#x27;/g, "'")).toContain(plain(r.summary));
    // What drove the day comes after the summary.
    expect(out.indexOf("brief__summary")).toBeLessThan(out.indexOf('data-testid="day-cause"'));
    expect(out).toContain('<h3 id="day-cause-title" class="day-cause__head">What drove the day</h3>');
  });

  it("ends with what to watch next, when there is any, then the sources, each marked if synthetic", () => {
    const withWatch: Rendered = { ...r, watch_next: [{ text: "The Fed speaks on " }, { text: "June 26, 2026", format: "date", value: "2026-06-26" }, { text: "." }] };
    const out = html(<BriefEnd brief={withWatch} />);
    expect(out).toContain("What to watch next");
    expect(out).toContain('The Fed speaks on <span class="seg-value">June 26, 2026</span>.');
    // Publisher, then the title as a quotation; the fixture has no date_status, so its `published` date.
    expect(out).toContain('<li id="source-1">Example News, <a href="https://example.com/synthetic/chip-export-rules" rel="noopener noreferrer">“Example story: new export rules for chips”</a>, Dec 18, 2023 <span class="tag" data-testid="synthetic-source">Synthetic example</span></li>');
    expect(html(<BriefEnd brief={r} />)).not.toContain("What to watch next");
    // The mark comes from each source's own flag, not from the file it came in.
    const real: Rendered = { ...r, sources: r.sources.map(({ synthetic: _s, ...rest }) => rest) };
    expect(html(<BriefEnd brief={real} />)).not.toContain("Synthetic example");
  });

  it("shows a /4 source's gist under its title, as plain text, and under each cause that cites it", () => {
    const gist = "The US tightened rules on selling advanced chips to China.";
    const v4: Rendered = { ...r, version: "brief-draft/4", sources: r.sources.map((s, i) => (i === 0 ? { ...s, gist } : s)) };
    const end = html(<BriefEnd brief={v4} />);
    expect(end).toContain(`<p class="source-gist" data-testid="source-gist">${gist}</p>`);
    expect(end).not.toContain(`“${gist}”`);
    expect(html(<BriefEnd brief={r} />)).not.toContain("source-gist");

    // A cause that cites source 1 lists it once, linked and numbered as the text cites it, with its gist.
    const citing = v4.cards.find((c) => [c.reported, c.channel, c.reading].flat().some((s) => s.format === "source" && s.value === 1))!;
    const why = html(<WrittenWhy card={citing} sources={v4.sources} headingId="w" />);
    const src = v4.sources[0]!;
    expect(why).toContain(`<a href="${src.url}" rel="noopener noreferrer">“${src.title}”</a>`);
    expect(textOf(why)).toContain(`[1] ${src.publisher}: “${src.title}”`);
    expect(textOf(why)).toContain(gist);
    expect(why.match(/data-testid="cause-source"/g)).toHaveLength(new Set(
      [citing.reported, citing.channel, citing.reading].flat().filter((s) => s.format === "source").map((s) => s.value),
    ).size);
    // Without gists (every stored /3 brief, and the live ones so far), the sources are still listed, linked.
    const plain = html(<WrittenWhy card={citing} sources={r.sources} headingId="w" />);
    expect(plain).toContain('data-testid="cause-sources"');
    expect(plain).toContain(`href="${src.url}"`);
    expect(plain).not.toContain("cause-source-gist");
  });

  it("puts each card's written text above the evidence, joined by id", () => {
    const card = packOf("2023-12-19").cards[0] as unknown as Card;
    const w = r.cards.find((c) => c.id === cardId(card))!;
    const out = html(<CardDetail card={card} rank={1} status="stats_only" date="2023-12-19" written={{ card: w, sources: r.sources }} />);
    expect(textOf(out)).toContain("SMH broke from QQQ");
    // The tile carries the brief's title too, as plain text.
    expect(textOf(html(<CardTile card={card} rank={1} status="stats_only" date="2023-12-19" written={{ card: w, sources: r.sources }} />))).toContain("SMH broke from QQQ");
    expect(out).toContain('data-testid="what-happened"');
    expect(out).toContain("Cause reported by a cited source");
    expect(out).not.toContain("No explanation yet");
    // A lesson's order: the move, then history, then why it moved, opened by the writer's title.
    const t = textOf(out);
    const at = (x: string) => { const i = t.indexOf(x); expect(i, x).toBeGreaterThanOrEqual(0); return i; };
    expect(at("The move")).toBeLessThan(at("Similar past days"));
    expect(at("Similar past days")).toBeLessThan(at("Why it moved"));
    expect(at("Why it moved")).toBeLessThan(at("SMH broke from QQQ"));
    expect(at("SMH broke from QQQ")).toBeLessThan(at("Cause reported by a cited source"));
  });

  // A title can name the cause, so practice mode must be able to hold it back (the CSS hides by these hooks).
  it("keeps a title that names the cause out of the panel's head and under the gate, and marks it on the tile", () => {
    const card = packOf("2023-12-19").cards[0] as unknown as Card;
    const w = structuredClone(r.cards.find((c) => c.id === cardId(card))!);
    const TITLE = "Export rules sank the chip makers";
    w.title = [{ text: TITLE }];
    const out = html(<CardDetail card={card} rank={1} status="stats_only" date="2023-12-19" written={{ card: w, sources: r.sources }} />);
    // Nowhere before the gate; the first time it appears is inside the gate's body, after "Why it moved".
    const gateBody = out.indexOf('class="why-gate__body"');
    expect(gateBody).toBeGreaterThan(0);
    expect(out.indexOf(TITLE)).toBeGreaterThan(gateBody);
    expect(out.slice(0, gateBody)).not.toContain(TITLE);
    expect(textOf(out.slice(gateBody)).indexOf("Why it moved")).toBeLessThan(textOf(out.slice(gateBody)).indexOf(TITLE));
    // The tile: the title in its own hidable line, and the pack's sentence ready to stand in for it.
    const tile = html(<CardTile card={card} rank={1} status="stats_only" date="2023-12-19" written={{ card: w, sources: r.sources }} />);
    expect(tile).toMatch(new RegExp(`<p class="card__takeaway card__takeaway--written" data-testid="card-takeaway">${TITLE}</p>`));
    expect(tile).toContain('class="card__takeaway card__takeaway--pack" data-testid="card-takeaway-pack"');
    expect(textOf(tile)).toContain("SMH fell");
  });

  it("says the explanation was held back when the brief was withheld", () => {
    const card = packOf("2023-12-19").cards[0] as unknown as Card;
    const out = html(<CardDetail card={card} rank={1} status="stats_only" date="2024-07-16" withheld />);
    expect(out).toContain('data-state="held_back"');
    expect(textOf(out)).not.toContain("SMH broke from QQQ");
  });
});

vi.mock("server-only", () => ({}));

describe("a card's printed name", () => {
  it("is the analyst's display, never the subject id", () => {
    const card = structuredClone(packOf("2024-07-16").cards[0]) as unknown as Card;
    expect(card.subject).toBe("SPY|TLT");
    expect(card.display).toBe("SPY and TLT");
    // A display that differs from anything the id would give shows that it is used.
    const named = { ...card, display: "stocks and bonds" };
    const out = textOf(html(<CardDetail card={named} rank={1} status="stats_only" date="2024-07-16" />));
    expect(out).toContain("stocks and bonds");
    expect(out).not.toContain("SPY|TLT");
  });

  it("falls back to a name made from the id in packs written before display existed", () => {
    const card = structuredClone(packOf("2024-07-16").cards[0]) as unknown as Card;
    delete card.display;
    const out = textOf(html(<CardDetail card={card} rank={1} status="stats_only" date="2024-07-16" />));
    expect(out).toContain("SPY and TLT");
    expect(out).not.toContain("SPY|TLT");
  });
});

/* ---------- brief-draft/3: the cause split, its labels, who wrote it, source dates ---------- */

describe("a cause: what a source reported, and our reading, never in one block", () => {
  const r = rowOf("2023-12-19").rendered as Rendered;
  const sourced = r.cards[0]!; // reported, with a channel a source states
  const why = (card: WrittenCard) => html(<WrittenWhy card={card} sources={r.sources} headingId="w" />);
  const block = (out: string, testid: string) => {
    const m = out.match(new RegExp(`<div class="[^"]*" data-testid="${testid}">(.*?)</div>`));
    return m ? textOf(m[1]!) : null;
  };

  it("reads a sourced channel with the reported text, with no reading block", () => {
    expect(sourced.channel_sourced).toBe(true);
    const out = why(sourced);
    const reported = block(out, "reported")!;
    expect(reported).toContain(textOf(html(<Segments segs={sourced.reported} sources={r.sources} />)));
    expect(reported).toContain(textOf(html(<Segments segs={sourced.channel} sources={r.sources} />)));
    expect(out).not.toContain('data-testid="reading"');
  });

  it("puts an unsourced channel under the reading label, after the reported text (an edited copy)", () => {
    const card = { ...sourced, channel_sourced: false, channel: [{ text: "The rules would cut what chip makers sell abroad." }] };
    const out = why(card);
    const reported = block(out, "reported")!;
    const reading = block(out, "reading")!;
    expect(reported).not.toContain("Our reading");
    expect(reported).not.toContain("chip makers sell abroad");
    expect(reading.startsWith("Our reading, not confirmed by a source")).toBe(true);
    expect(reading).toContain("The rules would cut what chip makers sell abroad.");
    expect(out.indexOf('data-testid="reported"')).toBeLessThan(out.indexOf('data-testid="reading"'));
  });

  it("puts an inferred card's unsourced channel and its reading under the label (2024-07-16)", () => {
    const c = (rowOf("2024-07-16").rendered as Rendered).cards[0]!;
    expect([c.basis, c.channel_sourced]).toEqual(["inferred", false]);
    const out = why(c);
    expect(out).not.toContain('data-testid="reported"');
    const reading = block(out, "reading")!;
    expect(reading).toContain(c.channel.map((x) => x.text).join(""));
    expect(reading).toContain(c.reading.map((x) => x.text).join(""));
  });

  it("shows a reading alone, under its label, when nothing was reported", () => {
    const r2 = rowOf("2024-12-03").rendered as Rendered;
    const out = why(r2.cards[0]!);
    expect(out).not.toContain('data-testid="reported"');
    expect(block(out, "reading")).toMatch(/^Our reading, not confirmed by a source/);
  });

  it("labels the kind of cause and its place in the day in plain words, and leaves out what repeats", () => {
    const card: WrittenCard = { ...sourced, cause_type: "government_policy", relation_to_day: "against_day" };
    const out = why(card);
    expect(out).toContain('<li data-testid="cause-type"><span class="visually-hidden">Kind of cause: </span>Government policy</li>');
    expect(out).toContain('<li data-testid="relation-to-day">Moved against the day’s driver</li>');
    // none_found repeats "No cause found"; no_day_driver repeats the day's own cause.
    const none = why({ ...sourced, cause_type: "none_found", relation_to_day: "no_day_driver" });
    expect(none).not.toContain("cause-tags");
    for (const t of CAUSE_TYPES) if (t !== "none_found") expect(CAUSE_TYPE_TEXT[t]).toBeTruthy();
    for (const v of RELATIONS) if (v !== "no_day_driver") expect(RELATION_TEXT[v]).toBeTruthy();
    // `via` is data only.
    expect(textOf(why({ ...card, via: ["rates", "dollar"] }))).not.toMatch(/rates|dollar/);
  });

  it.each(["unclear", "unchecked", "stale"])("says the timing was not confirmed when the fit is %s", (verdict) => {
    const out = why({ ...sourced, cause_fit: { verdict, reason: "the cause has no time" } });
    expect(textOf(out)).toContain("Timing of this cause not confirmed: the cause has no time.");
  });

  it("never gives the day's cause a timing line: it is not timed against one instrument", () => {
    const r2 = rowOf("2023-12-19").rendered as Rendered;
    expect(r2.day_cause.cause_fit?.verdict).toBe("unchecked");
    expect(html(<BriefTop brief={r2} date="2024-10-11" />)).not.toContain("cause-timing");
  });

  it("says nothing extra about timing when the cause fits", () => {
    expect(why(sourced)).not.toContain("cause-timing");
  });
});

describe("whether a brief-draft/3 brief may be shown", () => {
  const date = "2023-12-19";
  const reasons = (mutate: (r: Rendered) => void) => {
    const row = rowOf(date);
    mutate(row.rendered!);
    const w = checkWritten(row, date, idsOf(date), hashOf(date));
    return w.state === "withheld" ? w.reasons.join("; ") : w.state;
  };

  it("knows brief-draft/3, /4 and /5, and no other; /5 must carry its explainers", () => {
    expect(KNOWN_VERSIONS).toEqual(["brief-draft/3", "brief-draft/4", "brief-draft/5"]);
    expect(reasons((r) => { r.version = "brief-draft/1"; })).toMatch(/shape version "brief-draft\/1" is not known/);
    expect(reasons((r) => { r.version = "brief-draft/6"; })).toMatch(/is not known/);
    expect(reasons((r) => { r.version = "brief-draft/5"; })).toBe("it has no explainers");
    expect(reasons((r) => { r.version = "brief-draft/4"; })).toBe("shown");
  });

  it("reads /4 with or without a gist on each source, and withholds a gist that is not one short line", () => {
    const v4 = (gist: unknown) => (r: Rendered) => { r.version = "brief-draft/4"; (r.sources[0] as { gist?: unknown }).gist = gist; };
    expect(reasons(v4("Chip export rules were tightened."))).toBe("shown");
    expect(reasons(v4(null))).toBe("shown");
    expect(reasons(v4("x".repeat(GIST_MAX)))).toBe("shown");
    expect(reasons(v4("x".repeat(GIST_MAX + 1)))).toMatch(/source 1 has a gist that is not one short line/);
    expect(reasons(v4("  "))).toMatch(/gist/);
    expect(reasons(v4(42))).toMatch(/gist/);
  });

  it.each([
    ["the day's cause is missing", (r: Rendered) => { delete (r as Partial<Rendered>).day_cause; }, /no cause for the day/],
    ["the day's cause has no label", (r: Rendered) => { r.day_cause.label = ""; }, /day's cause has no label/],
    ["a cause type is unknown", (r: Rendered) => { (r.cards[0] as { cause_type: string }).cause_type = "vibes"; }, /unknown cause type/],
    ["the day's cause type is unknown", (r: Rendered) => { (r.day_cause as { cause_type: string }).cause_type = "x"; }, /day's cause has an unknown cause type/],
    ["a relation to the day is unknown", (r: Rendered) => { (r.cards[0] as { relation_to_day: string }).relation_to_day = "sideways"; }, /unknown relation/],
    ["a cause has neither reported nor read text", (r: Rendered) => { r.cards[2]!.reading = []; }, /neither reported nor read/],
    ["a reading has no label", (r: Rendered) => { r.cards[2]!.reading_label = ""; }, /reading with no label/],
    ["an unsourced channel has no reading label", (r: Rendered) => { r.cards[0]!.channel_sourced = false; r.cards[0]!.reading_label = " "; }, /reading with no label/],
    ["a channel segment did not render", (r: Rendered) => { r.cards[0]!.channel.push({ text: "[?]", error: "x" }); }, /channel\[\d\] did not render/],
    ["a reading cites no source", (r: Rendered) => { r.cards[2]!.reading.push({ text: "[9]", value: 9, format: "source" }); }, /cites a source that is not listed/],
    ["a fact segment did not render", (r: Rendered) => { r.cards[0]!.what_happened[0] = { text: "[?]", ref: "{{fact:x}}", facts: [] }; }, /did not render/],
    ["a reported cause came after the close", (r: Rendered) => { r.cards[0]!.cause_fit = { verdict: "after_close", reason: "x" }; }, /came after the close/],
    ["a reported cause came too late", (r: Rendered) => { r.cards[0]!.cause_fit = { verdict: "too_late", reason: "x" }; }, /came too late/],
    ["it does not say who wrote it", (r: Rendered) => { (r as { written_by: unknown }).written_by = undefined; }, /who wrote it/],
    ["a source's date status is unknown", (r: Rendered) => { (r.sources[0] as { date_status: string }).date_status = "probably"; }, /unknown date status/],
  ])("withheld when %s", (_name, mutate, reason) => {
    expect(reasons(mutate)).toMatch(reason);
  });

  it("the invalid sample with a cause after the close is withheld", () => {
    const b = invalidFile.briefs.find((x) => x.withheld_because === "cause_after_close")!;
    const w = checkWritten(b, b.date, idsOf(b.date), hashOf(b.date));
    expect(w.state).toBe("withheld");
  });

  it("shows a brief written by code, with the reason, and a timing warning is no reason to withhold", () => {
    expect(reasons((r) => { r.written_by = "code"; r.fallback_reason = "unreachable"; })).toBe("shown");
    expect(reasons((r) => { r.cards[0]!.cause_fit = { verdict: "unchecked", reason: "x" }; })).toBe("shown");
  });
});

describe("who wrote the brief", () => {
  const r = rowOf("2023-12-19").rendered as Rendered;
  it("says nothing when the model wrote it", () => {
    expect(html(<BriefTop brief={r} date="2024-10-11" />)).not.toContain("written-by-code");
  });
  it.each([
    ["incomplete", "Written by code, without the model, because the day’s data was incomplete."],
    ["unreachable", "Written by code, without the model, because the model could not be reached."],
    ["failed", "Written by code, without the model, because the model’s draft failed the checks."],
    ["guard", "Written by code, without the model, because a spending or safety limit stopped the model."],
    ["something new", "Written by code, without the model."],
  ])("labels a code-written brief above its headline (%s)", (reason, text) => {
    const out = html(<BriefTop brief={{ ...r, written_by: "code", fallback_reason: reason }} date="2024-10-11" />);
    expect(out).toContain(`<p class="brief__by-code" data-testid="written-by-code">${text}</p>`);
    expect(out.indexOf("written-by-code")).toBeLessThan(out.indexOf(`id="brief-headline"`));
  });
  // No reason: code wrote it by design (a day with no cards, from pack facts), not in the model's place.
  it.each([[null], [""], [undefined]])("says nothing when code wrote it by design (reason %o)", (reason) => {
    expect(writtenByCode({ written_by: "code", fallback_reason: reason })).toBeNull();
    expect(html(<BriefTop brief={{ ...r, written_by: "code", fallback_reason: reason }} date="2024-10-11" />)).not.toContain("written-by-code");
  });
});

describe("source dates", () => {
  const base = { url: "https://example.com/a", title: "Rates rise", publisher: "Wire" };
  it.each([
    [{ date: "2025-04-04", date_status: "confirmed" as const }, "Wire, <a href=\"https://example.com/a\" rel=\"noopener noreferrer\">“Rates rise”</a>, Apr 4, 2025</li>"],
    [{ date: "2025-04-04", date_status: "from the link" as const }, "“Rates rise”</a>, Apr 4, 2025 (date from the link)</li>"],
    [{ date: null, date_status: "not confirmed" as const, published: "2025-04-01" }, "“Rates rise”</a></li>"],
    [{ published: "2025-04-01" }, "“Rates rise”</a>, Apr 1, 2025</li>"],
  ])("%o", (extra, expected) => {
    expect(sourceDate({ ...base, ...extra }) === null).toBe(!expected.includes("2025"));
    const r = { ...(rowOf("2023-12-19").rendered as Rendered), watch_next: [], sources: [{ ...base, ...extra }] };
    expect(html(<BriefEnd brief={r} />)).toContain(expected);
  });
});
