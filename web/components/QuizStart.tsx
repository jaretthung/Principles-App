"use client";
/**
 * "Quiz me": asks the server for the next question (no model call) and opens its conversation. While a quiz is open
 * it is a link to that quiz instead. With a day, that day is asked or the page says why not.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { postQuiz, QUIZ_WORDS, quizRefusalLine } from "@/lib/tutor/chat-view";

export function QuizStart({ openThread, day = null, hidden = false }: { openThread: string | null; day?: string | null; hidden?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [, startNav] = useTransition();

  // On the open quiz itself, there is nothing to start or go to.
  if (hidden) return null;
  if (openThread) {
    return (
      <Link href={`/tutor?thread=${openThread}`} className="button button--outline tutor-quiz-start">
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
      <button type="button" className="button button--outline tutor-quiz-start" onClick={start} disabled={busy} aria-describedby={note ? "tutor-quiz-start-note" : undefined}>
        {busy ? QUIZ_WORDS.starting : QUIZ_WORDS.start}
      </button>
      {note && (
        <p className="tutor-note" id="tutor-quiz-start-note" role="status" data-testid="tutor-quiz-start-note">
          {note}
        </p>
      )}
    </div>
  );
}
