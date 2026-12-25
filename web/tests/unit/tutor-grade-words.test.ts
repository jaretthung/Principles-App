import { describe, expect, it } from "vitest";
import { MARK_KEYS } from "@/lib/tutor/grade";
import { GRADE_WORDS, MARK_NAMES, MARK_ORDER, SCORE_WORDS, scoreWord } from "@/lib/tutor/grade-words";
import { CHAT_WORDS, gradeLine, QUIZ_WORDS } from "@/lib/tutor/chat-view";
import { SPEND_WORDS } from "@/lib/tutor/spend";

describe("the graded quiz's words, as the planner ruled them", () => {
  it("names each mark in plain words, in the grade's order", () => {
    expect(MARK_KEYS.map((k) => MARK_NAMES[k])).toEqual(["How it worked", "Which way", "Evidence", "Other explanations", "Confidence"]);
  });

  it("gives each score a word: Missed, Partly, Got it; and confidence its own", () => {
    for (const k of ["mechanism", "direction", "evidence", "alternative"] as const) expect(SCORE_WORDS[k]).toEqual(["Missed", "Partly", "Got it"]);
    expect(SCORE_WORDS.calibration).toEqual(["Too far off", "Roughly right", "Well judged"]);
    expect([scoreWord("evidence", 0), scoreWord("calibration", 2), scoreWord("mechanism", null), scoreWord("direction", 3)]).toEqual(["Missed", "Well judged", null, null]);
  });

  it("holds the fixed lines", () => {
    expect(GRADE_WORDS.answered(70)).toBe("You said you were 70 out of 100 sure.");
    expect(GRADE_WORDS.notGradedDay).toBe("Not graded for this quiz: the app has no stored cause for this day.");
    expect(GRADE_WORDS.notGradedView).toBe("Not graded for this quiz: the app holds no verdict on your view.");
    expect(GRADE_WORDS.dayRecord).toBe("What the app recorded for this day:");
    expect(GRADE_WORDS.kept).toBe("Kept. The tutor can recall it.");
    expect(GRADE_WORDS.notKeepable).toBe("Not kept: it contains a figure the app can't check.");
    expect(GRADE_WORDS.viewKept).toBe("You keep this view unless you retire it. The tutor will ask you about it again in about a month.");
    expect(GRADE_WORDS.retiredView).toBe("Retired. The tutor won't use this view again.");
    expect(GRADE_WORDS.recordChangedAnswered).toBe(
      "The app's record for this day changed after you answered, so this answer can't be graded. Your answer is kept, and this conversation stays in your list.",
    );
    expect(GRADE_WORDS.recordChangedView).toBe("This quiz can't be graded against what the app has stored. Skip it to carry on.");
    expect(GRADE_WORDS.gradeBeforeArchive).toBe("Grade this quiz before archiving the conversation.");
  });

  it("has no tally or total, and no word the wording guard refuses", () => {
    const all = JSON.stringify({ MARK_NAMES, SCORE_WORDS, GRADE_WORDS: { ...GRADE_WORDS, answered: GRADE_WORDS.answered(70) } });
    expect(all).not.toMatch(/\bclaims?\b|\bscore\b|\btotal\b|\bof 5\b|\bof 10\b|\/\s*\d/i);
  });
});

describe("the page's order of marks, and why an answer has no grade yet", () => {
  it("shows the marks in the grade's own order", () => {
    expect(MARK_ORDER).toEqual(MARK_KEYS);
  });

  it("words a stored answer with no grade by its reason code; an unknown code is the generic line", () => {
    const ok = (reason: string, extra: { heldUsd?: number } = {}) => gradeLine({ status: 200, reason, ...extra });
    expect(ok("day_cap")).toBe(SPEND_WORDS.dayCap);
    expect(ok("month_cap")).toBe(SPEND_WORDS.monthCap);
    expect(ok("month_guard")).toBe(SPEND_WORDS.monthCap);
    expect(ok("failed", { heldUsd: 0.1234 })).toBe("That reply failed. Up to $0.13 is held against today's limit.");
    expect(ok("unavailable")).toBe(CHAT_WORDS.unavailable);
    expect(ok("key_refused")).toBe(CHAT_WORDS.keyRefused);
    expect(ok("bad_grade")).toBe("The grade didn't come back in a form the app can store. Try again.");
    expect(ok("declined")).toBe(GRADE_WORDS.declined);
    expect(ok("store_failed")).toBe(GRADE_WORDS.notSaved);
    expect(ok("over_call_max")).toBe(GRADE_WORDS.tooLarge);
    expect(ok("cant_grade")).toBe(GRADE_WORDS.cantGrade);
    expect(ok("something_new")).toBe(GRADE_WORDS.cantGrade);
  });

  it("words a refusal, where nothing was stored", () => {
    expect(gradeLine({ status: 409, reason: "record_changed" })).toBe("The app's record for this day changed, so this answer can't be graded.");
    expect(gradeLine({ status: 409, reason: "conversation_full" })).toBe(GRADE_WORDS.tooLarge);
    expect(gradeLine({ status: 400, reason: "bad_answer" })).toBe(QUIZ_WORDS.badAnswer);
    expect(gradeLine({ status: 401, reason: "signed_out" })).toBe(CHAT_WORDS.signedOut);
    expect(gradeLine({ status: 503, reason: "off" })).toBe(CHAT_WORDS.off);
    expect(gradeLine({ status: 503, reason: "unavailable" })).toBe(CHAT_WORDS.unavailable);
    expect(gradeLine({ status: 503, reason: "key_refused" })).toBe(CHAT_WORDS.keyRefused);
    expect(gradeLine({ status: 502, reason: "store_failed" })).toBe(QUIZ_WORDS.notTaken);
    expect(gradeLine({ status: 0, reason: null })).toBe(QUIZ_WORDS.notTaken);
  });
});

