import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TutorAnswer } from "@/components/TutorAnswer";
import { labelOf, leadRanges, parseAnswer } from "@/lib/tutor/render";
import { GENERAL_LEAD, POSSIBLE_LEAD, TUTOR_SYSTEM } from "@/lib/tutor/system";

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

  it("a term (an Entity kind since L1) is labelled by its id read as words, and the tutor makes no term link", () => {
    expect(labelOf({ kind: "term", id: "robust-z" }, {})).toBe("robust z");
    expect(labelOf({ kind: "term", id: "days-as-extreme" }, {})).toBe("days as extreme");
    // entityOf knows day, fund and principle only: a term token is left as the text it was.
    const out = html("See [[term:robust-z]].");
    expect(out).not.toContain("<a ");
    expect(out).toContain("[[term:robust-z]]");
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

describe("the two lead-in passages are set apart with a visible label (reviewer 12-09)", () => {
  const GENERAL = "General mechanism, not a finding about this day";
  const POSSIBLE = "Possible, not in the app&#x27;s data";

  it("the prompt asks for exactly the lead-ins the renderer recognises", () => {
    expect(TUTOR_SYSTEM).toContain(`"${GENERAL_LEAD}"`);
    expect(TUTOR_SYSTEM).toContain(`"${POSSIBLE_LEAD}"`);
  });

  it("the prompt explains every state the day tools return", () => {
    const section = TUTOR_SYSTEM.slice(TUTOR_SYSTEM.indexOf("What the tool states mean:"), TUTOR_SYSTEM.indexOf("How to answer:"));
    for (const state of ['{state:"none"}', "withheld", "not_confirmed", "stale", "missing"]) expect(section).toContain(state);
    // A day nobody looked at is never told as a day on which no cause was found.
    expect(section).toContain("If written_by_code is not null, no model wrote that day's write-up:");
    expect(section).toContain('there {state:"none"} never means that someone looked and found nothing');
    expect(section).toContain('If written is "none", the app stored no write-up for that day: say that when you say that no cause is stored, and don\'t say that none was found.');
    // A change over several sessions is never told as one day's.
    expect(section).toContain("If a market's change has spans, it covers that many sessions, not one day's:");
    expect(section).toContain("When you give its z or call it unusual, also say what spans_caveat says");
  });

  it("an answer that says how many sessions a change covers, and which day is missing, is printed with neither marked as unsourced", () => {
    const said = "The VIX rose 11.9 points over 2 sessions, because no VIX close is stored for Dec 2.";
    expect(parseAnswer(said)).toEqual([{ kind: "p", parts: [{ kind: "text", text: said, at: 0 }] }]);
  });

  it("a general passage naming the same series as the day's move is labelled, apart from the recorded move", () => {
    // The reviewer's case: the day's 2-year yield move, then a general chain about the 2-year yield right after it.
    const text =
      "The app recorded the 2-year Treasury yield up on [[day:2024-12-03]], and its stored cause for the day is none.\n\n" +
      "In general: a hotter inflation print tends to lift the 2-year Treasury yield, because traders expect the Fed to hold rates higher.\n\n" +
      "The app's stored cause for this day doesn't say this: it names no cause.";
    const out = html(text);
    expect(out).toBe(
      '<div class="tutor-answer">' +
        '<p>The app recorded the 2-year Treasury yield up on <a href="/days/2024-12-03">2024-12-03</a>, and its stored cause for the day is none.</p>' +
        '<div class="tutor-lead tutor-lead--general" data-lead="general">' +
        `<p class="tutor-lead__label">${GENERAL}</p>` +
        "<p>a hotter inflation print tends to lift the 2-year Treasury yield, because traders expect the Fed to hold rates higher.</p>" +
        "</div>" +
        "<p>The app&#x27;s stored cause for this day doesn&#x27;t say this: it names no cause.</p>" +
        "</div>",
    );
    // The series is named only once outside the labelled passage: in the recorded sentence.
    const outside = out.replace(/<div class="tutor-lead[\s\S]*?<\/div>/, "");
    expect(outside.match(/2-year Treasury yield/g)).toHaveLength(1);
  });

  it("a passage runs to the next blank line, list line or lead-in, and ordinary text after it is not labelled", () => {
    const text =
      "Possible, not in the app's data: a rate move abroad. The app's rates panel would show it.\n" +
      "Possible, not in the app's data: an industry's earnings.\n" +
      "- a list line ends the passage\n\n" +
      "Back to the record.";
    const blocks = parseAnswer(text);
    expect(blocks.map((b) => (b.kind === "lead" ? `lead:${b.lead}` : b.kind))).toEqual(["lead:possible", "lead:possible", "ul", "p"]);
    const out = html(text);
    expect(out.match(/tutor-lead__label/g)).toHaveLength(2);
    expect(out).toContain("<p>Back to the record.</p>");
    expect(out).not.toContain("Possible, not in the app&#x27;s data:");
  });

  it("tolerates a bullet, bold markers, a curly apostrophe and a lead-in alone on its line", () => {
    for (const text of [
      "- In general: rates and the dollar.",
      "**In general:** rates and the dollar.",
      "Possible, not in the app\u2019s data: rates and the dollar.",
      "In general:\nrates and the dollar.",
    ]) {
      const blocks = parseAnswer(text);
      expect(blocks).toHaveLength(1);
      expect(blocks[0]!.kind).toBe("lead");
      expect(html(text)).toContain("<p>rates and the dollar.</p>");
    }
    // An empty lead-in followed by a blank line labels nothing that follows.
    expect(parseAnswer("In general:\n\nPlain.").map((b) => b.kind)).toEqual(["p"]);
    // Mid-line, or with other words first, it is ordinary text.
    expect(parseAnswer("I'd say In general: no.")[0]!.kind).toBe("p");
  });

  it("every figure inside a Possible passage is marked as not from the app's data; links and the check's own marks stay", () => {
    const text = "Possible, not in the app's data: a 0.25% cut, 25 bp, by $3 on [[day:2024-12-03]]; you said 4%.";
    const you = text.indexOf("4%");
    const blocks = parseAnswer(text, [{ start: you, end: you + 2, state: "yours" }]);
    const parts = (blocks[0] as { parts: { kind: string; text: string; state?: string }[] }).parts;
    expect(parts.filter((p) => p.kind === "mark").map((p) => [p.text, p.state])).toEqual([
      ["0.25%", "unsourced"],
      ["25 bp", "unsourced"],
      ["$3", "unsourced"],
      ["4%", "yours"],
    ]);
    expect(parts.some((p) => p.kind === "link")).toBe(true);
  });

  it("a figure the check already marked, even in part, is not marked a second time", () => {
    const text = "Possible, not in the app's data: you said $3.";
    const three = text.indexOf("3");
    const parts = (parseAnswer(text, [{ start: three, end: three + 1, state: "yours" }])[0] as {
      parts: { kind: string; text: string; state?: string }[];
    }).parts;
    expect(parts.filter((p) => p.kind === "mark").map((p) => [p.text, p.state])).toEqual([["3", "yours"]]);
  });

  it("figures in a general passage or ordinary text are left to the figure check", () => {
    const text = "SPY fell 2%.\n\nIn general: a 1% move is common.";
    expect(html(text)).not.toContain("tutor-fig");
  });

  it("leadRanges gives the figure check the same passages, so a figure only inside one is not sourced", () => {
    const text = "SPY fell 2%.\n\nIn general: a 1% move\nis common.\n- list\nPossible, not in the app's data: 3%";
    const ranges = leadRanges(text);
    expect(ranges.map((r) => [r.lead, text.slice(r.start, r.end)])).toEqual([
      ["general", "In general: a 1% move\nis common."],
      ["possible", "Possible, not in the app's data: 3%"],
    ]);
    const inside = (at: number) => ranges.some((r) => at >= r.start && at < r.end);
    expect(inside(text.indexOf("2%"))).toBe(false);
    expect(inside(text.indexOf("1%"))).toBe(true);
    expect(inside(text.indexOf("3%"))).toBe(true);
  });
});
