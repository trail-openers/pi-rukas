/**
 * smoke-tests/test-lean-direct-pair — two independent direct attempts, one delivered.
 *
 * `PI_ENSEMBLE_LEAN_DIRECT_PAIR` on (the default) makes attempt B from the run's base after A was
 * folded and gated, and delivers: the one head green on its own gate; else the selector's choice;
 * A on anything unreadable or failed. Off (`"0"`), one attempt.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { PAIR_CHOICE } from "../src/lean-direct-pair.ts";
import { withEnv } from "./lib/env-scope.ts";
import { type ChildTurn, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { PROJECT_SUITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";

const SUITE_TEST = "tests/retry_test.ts";
/** Green at the base (no file), red while the source says BROKEN. */
const CHECKING_SUITE = { ...PROJECT_SUITE, fast: "! grep -q BROKEN src/retry.ts" };
const BROKEN = { "src/retry.ts": "export const retry = () => 2; // BROKEN\n" };
const GREEN_A = { "src/retry.ts": "export const retry = () => 2; // attempt A\n" };
const GREEN_B = { "src/retry.ts": "export const retry = () => 2; // attempt B\n" };
const ENV = {
  PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
  PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
  PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND: "0",
};

async function run(turns: ChildTurn[], pair: string | undefined = undefined) {
  const ran = await withEnv({ ...ENV, PI_ENSEMBLE_LEAN_DIRECT_PAIR: pair }, () =>
    runDirectCase({
      turns,
      directFirst: true,
      maxChildren: 3,
      telemetryGate: { verify: CHECKING_SUITE, testDir: "tests" },
      suiteFiles: suiteFilesOf(SUITE_TEST),
    }),
  );
  const oc = ran.result.run.steps.find((s) => s.state === "direct")?.outcome;
  return { oc, delivered: readFileSync(`${ran.wt}/src/retry.ts`, "utf8"), prompts: ran.prompts };
}

// (1) A red, B green: B is delivered without a selector.
{
  const { oc, delivered } = await run([{ writes: BROKEN }, { writes: GREEN_B }]);
  assert.equal(oc?.kind, "delivered");
  assert.equal(oc?.dispatches?.length, 2, "A and B, no selector");
  assert.match(delivered, /attempt B/, "B's bytes are on the tree");
  assert.equal(oc?.directVerify?.verdict, "green");
  assert.match(String(oc?.directVerify?.reason), /^pair: delivered B \(only B is green/);
  assert.equal(String(oc?.directHead).length, 40);
  console.log("  ✓ only B green: B delivered");
}

// (2) A green, B red: A is delivered without a selector.
{
  const { oc, delivered } = await run([{ writes: GREEN_A }, { writes: BROKEN }]);
  assert.equal(oc?.dispatches?.length, 2);
  assert.match(delivered, /attempt A/, "A's bytes are back on the tree");
  assert.match(String(oc?.directVerify?.reason), /^pair: delivered A \(only A is green/);
  console.log("  ✓ only A green: A delivered");
}

// (3) Both green: the selector decides, and its choice of B is delivered.
{
  const { oc, delivered, prompts } = await run([
    { writes: GREEN_A },
    { writes: GREEN_B },
    { reply: "B handles every case.\nCHOICE: B" },
  ]);
  assert.equal(oc?.dispatches?.length, 3, "A, B and the selector");
  assert.match(delivered, /attempt B/);
  assert.match(String(oc?.directVerify?.reason), /^pair: delivered B \(the selector chose B\)/);
  const selector = prompts[2] ?? "";
  assert.match(selector, /attempt A/, "the selector sees A's diff");
  assert.match(selector, /attempt B/, "the selector sees B's diff");
  assert.equal([...selector.matchAll(PAIR_CHOICE)].length, 0, "the prompt cannot read as a choice");
  console.log("  ✓ both green: the selector's choice is delivered");
}

// (4) Both green, an unreadable selector answer: A stands.
{
  const { oc, delivered } = await run([
    { writes: GREEN_A },
    { writes: GREEN_B },
    { reply: "both look fine" },
  ]);
  assert.match(delivered, /attempt A/);
  assert.match(String(oc?.directVerify?.reason), /^pair: delivered A \(no readable choice\)/);
  console.log("  ✓ an unreadable choice keeps A");
}

// (5) B keeps nothing: A stands, on the tree and in the record.
{
  const { oc, delivered } = await run([{ writes: GREEN_A }, { emptyAnswer: true }]);
  assert.match(delivered, /attempt A/);
  assert.match(String(oc?.directVerify?.reason), /^pair: delivered A \(attempt B kept nothing\)/);
  console.log("  ✓ an empty B keeps A");
}

// (6) Off: one attempt, as the release before.
{
  const { oc } = await run([{ writes: GREEN_A }, { writes: GREEN_B }], "0");
  assert.equal(oc?.dispatches?.length, 1);
  assert.doesNotMatch(String(oc?.directVerify?.reason), /^pair:/);
  console.log("  ✓ \"0\" makes one attempt");
}

console.log("✓ test-lean-direct-pair");
