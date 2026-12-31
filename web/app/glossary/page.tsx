import type { Metadata } from "next";
import { forReader } from "@/components/ForReader";
import { PAGE_NAMES, glossaryEntries } from "@/lib/glossary";

export const metadata: Metadata = { title: "Terms" };

/**
 * Every term the pages use, each in its one wording: the same sentences a term's popover shows. Words only, so it
 * reads nothing and needs no sign-in.
 */
function GlossaryPage() {
  const entries = glossaryEntries();
  return (
    <div className="glossary">
      <h1>Terms</h1>
      <p className="lede">What each term on these pages means, in one sentence, and how to read it.</p>
      <dl className="glossary__list">
        {entries.map((e) => (
          <div key={e.id} id={e.id} className="glossary__entry" data-testid={`glossary-${e.id}`}>
            <dt>
              {e.name}
              {e.aliases?.length ? <span className="glossary__alias"> (also {e.aliases.join(", ")})</span> : null}
            </dt>
            <dd>
              <p>{e.short}</p>
              {e.read && <p className="glossary__read">{e.read}</p>}
              <p className="glossary__on">
                Used on{" "}
                {e.on.map((p, i) => (
                  <span key={p}>{i > 0 ? (i === e.on.length - 1 ? " and " : ", ") : ""}<a href={PAGE_NAMES[p].href}>{PAGE_NAMES[p].name}</a></span>
                ))}
              </p>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export default forReader(GlossaryPage);
