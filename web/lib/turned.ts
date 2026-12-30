/**
 * Has the page's rules applied anew when the window's width has changed: a phone that is turned. It is for Safari's
 * engine alone. There a page loaded at one width can keep the rules of that width after a turn: a list of days loaded at
 * 390px stood at 844px with the menu still a bar at the foot, the search link gone and the phone's gaps.
 *
 * What is known: seen in GTK WebKit 2.52.6, on /days and on /industries By driver, whose tables stand in a box that asks
 * for its own width; not on the other pages. Real Safari has not been checked. What sets it off is not understood. A
 * plain box around the table cured one page and not the other, the menu without a box of its own the other and not the
 * first, so nothing in the page's structure is a cure to lean on. To be taken out once the cause is known.
 *
 * How: one rule that matches every element, with a new value after each turn, which makes the engine look at them all
 * again. Nothing reads --turned. The rule has to be there before the first turn, or that one is missed. A constructed
 * sheet and not a <style>, which the tutor's policy refuses without its nonce (lib/tutor/csp.ts). A change of height
 * alone does nothing: a phone's address bar makes one again and again while the page is scrolled. Where the browser has
 * no such sheets it does nothing, and it never throws.
 */
export function watchTurns(win: Window & typeof globalThis): () => void {
  const doc = win.document;
  try {
    if (typeof win.CSSStyleSheet !== "function" || !("replaceSync" in win.CSSStyleSheet.prototype) || !doc.adoptedStyleSheets) return () => {};
    const sheet = new win.CSSStyleSheet();
    let turns = 0, width = win.innerWidth, timer: number | undefined;
    const apply = () => sheet.replaceSync(`* { --turned: ${turns}; }`);
    apply();
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
    const onResize = () => {
      if (win.innerWidth === width) return;
      width = win.innerWidth;
      win.clearTimeout(timer);
      timer = win.setTimeout(() => { turns += 1; apply(); }, 50);
    };
    win.addEventListener("resize", onResize);
    return () => {
      win.removeEventListener("resize", onResize);
      win.clearTimeout(timer);
      doc.adoptedStyleSheets = [...doc.adoptedStyleSheets].filter((s) => s !== sheet);
    };
  } catch {
    return () => {};
  }
}
