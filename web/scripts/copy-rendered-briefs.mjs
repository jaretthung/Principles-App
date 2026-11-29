// Copy the analyst's sample rendered briefs into web/fixtures, byte for byte.
// tests/unit/written.test.tsx fails when the two copies differ, so run this
// after the analyst regenerates analyst/fixtures/rendered-briefs.json:
//
//   npm run fixtures:rendered
//
// Synthetic data: hand-written sample briefs over a made-up market.
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const from = fileURLToPath(new URL("../../analyst/fixtures/rendered-briefs.json", import.meta.url));
const to = fileURLToPath(new URL("../fixtures/rendered-briefs.json", import.meta.url));
copyFileSync(from, to);
console.log(`copied ${from} -> ${to}`);
