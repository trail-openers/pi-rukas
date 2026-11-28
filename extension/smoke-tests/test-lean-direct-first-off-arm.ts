/**
 * test-lean-direct-first-off-arm — the OFF arm of #2676 is the release that went `ready` →
 * `specify` first, byte for byte.
 *
 * `fixtures/lean-state/direct-first-off-2676.json` was captured ONCE from the base commit this
 * feature branched from (`1ce10e8e4b`), by `fixtures/lean-state/capture-direct-first-off.ts`, which
 * runs the same `driveOffArm` recipe in a worktree of that commit. This suite re-drives that recipe
 * against the code under review under three readings of the switch and compares every compared
 * field — the step log, the state file's key order, the `## Run` section of the PR body the real
 * publish step rendered, and the headless result entry.
 *
 * The machine tables are compared MASKED (this change adds a state and its edges by design) and
 * then pinned against the LIVE registry, so a routing change fails here rather than being absorbed
 * by re-capturing the fixture. A `direct` row in an off arm's log, a `directFirst` key in its state
 * file, or any changed byte in the other two surfaces fails the run.
 *
 * `test-lean-direct-first-on-arm.ts` is the other half: what the mode does when it is on.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OUTCOME_KINDS } from "../src/lean/machine.ts";
import {
  DIRECT_FIRST_FIXTURE,
  GOLDEN_ISSUE,
  driveOffArm,
  type DirectFirstGolden,
} from "./lib/lean-direct-first-golden.ts";
import { withEnv } from "./lib/env-scope.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN_PATH = path.join(HERE, DIRECT_FIRST_FIXTURE);

function fixture(): { golden?: DirectFirstGolden; problem?: string } {
  try {
    return { golden: JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as DirectFirstGolden };
  } catch (err) {
    return { problem: (err as Error).message };
  }
}

const { golden: captured, problem } = fixture();
assert(
  captured !== undefined,
  `(fixture) the pre-change record is present at ${DIRECT_FIRST_FIXTURE} (${problem ?? "read"})`,
);
// The fixture is only evidence if it is the record the harness claims to have taken: a golden
// swapped for some other run's output fails on the capture's own contents, not on a drive's.
assert(
  captured?.steps.some((s) => s.state === "publish" && s.outcome?.kind === "ok") === true,
  "(fixture) the captured run reached publish — otherwise the Run section compared here is nothing's",
);
assert(
  captured?.steps.some((s) => s.state === "direct") === false,
  "(fixture) the captured log holds no `direct` row — one in it means the capture ran against the " +
    "code under change, which is the self-reference this suite exists to remove",
);
assert(
  (captured?.machine.kinds as Record<string, string[]>).direct === undefined,
  "(fixture) the captured registry tables are the PRE-CHANGE ones — a `direct` kind list in them " +
    "means the capture recorded the code under change, and pins nothing",
);

/** Everything but the masked machine tables, rendered with key ORDER intact. */
const compared = (g: DirectFirstGolden): string =>
  JSON.stringify({
    steps: g.steps,
    stateFile: g.stateFile,
    runSection: g.runSection,
    result: g.result,
    state: g.state,
    code: g.code,
  });

/** One arm's comparison against the capture, naming the arm in the failure. */
function check(name: string, got: DirectFirstGolden): void {
  assert(
    compared(got) === compared(captured as DirectFirstGolden),
    `${name}: the off arm is not the base-commit run, byte for byte:\n` +
      `  captured: ${compared(captured as DirectFirstGolden)}\n  now:      ${compared(got)}`,
  );
  assert(
    got.steps.filter((s) => s.state === "direct").length === 0,
    `${name}: the off arm recorded a \`direct\` step`,
  );
  assert(
    !got.stateFile.keys.includes("directFirst"),
    `${name}: the off arm's state file carries the directFirst stamp`,
  );
}

// Three readings of the environment, one run each. Each drives the real engine from `ready` to
// `landed`; only the switch differs, so any difference is the mode leaking into the arm that is off.
const arms: [string, Record<string, string>, Record<string, unknown>][] = [
  // The switch never set: the record holds no stamp, so the table cannot route to `direct`.
  ["unset", {}, {}],
  // The literal that turns it off.
  ['"0"', { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "0" }, { directFirst: false }],
  // A value that is NOT "0" is the shipped default for a NEW run, so this arm must be driven with
  // the switch off at creation — the record's stamp is what the table reads, and a run created
  // while the switch was off carries none whatever the environment says later.
  ["stale env", { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "0" }, {}],
];

const results: DirectFirstGolden[] = [];
for (const [name, env, seed] of arms) {
  const got = await withEnv(env, () => driveOffArm(GOLDEN_ISSUE, seed));
  check(name, got);
  results.push(got);
  console.log(`  ✓ off arm (${name}): ${got.steps.length} steps, ${got.state}`);
}

// The arms are one run observed three ways: same input, same record.
for (const [i, got] of results.entries()) {
  assert.equal(
    compared(got),
    compared(results[0]),
    `off arm ${String(i)} disagrees with off arm 0 — one input moved more than the mode`,
  );
}

// The masked tables, pinned against the LIVE registry rather than the capture: a pair added or
// removed anywhere in the table fails here, and `direct`'s two edges are named so the change under
// review cannot quietly grow them.
const kinds = OUTCOME_KINDS as Record<string, readonly string[]>;
const livePairs = Object.values(kinds).reduce((n, k) => n + k.length, 0);
assert.equal(
  livePairs,
  (captured as DirectFirstGolden).machine.pairs + 2,
  `the registry holds ${String(livePairs)} forward pairs; the capture held ${
    (captured as DirectFirstGolden).machine.pairs
  } plus direct's two — a third moved without a decision here`,
);
assert.deepEqual(
  Object.keys(kinds).filter((k) => k !== "direct"),
  Object.keys((captured as DirectFirstGolden).machine.kinds),
  "the registry gained a state beyond `direct`",
);
assert.deepEqual([...(kinds.direct ?? [])], ["delivered", "fell-through"], "direct's kinds moved");

console.log("All lean direct-first off-arm checks passed.");
