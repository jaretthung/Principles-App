/**
 * The tutor on a day page, for the owner only: what to show is decided on the server (lib/tutor/day-offer.ts), so
 * nothing here renders for an invited reader, the guest, or where the tutor isn't on.
 *   DayQuiz  above the brief's story: a quiz is worth taking before reading the answer to it
 *   DayAsk   after the story, where questions about it come up
 * Their links are never prefetched: a GET under /tutor only reads, but it reads the owner's conversations.
 */
import Link from "next/link";
import { QuizStart } from "@/components/QuizStart";
import { DAY_TUTOR_WORDS, QUIZ_WORDS } from "@/lib/tutor/chat-view";
import type { DayQuizOffer } from "@/lib/tutor/day-offer";

export function DayQuiz({ date, quiz }: { date: string; quiz: DayQuizOffer | null }) {
  if (!quiz) return null;
  if (quiz.state === "open") {
    return (
      <p className="day-quiz" data-testid="day-quiz" data-quiz-offer="open">
        <span>{DAY_TUTOR_WORDS.quizOpen}</span>{" "}
        <Link href={`/tutor?thread=${quiz.thread}`} prefetch={false}>{QUIZ_WORDS.goTo}</Link>
      </p>
    );
  }
  return (
    <div className="day-quiz" data-testid="day-quiz" data-quiz-offer="offer">
      <QuizStart openThread={null} day={date} label={DAY_TUTOR_WORDS.quiz} hintId="day-quiz-hint" />
      <p className="day-quiz__hint" id="day-quiz-hint">{DAY_TUTOR_WORDS.quizHint}</p>
    </div>
  );
}

export function DayAsk({ href }: { href: string }) {
  return (
    <p className="day-ask" data-testid="day-ask">
      <Link href={href} prefetch={false} className="button button--outline">{DAY_TUTOR_WORDS.ask}</Link>
    </p>
  );
}
