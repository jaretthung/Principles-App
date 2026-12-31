"use client";
import type { ComponentProps } from "react";
import { emptyPageMemory } from "@/lib/page-memory";

/** A Sign out button. The press empties what the page remembers of its reader (lib/page-memory.ts), then the form signs out. */
export function SignOutButton(props: Omit<ComponentProps<"button">, "type" | "onClick">) {
  return <button {...props} type="submit" onClick={emptyPageMemory} />;
}
