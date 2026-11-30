/**
 * How many panel links were followed inside this page since it was last
 * shown without a panel. Closing the panel goes back that many steps, so
 * Back after closing never reopens it; a panel reached from outside (a
 * shared link, a refresh) closes by replacing the URL instead.
 */
let steps = 0;
export const panelHistory = {
  opened() { steps += 1; },
  take(): number { const n = steps; steps = 0; return n; },
  reset() { steps = 0; },
};
