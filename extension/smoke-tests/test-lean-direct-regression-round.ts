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
import { execFileSync } from "node:child_process";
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

async function run(
  env: Record<string, string | undefined>,
  maxChildren = 3,
  second: Record<string, string> = FIXED,
  verify: Record<string, string> = CHECKING_SUITE,
) {
  const ran = await withEnv({ ...BASE_ENV, ...env }, () =>
    runDirectCase({
      turns: [{ writes: BROKEN }, { writes: second }],
      directFirst: true,
      maxChildren,
      telemetryGate: { verify, testDir: "tests" },
      suiteFiles: suiteFilesOf(SUITE_TEST),
    }),
  );
  const oc = ran.result.run.steps.find((s) => s.state === "direct")?.outcome;
  return { oc, wt: ran.wt, prompts: ran.prompts, run: ran.result.run };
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
  assert.match(String(oc?.directVerify?.reason), /regression round fixed/, "the record says so");
  console.log("  ✓ a red direct gate buys one fix round and delivers the fixed head");
}

// (2) Off: the red gate is telemetry only — one dispatch, the broken head delivered, red recorded.
{
  const { oc } = await run({ PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND: "0" });
  assert.equal(oc?.dispatches?.length, 1, "off: no fix round");
  assert.equal(oc?.directVerify?.verdict, "red", "off: the red stands as telemetry");
  console.log('  ✓ "0" keeps the red gate as telemetry only');
}

// (3) No round left in the purse: no fix round is bought.
{
  const { oc } = await run({ PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND: undefined }, 1);
  assert.equal(oc?.dispatches?.length, 1, "an empty purse buys nobody");
  assert.equal(oc?.directVerify?.verdict, "red");
  console.log("  ✓ a spent purse buys no fix round");
}

// (4) A round that leaves the gate still red earns nothing: the FIRST head and its red stand, and
// the worktree is back on that head, so publish ships exactly what the record names.
{
  const STILL = { "src/retry.ts": "export const retry = () => 3; // BROKEN again\n" };
  const {
    oc,
    wt,
    run: rec,
  } = await run({ PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND: undefined }, 3, STILL);
  assert.equal(oc?.dispatches?.length, 2, "the round was bought");
  assert.equal(oc?.directVerify?.verdict, "red", "the first red stands");
  assert.ok(
    readFileSync(`${wt}/src/retry.ts`, "utf8").includes("() => 2"),
    "the first head's bytes",
  );
  assert.equal(rec.steps.find((s) => s.state === "publish")?.outcome?.kind !== "error", true);
  const reason = String(oc?.directVerify?.reason);
  const m = /regression round rejected \(the gate is still red; round head ([0-9a-f]{40})\)/.exec(
    reason,
  );
  assert.ok(m, `the record names the rejected round and its head (${reason.slice(0, 200)})`);
  const g = (...argv: string[]) => execFileSync("git", argv, { cwd: wt }).toString().trim();
  const round = m?.[1] ?? "";
  assert.equal(g("rev-parse", "HEAD^"), round, "the delivered head sits on the rejected round");
  assert.match(
    g("show", `${round}:src/retry.ts`),
    /BROKEN again/,
    "the round's own bytes are in the history",
  );
  assert.equal(
    g("rev-parse", "HEAD^{tree}"),
    g("rev-parse", `${round}^^{tree}`),
    "the first head's tree is delivered",
  );
  assert.equal(oc?.directHead, g("rev-parse", "HEAD"), "the record names the delivered commit");
  console.log("  ✓ a round that stays red keeps the first head and its red");
}

// (5) A long red reason stays within the record's cap after the round, and the run loads.
{
  const noisy = {
    ...CHECKING_SUITE,
    fast: "for i in $(seq 1 400); do echo noise-line-$i; done; ! grep -q BROKEN src/retry.ts",
  };
  const { oc } = await run(
    { PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND: undefined },
    3,
    FIXED,
    noisy,
  );
  assert.ok(String(oc?.directVerify?.reason).length <= 1200, "the reason fits the record's cap");
  console.log("  ✓ the round's reason fits the record's cap");
}

// (6) A round child that rewrites HEAD itself (an amend of the first head) made no round commit: the
// tree and branch go back to the first head, nothing of the child's is kept, and no round head is named.
{
  const AMEND = { "src/retry.ts": "export const retry = () => 4; // BROKEN amended\n" };
  const ran = await withEnv(
    { ...BASE_ENV, PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND: undefined },
    () =>
      runDirectCase({
        turns: [
          { writes: BROKEN },
          {
            writes: AMEND,
            git: [
              ["add", "-A"],
              [
                "-c",
                "user.name=c",
                "-c",
                "user.email=c@c",
                "commit",
                "-q",
                "--amend",
                "-m",
                "child amended",
              ],
            ],
          },
        ],
        directFirst: true,
        maxChildren: 3,
        telemetryGate: { verify: CHECKING_SUITE, testDir: "tests" },
        suiteFiles: suiteFilesOf(SUITE_TEST),
      }),
  );
  const oc = ran.result.run.steps.find((s) => s.state === "direct")?.outcome;
  const g = (...argv: string[]) => execFileSync("git", argv, { cwd: ran.wt }).toString().trim();
  assert.equal(oc?.directHead, g("rev-parse", "HEAD"), "the record names the tree's head");
  assert.ok(
    !g("log", "--format=%s").includes("child amended"),
    "the child's own commit is not delivered",
  );
  assert.doesNotMatch(String(oc?.directVerify?.reason), /round head/, "no round head is claimed");
  assert.match(
    readFileSync(`${ran.wt}/src/retry.ts`, "utf8"),
    /\(\) => 2/,
    "the first head's bytes",
  );
  console.log("  ✓ a round child that amends HEAD keeps nothing and claims no round head");
}

console.log("✓ test-lean-direct-regression-round");
