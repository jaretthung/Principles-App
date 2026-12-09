/**
 * The date in New York at a given instant: the market's calendar, whatever zone the server runs in. The instant is an
 * argument (the request's time, from the caller), so a test can set it.
 */
export function etToday(at: number | Date): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(typeof at === "number" ? new Date(at) : at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
