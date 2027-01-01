"use client";
/**
 * One quiz, in its own conversation: the stored question, then the answer form and Skip while it's open, or what
 * became of it: the answer, its grade (each mark on its own, with its stored reason; no total), the lesson, and for a
 * view the owner's choice to keep or retire it. The question, answer, reasons and lesson are stored text, shown as
 * React text, one paragraph a line. The day isn't linked until it's answered: its page shows the brief, which would
 * give the answer away.
 *
 * Every button here is guarded twice: a ref that drops a second click before React re-renders, and disabled while a
 * request is on its way. A grade request can take a while (one model request), so the page says it is grading. Each is
 * greyed too until the page's code is there, when a press would do nothing; an early press is not kept and sent later.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { gradeLine, MANAGE_WORDS, postQuiz, QUIZ_WORDS, quizRefusalLine, type GradeShown, type QuizShown } from "@/lib/tutor/chat-view";
import { GRADE_WORDS, MARK_NAMES, MARK_ORDER, scoreWord } from "@/lib/tutor/grade-words";
import { useCodeHere, useWordsAlreadyThere } from "@/lib/arrival";
import { longDate } from "@/lib/format";

/** The answer route's cap, in characters (answer.ts ANSWER_MAX_CHARS; a unit test keeps them equal). */
export const ANSWER_MAX_CHARS = 4000;

function Lines({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, i) => (
        <p key={i}>{line}</p>
      ))}
    </>
  );
}

/** A one-request button's guard: a ref against a double click, and the state for disabled. */
function useOnce() {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  async function run<T>(f: () => Promise<T>): Promise<T | undefined> {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    setBusy(true);
    try {
      return await f();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { busy, run };
}

/** Moves focus to an element when `when` turns true, so a screen reader hears the line that replaced a button. */
function useFocusWhen(when: boolean) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (when) ref.current?.focus();
  }, [when]);
  return ref;
}

function Marks({ grade, kind, confidence }: { grade: GradeShown; kind: QuizShown["kind"]; confidence: number | null }) {
  const notGraded = kind === "view" ? GRADE_WORDS.notGradedView : GRADE_WORDS.notGradedDay;
  return (
    <dl className="tutor-grade__marks" data-testid="tutor-grade-marks">
      {MARK_ORDER.map((k) => {
        const score = grade.marks[k];
        const word = scoreWord(k, score);
        const reason = grade.reasons[k];
        return (
          <div key={k} className="tutor-grade__mark" data-mark={k} data-score={score ?? "none"}>
            <dt className="tutor-grade__name">{MARK_NAMES[k]}</dt>
            {word === null ? (
              <dd className="tutor-grade__none">{notGraded}</dd>
            ) : (
              <>
                <dd className="tutor-grade__score">{word}</dd>
                {k === "calibration" && confidence !== null && <dd className="tutor-grade__said">{GRADE_WORDS.answered(confidence)}</dd>}
                {reason && <dd className="tutor-grade__reason">{reason}</dd>}
              </>
            )}
          </div>
        );
      })}
    </dl>
  );
}

/** The lesson, and Keep this lesson when the grade says it may be kept (planner D). */
function Lesson({ grade }: { grade: GradeShown }) {
  const { busy, run } = useOnce();
  const [kept, setKept] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const keptRef = useFocusWhen(kept);
  const here = useCodeHere();
  if (!grade.lesson) return null;

  async function keep() {
    await run(async () => {
      setNote(null);
      const r = await postQuiz("/tutor/api/quiz/keep", { grade: grade.id });
      // Kept already (another tab) is the same success: the route says so as ok.
      if (r.ok) return setKept(true);
      setNote(r.status === 409 && r.reason === "not_keepable" ? GRADE_WORDS.cantKeep : QUIZ_WORDS.notTaken);
    });
  }

  return (
    <section className="tutor-grade__lesson" aria-labelledby="tutor-lesson-h" data-testid="tutor-grade-lesson">
      <h3 id="tutor-lesson-h" className="tutor-quiz__sub">{GRADE_WORDS.lessonHeading}</h3>
      <p className="tutor-grade__lesson-text">{grade.lesson}</p>
      {!grade.keepable ? (
        <p className="tutor-quiz__meta">{GRADE_WORDS.notKeepable}</p>
      ) : kept ? (
        <p ref={keptRef} tabIndex={-1} className="tutor-note" data-testid="tutor-lesson-kept">{GRADE_WORDS.kept}</p>
      ) : (
        <div className="tutor-quiz__actions">
          <button type="button" className="button button--outline" onClick={() => void keep()} disabled={busy || !here}>
            {GRADE_WORDS.keep}
          </button>
        </div>
      )}
      {note && <p className="tutor-note" role="alert">{note}</p>}
    </section>
  );
}

