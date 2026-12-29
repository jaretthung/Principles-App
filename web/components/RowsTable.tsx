import type { CSSProperties, ReactNode } from "react";
import { ScrollBox } from "./ScrollBox";

/** A column: its words, how they are shown where that is more than the words, and a class for its head and cells. */
export type Head = string | { label: string; shown?: ReactNode; className?: string };
/** A cell that is no plain figure: words in place of one, over every column of the row when `all`. */
export interface WordsCell { words: ReactNode; all?: boolean; className?: string; testId?: string }
export interface Row { key: string; name: ReactNode; cells: (string | WordsCell)[]; feature?: string }

const headOf = (h: Head) => (typeof h === "string" ? { label: h, shown: h, className: undefined } : { shown: h.label, ...h });

/**
 * A table of a few named rows, each with its figures. Where large text leaves a phone no room for the columns side by
 * side, every row becomes a block instead (app/globals.css, .rows): its name, then a line per figure with the column's
 * name before it. That name is printed from `data-label`, the head's own words, and the roles are written out: a table
 * laid out as blocks is otherwise no table to a screen reader. So no figure has to be scrolled to, and none can stand
 * with its sign or its first digit out of sight. The head is hidden there: put no control in it that a phone shows.
 */
export function RowsTable({ caption, captionShown = false, heads, rows, className, testId, nameLabel = false, region, labelledBy, room = "17rem" }: {
  caption?: string;
  captionShown?: boolean;
  /** The names' column first, then one per figure. */
  heads: Head[];
  rows: Row[];
  className?: string;
  testId?: string;
  /** The names mean nothing without their column's head ("−5" is a session): a block prints it before each. */
  nameLabel?: boolean;
  /** The table's region by name, a box that scrolls should its columns ever need more room than they have. */
  region?: string;
  /** Or the same region where a heading names it already, by that heading's id: the table is named by it too. */
  labelledBy?: string;
  /**
   * With less than this its rows are blocks: what its columns need, and no more than a 320px phone gives it at the usual
   * text size.
   */
  room?: string;
}) {
  const cols = heads.map(headOf);
  const table = (
    <table className={className} role="table" aria-labelledby={labelledBy} data-testid={testId}>
      {caption && <caption className={captionShown ? undefined : "visually-hidden"}>{caption}</caption>}
      <thead role="rowgroup">
        <tr role="row">
          {cols.map((h, i) => <th key={h.label} scope="col" role="columnheader" className={i > 0 ? h.className ?? "n" : undefined}>{h.shown}</th>)}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map((r) => (
          <tr key={r.key} role="row" data-feature={r.feature}>
            <th scope="row" role="rowheader" data-label={nameLabel ? cols[0]!.label : undefined}>{r.name}</th>
            {r.cells.map((c, i) => {
              const { label, className: col = "n" } = cols[i + 1]!;
              return typeof c === "string"
                ? <td key={i} role="cell" className={col.split(" ").includes("n") ? `${col} num` : col} data-label={label}>{c}</td>
                : <td key={i} role="cell" className={c.className} colSpan={c.all ? cols.length - 1 : undefined} data-label={c.all ? undefined : label} data-testid={c.testId}>{c.words}</td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
  return region || labelledBy ? <ScrollBox label={region} labelledBy={labelledBy} rows={room} fit>{table}</ScrollBox> : <div className="rows" style={{ "--rows-at": room } as CSSProperties}>{table}</div>;
}
