#!/usr/bin/env bun
/** The shipped-head and refused-landing facts on the lean comment and host result. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildCapabilities } from "../src/headless/capabilities.ts";
import { FAILURE_KINDS } from "../src/headless/failure.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";
import { leanResultDocument } from "../src/headless/work-lean-result.ts";
import { certify } from "../src/lean-direct-certificate.ts";
import { landHeldCause } from "../src/lean-land-review.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { handbackOutcome, neededFromLog } from "../src/lean/handback.ts";
import { type LeanRun, type Step, createRun } from "../src/lean/state.ts";
import { HEAD, driveLean, stepWith } from "./lib/lean-result-fixture.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

function run(steps: Step[], state: LeanRun["state"] = "handed-back"): LeanRun {
  return {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: HEAD,
      branch: "lean/issue-7",
    }),
    state,
    steps,
  };
}

function issue(doc: Record<string, unknown>): Record<string, unknown> {
  return (doc.issues as Record<string, unknown>[])[0] as Record<string, unknown>;
}

// AC1: the engine path derives the shipped head and its verdict from the record.
// A verified handback needs the completed clean certificate, not just directVerify telemetry.
{
  const certificate = certify({
    head: HEAD,
    gate: {
      from: "direct",
      head: HEAD,
      verdict: "green",
      cut: false,
      certifySwitchedOff: false,
      legSeconds: null,
      roster: { total: 1, failed: 0, baseVersionRed: 0, editedFiles: [] },
    },
    criteria: { commands: {}, manual: 0, test: 1 },
    review: {
      switchedOff: false,
      complete: true,
      refMoved: false,
      blocking: 0,
      unproven: 0,
      refused: 0,
      witnesses: null,
    },
    autoMerge: true,
    authorAllowed: null,
    gateFiles: [],
    shas: {
      direct: HEAD,
      gate: HEAD,
      reviewed: HEAD,
      published: HEAD,
      origin: HEAD,
      worktree: HEAD,
      pr: null,
    },
  });
  const steps = [
    stepWith("direct", {
      kind: "delivered",
      directHead: HEAD,
      directVerify: { verdict: "green", verifiedHead: HEAD, reason: "green" },
    }),
    stepWith("publish", {
      kind: "ok",
      prUrl: "https://example.test/pull/7",
      publishedHead: HEAD,
      draft: false,
    }),
    stepWith("review", {
      kind: "done",
      reason: "review clean",
      directCertificate: certificate,
      prReadBack: { head: HEAD, draft: false },
    }),
    stepWith("ci", { kind: "green" }),
    stepWith("land", {
      kind: "refused",
      reason: "land refused: a person merges this run's PR",
      personMerges: true,
    }),
  ];
  let body = "";
  const outcome = await handbackOutcome(
    { repoRoot: "/nonexistent", issue: 7, run: run(steps), steps } as unknown as HandlerCtx,
    async (_root, _issue, posted) => {
      body = posted;
    },
  );
  assert(
    body.includes(`Shipped head: \`${HEAD}\` (verified)`),
    "the engine-path comment names the shipped head as verified",
  );
  assert(
    outcome.shippedHead === HEAD && outcome.shippedVerified === true,
    "the engine-path handback records the same verified head",
  );
  const withHandback = [...steps, stepWith("handback", outcome)];
  const gates = issue(leanResultDocument(run(withHandback), 10).doc).gates as Record<string, unknown>;
  const handback = gates.handback as Record<string, unknown>;
  assert(
    handback.head === HEAD && handback.verified === true,
    `gates.handback publishes the existing head and verified fields (${JSON.stringify(handback)})`,
  );
  assert(
    steps[0]?.outcome?.directVerify?.verifiedHead === handback.head,
    "the gate's verifiedHead is the same head gates.handback names",
  );
}

// AC2: a decided land refusal is a distinct, redacted, bounded host failure.
{
  const reason = `land refused: ${"merge permission requires a person ".repeat(30)}`;
  const refused = await driveLean("handed-back", 10, [
    stepWith("land", { kind: "refused", reason }),
    stepWith("handback", {
      kind: "done",
      posted: true,
      reason: "handback comment posted",
    }),
  ]);
  const failure = (refused.issue?.failure ?? {}) as Record<string, unknown>;
  assert(
    failure.kind === "land-refused",
    `a refused land has failure.kind land-refused (${String(failure.kind)})`,
  );
  assert(
    failure.message === reason.slice(0, 500),
    `the refusal message keeps its reason and is clipped to 500 characters (${String((failure.message as string | undefined)?.length)})`,
  );
  assert(
    refused.violations.length === 0,
    `the verb output contract stays clean (${refused.violations.join("; ")})`,
  );
  const gates = refused.issue?.gates as Record<string, unknown> | undefined;
  const handback = gates?.handback as Record<string, unknown> | undefined;
  assert(
    handback?.reason === "handback comment posted",
    `gates.handback.reason keeps the handback step's own line (${String(handback?.reason)})`,
  );

  const secret = "ghp_aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0";
  const redacted = await driveLean("handed-back", 10, [
    stepWith("land", { kind: "refused", reason: `land refused: ${secret} ${"x".repeat(600)}` }),
    stepWith("handback", { kind: "done", posted: true }),
  ]);
  const message = (redacted.issue?.failure as Record<string, unknown> | undefined)?.message;
  assert(
    typeof message === "string" && !message.includes(secret) && message.length <= 500,
    "the refusal message is redacted before it is clipped",
  );

  const plain = await driveLean("handed-back", 10, [
    stepWith("handback", { kind: "done", posted: true, reason: "handback comment posted" }),
  ]);
  assert(
    plain.issue?.failure === undefined,
    "a plain done handback keeps its prior absent failure",
  );
}

// AC3: the land step's own reason wins over the review's broader handback cause.
{
  const reason = "land refused: merge permission: a person merges this run's PR";
  const steps = [
    stepWith("direct", { kind: "delivered", directHead: HEAD }),
    stepWith("review", { kind: "done", reason: "review clean" }),
    stepWith("land", { kind: "refused", reason }),
  ];
  assert(
    neededFromLog(steps).includes(reason),
    "the needed line carries the land step's reason verbatim",
  );
  assert(
    landHeldCause(steps, steps[2] as Step)?.includes(reason),
    "the land reader returns the refusal reason",
  );
  const repaired = [
    stepWith("direct", { kind: "delivered", directHead: HEAD }),
    stepWith("review", { kind: "done", reason: "review clean" }),
    stepWith("ci", { kind: "red", reason: "an earlier repair round was red" }),
    stepWith("ci", { kind: "green" }, 1),
    stepWith("land", { kind: "refused", reason }),
    stepWith("handback", { kind: "done", posted: true }),
  ];
  assert(
    neededFromLog(repaired).includes(reason),
    "an earlier red round cannot replace the newest land refusal",
  );
  repaired[2] = stepWith("ci", {
    kind: "red",
    reason: `the PR conflicts with its base at ${HEAD}; restart from the new base`,
  });
  assert(
    neededFromLog(repaired).includes(reason),
    "a base conflict from an earlier round cannot replace the land refusal",
  );
  const draftSteps = [
    stepWith("direct", { kind: "delivered", directHead: HEAD }),
    stepWith("review", { kind: "done", reason: "review clean" }),
    stepWith("land", { kind: "refused", reason, draft: true }),
  ];
  const draftNeeded = neededFromLog(draftSteps);
  assert(
    draftNeeded.includes(reason) && /stays a draft/.test(draftNeeded),
    "a refused land keeps both its reason and the existing draft explanation",
  );
  let posted = "";
  await handbackOutcome(
    { repoRoot: "/nonexistent", issue: 7, run: run(steps), steps } as unknown as HandlerCtx,
    async (_root, _issue, body) => {
      posted = body;
    },
  );
  assert(
    posted.includes(reason) && !posted.includes("the run ended without recording why"),
    "the engine-path comment carries the refusal instead of the generic fallback",
  );

  const longReason = `land refused: ${"x".repeat(2100)}`;
  const longSteps = [stepWith("land", { kind: "refused", reason: longReason })];
  let clipped = "";
  await handbackOutcome(
    {
      repoRoot: "/nonexistent",
      issue: 7,
      run: run(longSteps),
      steps: longSteps,
    } as unknown as HandlerCtx,
    async (_root, _issue, body) => {
      clipped = body;
    },
  );
  assert(
    clipped.includes(longReason.slice(0, 2000)) &&
      clipped.includes("[truncated at 2000 characters]"),
    "the refusal keeps the comment's existing 2000-character clip",
  );
}

// AC5: a valid non-land process failure keeps its old classification and comment fallback.
// The frozen-test route, including its repair state, is retired from the durable record.
{
  const failed = stepWith("direct", { kind: "no-runner" });
  const result = await driveLean("handed-back", 10, [
    failed,
    stepWith("handback", { kind: "done", posted: true }),
  ]);
  const failure = result.issue?.failure as Record<string, unknown> | undefined;
  assert(
    failure?.kind === "process",
    `a non-land process failure keeps failure.kind process (${String(failure?.kind)})`,
  );
  assert(
    neededFromLog([failed, stepWith("handback", { kind: "done", posted: true })]) ===
      "the run ended without recording why",
    "a non-land process failure keeps the existing comment fallback",
  );
}

// AC4: the additive kind and its documentation are published without a schema bump.
{
  assert(
    (FAILURE_KINDS as readonly string[]).includes("land-refused") &&
      (buildCapabilities().contracts.resultSchema.failureKinds as readonly string[]).includes(
        "land-refused",
      ) &&
      RESULT_SCHEMA_VERSION === 5,
    "land-refused is published by FAILURE_KINDS and capabilities while the result schema stays 5",
  );
  const host = readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "docs", "headless.md"),
    "utf8",
  );
  assert(
    host.includes("| `land-refused` |") && host.includes('"land-refused", "cap"'),
    "docs/headless.md publishes land-refused in the failure table and capabilities example",
  );
  assert(
    host.includes("`gates.handback.reason` keeps the handback step's own line"),
    "docs/headless.md distinguishes the handback reason from a refused land reason",
  );
}

process.exit(exit);
