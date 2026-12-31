"use client";
/**
 * "Quiz me": asks the server for the next question (no model call) and opens its conversation. While a quiz is open
 * it is a link to that quiz instead. With a day, that day is asked or the page says why not. Greyed until the page's
 * code is there: a press before that would do nothing.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useCodeHere } from "@/lib/arrival";
import { postQuiz, QUIZ_WORDS, quizRefusalLine } from "@/lib/tutor/chat-view";

export function QuizStart({
  openThread,
  day = null,
  hidden = false,
  label = QUIZ_WORDS.start,
  hintId,
}: {
  openThread: string | null;
  day?: string | null;
  hidden?: boolean;
  /** The button's words: "Quiz me" on the tutor's page, "Quiz me on this day" on a day's. */
  label?: string;
  /** A line beside the button that says when to use it, read with it. */
  hintId?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [, startNav] = useTransition();
  const here = useCodeHere();

  // On the open quiz itself, there is nothing to start or go to.
  if (hidden) return null;
  if (openThread) {
    return (
      <Link href={`/tutor?thread=${openThread}`} prefetch={false} className="button button--outline tutor-quiz-start">
        {QUIZ_WORDS.goTo}
      </Link>
    );
  }

  async function start() {
    if (busy) return;
    setBusy(true);
    setNote(null);
    const r = await postQuiz("/tutor/api/quiz/start", day ? { day } : {});
    if (r.ok && typeof r.data.thread === "string") {
      const thread = r.data.thread;
      startNav(() => router.push(`/tutor?thread=${thread}`));
      return;
    }
    setBusy(false);
    if (!r.ok && r.status === 409 && r.reason === "quiz_open") {
      startNav(() => router.refresh());
      return;
    }
    setNote(r.ok ? QUIZ_WORDS.notTaken : quizRefusalLine(r.status, r.reason));
  }

  return (
    <div className="tutor-quiz-start-wrap">
      <button type="button" className="button button--outline tutor-quiz-start" onClick={start} disabled={busy || !here} aria-describedby={[hintId, note ? "tutor-quiz-start-note" : null].filter(Boolean).join(" ") || undefined}>
        {busy ? QUIZ_WORDS.starting : label}
      </button>
      {note && (
        <p className="tutor-note" id="tutor-quiz-start-note" role="status" data-testid="tutor-quiz-start-note">
          {note}
        </p>
      )}
    </div>
  );
}
