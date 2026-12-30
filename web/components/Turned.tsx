"use client";
import { useEffect } from "react";
import { watchTurns } from "@/lib/turned";

/** On every page, for Safari's engine: a phone that is turned gets the rules of its new width (lib/turned.ts). */
export function Turned() {
  useEffect(() => watchTurns(window), []);
  return null;
}
