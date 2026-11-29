// Copy the analyst's sample rendered briefs into web/fixtures, byte for byte:
// the five that pass (rendered-briefs.json) and the two that must be withheld
// (rendered-briefs-invalid.json). tests/unit/written.test.tsx fails when the
// copies differ, so run this after the analyst regenerates them:
//
//   npm run fixtures:rendered
//
// Synthetic data: hand-written sample briefs over a made-up market.
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

for (const name of ["rendered-briefs.json", "rendered-briefs-invalid.json"]) {
  const from = fileURLToPath(new URL(`../../analyst/fixtures/${name}`, import.meta.url));
  const to = fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
  copyFileSync(from, to);
  console.log(`copied ${from} -> ${to}`);
}
