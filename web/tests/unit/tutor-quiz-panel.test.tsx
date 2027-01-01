// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { GradeShown, QuizShown } from "@/lib/tutor/chat-view";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }));
const { QuizPanel } = await import("@/components/QuizPanel");
const { QuizStart } = await import("@/components/QuizStart");

const ITEM = "33333333-3333-4333-8333-333333333333";
const THREAD = "44444444-4444-4444-8444-444444444444";
const MEMORY = "55555555-5555-4555-8555-555555555555";
const base: QuizShown = {
  item: ITEM,
  thread: THREAD,
  kind: "day",
  date: "2024-12-03",
  question: "On Tuesday, December 3, 2024, long Treasuries moved.\nWhat moved them, and why?",
  state: "open",
  answer: null,
  grade: null,
  memory: null,
  memoryStatus: null,
  gradable: true,
};
const reasons = {
  mechanism: "You named the stored cause and how it reached prices.",
  direction: "The cause you gave pushes prices the way the record shows.",
  evidence: "You named the release without using it.",
  alternative: "You named nothing that would prove the answer wrong.",
  calibration: "Your confidence was a little high.",
};
const grade = (over: Partial<GradeShown> = {}): GradeShown => ({
  id: "66666666-6666-4666-8666-666666666666",
  marks: { mechanism: 2, direction: 1, evidence: 0, alternative: 0, calibration: 1 },
  reasons,
  lesson: "Name what would prove the cause wrong before you commit to it.",
  keepable: true,
  ...over,
});
const graded = (p: Partial<QuizShown> = {}) => panel({ state: "graded", answer: { text: "Yields rose.", confidence: 70 }, grade: grade(), ...p });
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
  it("with no open quiz, a button, greyed in the server's page: before its code arrives a press would do nothing", () => {
    const html = renderToStaticMarkup(<QuizStart openThread={null} />);
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Quiz me<\/button>/);
    expect(renderToStaticMarkup(<QuizStart openThread={null} day="2024-12-03" label="Quiz me on this day" />)).toMatch(/<button[^>]* disabled=""[^>]*>Quiz me on this day<\/button>/);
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

describe("before the page's code is there, a button that needs it is greyed: a press then would do nothing", () => {
  const answer = { text: "Yields rose.", confidence: 70 };
  const view: Partial<QuizShown> = { kind: "view", memory: MEMORY, memoryStatus: "active" };
  /** The server's page, and the button that shows these words in it: one, and greyed. */
  const greyed = (html: string, words: string) => {
    const found = [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].filter((m) => m[2] === words).map((m) => / disabled=""/.test(m[1]!));
    expect(found, words).toEqual([true]);
  };
  it("Skip this quiz, in an open quiz and in an archived conversation's", () => {
    greyed(panel(), "Skip this quiz");
    greyed(renderToStaticMarkup(<QuizPanel quiz={base} archived />), "Skip this quiz");
  });
  it("Grade it, the press that asks for a grade", () => greyed(panel({ state: "answered", answer }), "Grade it"));
  it("Keep this lesson", () => greyed(graded(), "Keep this lesson"));
  it("Retire this view", () => greyed(graded(view), "Retire this view"));
  it("Archive this conversation, and Retire on the memory page", async () => {
    const { ConfirmAction } = await import("@/components/TutorActions");
    for (const label of ["Archive this conversation", "Retire"]) {
      greyed(renderToStaticMarkup(<ConfirmAction label={label} line="It can’t be undone." confirm="Do it" path="/tutor/api/x" body={{}} />), label);
    }
  });
  it("the boxes of an open quiz stay open to typing: what is typed early is kept", () => {
    const boxes = panel().match(/<(textarea|input)[^>]*>/g)!;
    expect(boxes).toHaveLength(2);
    expect(boxes.filter((b) => / disabled=""/.test(b))).toEqual([]);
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

describe("QuizPanel: the answer and its grade", () => {
  it("an answered quiz not yet graded offers Grade it", () => {
    const html = panel({ state: "answered", answer: { text: "Rates fell.", confidence: 40 } });
    expect(html).toContain("Grade it");
    expect(html).not.toContain('data-testid="tutor-grade"');
  });

  it("a graded day shows each mark by name with its word and reason, in order, and no total or tally", () => {
    const html = graded();
    const names = ["How it worked", "Which way", "Evidence", "Other explanations", "Confidence"];
    let at = 0;
    for (const n of names) {
      const i = html.indexOf(`<dt class="tutor-grade__name">${n}</dt>`);
      expect(i, n).toBeGreaterThan(at);
      at = i;
    }
    expect(html).toContain("Got it");
    expect(html).toContain("Partly");
    expect(html).toContain("Missed");
    expect(html).toContain("Roughly right");
    for (const r of Object.values(reasons)) expect(html).toContain(r);
    expect(html).toContain("You said you were 70 out of 100 sure.");
    // In the words shown, not the markup (data-score and the score class are attributes no one reads).
    expect(html.replace(/<[^>]*>/g, " ")).not.toMatch(/\b\d+ (of|out of) (5|10)\b|\/\s*10\b|score|total/i);
    expect(html).not.toContain("style=");
  });

  it("links the day's record, and offers Keep this lesson only for a keepable lesson", () => {
    const html = graded();
    expect(html).toContain("What the app recorded for this day:");
    expect(html).toContain('href="/days/2024-12-03"');
    expect(html).toContain("Name what would prove the cause wrong before you commit to it.");
    expect(html).toContain("Keep this lesson");
    const not = graded({ grade: grade({ keepable: false }) });
    expect(not).not.toContain("Keep this lesson");
    expect(not).toContain("Not kept: it contains a figure the app can&#x27;t check.");
    expect(graded({ grade: grade({ lesson: null }) })).not.toContain('data-testid="tutor-grade-lesson"');
  });

  it("a reasoning-only day says mechanism and direction weren't graded, and why", () => {
    const html = graded({ grade: grade({ marks: { mechanism: null, direction: null, evidence: 2, alternative: 1, calibration: 2 }, reasons: { ...reasons, mechanism: null, direction: null } }) });
    expect(html.split("Not graded for this quiz: the app has no stored cause for this day.")).toHaveLength(3);
    expect(html).not.toContain(reasons.mechanism);
  });

  it("a graded active view: the kept line and Retire this view, no Keep it; it links no day and says the app holds no verdict", () => {
    const html = graded({ kind: "view", memory: MEMORY, memoryStatus: "active", grade: grade({ marks: { mechanism: null, direction: null, evidence: 1, alternative: 1, calibration: 1 } }) });
    expect(html).toContain("You keep this view unless you retire it. The tutor will ask you about it again in about a month.");
    expect(html).toContain("Retire this view");
    expect(html).not.toContain("Keep it");
    expect(html).toContain("Not graded for this quiz: the app holds no verdict on your view.");
    expect(html).not.toContain("/days/");
    expect(html).not.toContain("What the app recorded");
  });

  it("a graded view whose memory is retired says so, with no button", () => {
    const html = graded({ kind: "view", memory: MEMORY, memoryStatus: "retired", grade: grade({ marks: { mechanism: null, direction: null, evidence: 1, alternative: 1, calibration: 1 } }) });
    expect(html).toContain("Retired. The tutor won&#x27;t use this view again.");
    expect(html).not.toContain("Retire this view");
    expect(html).not.toContain("You keep this view");
  });

  it("a graded view whose memory was deleted by hand: the grade, the gone line, and no button", () => {
    const html = graded({ kind: "view", memory: MEMORY, memoryStatus: "gone", grade: grade({ marks: { mechanism: null, direction: null, evidence: 1, alternative: 1, calibration: 1 } }) });
    expect(html).toContain("This view is no longer in your memory.");
    expect(html).toContain("Not graded for this quiz: the app holds no verdict on your view.");
    expect(html).not.toContain("Retire this view");
    expect(html).not.toContain("You keep this view");
    expect(html).not.toContain("Retired.");
  });

  it("an answered quiz the app can no longer grade: the reason, and no Grade it", () => {
    const html = panel({ state: "answered", answer: { text: "Yields rose.", confidence: 70 }, gradable: false });
    expect(html).toContain("The app&#x27;s record for this day changed after you answered, so this answer can&#x27;t be graded. Your answer is kept, and this conversation stays in your list.");
    expect(html).not.toContain("Grade it");
    expect(html).not.toContain("Skip this quiz");
    expect(html).not.toContain("Your answer is saved.");
  });

  it("stored text is React text: markup in a reason or lesson is escaped", () => {
    const html = graded({ grade: grade({ lesson: "<b>bold</b>", reasons: { ...reasons, evidence: '<img src=x onerror="alert(1)">' } }) });
    expect(html).not.toContain("<b>bold");
    expect(html).not.toContain("<img");
  });

  it("the form's cap is the answer route's", async () => {
    const { ANSWER_MAX_CHARS } = await import("@/components/QuizPanel");
    const route = await import("@/lib/tutor/answer");
    expect(ANSWER_MAX_CHARS).toBe(route.ANSWER_MAX_CHARS);
  });
});

