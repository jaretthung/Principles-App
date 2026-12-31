"use client";
/**
 * The tutor's conversation: the stored messages the server read, then the turn in flight, streamed from
 * POST /tutor/api/turn. When a turn ends the page re-reads from the server, which is always the record; the streamed
 * text is only a preview of it. React text only: answers go through TutorAnswer, the owner's words are plain text.
 *
 * Keyboard: Enter adds a line, Ctrl+Enter or ⌘+Enter sends; Send and Stop are real buttons. Focus stays in the
 * composer. A polite live region says only "Tutor is answering…", then "Answer ready" or the stopped line; tokens are
 * not announced.
 *
 * What a send puts back (planner s1, 12-09). The server never aborts for the owner: once the POST reaches the route
 * the owner's message is usually stored and the turn paid for, and it runs to the end. So the words go back in the box
 * only when the route answered with a refusal it sends before writing anything (NOTHING_STORED). After a Stop, a lost
 * connection or any other reply the words stay out of the box, shown as the owner's message, with a Reload that
 * re-reads the conversation: sending them again would store a second message and pay for a second answer.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { UndoSave } from "@/components/TutorActions";
import { TutorAnswer } from "@/components/TutorAnswer";
import { useCodeHere, useWordsAlreadyThere } from "@/lib/arrival";
import { mediumDate } from "@/lib/format";
import {
  CHAT_WORDS,
  endLine,
  LineSplitter,
  MANAGE_WORDS,
  NOTHING_STORED,
  readLine,
  refusalLine,
  shownTime,
  type ShownMessage,
} from "@/lib/tutor/chat-view";
import { SPEND_WORDS } from "@/lib/tutor/spend";

export interface TutorChatProps {
  threadId: string | null;
  messages: ShownMessage[];
  archived: boolean;
  /** A new conversation about this day. */
  day: string | null;
  /** The open quiz's conversation, while a quiz waits. */
  quizThread: string | null;
}

type Saved = { id: string; kind: string; text: string };
/** held: kept on screen until the owner reloads, because no reply said what was stored. */
type Pending = { you: string; tutor: string; streaming: boolean; held?: boolean };

const MAX_CHARS = 8_000;
const STARTERS = [
  "What moved markets on the latest day, and what did the app record as the cause?",
  "How does a hotter inflation print usually reach the 2-year yield and the dollar?",
  "Which of my principles fit the latest day's moves?",
];

const dayLabel = (iso: string) => mediumDate(iso);

