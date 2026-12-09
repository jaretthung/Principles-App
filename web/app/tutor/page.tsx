import type { Metadata } from "next";
import { requireReader } from "@/lib/auth";
import { configOrError } from "@/lib/config";
import { TUTOR_LINES, tutorPageState } from "@/lib/tutor/state";

export async function generateMetadata(): Promise<Metadata> {
  return { title: "error" in configOrError() ? "Not set up" : "Tutor" };
}

/** The tutor: questions about the app's data, and quizzes on what you think is going on. The owner's alone. */
export default async function TutorPage() {
  const reader = await requireReader();
  const state = tutorPageState(process.env, {
    fixtures: reader.kind === "fixtures",
    owner: reader.kind === "user" && reader.access === "owner",
  });
  return (
    <div className="tutor" data-testid="tutor" data-state={state}>
      <h1>Tutor</h1>
      {state === "ready"
        ? <p>Ask about the briefs, or take a quiz on what you think is going on in the markets.</p>
        : <p className="quiet-line" data-testid="tutor-unavailable">{TUTOR_LINES[state]}</p>}
    </div>
  );
}
