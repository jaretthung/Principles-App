// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { QuizShown } from "@/lib/tutor/chat-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
const { QuizPanel } = await import("@/components/QuizPanel");
const { QuizStart } = await import("@/components/QuizStart");

const ITEM = "33333333-3333-4333-8333-333333333333";
const base: QuizShown = {
  item: ITEM,
  kind: "day",
  date: "2024-12-03",
  question: "On Tuesday, December 3, 2024, long Treasuries moved.\nWhat moved them, and why?",
  state: "open",
  answer: null,
};
const panel = (p: Partial<QuizShown> = {}) => renderToStaticMarkup(<QuizPanel quiz={{ ...base, ...p }} />);

describe("QuizPanel", () => {
  it("an open day quiz: the question a paragraph a line, the hint, the form, and the day not linked", () => {
    const html = panel();
    expect(html).toContain('data-quiz-state="open"');
    expect(html).toContain("<p>On Tuesday, December 3, 2024, long Treasuries moved.</p><p>What moved them, and why?</p>");
    expect(html).toContain("Best answered before you read this day’s brief.");
    expect(html).toContain('maxLength="8000"');
    expect(html).toContain("Send my answer");
    expect(html).toContain("Skip this quiz");
    expect(html).not.toContain('href="/days/');
  });

  it("a skipped day quiz links the day, says it won't be asked again, and has no form", () => {
    const html = panel({ state: "skipped" });
    expect(html).toContain('href="/days/2024-12-03"');
    expect(html).toContain("Skipped. This one won’t be asked again.");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Best answered before");
  });

  it("an answered quiz shows the answer as text and its confidence", () => {
    const html = panel({ state: "answered", answer: { text: "Rates fell <b>hard</b>\nafter jobs.", confidence: 60 } });
    expect(html).toContain("<p>Rates fell &lt;b&gt;hard&lt;/b&gt;</p><p>after jobs.</p>");
    expect(html).toContain("Confidence: 60 out of 100");
    expect(html).toContain("Your answer is saved.");
    expect(html).not.toContain("<b>");
  });

  it("a view quiz names no day and gives no day hint", () => {
    const html = panel({ kind: "view", date: "2024-12-09" });
    expect(html).toContain("About one of your saved views");
    expect(html).not.toContain("Best answered before");
    expect(html).not.toContain("/days/");
  });

  it("question text is React text: markup in it is escaped", () => {
    const html = panel({ question: '<img src=x onerror="alert(1)">' });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});

describe("QuizStart", () => {
  it("with no open quiz, a button", () => {
    const html = renderToStaticMarkup(<QuizStart openThread={null} />);
    expect(html).toMatch(/<button[^>]*>Quiz me<\/button>/);
  });
  it("with a quiz open elsewhere, a link to it", () => {
    const html = renderToStaticMarkup(<QuizStart openThread={ITEM} />);
    expect(html).toContain(`href="/tutor?thread=${ITEM}"`);
    expect(html).toContain("Go to the quiz");
    expect(html).not.toContain("<button");
  });
  it("on the open quiz itself, nothing", () => {
    expect(renderToStaticMarkup(<QuizStart openThread={null} hidden />)).toBe("");
  });
});
