import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TutorAnswer } from "@/components/TutorAnswer";
import { parseAnswer } from "@/lib/tutor/render";

const html = (text: string, marks = [] as Parameters<typeof TutorAnswer>[0]["marks"]) =>
  renderToStaticMarkup(<TutorAnswer text={text} marks={marks} />);

describe("a tutor answer is printed as text, with the app's own links only", () => {
  it("paragraphs, bullet and numbered lists", () => {
    const out = html("First line\nsame paragraph.\n\n- one\n- two\n\n1. a\n2. b");
    expect(out).toBe(
      '<div class="tutor-answer"><p>First line same paragraph.</p><ul><li>one</li><li>two</li></ul><ol><li>a</li><li>b</li></ol></div>',
    );
  });

  it("[[day:…]], [[fund:…]] and [[principle:…]] become links through hrefFor", () => {
    const out = html("See [[day:2024-12-03]], [[fund:XLE]] and [[principle:cpi_hot_2y_up]].");
    expect(out).toContain('<a href="/days/2024-12-03">2024-12-03</a>');
    expect(out).toContain('<a href="/industries?fund=XLE#fund-XLE">XLE</a>');
    expect(out).toContain('<a href="/principles?claim=cpi_hot_2y_up">cpi hot 2y up</a>');
  });

  it("a token with the wrong shape is its value as plain text, never a link", () => {
    const out = html("[[day:yesterday]] [[fund:not a ticker]] [[principle:../x]] [[driver:y10]]");
    expect(out).not.toContain("<a");
    expect(out).toContain("yesterday not a ticker ../x [[driver:y10]]");
  });

  it.each([
    ["a script tag", "<script>alert(1)</script>"],
    ["an image with onerror", '<img src=x onerror="alert(1)">'],
    ["a markdown link", "[click](https://evil.example/steal?q=1)"],
    ["a markdown image", "![x](https://evil.example/p.png)"],
    ["a javascript: URL", "javascript:alert(1)"],
    ["a bare URL, even one from a tool result", "https://www.example.com/news/story"],
  ])("%s stays text", (_, text) => {
    const out = html(text);
    expect(out).not.toMatch(/<(script|img|a)\b/);
    expect(out).not.toContain("href=");
  });

  it("figure marks: the owner's figure and an unsourced one say so in words, beside the figure", () => {
    const text = "SPY fell 2.15%, you said 3%, and VIX hit 40.";
    const out = html(text, [
      { start: text.indexOf("3%"), end: text.indexOf("3%") + 2, state: "yours" },
      { start: text.indexOf("40"), end: text.indexOf("40") + 2, state: "unsourced" },
    ]);
    expect(out).toContain('SPY fell 2.15%, you said <span class="tutor-fig tutor-fig--yours" data-figure="yours">3% <span class="tutor-fig__note">(your figure)</span></span>');
    expect(out).toContain('<span class="tutor-fig tutor-fig--unsourced" data-figure="unsourced">40 <span class="tutor-fig__note">(not from the app&#x27;s data)</span></span>.');
  });

  it("marks keep their place inside list items and around links", () => {
    const text = "- XLE rose 4% on [[day:2024-12-03]]";
    const s = text.indexOf("4%");
    const blocks = parseAnswer(text, [{ start: s, end: s + 2, state: "unsourced" }]);
    expect(blocks).toEqual([
      {
        kind: "ul",
        items: [[
          { kind: "text", text: "XLE rose ", at: 2 },
          { kind: "mark", text: "4%", at: s, state: "unsourced" },
          { kind: "text", text: " on ", at: s + 2 },
          { kind: "link", text: "2024-12-03", href: "/days/2024-12-03", entity: { kind: "day", date: "2024-12-03" } },
        ]],
      },
    ]);
  });

  it("a principle's title comes from the page's labels when it has one", () => {
    const out = renderToStaticMarkup(
      <TutorAnswer text="[[principle:credit_wide]]" labels={{ principle: (id) => (id === "credit_wide" ? "Wide credit spreads" : undefined) }} />,
    );
    expect(out).toContain(">Wide credit spreads</a>");
  });
});
