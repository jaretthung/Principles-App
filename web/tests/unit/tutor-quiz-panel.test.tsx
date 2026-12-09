// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { QuizShown } from "@/lib/tutor/chat-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }));
const { QuizPanel } = await import("@/components/QuizPanel");
const { QuizStart } = await import("@/components/QuizStart");

const ITEM = "33333333-3333-4333-8333-333333333333";
const THREAD = "44444444-4444-4444-8444-444444444444";
const base: QuizShown = {
  item: ITEM,
  thread: THREAD,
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
    expect(html).toContain('maxLength="4000"');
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

  it("a skipped view quiz says it will be asked again in about a month", () => {
    const html = panel({ kind: "view", state: "skipped" });
    expect(html).toContain("Skipped. The tutor will ask you about this view again in about a month.");
    expect(html).not.toContain("won’t be asked again");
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

describe("QuizPanel in an archived conversation", () => {
  it("an open quiz there can't be answered but can always be skipped (s1)", () => {
    const html = renderToStaticMarkup(<QuizPanel quiz={base} archived />);
    expect(html).toContain("Skip this quiz");
    expect(html).toContain("This conversation is archived, so its quiz can’t be answered here.");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<textarea");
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

describe("the one-way actions", () => {
  it("Undo is a button; Retire names the memory for a screen reader and asks nothing until pressed", async () => {
    const { UndoSave, ConfirmAction } = await import("@/components/TutorActions");
    expect(renderToStaticMarkup(<UndoSave memory={ITEM} />)).toMatch(/<button[^>]*>Undo<\/button>/);
    const html = renderToStaticMarkup(
      <ConfirmAction label="Retire" line="Retiring can’t be undone." confirm="Retire it" path="/tutor/api/memory/retire" body={{ memory: ITEM }} name="gold <b>rises</b>" />,
    );
    expect(html).toContain('aria-label="Retire: gold &lt;b&gt;rises&lt;/b&gt;"');
    expect(html).not.toContain("Retiring can’t be undone.");
    expect(html).not.toContain("Retire it");
  });

  it("the save card's words read as English for every kind", async () => {
    const { MANAGE_WORDS } = await import("@/lib/tutor/chat-view");
    expect(MANAGE_WORDS.savedAs.profile).toBe("Saved about you:");
    expect(Object.values(MANAGE_WORDS.savedAs).every((w) => !/ a about/.test(w))).toBe(true);
  });
});
