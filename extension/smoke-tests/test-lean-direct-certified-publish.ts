#!/usr/bin/env bun
/**
 * lean/publish over a head the DIRECT gate certified (`lean-certified-head.ts`).
 *
 * The direct route freezes no contract, so a `command` criterion its gate did not run used to stop
 * `publish` before the push: the finished head stayed inside the clone and the run ended with nothing
 * on origin. It is published as a DRAFT whose table names the criterion and the gate's own reason.
 * Both rows use real git and a real bare origin (`noPush`: origin has no run branch when the step starts).
 */
import type { PiSpec } from "../src/lean/spec.ts";
import { commandLeg } from "../src/lean-direct-command.ts";
import { buildDirectVerify, directVerifyProblem } from "../src/lean-direct-fields.ts";
import { ROOTS, defaultSpec, originHead, runPublish } from "./lib/lean-publish-fixture.ts";
import { rmSync } from "node:fs";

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
