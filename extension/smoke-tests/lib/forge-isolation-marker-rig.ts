/**
 * Issue #2787 — the rig for the marker gate of `require-forge-isolation.ts`.
 *
 * `test-headless-supervised-child.ts` spawns the real headless CLI, and a direct
 * run of it posted handoff comments on public issues of this repository. It now
 * refuses to run unless the verify loop exported `VERIFY_LOOP_FORGE_ISOLATED=1`,
 * which `lib/verify-forge-isolation.sh` does only after its shim self-checks pass.
 * A refusal nobody has seen is a claim, so this module runs the guard from both
 * sides and hands the canary the verdicts to judge:
 *
 *   - the shipped loop must let the guarded fixture through, and
 *   - a copy of the isolation half with the marker export deleted must stop it,
 *     naming the test and the missing marker.
 *
 * The mutant deletes ONE line and nothing else, so the shims in that copy stay
 * intact and still refuse: a stop under it is attributable to the marker and could
 * not be a broken-shim artefact. It is built by `markerMutant()` rather than at
 * module load so the canary creates it in the same phase as the other mutants —
 * order matters, because the shim-generator mutant deletes the block that writes
 * the shims, and a marker copy built after it would have no shims to keep.
 *
 * Split from `forge-isolation-harness.ts` for the AGENTS.md §12 line cap. That
 * file holds the environment the whole canary runs in; this one holds the marker
 * case's rig, on the harness's own scratch root. Neither asserts: the canary judges.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  ISOLATION,
  SHIMS,
  fixture,
  mutate,
  root,
  runIsolation,
  runLoop,
} from "./forge-isolation-harness.ts";

/**
 * The guarded CLI-spawner fixture: the real guard's own shape, with the spawn
 * replaced by a print, so neither arm can reach a forge even if the marker were
 * wrong. `GUARD_PASSED` is the only line it can print AFTER the guard, which is
 * what makes its absence evidence that the guard fired.
 */
const GUARD_FIXTURE = fixture(
  "guarded-cli-spawner",
  [
    "#!/usr/bin/env bun",
    "// The same guard the real CLI-spawning test runs, with the spawn replaced",
    "// by a print so the case cannot reach a forge even if the marker were wrong.",
    `import { requireForgeIsolation } from ${JSON.stringify(
      path.join(import.meta.dirname, "require-forge-isolation.ts"),
    )};`,
    'requireForgeIsolation("guarded-cli-spawner.ts");',
    'console.log("GUARD_PASSED");',
    "",
  ].join("\n"),
);

/**
 * The marker mutant: the isolation half with the marker export deleted and
 * nothing else. See the module header for why it is a builder and not a `const`.
 */
export function markerMutant(): string {
  return mutate(
    ISOLATION,
    [["    export VERIFY_LOOP_FORGE_ISOLATED=1", "    : # MUTANT: no isolation marker exported"]],
    "no-marker",
  );
}

/**
 * Both arms of the marker gate, as named verdicts with the bytes they were judged
 * from. The canary asserts; this only reports. `root` is read so a reader can see
 * the rig writes into the harness's scratch root and nowhere else.
 */
export function markerGateResult(marker: string): Record<string, unknown> {
  if (!GUARD_FIXTURE.startsWith(root)) {
    throw new Error("marker rig: the guarded fixture escaped the harness scratch root");
  }
  const green = runLoop([GUARD_FIXTURE]);
  const greenOut = `${green.stdout ?? ""}${green.stderr ?? ""}`;
  const red = runIsolation([GUARD_FIXTURE], marker);
  const redOut = `${red.stdout ?? ""}${red.stderr ?? ""}`;
  return {
    greenStatus: green.status,
    greenPassed: greenOut.includes("GUARD_PASSED"),
    greenOut: greenOut.slice(0, 200),
    redStatus: red.status,
    redRefused:
      redOut.includes("REFUSED guarded-cli-spawner.ts") &&
      redOut.includes("VERIFY_LOOP_FORGE_ISOLATED"),
    redRan: redOut.includes("GUARD_PASSED"),
    redOut: redOut.slice(0, 200),
    // The refusing text lives in the SHIM half now, so the assertion reads the file
    // the run actually sources: the marker mutant is a copy of the arming half, and
    // checking that copy for text it no longer contains would report "shims deleted"
    // for a mutant that deleted nothing. What the case is about is whether the marker
    // gate still leaves the gate itself standing, so it is judged on the shipped
    // generator plus the mutant's own survival of the source line that loads it.
    shimsKept:
      readFileSync(SHIMS, "utf8").includes("REFUSED [verify-loop #2787]") &&
      readFileSync(marker, "utf8").includes("verify-forge-shims.sh"),
  };
}
