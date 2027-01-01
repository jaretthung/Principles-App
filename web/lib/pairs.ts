/**
 * The pairs the pipeline watches for a broken relationship (analyst/src/mca/universe.py, WATCHED_PAIRS). The search asks
 * for cards about pairs only for a name in this list, since that read costs the database more than a name's own cards do
 * (lib/stock-cards.ts). A pair that leaves universe.py stays here: the cards it had are still stored.
 */
export const WATCHED_PAIRS: readonly (readonly [string, string])[] = [
  ["SPY", "TLT"], ["SPY", "HYG"], ["SPY", "GLD"], ["SPY", "UUP"], ["SPY", "EFA"],
  ["QQQ", "SOXX"], ["SOXX", "SMH"], ["XLK", "IGV"], ["TLT", "GLD"], ["HYG", "LQD"],
  ["USO", "XLE"], ["GLD", "UUP"], ["NVDA", "AMD"], ["TSM", "ASML"], ["IWM", "SPY"],
];

const NAMES = new Set(WATCHED_PAIRS.flat());
export const inWatchedPair = (ticker: string): boolean => NAMES.has(ticker);