function YourWords({ text }: { text: string }) {
  return (
    <div className="tutor-you__text">
      {text.split(/\n{2,}/).map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </div>
  );
}

function Message({ m }: { m: { who: "you" | "tutor"; text: string; at?: string } }) {
  const you = m.who === "you";
  return (
    <article className={`tutor-msg tutor-msg--${m.who}`} aria-label={you ? "You" : "Tutor"}>
      <header className="tutor-msg__head">
        <span className="tutor-msg__who">{you ? "You" : "Tutor"}</span>
        {m.at && <time dateTime={m.at} suppressHydrationWarning>{shownTime(m.at)}</time>}
      </header>
      {you ? <YourWords text={m.text} /> : <TutorAnswer text={m.text} labels={{ day: dayLabel }} />}
    </article>
  );
}

export function TutorChat({ threadId, messages, archived, day, quizThread }: TutorChatProps) {
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [note, setNote] = useState<string | null>(null);
  // The note offers Reload: what was stored is unknown, and a re-read is the way to see it.
  const [reload, setReload] = useState(false);
  const [live, setLive] = useState("");
  const [refreshing, startRefresh] = useTransition();
  const thread = useRef<string | null>(threadId);
  const abort = useRef<AbortController | null>(null);
  // Set from the first press until the turn ends: state from this render can't stop a second press in the same tick.
  const inFlight = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useWordsAlreadyThere(box, setDraft);
  const here = useCodeHere();

  // Opening another conversation clears this one's draft and notes. A thread the turn in flight just created is the
  // same conversation, so its saved cards and closing line stay.
  useEffect(() => {
    if (threadId === thread.current) return;
    thread.current = threadId;
    setDraft("");
    setPending(null);
    setSaved([]);
    setNote(null);
    setReload(false);
    setLive("");
  }, [threadId]);
  // Once the re-read after a turn has landed, the stored messages hold the turn: drop its preview. A held preview
  // waits for the owner's Reload.
  useEffect(() => {
    if (!refreshing && pending && !pending.streaming && !pending.held) setPending(null);
  }, [refreshing, pending]);

  const streaming = pending?.streaming === true;
  const isNew = threadId === null;

  async function send() {
    const text = draft.trim();
    if (!text || streaming || refreshing || inFlight.current) return;
    inFlight.current = true;
    const ctl = new AbortController();
    abort.current = ctl;
    setPending({ you: text, tutor: "", streaming: true });
    setSaved([]);
    setNote(null);
    setReload(false);
    setDraft("");
    setLive(CHAT_WORDS.answering);

    const finish = (line: string | null, liveWord: string, offerReload = false) => {
      setNote(line);
      setReload(offerReload);
      setLive(liveWord);
      setPending((p) => (p ? { ...p, streaming: false } : p));
      abort.current = null;
      inFlight.current = false;
      const id = thread.current;
      startRefresh(() => {
        if (id && id !== threadId) router.replace(`/tutor?thread=${id}`, { scroll: false });
        else router.refresh();
      });
    };

    let res: Response;
    try {
      res = await fetch("/tutor/api/turn", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, ...(thread.current ? { thread: thread.current } : {}), ...(isNew && day ? { day } : {}) }),
        signal: ctl.signal,
      });
    } catch {
      // No reply at all: the request may well have reached the route, which then stores the message and answers it
      // whatever happens here. The words stay out of the box, shown as sent, until the owner reloads.
      const line = ctl.signal.aborted ? CHAT_WORDS.stoppedMayFinish : CHAT_WORDS.unsure;
      setPending({ you: text, tutor: "", streaming: false, held: true });
      setNote(line);
      setReload(true);
      setLive(line);
      abort.current = null;
      inFlight.current = false;
      return;
    }
    if (!res.ok || !res.body) {
      let reason: string | null = null;
      try {
        const b: unknown = await res.json();
        if (b && typeof b === "object" && typeof (b as { reason?: unknown }).reason === "string") reason = (b as { reason: string }).reason;
      } catch {
        // no body
      }
      const line = refusalLine(res.status, reason);
      if (NOTHING_STORED.has(res.status)) {
        // The route said no before writing anything: the words are the owner's to send again.
        setPending(null);
        setDraft(text);
        setReload(false);
        setLive("");
      } else {
        setPending({ you: text, tutor: "", streaming: false, held: true });
        setReload(true);
        setLive(line);
      }
      setNote(line);
      abort.current = null;
      inFlight.current = false;
      if (res.status === 409) startRefresh(() => router.refresh());
      return;
    }

    const lines = new LineSplitter();
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    let ended: string | null | undefined;
    const take = (raw: string) => {
      const l = readLine(raw);
      if (!l) return;
      if (l.type === "thread") thread.current = l.thread;
      else if (l.type === "text") setPending((p) => (p ? { ...p, tutor: p.tutor + l.text } : p));
      else if (l.type === "saved") setSaved((s) => [...s, l.memory]);
      else ended = endLine(l.end);
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const raw of lines.push(decoder.decode(value, { stream: true }))) take(raw);
      }
      for (const raw of lines.flush()) take(raw);
    } catch {
      if (ctl.signal.aborted) return finish(CHAT_WORDS.stoppedMayFinish, CHAT_WORDS.stoppedMayFinish, true);
      return finish(CHAT_WORDS.lost, "", true);
    }
    if (ended === undefined) {
      return ctl.signal.aborted
        ? finish(CHAT_WORDS.stoppedMayFinish, CHAT_WORDS.stoppedMayFinish, true)
        : finish(CHAT_WORDS.lost, "", true);
    }
    finish(ended, ended === CHAT_WORDS.stopped ? "Stopped" : CHAT_WORDS.ready);
  }

  const shown: { key: string; m: { who: "you" | "tutor"; text: string; at?: string } }[] = messages.map((m) => ({ key: m.id, m }));
  if (pending) {
    shown.push({ key: "pending-you", m: { who: "you", text: pending.you } });
    if (pending.tutor) shown.push({ key: "pending-tutor", m: { who: "tutor", text: pending.tutor } });
  }

  const locked = quizThread !== null && quizThread !== threadId;
  const quizHere = quizThread !== null && quizThread === threadId;

  return (
    <section className="tutor-thread" aria-label="Conversation">
      {shown.length === 0 ? (
        <div className="tutor-empty">
          <p>
            Ask about a day, a move or a principle. The tutor answers from what the app recorded, keeps general
            explanations apart, and says where the data stops.
          </p>
          {!archived && !locked && (
            <>
              <p className="tutor-empty__label" id="tutor-starters">Start from one of these, or write your own:</p>
              <ul className="tutor-starters" aria-labelledby="tutor-starters">
                {STARTERS.map((s) => (
                  <li key={s}>
                    <button type="button" className="tutor-starter" disabled={!here} onClick={() => { setDraft(s); box.current?.focus(); }}>
                      {s}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : (
        <div className="tutor-msgs">
          {shown.map(({ key, m }) => (
            <Message key={key} m={m} />
          ))}
          {streaming && !pending?.tutor && <p className="tutor-wait" aria-hidden="true">Tutor is answering…</p>}
        </div>
      )}

      {saved.length > 0 && (
        <ul className="tutor-saved" aria-label="Saved this turn">
          {saved.map((s) => (
            <li key={s.id} className="tutor-saved__item">
              <span className="tutor-saved__what">{MANAGE_WORDS.savedAs[s.kind] ?? MANAGE_WORDS.savedOther}</span> {s.text} <UndoSave memory={s.id} />
            </li>
          ))}
        </ul>
      )}
      {note && (
        <div className="tutor-note tutor-note--reload">
          <p data-testid="tutor-note">{note}</p>
          {reload && (
            <button
              type="button"
              className="button button--outline tutor-note__reload"
              disabled={refreshing}
              onClick={() => {
                // A re-read only: never a request to the turn route. Once it lands the stored messages replace the
                // held preview.
                setPending((p) => (p ? { ...p, held: false } : p));
                startRefresh(() => router.refresh());
              }}
            >
              Reload
            </button>
          )}
        </div>
      )}

      <p className="visually-hidden" role="status" aria-live="polite">{live}</p>

      {archived ? (
        <p className="tutor-closed" data-testid="tutor-archived">
          {CHAT_WORDS.archived} <Link href="/tutor" prefetch={false}>Start a new conversation</Link>
        </p>
      ) : locked || quizHere ? (
        <p className="tutor-closed" data-testid="tutor-quiz-lock">
          {SPEND_WORDS.quizOpen}{" "}
          {locked && <Link href={`/tutor?thread=${quizThread}`} prefetch={false}>Go to the quiz</Link>}
        </p>
      ) : (
        <form
          className="tutor-composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          {isNew && day && (
            <p className="tutor-about" data-testid="tutor-about">
              This conversation is about <Link href={`/days/${day}`}>{dayLabel(day)}</Link>.
            </p>
          )}
          <label htmlFor="tutor-text" className="tutor-composer__label">Ask about the markets or a day</label>
          <textarea
            id="tutor-text"
            ref={box}
            name="text"
            rows={3}
            maxLength={MAX_CHARS}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void send();
              }
            }}
            aria-describedby="tutor-keys"
          />
          <div className="tutor-composer__bar">
            <p id="tutor-keys" className="tutor-composer__hint">Ctrl+Enter or ⌘+Enter sends.</p>
            {/* Two elements, never one whose type flips: Stop can end the request at once (before any reply), and
                if React then turned the clicked element back into Send (a submit button) before the browser acted on
                the click, the click would submit the form and send the stopped message again. The keys keep them
                apart, and preventDefault cancels whatever the click would do beyond stopping. */}
            {streaming ? (
              <button
                key="stop"
                type="button"
                className="button button--outline"
                onClick={(e) => {
                  e.preventDefault();
                  abort.current?.abort();
                }}
              >
                Stop
              </button>
            ) : (
              <button key="send" type="submit" className="button button--primary" disabled={!draft.trim() || refreshing}>
                Send
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
