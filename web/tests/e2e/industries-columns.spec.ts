import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { settled } from "./settled";

// The industries page is long enough to be drawn while it is still arriving, and a table's columns are as wide as the
// rows that are there: they moved when a longer name came. Each column now has a width of its own.
const V4 = "http://localhost:3115"; // the industries/4 board, which has the by-driver tables (industries-v4.spec.ts)

/** Where every heading of the first table stands, across the page. */
const heads = (page: Page) => page.locator("table.funds").first().locator("thead th").evaluateAll((ths) => ths.map((th) => Math.round(th.getBoundingClientRect().x * 10) / 10));

test("the page arriving in two pieces: the Returns table's columns stand where they will stay", async ({ page, baseURL }) => {
  // The app's own answers, passed on; the page itself stops after the table's second row until the test lets the rest go.
  let rest = () => {};
  const go = new Promise<void>((ok) => { rest = ok; });
  const server = http.createServer((req, res) => {
    http.get(new URL(req.url!, baseURL), { headers: { ...req.headers, "accept-encoding": "identity" } }, async (from) => {
      const headers = { ...from.headers };
      delete headers["content-length"];
      delete headers["transfer-encoding"];
      const parts: Buffer[] = [];
      for await (const part of from) parts.push(part as Buffer);
      const body = Buffer.concat(parts);
      res.writeHead(from.statusCode!, headers);
      if (req.url !== "/industries" || !req.headers.accept?.includes("text/html")) { res.end(body); return; }
      let cut = body.indexOf("<table");
      for (let row = 0; row < 4; row++) cut = body.indexOf("<tr", cut + 1); // the headings, a group's name, two funds: up to the second fund
      cut = body.indexOf("</tr>", cut) + "</tr>".length;
      res.write(body.subarray(0, cut));
      await go;
      res.end(body.subarray(cut));
    });
  });
  await new Promise<void>((ok) => { server.listen(0, "127.0.0.1", ok); });
  try {
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/industries`, { waitUntil: "commit" });
    const rows = page.locator("table.funds").first().locator("tr[data-ticker]");
    await expect(rows).toHaveCount(2);
    // Measured as a reader sees it: a page is not drawn before its stylesheets are there.
    await page.waitForFunction(() => {
      const sheets = [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")];
      return sheets.length > 0 && sheets.every((l) => l.sheet !== null);
    });
    const early = await heads(page);
    rest();
    await page.waitForLoadState("load");
    expect(await rows.count()).toBeGreaterThan(2);
    expect(await heads(page)).toEqual(early);
  } finally {
    rest();
    server.closeAllConnections();
    server.close();
  }
});

test("every table on the page: its columns stand still however many of its rows are there, and nothing scrolls sideways", async ({ page }) => {
  for (const at of ["", "?view=rel", "?view=unusual", "?driver=oil", "?driver=credit"]) {
    await page.goto(`${V4}/industries${at}`);
    await settled(page);
    const tables = await page.evaluate(() => {
      for (const d of document.querySelectorAll("details")) d.open = true;
      return [...document.querySelectorAll<HTMLTableElement>("table.funds")].map((table) => {
        const box = table.closest(".table-scroll")!;
        const at = () => [...table.querySelectorAll("thead th")].map((th) => th.getBoundingClientRect().x);
        const over = box.scrollWidth > box.clientWidth + 1; // as components/ScrollBox.tsx has it
        const full = at(), rows = [...table.querySelectorAll("tbody tr")];
        let moved = 0;
        for (const row of rows.reverse()) {
          row.remove();
          at().forEach((x, i) => { moved = Math.max(moved, Math.abs(x - full[i]!)); });
        }
        return { table: table.dataset.testid, rows: rows.length > 0, over, moved: Math.round(moved * 10) / 10 };
      });
    });
    expect(tables.length, at).toBeGreaterThanOrEqual(2);
    expect(tables, at).toEqual(tables.map((t) => ({ table: t.table, rows: true, over: false, moved: 0 })));
    if (at.startsWith("?driver")) expect(tables.map((t) => t.table), at).toContain("driver-table");
  }
});
