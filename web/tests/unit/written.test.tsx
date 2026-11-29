import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkWritten, citedSource, type Rendered, type Segment, type WrittenRow } from "@/lib/written";
import { Segments } from "@/components/Segments";
import { BriefEnd, BriefTop, WrittenWhy } from "@/components/WrittenBrief";
import { CardView } from "@/components/CardView";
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
const textOf = (markup: string) => markup.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&");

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
    ["a citation points past the last source", (r: WrittenRow) => { citations(r)[0]!.value = 2; }, /cites a source that is not listed/],
    ["a source link is not a web link", (r: WrittenRow) => { r.rendered!.sources[0]!.url = "javascript:alert(1)"; }, /not a web link/],
    ["a card's basis is unknown", (r: WrittenRow) => { (r.rendered!.cards[0] as { basis: string }).basis = "guessed"; }, /unknown basis/],
    ["a card has no basis label", (r: WrittenRow) => { r.rendered!.cards[0]!.basis_text = " "; }, /no basis label/],
    ["the headline is empty", (r: WrittenRow) => { r.rendered!.headline = []; }, /headline is empty/],
    ["a card appears twice", (r: WrittenRow) => { r.rendered!.cards.push(structuredClone(r.rendered!.cards[0]!)); }, /appears twice/],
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
  return r.rendered!.cards.flatMap((c) => c.explanation).filter((s) => s.format === "source");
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
    expect(out).toContain('<a class="cite" href="https://example.com/b" rel="noopener noreferrer" aria-label="[2] Second story">[2]</a>');
    expect(out).toContain('<a class="cite" href="https://example.com/a" rel="noopener noreferrer" aria-label="[1] Wire One: First story">[1]</a>');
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
    expect(out).toContain('<h4 id="w" class="why__head"><span aria-hidden="true">Why</span><span class="visually-hidden">Why: SMH broke from QQQ</span></h4>');
    expect(out).toMatch(new RegExp(`<p class="basis"[^>]*><svg[^>]*aria-hidden="true"[^>]*>.*</svg>${words}</p>`));
    // "No cause found" is an honest outcome, not an error: no alert, no warning style.
    expect(out).not.toMatch(/role="alert"|notice|field__error/);
  });
});

describe("the written brief on the page", () => {
  const row = rowOf("2023-12-19");
  const r = row.rendered as Rendered;

  it("tops the day with the headline and summary", () => {
    const out = html(<BriefTop brief={r} />);
    expect(out).toContain('<h2 id="brief-headline" class="brief__headline">An unusual day: ');
    expect(textOf(out)).toContain("The strongest signal: SMH broke from QQQ.");
  });

  it("ends with what to watch next, when there is any, then the sources, each marked if synthetic", () => {
    const withWatch: Rendered = { ...r, watch_next: [{ text: "The Fed speaks on " }, { text: "June 26, 2026", format: "date", value: "2026-06-26" }, { text: "." }] };
    const out = html(<BriefEnd brief={withWatch} />);
    expect(out).toContain("What to watch next");
    expect(out).toContain('The Fed speaks on <span class="seg-value">June 26, 2026</span>.');
    expect(out).toContain('<li id="source-1"><a href="https://example.com/synthetic/chip-export-rules" rel="noopener noreferrer">Example story: new export rules for chips</a>, Example News, Dec 19, 2023 <span class="tag" data-testid="synthetic-source">Synthetic example</span></li>');
    expect(html(<BriefEnd brief={r} />)).not.toContain("What to watch next");
    // The mark comes from each source's own flag, not from the file it came in.
    const real: Rendered = { ...r, sources: r.sources.map(({ synthetic: _s, ...rest }) => rest) };
    expect(html(<BriefEnd brief={real} />)).not.toContain("Synthetic example");
  });

  it("puts each card's written text above the evidence, joined by id", () => {
    const card = packOf("2023-12-19").cards[0] as unknown as Card;
    const w = r.cards.find((c) => c.id === cardId(card))!;
    const out = html(<CardView card={card} rank={1} status="stats_only" verdict="unusual" tests={518} written={{ card: w, sources: r.sources }} />);
    expect(textOf(out)).toContain("SMH broke from QQQ");
    expect(out).toContain('data-testid="what-happened"');
    expect(out).toContain("Cause reported by a cited source");
    expect(out).not.toContain("No explanation yet");
    expect(out.indexOf("what-happened")).toBeLessThan(out.indexOf("Past days"));
  });

  it("says the explanation was held back when the brief was withheld", () => {
    const card = packOf("2023-12-19").cards[0] as unknown as Card;
    const out = html(<CardView card={card} rank={1} status="stats_only" verdict="unusual" tests={518} withheld />);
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
    const out = textOf(html(<CardView card={named} rank={1} status="stats_only" verdict="unusual" tests={518} />));
    expect(out).toContain("stocks and bonds");
    expect(out).not.toContain("SPY|TLT");
  });

  it("falls back to a name made from the id in packs written before display existed", () => {
    const card = structuredClone(packOf("2024-07-16").cards[0]) as unknown as Card;
    delete card.display;
    const out = textOf(html(<CardView card={card} rank={1} status="stats_only" verdict="unusual" tests={518} />));
    expect(out).toContain("SPY and TLT");
    expect(out).not.toContain("SPY|TLT");
  });
});
