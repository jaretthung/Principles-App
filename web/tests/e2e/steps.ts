// Two helpers for the live read-count specs, kept free of Playwright so tests/unit/e2e-steps.test.ts can check them.

/**
 * Runs the body, then the cleanup, and reports the body's failure, not the cleanup's. With try/finally, a cleanup that
 * throws replaces the body's error: when a test runs out of time, its body's pending step is cut off, the cleanup's
 * own request then fails with the same timeout, and the report names the cleanup line instead of the step that hung
 * (run 49368251750 on jaretthung/Principles-App#56). Here the cleanup's failure is added to the body's error.
 */
export async function withCleanup<T>(body: () => Promise<T>, cleanup: () => Promise<unknown>): Promise<T> {
  let result: T;
  try {
    result = await body();
  } catch (e) {
    try {
      await cleanup();
    } catch (c) {
      const why = c instanceof Error ? c.message.split("\n")[0] : String(c);
      if (e instanceof Error) e.message += `\n(the cleanup failed too: ${why})`;
    }
    throw e;
  }
  await cleanup();
  return result;
}

/** The limit for one step that has no limit of its own: far above what any step here takes (a few hundred ms). */
export const STEP_MS = 15_000;

/** The promise, or a failure naming the step once ms have passed: for a wait that has no limit of its own. */
export async function within<T>(p: Promise<T>, ms: number, step: string): Promise<T> {
  // Made now, without this function's own frame, so the report points at the spec's line for the step.
  const err = new Error(`${step}: not done within ${ms} ms`);
  Error.captureStackTrace?.(err, within);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(err), ms);
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}
