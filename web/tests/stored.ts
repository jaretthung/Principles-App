/**
 * Stored text a test reads from a fixture, to assert the page prints it verbatim. It must be there and non-empty:
 * toContainText("") and toContain("") pass on anything, so an empty read would prove nothing. Throws at the read,
 * which fails the test (or the spec file, for a module-level read) with the fixture field named.
 */
export function stored(x: unknown, what: string): string {
  if (typeof x !== "string" || x.trim() === "") throw new Error(`${what}: the fixture's stored text is missing or empty`);
  return x;
}
