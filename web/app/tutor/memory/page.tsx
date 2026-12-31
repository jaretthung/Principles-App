import type { Metadata } from "next";
import Link from "next/link";
import { forReader } from "@/components/ForReader";
import { ConfirmAction } from "@/components/TutorActions";
import { requireReader } from "@/lib/auth";
import { configOrError } from "@/lib/config";
import { mediumDate } from "@/lib/format";
import { MANAGE_WORDS } from "@/lib/tutor/chat-view";
import { MEMORY_KINDS, RECALL_MAX, type MemoryKind, type MemoryRow } from "@/lib/tutor/db";
import { NOT_SET_UP, NOT_SET_UP_LINE, readMemories } from "@/lib/tutor/page-data";
import { tutorLine, tutorOffReason, tutorPageState } from "@/lib/tutor/state";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: "error" in configOrError() ? "Not set up" : "What the tutor remembers" };
}

const GROUPS: Record<MemoryKind, { h: string; about?: string }> = {
  view: { h: "Your views", about: "In your own words. Quiz me asks about a view once its check-by date comes, and about once a month after that while you keep it." },
  lesson: { h: "Lessons you kept" },
  profile: { h: "About you", about: "In your own words." },
};

/** Short enough to name one memory on its Retire button for a screen reader. */
const shortName = (t: string) => ([...t].length > 60 ? `${[...t].slice(0, 59).join("")}…` : t);

function Memory({ m }: { m: MemoryRow }) {
  return (
    <li className="tutor-mem" data-testid="tutor-mem">
      <p className="tutor-mem__text">{m.text}</p>
      {m.change_my_mind && <p className="tutor-mem__meta">You’d change your mind if: {m.change_my_mind}</p>}
      <p className="tutor-mem__meta">
        {m.check_by && <>Check by {mediumDate(m.check_by)}. </>}
        Saved <time dateTime={m.created_at}>{mediumDate(m.created_at)}</time>.
      </p>
      <ConfirmAction
        label={MANAGE_WORDS.retire}
        line={MANAGE_WORDS.retireLine}
        confirm={MANAGE_WORDS.retireConfirm}
        path="/tutor/api/memory/retire"
        body={{ memory: m.id }}
        name={shortName(m.text)}
      />
    </li>
  );
}

/** What the tutor remembers: the owner's saved views, kept lessons and notes about them, each retirable. */
async function TutorMemoryPage() {
  const reader = await requireReader();
  const state = tutorPageState(process.env, {
    fixtures: reader.kind === "fixtures",
    owner: reader.kind === "user" && reader.access === "owner",
  });
  if (state !== "ready") {
    return (
      <div className="tutor" data-testid="tutor-memory" data-state={state} data-off={state === "off" ? tutorOffReason(process.env) : undefined}>
        <h1>What the tutor remembers</h1>
        <p className="quiet-line" data-testid="tutor-unavailable">{tutorLine(state, process.env)}</p>
      </div>
    );
  }

  const { createClient } = await import("@/lib/supabase/server");
  const { supabaseStore } = await import("@/lib/tutor/supabase-store");
  let memories: MemoryRow[] | typeof NOT_SET_UP | null;
  try {
    memories = await readMemories(supabaseStore(await createClient()));
  } catch {
    memories = null;
  }
  if (memories === NOT_SET_UP) {
    return (
      <div className="tutor tutor-memory" data-testid="tutor-memory" data-state={NOT_SET_UP}>
        <p className="tutor-memory__back">
          <Link href="/tutor" prefetch={false}>Back to the tutor</Link>
        </p>
        <h1>What the tutor remembers</h1>
        <p className="quiet-line" data-testid="tutor-unavailable">{NOT_SET_UP_LINE}</p>
      </div>
    );
  }

  return (
    <div className="tutor tutor-memory" data-testid="tutor-memory" data-state={memories ? "ready" : "unread"}>
      <p className="tutor-memory__back">
        <Link href="/tutor" prefetch={false}>Back to the tutor</Link>
      </p>
      <h1>What the tutor remembers</h1>
      <p className="tutor__lede">The tutor uses these when it answers. Retire one and it stops using it.</p>
      {memories === null ? (
        <p className="quiet-line" data-testid="tutor-unavailable">The app couldn’t read what the tutor remembers just now. Reload to try again.</p>
      ) : memories.length === 0 ? (
        <p className="quiet-line" data-testid="tutor-memory-empty">
          Nothing yet. When you ask the tutor to remember something you said, it shows here.
        </p>
      ) : (
        <>
          {MEMORY_KINDS.map((k) => {
            const rows = memories.filter((m) => m.kind === k);
            if (rows.length === 0) return null;
            return (
              <section key={k} className="tutor-memory__group" aria-labelledby={`tutor-mem-${k}`}>
                <h2 id={`tutor-mem-${k}`}>{GROUPS[k].h}</h2>
                {GROUPS[k].about && <p className="tutor-memory__about">{GROUPS[k].about}</p>}
                <ul className="tutor-mem__list">
                  {rows.map((m) => (
                    <Memory key={m.id} m={m} />
                  ))}
                </ul>
              </section>
            );
          })}
          {memories.length >= RECALL_MAX && <p className="quiet-line">The newest {RECALL_MAX} are shown.</p>}
        </>
      )}
    </div>
  );
}

export default forReader(TutorMemoryPage);
