#!/usr/bin/env bun
/** A refusal-loop reviewer reports harness evidence, never its own narrative. */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { mock } from "bun:test";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const command = "gh pr merge 5 --squash";
const refusal = {
  role: "adversarial-review",
  ok: false,
  text: "child narrative must not win",
  toolUses: [],
  ms: 1,
  exitCode: 143,
  killCause: "refusal-loop",
  loopEvidence: { tool: "bash", count: 5, fingerprint: "fp", command, kind: "refusal" },
};

let adversarialResult = refusal;
let lensResult = {
  verdict: "APPROVED",
  lenses: [],
  findings: [],
  noReview: false,
  unrecorded: false,
};
let lensCalls = 0;
const actualAdversarial = await import(`${root}/adversarial.ts`);
const actualTree = await import(`${root}/lean-direct-proof-review-tree.ts`);
const actualLens = await import(`${root}/lens-review.ts`);
const actualRoundCap = await import(`${root}/lens-round-cap.ts`);
mock.module(`${root}/adversarial.ts`, () => ({
  ...actualAdversarial,
  runAdversarialLoop: async () => adversarialResult,
}));
mock.module(`${root}/lean-direct-proof-review-tree.ts`, () => ({
  ...actualTree,
  openScratch: async () => true,
  closeScratch: () => undefined,
}));
mock.module(`${root}/lens-review.ts`, () => ({
  ...actualLens,
  runLensReview: async () => {
    lensCalls++;
    return lensResult;
  },
}));
mock.module(`${root}/lens-round-cap.ts`, () => ({
  ...actualRoundCap,
  admitLensRound: async () => ({ admitted: true, release: async () => undefined, key: "key" }),
}));

const { runTicketReviewRound } = await import(`${root}/lean-ticket-reviewers.ts`);
const result = await runTicketReviewRound({
  repoRoot: "/tmp",
  ledgerCwd: "/tmp",
  issue: 1,
  exec: async () => ({ stdout: "", stderr: "" }),
  headless: false,
  base: "a".repeat(40),
  head: "b".repeat(40),
  branch: "feature/test",
  round: 1,
  criteria: "",
  context: "",
});
assert(
  result.why?.includes("refusal-loop") === true &&
    result.why.includes(command) &&
    !result.why.includes("child narrative"),
  `the ticket review names the cap and command, not the child narrative (${result.why})`,
);

// A lens cap kill is terminal for this ticket-review attempt, not an incomplete
// review that the outer loop dispatches a second time.
adversarialResult = {
  ...refusal,
  ok: true,
  killCause: undefined,
  text: "VERDICT: APPROVED",
  adversarialRounds: [{ verdictParsed: true }],
};
lensResult = {
  verdict: "REVIEW_INCOMPLETE",
  lenses: [
    {
      lens: "security",
      ok: false,
      ms: 1,
      startMs: 0,
      findings: [],
      attempts: 1,
      blocked: true,
      killCause: "refusal-loop",
      loopEvidence: refusal.loopEvidence,
    },
  ],
  findings: [],
  noReview: false,
  unrecorded: false,
  capKill: "refusal-loop",
  capKillEvidence: refusal.loopEvidence,
};
lensCalls = 0;
const lensRefusal = await runTicketReviewRound({
  repoRoot: "/tmp",
  ledgerCwd: "/tmp",
  issue: 1,
  exec: async () => ({ stdout: "", stderr: "" }),
  headless: false,
  base: "a".repeat(40),
  head: "b".repeat(40),
  branch: "feature/test",
  round: 1,
  criteria: "",
  context: "",
});
assert(lensCalls === 1, `a refusal-loop lens is not retried (${String(lensCalls)} calls)`);
assert(
  lensRefusal.why?.includes("refusal-loop") === true && lensRefusal.why.includes(command),
  `the lens refusal names the cap and command (${lensRefusal.why})`,
);

console.log(`\nrefusal-loop ticket review ${failures() === 0 ? "green" : "RED"}`);
process.exit(failures());
