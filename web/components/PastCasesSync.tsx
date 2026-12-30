"use client";
import { useEffect } from "react";

/**
 * The past-case list works with no script (CSS follows the checked radio).
 * This adds two things: a click on a case's line chooses that case, and the
 * choice is kept in the URL (?case=…) so a case can be linked and survives a
 * reload and Back. It renders nothing.
 */
export function PastCasesSync({ rootId }: { rootId: string }) {
  useEffect(() => {
    const root = document.getElementById(rootId);
    if (!root) return;
    const remember = (value: string) => {
      const url = new URL(window.location.href);
      url.searchParams.set("case", value);
      window.history.replaceState(window.history.state, "", url);
    };
    const onChange = (e: Event) => {
      const t = e.target as HTMLInputElement;
      if (t.name === "case" && t.checked) remember(t.value);
    };
    const onClick = (e: Event) => {
      const hit = (e.target as Element).closest?.("[data-pick]");
      if (!hit) return;
      const input = root.querySelector<HTMLInputElement>(`input[name="case"][data-i="${hit.getAttribute("data-pick")}"]`);
      if (!input || input.checked) return;
      input.checked = true;
      remember(input.value);
    };
    // A case chosen before this ran was chosen by the radio alone, with nothing listening: the address takes it now.
    // The case the server drew as chosen is left alone, so a page nobody has touched keeps its address.
    const early = root.querySelector<HTMLInputElement>('input[name="case"]:checked');
    if (early && !early.defaultChecked) remember(early.value);
    else {
      // Otherwise the address decides. Back to a card brings its page as the server first drew it, with its first
      // choice, while the entry's address names the case chosen there since. A name not in the list changes nothing.
      const named = new URL(window.location.href).searchParams.get("case");
      const input = Array.from(root.querySelectorAll<HTMLInputElement>('input[name="case"]')).find((i) => i.value === named);
      if (input && !input.checked) input.checked = true;
      // The server opens the fold for a named case; a card brought back as first drawn has it closed.
      input?.closest("details")?.setAttribute("open", "");
    }
    root.addEventListener("change", onChange);
    root.addEventListener("click", onClick);
    root.setAttribute("data-live", "");
    return () => {
      root.removeEventListener("change", onChange);
      root.removeEventListener("click", onClick);
      root.removeAttribute("data-live");
    };
  }, [rootId]);
  return null;
}
