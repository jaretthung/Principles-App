import { Term } from "./Term";

/**
 * What "its usual daily swing" is: the same two sentences in every section that sets a move against it. `paths` is for
 * the past cases' chart, several paths with a day of their own each. `plain` leaves out the glossary's button, for the
 * practice reply: nothing on that screen is pressed but its links to other days.
 */
export function SwingWords({ paths = false, plain = false }: { paths?: boolean; plain?: boolean }) {
  return (
    <>
      {paths ? "Each path’s" : "Its"} {plain ? "usual daily swing" : <Term id="usual-daily-swing">usual daily swing</Term>} is worked out from{" "}
      {paths ? "the year before its own day" : "its past year"}. Over many years, about two days in three stay within it.
    </>
  );
}

export function SwingNote(p: { paths?: boolean; plain?: boolean }) {
  return <p className="footnote" data-testid="swing-note"><SwingWords {...p} /></p>;
}