/**
 * A graded view: it stays kept with nothing to press (the picker asks again in about a month), and Retire this view
 * asks first because it can't be undone (planner 19:43Z 12-09, e). The page reads the memory's status (f), so a view
 * retired here, in another tab or on the memory page shows as retired, with no button, on every load. Its memory comes
 * from the quiz's key (parseViewKey), never from the page's own reads.
 */
function ViewChoice({ memory, status, archived }: { memory: string; status: QuizShown["memoryStatus"]; archived: boolean }) {
  const { busy, run } = useOnce();
  const [state, setState] = useState<"kept" | "asking" | "retired">(status === "retired" ? "retired" : "kept");
  const [note, setNote] = useState<string | null>(null);
  // Focus follows what replaced the pressed button: the question, the retired line, or Retire this view again.
  const [moved, setMoved] = useState(false);
  const lineRef = useFocusWhen(moved && state === "retired");
  const askRef = useRef<HTMLDivElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const here = useCodeHere();
  useEffect(() => {
    if (!moved) return;
    if (state === "asking") askRef.current?.focus();
    if (state === "kept") openRef.current?.focus();
  }, [state, moved]);

  async function retire() {
    await run(async () => {
      setNote(null);
      const r = await postQuiz("/tutor/api/memory/retire", { memory });
      // changed:false (retired already, in another tab) is retired all the same.
      if (r.ok) return setState("retired");
      setNote(MANAGE_WORDS.failed);
    });
  }

  if (status === null) return null;
  // Deleted by hand (planner 20:38Z 12-09): there is nothing to keep or retire, so the line and no button.
  if (status === "gone") {
    return (
      <p className="tutor-note" data-testid="tutor-view-choice">
        {GRADE_WORDS.goneView}
      </p>
    );
  }
  if (state === "retired") {
    return (
      <p ref={lineRef} tabIndex={-1} className="tutor-note" data-testid="tutor-view-choice">
        {GRADE_WORDS.retiredView}
      </p>
    );
  }
  if (state === "asking") {
    return (
      <div ref={askRef} tabIndex={-1} role="group" aria-labelledby={id} className="tutor-confirm">
        <p id={id} className="tutor-confirm__line">{MANAGE_WORDS.retireLine}</p>
        <div className="tutor-confirm__actions">
          <button type="button" className="button button--primary" onClick={() => void retire()} disabled={busy}>
            {MANAGE_WORDS.retireConfirm}
          </button>
          <button type="button" className="button button--outline" onClick={() => (setNote(null), setState("kept"))} disabled={busy}>
            {MANAGE_WORDS.keep}
          </button>
        </div>
        {note && <p className="tutor-note" role="alert">{note}</p>}
      </div>
    );
  }
  return (
    <div className="tutor-view-kept" data-testid="tutor-view-choice">
      <p className="tutor-quiz__meta">{GRADE_WORDS.viewKept}</p>
      {!archived && (
        <div className="tutor-quiz__actions">
          <button ref={openRef} type="button" className="button button--outline" disabled={!here} onClick={() => (setMoved(true), setState("asking"))}>
            {GRADE_WORDS.retireView}
          </button>
        </div>
      )}
    </div>
  );
}

