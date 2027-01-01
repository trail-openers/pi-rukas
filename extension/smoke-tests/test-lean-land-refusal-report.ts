#!/usr/bin/env bun
/** The refused-landing reason reaches both the handback comment and the host result. */
import { leanResultDocument } from "../src/headless/work-lean-result.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { handbackBody, handbackOutcome, neededFromLog } from "../src/lean/handback.ts";
import { type LeanRun, type Outcome, type Step, createRun } from "../src/lean/state.ts";

const HEAD = "a".repeat(40);
let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

function at(state: Step["state"], outcome: Outcome, n = 0): Step {
  return {
    key: `7:${state}:${n}`,
    state,
    startedAt: 1 + n,
    endedAt: 2 + n,
    outcome,
  };
}

function document(steps: Step[]): Record<string, unknown> {
  const run: LeanRun = {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: HEAD,
      branch: "lean/issue-7",
    }),
    state: "handed-back",
    steps,
  };
  return leanResultDocument(run, 10).doc;
}

function issue(doc: Record<string, unknown>): Record<string, unknown> {
  return (doc.issues as Record<string, unknown>[])[0] as Record<string, unknown>;
}

// AC1: the existing head fields render the shipped head and its verified verdict.
{
  const prior = process.env.PI_ENSEMBLE_LEAN_DIRECT_CERTIFY;
  process.env.PI_ENSEMBLE_LEAN_DIRECT_CERTIFY = "1";
  try {
    const steps = [
      at("direct", {
        kind: "delivered",
        directHead: HEAD,
        directVerify: { verdict: "green", verifiedHead: HEAD, reason: "green" },
      }),
      at("handback", {
        kind: "done",
        posted: true,
        reason: "handback comment posted",
        shippedHead: HEAD,
        shippedVerified: true,
      }),
    ];
    const body = handbackBody(7, {
      needed: "still needed",
      branch: "lean/issue-7",
      pr: { kind: "none" },
      heads: { render: true, shippedHead: HEAD, shippedVerified: true },
    });
    assert(
      body.includes(`Shipped head: \`${HEAD}\` (verified)`),
      "the comment names the exact shipped head as verified",
    );
    const gates = issue(document(steps)).gates as Record<string, unknown>;
    const handback = gates.handback as Record<string, unknown>;
    assert(
      handback.head === HEAD && handback.verified === true,
      `issues[].gates.handback publishes the existing head and verified fields (${JSON.stringify(handback)})`,
    );
  } finally {
    if (prior === undefined) delete process.env.PI_ENSEMBLE_LEAN_DIRECT_CERTIFY;
    else process.env.PI_ENSEMBLE_LEAN_DIRECT_CERTIFY = prior;
  }
}

// AC2: a decided land refusal is a distinct, bounded host failure.
{
  const refusal = (reason: string): Record<string, unknown> =>
    issue(
      document([
        at("land", { kind: "refused", reason }),
        at("handback", {
          kind: "done",
          posted: true,
          reason: "handback comment posted",
        }),
      ]),
    ).failure as Record<string, unknown>;
  const reason = `land refused: ${"merge permission requires a person ".repeat(30)}`;
  const failure = refusal(reason);
  assert(
    failure?.kind === "land-refused",
    `a refused land has failure.kind land-refused (${String(failure?.kind)})`,
  );
  assert(
    failure.message === reason.slice(0, 500),
    `the refusal message keeps its reason and is clipped to 500 characters (${String(failure.message?.length)})`,
  );
  const secret = "ghp_aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0";
  const redacted = refusal(`land refused: ${secret} ${"x".repeat(600)}`);
  assert(
    typeof redacted.message === "string" &&
      !redacted.message.includes(secret) &&
      redacted.message.length <= 500,
    "the refusal message is redacted before it is clipped",
  );
  const done = issue(
    document([
      at("handback", {
        kind: "done",
        posted: true,
        reason: "handback comment posted",
      }),
    ]),
  ).failure as Record<string, unknown> | undefined;
  assert(done === undefined || done.kind === undefined, "a done handback has no failure kind");
}

// AC3: the land step's own reason wins over the review's broader handback cause.
{
  const reason = "land refused: merge permission: a person merges this run's PR";
  const steps = [
    at("direct", { kind: "delivered", directHead: HEAD }),
    at("review", { kind: "done", reason: "review clean" }),
    at("land", { kind: "refused", reason }),
    at("handback", {
      kind: "done",
      posted: true,
      reason: "handback comment posted",
    }),
  ];
  assert(neededFromLog(steps) === reason, "the needed line is the land step's reason verbatim");
  let posted = "";
  const run: LeanRun = {
    ...createRun({ issue: 7, version: "test", models: {}, baseSha: HEAD, branch: "lean/issue-7" }),
    steps,
  };
  await handbackOutcome(
    { repoRoot: "/nonexistent", issue: 7, run, steps } as unknown as HandlerCtx,
    async (_root, _issue, body) => {
      posted = body;
    },
  );
  assert(
    posted.includes(reason) && !posted.includes("the run ended without recording why"),
    "the posted comment carries the refusal instead of the generic fallback",
  );
}

process.exit(exit);
