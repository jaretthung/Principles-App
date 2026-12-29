import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { settled } from "./settled";

// The industries page is long enough to be drawn while it is still arriving, and a table's columns are as wide as the
// rows that are there: they moved when a longer name came. Each column now has a width of its own.
const V4 = "http://localhost:3115"; // the industries/4 board, which has the by-driver tables (industries-v4.spec.ts)

/** Where every heading of the first table stands, across the page. */
const heads = (page: Page) => page.locator("table.funds").first().locator("thead th").evaluateAll((ths) => ths.map((th) => Math.round(th.getBoundingClientRect().x * 10) / 10));

// After the second fund's row, or inside the heading row, after so many of its headings: those are not seen before the
// row is whole, for each new one moves the others (a <colgroup> keeps them still in Chromium only).
for (const after of ["two funds", 1, 2, 3, 4, 5, 6] as const) test(`the page arriving in two pieces, cut after ${after === "two funds" ? after : `${after} heading${after === 1 ? "" : "s"}`}: no heading of the Returns table that can be seen moves`, async ({ page, baseURL }) => {
  // The app's own answers, passed on; the page itself stops at the cut until the test lets the rest go.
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
      if (after === "two funds") {
        for (let row = 0; row < 4; row++) cut = body.indexOf("<tr", cut + 1); // the headings, a group's name, two funds: up to the second fund
        cut = body.indexOf("</tr>", cut) + "</tr>".length;
      } else for (let th = 0; th < after; th++) cut = body.indexOf("</th>", cut) + "</th>".length;
      res.write(body.subarray(0, cut));
      await go;
      res.end(body.subarray(cut));
    });
  });
  await new Promise<void>((ok) => { server.listen(0, "127.0.0.1", ok); });
  try {
    // At every frame drawn: each heading that can be seen, and where. It ends with one place for each, or something moved.
    await page.addInitScript(() => {
      const seen: Record<number, number[]> = {};
      Object.assign(window, { seen });
      const look = () => {
        const sheets = [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")];
        if (sheets.length > 0 && sheets.every((l) => l.sheet !== null)) {
          document.querySelector("table.funds")?.querySelectorAll("thead th").forEach((th, i) => {
            if (!th.checkVisibility({ visibilityProperty: true })) return;
            const x = Math.round(th.getBoundingClientRect().x * 10) / 10;
            if (!(seen[i] ??= []).includes(x)) seen[i].push(x);
          });
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    const seen = () => page.evaluate(() => new Promise<Record<number, number[]>>((ok) => {
      requestAnimationFrame(() => requestAnimationFrame(() => ok((window as unknown as { seen: Record<number, number[]> }).seen)));
    }));
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/industries`, { waitUntil: "commit" });
    const rows = page.locator("table.funds").first().locator("tr[data-ticker]");
    await expect(rows).toHaveCount(after === "two funds" ? 2 : 0);
    if (after !== "two funds") await expect(page.locator("table.funds").first().locator("thead th")).toHaveCount(after);
    // Measured as a reader sees it: a page is not drawn before its stylesheets are there.
    await page.waitForFunction(() => {
      const sheets = [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")];
      return sheets.length > 0 && sheets.every((l) => l.sheet !== null);
    });
    const early = await heads(page);
    const first = await seen();
    if (after !== "two funds") expect.soft(first, "headings seen before their row is whole").toEqual({});
    rest();
    await page.waitForLoadState("load");
    expect(await rows.count()).toBeGreaterThan(2);
    const last = await heads(page);
    const shown = await page.locator("table.funds").first().locator("thead th").evaluateAll((ths) => ths.map((th) => th.checkVisibility()));
    expect(shown.filter(Boolean).length).toBeGreaterThanOrEqual(5);
    if (after === "two funds") expect(last).toEqual(early);
    expect(await seen(), "every place each heading was seen at").toEqual(Object.fromEntries(
      last.map((x, i) => [i, [x]] as const).filter(([i]) => shown[i]), // a phone never shows the closes' heading
    ));
  } finally {
    rest();
    server.closeAllConnections();
    server.close();
  }
});

test("every table on the page: its columns stand still however many of its rows are there, and nothing scrolls sideways", async ({ page }) => {
  // A narrow phone is measured 4px narrower too: a column that only just fits in one engine is short in another.
  const { width, height } = page.viewportSize()!;
  const widths = width === 320 ? [320, 316] : [width];
  for (const w of widths) for (const view of ["", "?view=rel", "?view=unusual", "?driver=oil", "?driver=credit"]) {
    const at = `${view} at ${w}px`;
    await page.setViewportSize({ width: w, height });
    await page.goto(`${V4}/industries${view}`);
    await settled(page);
    const tables = await page.evaluate(() => {
      for (const d of document.querySelectorAll("details")) d.open = true;
      return [...document.querySelectorAll<HTMLTableElement>("table.funds")].map((table) => {
        const box = table.closest(".table-scroll")!;
        const heads = () => [...table.querySelectorAll("thead th")].map((th) => th.getBoundingClientRect());
        const over = box.scrollWidth > box.clientWidth + 1; // as components/ScrollBox.tsx has it
        const full = heads(), rows = [...table.querySelectorAll<HTMLElement>("tbody tr")];
        let moved = 0, before = full;
        const by: string[] = []; // each row that moved a heading as it went, and the column it had held open: the one that shrank most
        for (const row of rows.reverse()) {
          row.remove();
          const now = heads();
          now.forEach((h, i) => { moved = Math.max(moved, Math.abs(h.x - full[i]!.x)); });
          if (now.some((h, i) => Math.abs(h.x - before[i]!.x) >= 0.05)) {
            const shrank = now.map((h, i) => before[i]!.width - h.width);
            by.push(`${row.dataset.ticker ?? "a group's name"}, column ${shrank.indexOf(Math.max(...shrank)) + 1}`);
          }
          before = now;
        }
        return { table: table.dataset.testid, rows: rows.length > 0, over, moved: Math.round(moved * 10) / 10, by };
      });
    });
    // Soft, so that one page's fault does not hide another's.
    expect.soft(tables.length, at).toBeGreaterThanOrEqual(2);
    expect.soft(tables, at).toEqual(tables.map((t) => ({ table: t.table, rows: true, over: false, moved: 0, by: [] })));
    if (view.startsWith("?driver")) expect.soft(tables.map((t) => t.table), at).toContain("driver-table");
  }
});
