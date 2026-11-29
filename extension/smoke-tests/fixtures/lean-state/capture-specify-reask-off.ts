/**
 * capture-specify-reask-off — the capture of the specify re-ask's partial-submission
 * record (`specify-reask-off-v0.15.1.json`), kept beside it and beside the harness both
 * sides drive (`../../lib/lean-specify-reask-golden.ts`).
 *
 * #2657 retired `PI_ENSEMBLE_LEAN_SPECIFY_REASK` and `PI_ENSEMBLE_LEAN_SPECIFY_GAP_HANDBACK`,
 * so there is no longer an arm to select against the release that lacked the re-ask: the
 * child is always asked once more, and the gap always hands back. The record is therefore a
 * capture of THIS tree's shipped behaviour, not of a tag — run it against this checkout:
 *
 *   bun extension/smoke-tests/fixtures/lean-state/capture-specify-reask-off.ts <out.json>
 *
 * The record it prints IS the committed fixture, byte for byte: `cmp` before committing a
 * replacement. It stays a capture rather than a hand-written expectation because the whole
 * point of the comparison in `test-lean-specify-reask.ts` is that both sides came from the
 * same harness.
 *
 * Usage: bun <this file> <out.json>
 */

import { rmSync, writeFileSync } from "node:fs";
import { ROOTS } from "../../lib/lean-specify-fixture.ts";
import { driveOff } from "../../lib/lean-specify-reask-golden.ts";

const text = `${JSON.stringify(await driveOff(2405), null, 2)}\n`;
for (const root of ROOTS) rmSync(root, { recursive: true, force: true });
if (process.argv[2] === undefined) console.log(text);
else {
  writeFileSync(process.argv[2], text, "utf8");
  console.log(`wrote ${process.argv[2]}`);
}
process.exit(0);
