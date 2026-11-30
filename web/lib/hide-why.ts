/**
 * "Hide the explanation until I've written my call", remembered per browser.
 * The choice lives in localStorage and shows as data-hide-why on <html>,
 * set before first paint by HIDE_WHY_SCRIPT (in the layout), so the
 * explanation never flashes. Without JavaScript nothing is hidden.
 */
export const HIDE_WHY_KEY = "mca.hideWhy";

export const HIDE_WHY_SCRIPT =
  `try{if(localStorage.getItem(${JSON.stringify(HIDE_WHY_KEY)})==="1")document.documentElement.setAttribute("data-hide-why","")}catch(e){}`;

export function setHideWhy(on: boolean): void {
  try {
    if (on) localStorage.setItem(HIDE_WHY_KEY, "1");
    else localStorage.removeItem(HIDE_WHY_KEY);
  } catch {
    // Storage off: the choice lasts for this page only.
  }
  document.documentElement.toggleAttribute("data-hide-why", on);
}
