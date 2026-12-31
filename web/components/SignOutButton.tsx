"use client";
import { useEffect, type ComponentProps } from "react";
import { drawnFor, signedOut } from "@/lib/page-memory";

/** A Sign out button. The press empties what the page remembers of its reader (lib/page-memory.ts), then the form signs out. */
export function SignOutButton(props: Omit<ComponentProps<"button">, "type" | "onClick">) {
  return <button {...props} type="submit" onClick={signedOut} />;
}

/** On every page (components/ForReader.tsx): whom it is drawn for, seen by the browser each time one is drawn. */
export function DrawnFor({ who }: { who: string }) {
  useEffect(() => drawnFor(who), [who]);
  return null;
}
