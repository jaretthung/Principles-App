import type { ReactNode } from "react";

/**
 * A table of a few named rows, each with its figures. Where large text leaves a phone no room for the columns side by
 * side, every row becomes a block instead (app/globals.css, .rows): its name, then a line per figure with the column's
 * name before it. That name is printed from `data-label`, the head's own words, and the roles are written out: a table
 * laid out as blocks is otherwise no table to a screen reader.
 */
export function RowsTable({ caption, heads, rows, className, testId, nameLabel = false }: {
  caption: string;
  /** The names' column first, then one per figure. */
  heads: string[];
  rows: { key: string; name: ReactNode; cells: string[] }[];
  className?: string;
  testId?: string;
  /** The names mean nothing without their column's head ("−5" is a session): a block prints it before each. */
  nameLabel?: boolean;
}) {
  return (
    <div className="rows">
      <table className={className} role="table" data-testid={testId}>
        <caption className="visually-hidden">{caption}</caption>
        <thead role="rowgroup">
          <tr role="row">
            {heads.map((h, i) => <th key={h} scope="col" role="columnheader" className={i > 0 ? "n" : undefined}>{h}</th>)}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((r) => (
            <tr key={r.key} role="row">
              <th scope="row" role="rowheader" data-label={nameLabel ? heads[0] : undefined}>{r.name}</th>
              {r.cells.map((c, i) => <td key={i} role="cell" className="n num" data-label={heads[i + 1]}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
