import "server-only";
import { listBriefs } from "../briefs";
import { readIndustries, readLibrary } from "../boards-read";
import { listCalls } from "../calls-read";
import type { AppReaders } from "./handle-turn";

/**
 * The tools' reads, through the same readers the pages use, as the signed-in owner (RLS). Each is called at most
 * once a turn (tools.ts); one that fails is told to the model as "couldn't read", never guessed.
 */
export function appReaders(): AppReaders {
  return {
    dayList: () => listBriefs(),
    library: async () => {
      const r = await readLibrary();
      return r.state === "ok" ? { versions: r.value.versions, board: r.value.board?.board ?? null } : null;
    },
    calls: () => listCalls(),
    industries: async () => {
      const r = await readIndustries();
      return r.state === "ok" ? { date: r.value.date, funds: r.value.board.funds } : null;
    },
  };
}
