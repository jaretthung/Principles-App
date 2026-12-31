import type { Metadata } from "next";
import Link from "next/link";
import { forReader } from "@/components/ForReader";
import { QuizPanel } from "@/components/QuizPanel";
import { QuizStart } from "@/components/QuizStart";
import { ConfirmAction } from "@/components/TutorActions";
import { TutorChat } from "@/components/TutorChat";
import { requireReader } from "@/lib/auth";
import { getBrief } from "@/lib/briefs";
import { configOrError } from "@/lib/config";
import { mediumDate } from "@/lib/format";
import { MANAGE_WORDS } from "@/lib/tutor/chat-view";
import { GRADE_WORDS } from "@/lib/tutor/grade-words";
import { NOT_SET_UP, NOT_SET_UP_LINE, readTutorView, type ThreadItem } from "@/lib/tutor/page-data";
import { isStoredDay } from "@/lib/tutor/stored-day";
import { tutorLine, tutorOffReason, tutorPageState } from "@/lib/tutor/state";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: "error" in configOrError() ? "Not set up" : "Tutor" };
}

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);

function ThreadList({ threads, current }: { threads: ThreadItem[]; current: string | null }) {
  return (
    <nav className="tutor-list" aria-labelledby="tutor-list-h">
      <h2 id="tutor-list-h" className="tutor-list__h">Conversations</h2>
      <Link href="/tutor" prefetch={false} className="button button--outline tutor-list__new" aria-current={current === null ? "page" : undefined}>
        New conversation
      </Link>
      {threads.length === 0 ? (
        <p className="quiet-line">None yet.</p>
      ) : (
        <ul className="tutor-list__items">
          {threads.map((t) => (
            <li key={t.id}>
              <Link href={`/tutor?thread=${t.id}`} prefetch={false} className="tutor-list__link" aria-current={t.id === current ? "page" : undefined}>
                <span className="tutor-list__title">{t.title}</span>
                <span className="tutor-list__meta">
                  <time dateTime={t.created_at}>{mediumDate(t.created_at)}</time>
                  {t.archived && <span className="tutor-list__archived">Archived</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="tutor-list__memory">
        <Link href="/tutor/memory" prefetch={false}>What the tutor remembers</Link>
      </p>
    </nav>
  );
}

/** The tutor: questions about the app's data, and quizzes on what you think is going on. The owner's alone. */
async function TutorPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const reader = await requireReader();
  const state = tutorPageState(process.env, {
    fixtures: reader.kind === "fixtures",
    owner: reader.kind === "user" && reader.access === "owner",
  });
  if (state !== "ready") {
    return (
      <div className="tutor" data-testid="tutor" data-state={state} data-off={state === "off" ? tutorOffReason(process.env) : undefined}>
        <h1>Tutor</h1>
        <p className="quiet-line" data-testid="tutor-unavailable">{tutorLine(state, process.env)}</p>
      </div>
    );
  }

  const ask = await searchParams;
  const { createClient } = await import("@/lib/supabase/server");
  const { supabaseStore } = await import("@/lib/tutor/supabase-store");
  const view = await readTutorView(supabaseStore(await createClient()), { thread: one(ask.thread), day: one(ask.day) }, { brief: getBrief });
  if (view === NOT_SET_UP) {
    return (
      <div className="tutor" data-testid="tutor" data-state={NOT_SET_UP}>
        <h1>Tutor</h1>
        <p className="quiet-line" data-testid="tutor-unavailable">{NOT_SET_UP_LINE}</p>
      </div>
    );
  }
  if (!view) {
    return (
      <div className="tutor" data-testid="tutor" data-state="unread">
        <h1>Tutor</h1>
        <p className="quiet-line" data-testid="tutor-unavailable">The app couldn’t read your conversations just now. Reload to try again.</p>
      </div>
    );
  }

  // ?day= is untrusted: readTutorView keeps only a real calendar date, and a day is the conversation's subject only if
  // the app has a brief for it, written or not (the day page offers "Ask about this day" on both). Anything else is a
  // plain new conversation. One read of one row, only when ?day= is a real date.
  const day = view.day && (await storedOrNot(view.day)) ? view.day : null;
  const current = view.current;
  return (
    <div className="tutor tutor--ready wide" data-testid="tutor" data-state="ready">
      <div className="tutor__head">
        <h1>Tutor</h1>
        <p className="tutor__lede">Ask about the briefs, or take a quiz on what you think is going on in the markets.</p>
        <QuizStart openThread={view.quizThread !== current?.id ? view.quizThread : null} hidden={view.quizThread !== null && view.quizThread === current?.id} />
      </div>
      <div className="tutor__layout">
        <div className="tutor__main">
          {view.missing && <p className="tutor-note" data-testid="tutor-missing">That conversation isn’t here. Start a new one.</p>}
          {view.quiz ? (
            <QuizPanel key={view.quiz.item} quiz={view.quiz} archived={current?.archived ?? false} />
          ) : (
            <TutorChat
              threadId={current?.id ?? null}
              messages={current?.messages ?? []}
              archived={current?.archived ?? false}
              day={day}
              quizThread={view.quizThread}
            />
          )}
          {/* A conversation with nothing still to happen in it can be archived: not an open or ungraded quiz,
              whose answer or grade still needs the thread. */}
          {current && !current.archived && (!view.quiz || view.quiz.state === "skipped" || view.quiz.state === "graded") && (
            <div className="tutor-archive" data-testid="tutor-archive">
              <ConfirmAction
                label={MANAGE_WORDS.archive}
                line={MANAGE_WORDS.archiveLine}
                confirm={MANAGE_WORDS.archiveConfirm}
                path="/tutor/api/thread/archive"
                body={{ thread: current.id }}
              />
            </div>
          )}
          {/* An answered quiz that can still be graded keeps its conversation until it is: say why Archive isn't here.
              One that can no longer be graded stays in the list for good, with neither (planner 19:43Z 12-09, c). */}
          {current && !current.archived && view.quiz?.state === "answered" && view.quiz.gradable && (
            <p className="tutor-archive tutor-archive--held quiet-line" data-testid="tutor-archive-held">{GRADE_WORDS.gradeBeforeArchive}</p>
          )}
        </div>
        <ThreadList threads={view.threads} current={current?.id ?? null} />
      </div>
    </div>
  );
}

export default forReader(TutorPage);

/** Whether the app has a brief for this date; a failed read counts as no, so the page still renders. */
async function storedOrNot(date: string): Promise<boolean> {
  try {
    return await isStoredDay(date);
  } catch {
    return false;
  }
}
