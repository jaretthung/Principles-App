import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RowsTable } from "@/components/RowsTable";

describe("a table of named rows", () => {
  const html = renderToStaticMarkup(
    <RowsTable caption="The numbers" heads={["Series", "First print", "Previous"]} rows={[
      { key: "a", name: "Payrolls", cells: ["1", "2"] },
      { key: "b", name: "Unemployment", cells: ["3", "n/a"] },
    ]} />,
  );
  const all = (tag: string) => [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>`, "g"))].map((m) => m[0]);

  it("each figure carries its own column's name, in the head's words", () => {
    const heads = [...html.matchAll(/<th scope="col"[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(heads).toEqual(["Series", "First print", "Previous"]);
    const cells = [...html.matchAll(/<td[^>]*data-label="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]]);
    expect(cells).toEqual([["First print", "1"], ["Previous", "2"], ["First print", "3"], ["Previous", "n/a"]]);
  });

  it("says what each part is, for when it is laid out as blocks", () => {
    const roles = { table: "table", thead: "rowgroup", tbody: "rowgroup", tr: "row", td: "cell" };
    for (const [tag, role] of Object.entries(roles)) for (const one of all(tag)) expect(one).toContain(`role="${role}"`);
    expect(all("th").filter((t) => t.includes('role="columnheader"'))).toHaveLength(3);
    expect(all("th").filter((t) => t.includes('role="rowheader"'))).toHaveLength(2);
  });

  it("words in place of a figure carry their column's name too; words over every column carry none", () => {
    const row = renderToStaticMarkup(<RowsTable caption="Prices" heads={["Ticker", "At the close", "Next day"]} rows={[
      { key: "a", name: "AAA", cells: [{ words: "No new value", className: "cell-words", testId: "none" }, "+1.00%"] },
      { key: "b", name: "BBB", cells: [{ words: "Held back", all: true, testId: "held" }] },
    ]} />);
    expect([...row.matchAll(/<td.*?<\/td>/g)].map((m) => m[0])).toEqual([
      '<td role="cell" class="cell-words" data-label="At the close" data-testid="none">No new value</td>',
      '<td role="cell" class="n num" data-label="Next day">+1.00%</td>',
      '<td role="cell" colSpan="2" data-testid="held">Held back</td>',
    ]);
  });

  it("a head shown as more than words still names its figures by its words, and its class is theirs", () => {
    const row = renderToStaticMarkup(<RowsTable caption="Sectors" heads={["Sector", { label: "vs S&P 500", shown: <button>vs S&amp;P 500</button>, className: "n wide-only" }]} rows={[{ key: "a", name: "Energy", cells: ["+0.97%"] }]} />);
    expect(row).toContain('<th scope="col" role="columnheader" class="n wide-only"><button>vs S&amp;P 500</button></th>');
    expect(row).toContain('<td role="cell" class="n wide-only num" data-label="vs S&amp;P 500">+0.97%</td>');
  });

  it("in a region that may scroll, the region and its table go by one name, and it is told how much room the columns need", () => {
    const box = renderToStaticMarkup(<RowsTable labelledBy="the-heading" room="15.6rem" heads={["Ticker", "Return"]} rows={[{ key: "a", name: "AAA", cells: ["+1.00%"] }]} />);
    expect(box).toMatch(/^<div class="table-scroll rows" style="--rows-at:15\.6rem" role="region" aria-labelledby="the-heading"/);
    expect(box).toContain('<table role="table" aria-labelledby="the-heading">');
    expect(box).not.toContain("<caption");
    expect(html).toMatch(/^<div class="rows" style="--rows-at:17rem"><table /);
  });
});
