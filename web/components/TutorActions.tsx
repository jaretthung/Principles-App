"use client";
/**
 * The owner's one-way changes. Undo on a save card retires that memory at once: it was saved a moment ago, so
 * undoing it needs no second step. Retire (memory page) and Archive (a conversation) can't be undone, so each asks
 * first, in the page, with the consequence in words; focus moves to the question and back to the button on Keep it.
 * A reply of changed:false (done already, in another tab) is treated as done; the page then reads what is stored.
 * Retire and Archive are in the server's page, so they are greyed until the page's code is there to hear a press. Undo
 * only ever stands under an answer the code itself has just shown.
 */
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useCodeHere } from "@/lib/arrival";
import { MANAGE_WORDS, manageRefusalLine, postQuiz } from "@/lib/tutor/chat-view";

export function UndoSave({ memory }: { memory: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [note, setNote] = useState<string | null>(null);
  const doneRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (state === "done") doneRef.current?.focus();
  }, [state]);

  async function undo() {
    if (state !== "idle") return;
    setState("busy");
    setNote(null);
    const r = await postQuiz("/tutor/api/memory/retire", { memory });
    if (r.ok) return setState("done");
    setState("idle");
    setNote(manageRefusalLine(r.status, r.reason));
  }

  if (state === "done") {
    return (
      <span ref={doneRef} tabIndex={-1} className="tutor-saved__undone" data-testid="tutor-undone">
        {MANAGE_WORDS.undone}
      </span>
    );
  }
  return (
    <>
      <button type="button" className="button button--quiet tutor-saved__undo" onClick={undo} disabled={state === "busy"}>
        {MANAGE_WORDS.undo}
      </button>
      {note && <span className="tutor-saved__note" role="alert">{note}</span>}
    </>
  );
}

export function ConfirmAction({
  label,
  line,
  confirm,
  path,
  body,
  name,
}: {
  label: string;
  line: string;
  confirm: string;
  path: string;
  body: Record<string, string>;
  /** Names the thing acted on, for a screen reader, where the button alone would be ambiguous (one Retire per memory). */
  name?: string;
}) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const askRef = useRef<HTMLDivElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const here = useCodeHere();
  const id = useId();

  useEffect(() => {
    if (asking) askRef.current?.focus();
    else if (returnFocus.current) {
      returnFocus.current = false;
      openRef.current?.focus();
    }
  }, [asking]);

  async function go() {
    if (busy) return;
    setBusy(true);
    setNote(null);
    const r = await postQuiz(path, body);
    setBusy(false);
    if (r.ok) {
      startRefresh(() => router.refresh());
      return;
    }
    setNote(manageRefusalLine(r.status, r.reason));
  }

  if (!asking) {
    return (
      <button ref={openRef} type="button" className="button button--outline tutor-confirm__open" disabled={!here} onClick={() => setAsking(true)} aria-label={name ? `${label}: ${name}` : undefined}>
        {label}
      </button>
    );
  }
  return (
    <div ref={askRef} tabIndex={-1} role="group" aria-labelledby={id} className="tutor-confirm">
      <p id={id} className="tutor-confirm__line">{line}</p>
      <div className="tutor-confirm__actions">
        <button type="button" className="button button--primary" onClick={go} disabled={busy || refreshing}>
          {confirm}
        </button>
        <button
          type="button"
          className="button button--outline"
          disabled={busy || refreshing}
          onClick={() => {
            returnFocus.current = true;
            setNote(null);
            setAsking(false);
          }}
        >
          {MANAGE_WORDS.keep}
        </button>
      </div>
      {note && <p className="tutor-note" role="alert">{note}</p>}
    </div>
  );
}