export function QuizPanel({ quiz, archived = false }: { quiz: QuizShown; archived?: boolean }) {
  const router = useRouter();
  const [answer, setAnswer] = useState("");
  const [confidence, setConfidence] = useState("");
  const answerBox = useRef<HTMLTextAreaElement>(null);
  const confidenceBox = useRef<HTMLInputElement>(null);
  useWordsAlreadyThere(answerBox, setAnswer);
  useWordsAlreadyThere(confidenceBox, setConfidence);
  const [note, setNote] = useState<string | null>(null);
  const [grading, setGrading] = useState(false);
  // A grade the ceilings refuse for a stored answer can't succeed by trying again: Grade it goes (planner 19:43Z, b).
  const [noRetry, setNoRetry] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const { busy, run } = useOnce();
  const here = useCodeHere();

  const dayLink = <Link href={`/days/${quiz.date}`}>{longDate(quiz.date)}</Link>;
  const about =
    quiz.kind === "day" ? (
      quiz.state === "open" ? <>About {longDate(quiz.date)}</> : <>About {dayLink}</>
    ) : quiz.kind === "view" ? (
      <>About one of your saved views</>
    ) : null;

  /** Posts one quiz action; whatever the route stored, the page then reads it again. */
  async function act(path: string, body: Record<string, unknown>, grades: boolean) {
    await run(async () => {
      setNote(null);
      setGrading(grades);
      const r = await postQuiz(path, body);
      setGrading(false);
      if (r.ok) {
        // Stored. An answer the grade didn't follow says why, and the page offers Grade it.
        if (r.data.graded === false) {
          const reason = typeof r.data.reason === "string" ? r.data.reason : null;
          // The database refused the estimate as over the per-request ceiling: trying again can't help either.
          if (grades && reason === "over_call_max") setNoRetry(true);
          setNote(gradeLine({ status: 200, reason, heldUsd: typeof r.data.held_usd === "number" ? r.data.held_usd : null }));
        }
        startRefresh(() => router.refresh());
        return;
      }
      if (r.status === 409 && ["already_answered", "already_graded", "already_skipped", "skipped"].includes(r.reason ?? "")) {
        // Done already, in another tab: the page reads what is stored.
        startRefresh(() => router.refresh());
        return;
      }
      if (grades && r.status === 409 && r.reason === "record_changed") {
        // On an open quiz nothing was stored and Skip still works; on an answered one the page reads the quiz again and
        // shows that it can no longer be graded.
        if (quiz.state === "answered") startRefresh(() => router.refresh());
        setNote(quiz.kind === "view" ? GRADE_WORDS.recordChangedView : GRADE_WORDS.recordChanged);
        return;
      }
      if (grades && quiz.state === "answered" && r.status === 409 && (r.reason === "over_call_max" || r.reason === "conversation_full")) setNoRetry(true);
      setNote(grades ? gradeLine({ status: r.status, reason: r.reason }) : quizRefusalLine(r.status, r.reason));
    });
  }

  function send() {
    const text = answer.trim();
    const c = Number(confidence);
    if (!text || [...text].length > ANSWER_MAX_CHARS || confidence.trim() === "" || !Number.isInteger(c) || c < 0 || c > 100) {
      setNote(QUIZ_WORDS.badAnswer);
      return;
    }
    void act("/tutor/api/quiz/answer", { thread: quiz.thread, answer: text, confidence: c }, true);
  }
  const skip = () => void act("/tutor/api/quiz/skip", { item: quiz.item }, false);

  const disabled = busy || refreshing;
  const skippedLine = quiz.kind === "view" ? QUIZ_WORDS.skippedView : QUIZ_WORDS.skipped;
  return (
    <section className="tutor-quiz" aria-labelledby="tutor-quiz-h" data-testid="tutor-quiz" data-quiz-state={quiz.state}>
      <h2 id="tutor-quiz-h" className="tutor-quiz__h">Quiz</h2>
      {about && <p className="tutor-quiz__about">{about}</p>}
      <div className="tutor-quiz__q" data-testid="tutor-quiz-question">
        <Lines text={quiz.question} />
      </div>
      {quiz.kind === "day" && quiz.state === "open" && <p className="tutor-quiz__hint">{QUIZ_WORDS.hintDay}</p>}

      {quiz.state === "open" && archived && (
        <div className="tutor-quiz__form">
          <p className="tutor-note" data-testid="tutor-quiz-archived">{QUIZ_WORDS.archivedOpen}</p>
          <div className="tutor-quiz__actions">
            <button type="button" className="button button--outline" disabled={disabled || !here} onClick={skip}>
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
            ref={answerBox}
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
            ref={confidenceBox}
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
            <button type="button" className="button button--outline" disabled={disabled || !here} onClick={skip}>
              {QUIZ_WORDS.skip}
            </button>
          </div>
        </form>
      )}

      {quiz.answer && (
        <div className="tutor-quiz__answer" data-testid="tutor-quiz-answer">
          <h3 className="tutor-quiz__sub">Your answer</h3>
          <Lines text={quiz.answer.text} />
          <p className="tutor-quiz__meta">Confidence: {quiz.answer.confidence} out of 100</p>
        </div>
      )}

      {quiz.state === "answered" && !quiz.gradable && (
        // Nothing left to do here: no Grade it, no Skip (the answer is stored) and no Archive (page.tsx).
        <p className="tutor-note" data-testid="tutor-quiz-not-gradable">
          {quiz.kind === "view" ? GRADE_WORDS.recordChangedAnsweredView : GRADE_WORDS.recordChangedAnswered}
        </p>
      )}

      {quiz.state === "answered" && quiz.gradable && (
        <div className="tutor-quiz__form">
          {/* One note, read in order: the answer is safe, why it has no grade yet (after a try here), then the action. */}
          <div className="tutor-note tutor-note--stack">
            <p data-testid="tutor-quiz-note-saved">{QUIZ_WORDS.answered}</p>
            {note && <p role="alert" data-testid="tutor-quiz-note">{note}</p>}
          </div>
          {!archived && !noRetry && (
            <div className="tutor-quiz__actions">
              <button type="button" className="button button--primary" disabled={disabled || !here} onClick={() => void act("/tutor/api/quiz/grade", { thread: quiz.thread }, true)}>
                {GRADE_WORDS.gradeIt}
              </button>
            </div>
          )}
        </div>
      )}

      {quiz.state === "graded" && quiz.grade && (
        <section className="tutor-grade" aria-labelledby="tutor-grade-h" data-testid="tutor-grade">
          <h3 id="tutor-grade-h" className="tutor-quiz__sub">{GRADE_WORDS.heading}</h3>
          <Marks grade={quiz.grade} kind={quiz.kind} confidence={quiz.answer?.confidence ?? null} />
          {quiz.kind === "day" && (
            <p className="tutor-quiz__meta">
              {GRADE_WORDS.dayRecord} {dayLink}
            </p>
          )}
          <Lesson grade={quiz.grade} />
          {quiz.kind === "view" && quiz.memory && (
            <ViewChoice key={quiz.memoryStatus ?? "none"} memory={quiz.memory} status={quiz.memoryStatus} archived={archived} />
          )}
        </section>
      )}

      {quiz.state === "skipped" && <p className="tutor-note" data-testid="tutor-quiz-skipped">{skippedLine}</p>}
      {grading && (
        <p className="tutor-note" role="status" data-testid="tutor-quiz-grading">
          {GRADE_WORDS.grading}
        </p>
      )}
      {note && quiz.state !== "answered" && <p className="tutor-note" role="alert" data-testid="tutor-quiz-note">{note}</p>}
    </section>
  );
}
