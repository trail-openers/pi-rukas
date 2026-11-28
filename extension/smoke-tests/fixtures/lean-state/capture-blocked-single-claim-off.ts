/**
 * capture-blocked-single-claim-off — the capture of the OFF-arm golden for the widened claim invitation
 * (`blocked-single-claim-off-2680.json`), kept beside it and beside the harness both sides drive
 * (`../../lib/lean-blocked-single-claim-golden.ts`).
 *
 * Run ONCE, against `b840e0ef7b` — the commit this branch is based on, whose builder invitation names only the
 * conflict shape — never against this checkout's `src/`, which would record the code under test against itself
 * and pin nothing. COPY (the harness's `../../src/…` imports resolve by the importing file's realpath, so a
 * symlinked harness silently records this worktree's `src/` while looking like the pre-change tree) the three
 * lib modules and this script into a detached worktree of that commit:
 *
 *   git -C <this repo> worktree add --detach <tmp>/base b840e0ef7b
 *   ln -s <this repo>/extension/node_modules <tmp>/base/extension/node_modules
 *   cp extension/smoke-tests/lib/lean-blocked-single-claim.ts \
 *      extension/smoke-tests/lib/lean-blocked-single-claim-golden.ts \
 *      extension/smoke-tests/lib/env-scope.ts \
 *      <tmp>/base/extension/smoke-tests/lib/
 *   cp extension/smoke-tests/fixtures/lean-state/capture-blocked-single-claim-off.ts \
 *      <tmp>/base/extension/smoke-tests/fixtures/lean-state/
 *   bun <tmp>/base/extension/smoke-tests/fixtures/lean-state/capture-blocked-single-claim-off.ts <out.json>
 *
 * What it captures, from the PRODUCTION path of that tree: the kickoff prompt the real `build` step dispatched
 * for a builder that filed a single-file `report_blocked`, the companion's registered tool text, and the
 * blocked step record the step itself wrote — over a real temp git repo with the real `sh {file}` runner, with
 * only the model faked.
 *
 * The record it prints IS the committed fixture, byte for byte: `cmp` before committing a replacement.
 * Re-running it against THIS checkout and committing the output would make the off-arm comparison
 * self-referential, which is the failure mode the golden exists to prevent.
 *
 * Usage: bun <this file> <out.json>
 */
import { writeFileSync } from "node:fs";
import { captureBlockedSingleClaim } from "../../lib/lean-blocked-single-claim-golden.ts";

const out = process.argv[2];
if (typeof out !== "string" || out === "") {
  console.error("usage: bun capture-blocked-single-claim-off.ts <out.json>");
  process.exit(2);
}

const golden = {
  off: await captureBlockedSingleClaim(2680, "0"),
  on: await captureBlockedSingleClaim(2681, "1"),
};
writeFileSync(out, `${JSON.stringify(golden, null, 2)}\n`);
console.log(`wrote ${out}`);
