"use client";
import { useEffect } from "react";

/**
 * The past-case list works with no script (CSS follows the checked radio).
 * This adds two things: a click on a case's line chooses that case, and the
 * choice is kept in the URL (?case=…) so a case can be linked and survives a
 * reload. It renders nothing.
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
