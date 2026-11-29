/**
 * smoke-tests/test-lean-direct-regression-round — one fix round when the direct head breaks the
 * project's own checks.
 *
 * The direct gate is red only on what the change itself broke: a tier red at head and green at the
 * base, a roster test the base passed, or a failing `command` criterion (a red already present at the
 * base is excused). Bench data (pi-ab-bench c38) had the gate catch exactly that on one task and the
 * head delivered anyway. With `PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND` on (the default), a red
 * direct gate buys ONE more developer round on the delivered head while the run's build purse still
 * has a round. The seat sees the gate's own words and fixes the implementation without touching an
 * existing test. Its fold commits on top, the gate runs again, and the newer head is delivered. Off
 * (`"0"`), a red gate is telemetry only, as before.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { withEnv } from "./lib/env-scope.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { PROJECT_SUITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";

const SUITE_TEST = "tests/retry_test.ts";
/** The project's own check: green at the base (no file yet), red while the source says BROKEN. */
const CHECKING_SUITE = { ...PROJECT_SUITE, fast: "! grep -q BROKEN src/retry.ts" };
const BROKEN = { "src/retry.ts": "export const retry = () => 2; // BROKEN\n" };
const FIXED = { "src/retry.ts": "export const retry = () => 2;\n" };
const BASE_ENV = { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" };

async function run(env: Record<string, string | undefined>, maxChildren = 3) {
  const ran = await withEnv({ ...BASE_ENV, ...env }, () =>
    runDirectCase({
      turns: [{ writes: BROKEN }, { writes: FIXED }],
      directFirst: true,
      maxChildren,
      telemetryGate: { verify: CHECKING_SUITE, testDir: "tests" },
      suiteFiles: suiteFilesOf(SUITE_TEST),
    }),
  );
  const oc = ran.result.run.steps.find((s) => s.state === "direct")?.outcome;
  return { oc, wt: ran.wt, prompts: ran.prompts };
}

// (1) On: a red gate buys one fix round, the fixed head is delivered, and the gate is green on it.
{
  const { oc, wt, prompts } = await run({ PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND: undefined });
  assert.equal(oc?.kind, "delivered");
  assert.equal(oc?.dispatches?.length, 2, "the red gate bought exactly one more round");
  assert.equal(oc?.directVerify?.verdict, "green", "the gate is green on the fixed head");
  assert.ok(!readFileSync(`${wt}/src/retry.ts`, "utf8").includes("BROKEN"), "the fix is delivered");
  assert.match(prompts[1] ?? "", /verify\.fast/, "the fix round is shown the gate's own words");
  assert.match(prompts[1] ?? "", /Do not edit, delete or weaken any existing test/);
  assert.match(String(oc?.directVerify?.reason), /regression round/, "the record says a round ran");
  console.log("  ✓ a red direct gate buys one fix round and delivers the fixed head");
}

// (2) Off: the red gate is telemetry only — one dispatch, the broken head delivered, red recorded.
{
  const { oc } = await run({ PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND: "0" });
  assert.equal(oc?.dispatches?.length, 1, "off: no fix round");
  assert.equal(oc?.directVerify?.verdict, "red", "off: the red stands as telemetry");
  console.log("  ✓ \"0\" keeps the red gate as telemetry only");
}

// (3) No round left in the purse: no fix round is bought.
{
  const { oc } = await run({ PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND: undefined }, 1);
  assert.equal(oc?.dispatches?.length, 1, "an empty purse buys nobody");
  assert.equal(oc?.directVerify?.verdict, "red");
  console.log("  ✓ a spent purse buys no fix round");
}

console.log("✓ test-lean-direct-regression-round");
