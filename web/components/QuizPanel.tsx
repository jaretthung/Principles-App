"use client";
/**
 * One quiz, in its own conversation: the stored question, then the answer form and Skip while it's open, or what
 * became of it. The question is the server's template, shown as stored text (React text, one paragraph a line).
 * The day isn't linked until it's answered: its page shows the brief, which would give the answer away.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { postQuiz, QUIZ_WORDS, quizRefusalLine, type QuizShown } from "@/lib/tutor/chat-view";
import { longDate } from "@/lib/format";

/** The answer route's limit (answer.ts ANSWER_MAX_CHARS); a longer answer is refused before it's sent. */
export const ANSWER_MAX_CHARS = 4000;

function Question({ text }: { text: string }) {
  return (
    <div className="tutor-quiz__q" data-testid="tutor-quiz-question">
      {text.split("\n").map((line, i) => (
        <p key={i}>{line}</p>
      ))}
    </div>
  );
}

export function QuizPanel({ quiz, archived = false }: { quiz: QuizShown; archived?: boolean }) {
  const router = useRouter();
  const [answer, setAnswer] = useState("");
  const [confidence, setConfidence] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const inFlight = useRef(false);

  const about =
    quiz.kind === "day" ? (
      quiz.state === "open" ? (
        <>About {longDate(quiz.date)}</>
      ) : (
        <>
          About <Link href={`/days/${quiz.date}`}>{longDate(quiz.date)}</Link>
        </>
      )
    ) : quiz.kind === "view" ? (
      <>About one of your saved views</>
    ) : null;

  async function post(path: string, body: Record<string, unknown>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNote(null);
    const r = await postQuiz(path, body);
    inFlight.current = false;
    setBusy(false);
    if (r.ok || (r.status === 409 && (r.reason === "already_answered" || r.reason === "already_skipped" || r.reason === "skipped"))) {
      // Done, or done already: the page reads what is stored.
      startRefresh(() => router.refresh());
      return;
    }
    setNote(quizRefusalLine(r.status, r.reason));
  }

  function send() {
    const text = answer.trim();
    const c = Number(confidence);
    if (!text || [...text].length > ANSWER_MAX_CHARS || confidence.trim() === "" || !Number.isInteger(c) || c < 0 || c > 100) {
      setNote(QUIZ_WORDS.badAnswer);
      return;
    }
    void post("/tutor/api/quiz/answer", { thread: quiz.thread, answer: text, confidence: c });
  }

  const disabled = busy || refreshing;
  return (
    <section className="tutor-quiz" aria-labelledby="tutor-quiz-h" data-testid="tutor-quiz" data-quiz-state={quiz.state}>
      <h2 id="tutor-quiz-h" className="tutor-quiz__h">Quiz</h2>
      {about && <p className="tutor-quiz__about">{about}</p>}
      <Question text={quiz.question} />
      {quiz.kind === "day" && quiz.state === "open" && <p className="tutor-quiz__hint">{QUIZ_WORDS.hintDay}</p>}

      {quiz.state === "open" && archived && (
        <div className="tutor-quiz__form">
          <p className="tutor-note" data-testid="tutor-quiz-archived">{QUIZ_WORDS.archivedOpen}</p>
          <div className="tutor-quiz__actions">
            <button type="button" className="button button--outline" disabled={disabled} onClick={() => void post("/tutor/api/quiz/skip", { item: quiz.item })}>
              {QUIZ_WORDS.skip}
            </button>
          </div>
        </div>
      )}

      {quiz.state === "open" && !archived && (
        <form
          className="tutor-quiz__form"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
          noValidate
        >
          <label htmlFor="tutor-quiz-answer" className="tutor-composer__label">{QUIZ_WORDS.answerLabel}</label>
          <p id="tutor-quiz-answer-hint" className="tutor-composer__hint">{QUIZ_WORDS.answerHint}</p>
          <textarea
            id="tutor-quiz-answer"
            className="tutor-composer__box"
            rows={6}
            maxLength={ANSWER_MAX_CHARS}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            aria-describedby="tutor-quiz-answer-hint"
            disabled={disabled}
          />
          <label htmlFor="tutor-quiz-confidence" className="tutor-composer__label">{QUIZ_WORDS.confidenceLabel}</label>
          <input
            id="tutor-quiz-confidence"
            className="tutor-quiz__confidence"
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            step={1}
            value={confidence}
            onChange={(e) => setConfidence(e.target.value)}
            disabled={disabled}
          />
          <div className="tutor-quiz__actions">
            <button type="submit" className="button button--primary" disabled={disabled || !answer.trim()}>
              {QUIZ_WORDS.send}
            </button>
            <button type="button" className="button button--outline" disabled={disabled} onClick={() => void post("/tutor/api/quiz/skip", { item: quiz.item })}>
              {QUIZ_WORDS.skip}
            </button>
          </div>
        </form>
      )}

      {quiz.answer && (
        <div className="tutor-quiz__answer" data-testid="tutor-quiz-answer">
          <h3 className="tutor-quiz__sub">Your answer</h3>
          {quiz.answer.text.split("\n").map((line, i) => (
            <p key={i}>{line}</p>
          ))}
          <p className="tutor-quiz__meta">Confidence: {quiz.answer.confidence} out of 100</p>
        </div>
      )}
      {quiz.state === "answered" && <p className="tutor-note" data-testid="tutor-quiz-note-saved">{QUIZ_WORDS.answered}</p>}
      {quiz.state === "skipped" && (
        <p className="tutor-note" data-testid="tutor-quiz-skipped">{quiz.kind === "view" ? QUIZ_WORDS.skippedView : QUIZ_WORDS.skipped}</p>
      )}
      {note && <p className="tutor-note" role="alert" data-testid="tutor-quiz-note">{note}</p>}
    </section>
  );
}
