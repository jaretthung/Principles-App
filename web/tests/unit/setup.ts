import { vi } from "vitest";

// The card panel imports the record-a-call Server Action, which Next turns into
// a reference for the browser; in tests it is a plain import, so the server
// modules behind it load too. "server-only" guards the browser bundle, not tests.
vi.mock("server-only", () => ({}));
