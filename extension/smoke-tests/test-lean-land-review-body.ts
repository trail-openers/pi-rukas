#!/usr/bin/env bun
/** A land review refusal re-drafts the PR and withdraws its verified body with it. */
import type { HandlerCtx } from "../src/lean/engine.ts";
import { landOutcome } from "../src/lean/land.ts";
import { landDeps } from "../src/lean/land-deps.ts";
import { publishBody } from "../src/lean/publish-body.ts";
import { createRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanCertificate } from "./lib/lean-ci-land-fixture.ts";
import { cleanupRigs, decided, landRig } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

try {
  const rig = await landRig({ forge: "github" });
  const head = git(rig.wt, "rev-parse", "HEAD");
  const certificate = cleanCertificate(head);
  const spec = {
    problem: "the work",
    size: "S" as const,
    criteria: [{ id: "AC1", text: "it works", verify: "test" as const }],
  };
  const steps = [
    decided("ready", { kind: "ok" }),
    decided("direct", { kind: "delivered", directHead: head }),
    decided("publish", {
      kind: "ok",
      prUrl: "https://github.com/o/r/pull/42",
      publishedHead: head,
    }),
    decided("review", {
      kind: "done",
      directCertificate: { ...certificate, causes: ["gate-red"] as typeof certificate.causes },
    }),
    decided("ci", { kind: "green" }),
  ];
  const run = {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: rig.baseSha,
      branch: "lean/issue-7",
    }),
    steps,
  };
  const ctx: HandlerCtx = {
    repoRoot: rig.repoRoot,
    issue: 7,
    run,
    steps,
    stepKey: "7:land:0",
    now: () => 1,
  };
  rig.forge.patch({
    opened: true,
    draft: false,
    prBody: publishBody({
      issue: 7,
      spec,
      draft: false,
      version: "test",
      models: {},
      baseSha: rig.baseSha,
      head,
      verified: { head, gate: "direct gate", checks: ["project tests"] },
    }),
  });

  const outcome = await rig.within(() => landOutcome(ctx, landDeps(true)));
  const forged = rig.forge.read();
  const body = forged.prBody ?? "";
  assert(
    outcome.draft === true && forged.draft === true,
    `the land refusal put the PR back to draft (${JSON.stringify(outcome)})`,
  );
  assert(
    body.includes("not verified (draft)") &&
      body.includes("- draft:") &&
      !body.includes("head: verified"),
    `the re-draft also restored the draft body (${body})`,
  );
} finally {
  cleanupRigs();
  cleanupRoots();
}

process.exit(failures());
