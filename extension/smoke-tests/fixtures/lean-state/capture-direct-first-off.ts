/**
 * capture-direct-first-off — the capture of the OFF-arm golden for the direct attempt first mode
 * (`direct-first-off-2676.json`), kept beside it and beside the harness both sides drive
 * (`../../lib/lean-direct-first-golden.ts`).
 *
 * Run ONCE, against `1ce10e8e4b` — the commit this branch is based on, which has no direct mode —
 * never against this checkout's `src/`, which would record the code under test against itself and
 * pin nothing. COPY (the harness's `../../src/…` imports resolve by the importing file's realpath,
 * so a symlinked harness silently records this worktree's `src/` while looking like the pre-change
 * tree) the harness and this script into a detached worktree of that commit:
 *
 *   git -C <this repo> worktree add --detach <tmp>/base-2676 1ce10e8e4b
 *   ln -s <this repo>/extension/node_modules <tmp>/base-2676/extension/node_modules
 *   cp extension/smoke-tests/lib/lean-direct-first-golden.ts \
 *      <tmp>/base-2676/extension/smoke-tests/lib/
 *   cp extension/smoke-tests/fixtures/lean-state/capture-direct-first-off.ts \
 *      <tmp>/base-2676/extension/smoke-tests/fixtures/lean-state/
 *   bun <tmp>/base-2676/extension/smoke-tests/fixtures/lean-state/capture-direct-first-off.ts <out.json>
 *
 * What it captures, from the PRODUCTION path of that tree: the step log the real engine wrote, the
 * state file's key order, the `## Run` section the real publish step rendered, the headless result
 * entry, and the machine's registry tables — over a real temp git repo with a real bare origin,
 * with only the model faked.
 *
 * The record it prints IS the committed fixture, byte for byte: `cmp` before committing a
 * replacement. Re-running it against THIS checkout and committing the output would make the
 * off-arm comparison self-referential, which is the failure mode the golden exists to prevent.
 *
 * Usage: bun <this file> <out.json>
 */
import { writeFileSync } from "node:fs";
import { GOLDEN_ISSUE, driveOffArm } from "../../lib/lean-direct-first-golden.ts";

const out = process.argv[2];
if (typeof out !== "string" || out === "") {
  console.error("usage: bun capture-direct-first-off.ts <out.json>");
  process.exit(2);
}

const record = await driveOffArm(GOLDEN_ISSUE);
const text = `${JSON.stringify(record, null, 2)}\n`;
writeFileSync(out, text, "utf8");
console.log(`wrote ${out}`);
