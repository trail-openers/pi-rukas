#!/usr/bin/env bun
/**
 * lean/publish over a head the DIRECT gate certified (`lean-certified-head.ts`).
 *
 * The direct route freezes no contract, so a `command` criterion its gate did not run used to stop
 * `publish` before the push: the finished head stayed inside the clone and the run ended with nothing
 * on origin. It is published as a DRAFT whose table names the criterion and the gate's own reason.
 * Both rows use real git and a real bare origin (`noPush`: origin has no run branch when the step starts).
 */
import { rmSync } from "node:fs";
import { certification, directGreenAt } from "../src/lean-certified-head.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { type PiSpec, renderPiSpec } from "../src/lean/spec.ts";
import type { Step } from "../src/lean/state.ts";
import { commandLeg } from "../src/lean-direct-command.ts";
import { buildDirectVerify, directVerifyProblem } from "../src/lean-direct-fields.ts";
import { ROOTS, defaultSpec, originHead, runPublish } from "./lib/lean-publish-fixture.ts";
import { logFor } from "./lib/lean-publish-log.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const spec: PiSpec = {
  ...defaultSpec(),
  criteria: [
    { id: "AC1", text: "a transient failure is retried", verify: "test" },
    {
      id: "AC2",
      text: "the existing suite still passes",
      verify: "command",
      command: "tests/gone.test.sh",
    },
  ],
};
const green = { verdict: "green" as const, reason: "every leg that ran passed" };

// A green record without a passing test roster is telemetry, not test-gate evidence.
{
  const r = await runPublish({ issue: 2680, spec, noPush: true, directVerify: green });
  assert(
    r.body.includes("no test is known to hold it") && !r.body.includes("test gate green at"),
    "a direct green without a roster never claims a green test gate",
  );
}

// The direct head and the head the gate actually read must be the same commit.
{
  const head = "a".repeat(40);
  const other = "b".repeat(40);
  const result = certification(
    [
      {
        key: "1:direct:0",
        state: "direct",
        startedAt: 1,
        outcome: {
          kind: "delivered",
          directHead: head,
          directVerify: { verdict: "green", verifiedHead: other, reason: "green at another head" },
        },
      },
    ],
    head,
  );
  assert(!("head" in result), "a gate green at another head does not certify the direct head");
}

// A direct green that left AC2 unrun: the head reaches origin, as a draft that says so.
{
  const r = await runPublish({
    issue: 2676,
    spec,
    noPush: true,
    directVerify: {
      ...green,
      commandNotRunnable: { AC2: "tests/gone.test.sh does not exist at base" },
    },
  });
  assert(
    r.threw === undefined && r.outcome?.kind === "ok",
    `(unrun) publish does not refuse the head (${r.threw?.message ?? String(r.outcome?.kind)})`,
  );
  assert(
    originHead(r.origin, "lean/issue-2676") === r.head,
    "(unrun) origin's run branch holds the direct head",
  );
  assert(r.forge.prCreateCalls[0]?.draft === true, "(unrun) the PR is opened as a draft");
  assert(
    r.body.includes("not executed (command): tests/gone.test.sh does not exist at base"),
    "(unrun) the PR body names the unrun criterion and the gate's reason",
  );
  assert(r.body.includes("not verified (draft)"), "(unrun) the body claims no verified head");
}

// The gate ran AC2: the body says so, and the PR is still a draft, because no `verify` judged the head.
{
  const r = await runPublish({
    issue: 2677,
    spec,
    noPush: true,
    directVerify: { ...green, commandCriteria: { AC2: "passed" } },
  });
  assert(
    r.threw === undefined && r.forge.prCreateCalls[0]?.draft === true,
    `(ran) the head is published as a draft (${r.threw?.message ?? "ok"})`,
  );
  assert(
    r.body.includes("passed (command; test file unchanged since base)"),
    "(ran) the body tabulates the criterion the direct gate executed",
  );
}

// A direct green is not a verified head: the PR body, the review's PR comment and the handback all say the
// same sentence about it, and a direct head without a green is claimed by none of them.
for (const verdict of ["green", "red"] as const) {
  const directVerify = { verdict, reason: "the legs' words", commandCriteria: { AC2: "passed" } };
  const issue = verdict === "green" ? 2678 : 2679;
  const r = await runPublish({ issue, spec, noPush: true, directVerify });
  const steps: Step[] = [
    ...logFor(issue, { directVerify }, r.head),
    {
      key: `${String(issue)}:publish:0`,
      state: "publish",
      startedAt: 3,
      outcome: { kind: "ok", publishedHead: r.head },
    },
  ];
  let posted = "";
  steps.push({
    key: `${String(issue)}:review:0`,
    state: "review",
    startedAt: 4,
    outcome: { kind: "done", reason: "clean" },
  });
  await handbackOutcome(
    { repoRoot: r.repoRoot, issue, steps, run: { steps }, now: () => 9 } as unknown as HandlerCtx,
    async (_root, _issue, body) => {
      posted = body;
    },
    async () => r.head,
  );
  const surfaces = { body: r.body, handback: posted };
  for (const [name, text] of Object.entries(surfaces)) {
    assert(
      text !== "" &&
        text.includes(directGreenAt(r.head)) === (verdict === "green") &&
        !text.includes("Verified head: `") &&
        !text.includes("certified head"),
      `(${verdict}) the ${name} ${verdict === "green" ? "says direct gate green at the head" : "claims no green"} and no verified head (${text.slice(0, 2000)})`,
    );
  }
}

// A refused leg's record stays loadable: 33 command criteria is more than the leg accepts and more than
// the record holds, so an unbounded map would make the whole run unreadable after the head was made.
{
  const leg = await commandLeg({
    criteria: Array.from({ length: 33 }, (_, i) => ({
      id: `AC${String(i + 1)}`,
      text: "t",
      verify: "command" as const,
      command: "tests/x.test.sh",
    })),
    template: "sh {file}",
    wt: "/nonexistent",
    baseSha: "a".repeat(40),
    exec: async () => {
      throw new Error("the leg must refuse before it runs anything");
    },
    left: () => 60_000,
    bounded: () => 60_000,
  });
  const record = buildDirectVerify({
    verdict: "unknown",
    reason: leg.refused ?? "",
    commandNotRunnable: leg.notRunnable,
  });
  assert(
    leg.refused !== undefined && directVerifyProblem(record) === undefined,
    `(over the cap) the refused leg's record loads (${directVerifyProblem(record) ?? "ok"})`,
  );
}

for (const root of ROOTS) rmSync(root, { recursive: true, force: true });
process.exit(exit);
