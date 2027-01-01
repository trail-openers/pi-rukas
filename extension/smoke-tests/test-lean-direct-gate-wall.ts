/**
 * smoke-tests/test-lean-direct-gate-wall — the direct gate's own wall.
 *
 * The direct gate is telemetry: it never routes and never drops the head. On large project suites
 * it still ran for 36–41 minutes per run (pi-ab-bench c38: roster at head and base on a ~5,500-test
 * suite), and the run's delivered head was the same either way. `PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS`
 * bounds it when an operator sets it: a positive number of milliseconds, that wall; absent or `"0"`,
 * no wall (#2759 retired the 10-minute default). A leg that would start past the wall, or is cut by it, records `unknown` with
 * the wall named. The head is delivered either way.
 */
import assert from "node:assert";
import { withEnv } from "./lib/env-scope.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { PROJECT_SUITE, SOURCE_WRITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";

const SUITE_TEST = "tests/retry_test.ts";
/** A project suite that takes longer than the row's wall at HEAD, but is cheap at the base. */
const SLOW_SUITE = {
  ...PROJECT_SUITE,
  fast: "if [ -f src/retry.ts ]; then sleep 20; fi; ./run-all.sh",
};
const BASE_ENV = { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" };

async function gate(
  env: Record<string, string | undefined>,
  verify: Record<string, string> = SLOW_SUITE,
) {
  const started = Date.now();
  const ran = await withEnv({ ...BASE_ENV, ...env }, () =>
    runDirectCase({
      turns: [{ writes: SOURCE_WRITE }],
      directFirst: true,
      telemetryGate: { verify, testDir: "tests" },
      suiteFiles: suiteFilesOf(SUITE_TEST),
    }),
  );
  const oc = ran.result.run.steps.find((s) => s.state === "direct")?.outcome;
  const publish = ran.result.run.steps.find((s) => s.state === "publish");
  return { oc, ms: Date.now() - started, publish };
}

// (1) A wall shorter than the suite: the leg is cut, the verdict is unknown with the wall named,
// and the head is still delivered.
{
  const { oc, ms } = await gate({ PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: "1000" });
  assert.equal(oc?.kind, "delivered", "the head is delivered whatever the gate says");
  assert.equal(oc?.directVerify?.verdict, "unknown", "a cut leg is a refusal to grade");
  assert.equal(oc?.directVerify?.wallCut, true, "the record says the clock cut it, as a value");
  assert.match(String(oc?.directVerify?.reason), /wall/, "the reason names the wall");
  assert.ok(ms < 15_000, `the gate stopped near its wall, not after the 20 s suite (took ${ms} ms)`);
  console.log("  ✓ a wall shorter than the suite cuts the gate to unknown and keeps the head");
}

// (1b) A leg the wall kills cannot clean up after itself. What it left in the tree is removed before
// the gate answers, so `publish`, which refuses a dirty tree, still ships the delivered head.
{
  const dirty = {
    ...PROJECT_SUITE,
    fast: "echo x > scratch.tmp; if [ -f src/retry.ts ]; then sleep 20; fi; rm -f scratch.tmp; ./run-all.sh",
  };
  const { oc, publish } = await gate({ PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: "1000" }, dirty);
  assert.equal(oc?.directVerify?.verdict, "unknown", "the cut leg is a refusal");
  assert.notEqual(publish?.outcome?.kind, "error", `publish is not refused (got ${JSON.stringify(publish?.outcome).slice(0, 200)})`);
  console.log("  ✓ a killed leg's leftovers are removed, so publish still ships the head");
}

// (1c) A red whose confirmation the wall cuts keeps its first run's words, instead of vanishing.
{
  const red = {
    ...PROJECT_SUITE,
    fast: "if [ -f src/retry.ts ]; then sleep 0.7; echo FAIL-MARKER; exit 1; fi; ./run-all.sh",
  };
  const { oc } = await gate({ PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: "1000" }, red);
  assert.match(String(oc?.directVerify?.reason), /verify\.fast/, "the tier is named");
  assert.match(String(oc?.directVerify?.reason), /wall/, "the wall is named");
  console.log("  ✓ a red cut short by the wall is still reported against its tier");
}

// (2) "0" is no wall: the slow suite runs to its end and grades green.
{
  const fast = {
    ...PROJECT_SUITE,
    fast: "if [ -f src/retry.ts ]; then sleep 4; fi; ./run-all.sh",
  };
  const { oc } = await gate({ PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: "0" }, fast);
  assert.equal(oc?.directVerify?.verdict, "green", "without a wall the suite runs and grades");
  assert.equal(oc?.directVerify?.wallCut, undefined, "and nothing says it was cut");
  console.log("  ✓ \"0\" restores the unbounded gate");
}

// (3) Absent: no wall (#2759; it was 10 minutes), so the suite runs and grades.
{
  const fast = {
    ...PROJECT_SUITE,
    fast: "if [ -f src/retry.ts ]; then sleep 4; fi; ./run-all.sh",
  };
  const { oc } = await gate({ PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: undefined }, fast);
  assert.equal(oc?.directVerify?.verdict, "green", "absent is no wall: the suite runs and grades");
  console.log("  ✓ absent is no wall");
}

console.log("✓ test-lean-direct-gate-wall");
