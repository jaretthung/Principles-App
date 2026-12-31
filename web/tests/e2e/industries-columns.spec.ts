import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { settled } from "./settled";

// The industries page is long enough to be drawn while it is still arriving, and a table's columns are as wide as the
// rows that are there: they moved when a longer name came. Each column now has a width of its own.
const V4 = "http://localhost:3115"; // the industries/4 board, which has the by-driver tables (industries-v4.spec.ts)

/** Where every heading of the first of these tables stands, across the page. */
const heads = (page: Page, table: string) => page.locator(table).first().locator("thead th").evaluateAll((ths) => ths.map((th) => Math.round(th.getBoundingClientRect().x * 10) / 10));

// The list of days is drawn while it arrives too (table.days): the same shape, a heading row and groups of rows.
const ARRIVING = [
  { path: "/industries", table: "table.funds", width: null },
  { path: "/days", table: "table.days", width: null },
  { path: "/days", table: "table.days", width: 768 }, // a tablet
  { path: "/days", table: "table.days", width: 930 }, // the least room its six columns get
] as const;
// After the third row under the headings, or inside the heading row, after so many of its headings: those are not seen before the
// row is whole, for each new one moves the others (a <colgroup> keeps them still in Chromium only).
for (const { path, table, width } of ARRIVING) for (const after of ["three rows", 1, 2, 3, 4, 5, 6] as const) test(`${path}${width ? ` at ${width}px` : ""} arriving in two pieces, cut after ${after === "three rows" ? after : `${after} heading${after === 1 ? "" : "s"}`}: no heading of its first table that can be seen moves`, async ({ page, baseURL }) => {
  if (width) await page.setViewportSize({ width, height: 900 });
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
      if (req.url !== path || !req.headers.accept?.includes("text/html")) { res.end(body); return; }
      let cut = body.indexOf("<table");
      if (after === "three rows") {
        for (let tr = 0; tr < 4; tr++) cut = body.indexOf("<tr", cut + 1); // the headings and three rows, a group's name first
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
    await page.addInitScript((table) => {
      const seen: Record<number, number[]> = {};
      const record = { seen, looks: 0 };
      Object.assign(window, { record });
      const look = () => {
        record.looks++;
        const sheets = [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")];
        if (sheets.length > 0 && sheets.every((l) => l.sheet !== null)) {
          document.querySelector(table)?.querySelectorAll("thead th").forEach((th, i) => {
            if (!th.checkVisibility({ visibilityProperty: true })) return;
            const x = Math.round(th.getBoundingClientRect().x * 10) / 10;
            if (!(seen[i] ??= []).includes(x)) seen[i].push(x);
          });
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, table);
    // Two frames on; null when the page has drawn none of them in five seconds.
    const seen = () => page.evaluate(() => new Promise<Record<number, number[]> | null>((ok) => {
      requestAnimationFrame(() => requestAnimationFrame(() => ok((window as unknown as { record: { seen: Record<number, number[]> } }).record.seen)));
      setTimeout(() => ok(null), 5000);
    }));
    const rows = page.locator(table).first().locator("tbody tr");
    let early: number[] = [];
    let first: Record<number, number[]> | null = null;
    // In WebKit a page stopped at the cut has now and then been given no frame at all for as long as the test waited, and
    // the test waits for one before it lets the rest go. Such a page is loaded anew, twice at the most, and what it was
    // like is printed. One that never draws is red.
    for (let load = 1; first === null; load++) {
      expect(load, "loads of the page, none of which drew a frame").toBeLessThanOrEqual(3);
      await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { waitUntil: "commit" });
      await expect(rows).toHaveCount(after === "three rows" ? 3 : 0);
      if (after !== "three rows") await expect(page.locator(table).first().locator("thead th")).toHaveCount(after);
      // Measured as a reader sees it: a page is not drawn before its stylesheets are there.
      await page.waitForFunction(() => {
        const sheets = [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")];
        return sheets.length > 0 && sheets.every((l) => l.sheet !== null);
      }, undefined, { polling: 100 });
      early = await heads(page, table);
      first = await seen();
      if (first === null) console.log(`NO FRAME in 5 s, load ${load}, ${test.info().project.name}, ${path} at ${width ?? "its own"} px, cut after ${after}: ${await page.evaluate(() => JSON.stringify({
        visibility: document.visibilityState, ready: document.readyState, looks: (window as unknown as { record: { looks: number } }).record.looks,
        sheets: [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")].map((l) => l.sheet !== null),
      }))}`);
    }
    if (after !== "three rows") expect.soft(first, "headings seen before their row is whole").toEqual({});
    rest();
    await page.waitForLoadState("load");
    expect(await rows.count()).toBeGreaterThan(3);
    const last = await heads(page, table);
    const shown = await page.locator(table).first().locator("thead th").evaluateAll((ths) => ths.map((th) => th.checkVisibility()));
    expect(shown.filter(Boolean).length).toBeGreaterThanOrEqual(3);
    if (after === "three rows") expect(last).toEqual(early);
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
  // In large text too, where a table on a phone shows one column at a time.
  for (const w of widths) for (const text of ["100%", "200%"]) for (const view of ["", "?view=rel", "?view=unusual", "?driver=oil", "?driver=credit"]) {
    const at = `${view} at ${w}px, text at ${text}`;
    await page.setViewportSize({ width: w, height });
    await page.goto(`${V4}/industries${view}`);
    await page.addStyleTag({ content: `html { font-size: ${text}; }` });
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
