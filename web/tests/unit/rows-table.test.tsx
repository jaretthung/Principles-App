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
});
