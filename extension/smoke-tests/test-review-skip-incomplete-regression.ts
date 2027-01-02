import assert from "node:assert/strict";
import {
  type CertificateFacts,
  certify,
  loadedCertificate,
} from "../src/lean-direct-certificate.ts";
import { gatherCertificate } from "../src/lean-direct-certificate-read.ts";
import { directLandRefusal } from "../src/lean-direct-land.ts";
import type { Outcome } from "../src/lean/state.ts";
import { TEST_ONLY, gated } from "./lib/lean-direct-certificate-run-rig.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

let capturedHead = "";
const result = await direct(
  reviewer({}, "REVIEW: DONE"),
  {},
  () => {},
  (ctx) => {
    gated()(ctx);
    const directOutcome = ctx.steps.find((step) => step.state === "direct")?.outcome;
    if (directOutcome !== undefined) delete directOutcome.ticketReview;
  },
  {},
  async (ctx, deps) => {
    const directOutcome = ctx.steps.find((step) => step.state === "direct")?.outcome;
    const head = directOutcome?.directHead;
    assert(head !== undefined, "the fixture has a direct head");
    capturedHead = head;
    const facts = {
      head,
      issueBody: TEST_ONLY,
      autoMerge: true,
      origin: head,
      complete: true,
      switchedOff: {
        name: "PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP",
        value: "1",
      },
    } as unknown as Parameters<typeof gatherCertificate>[2];
    const certificate = await gatherCertificate(ctx, deps, facts);
    const outcome = {
      kind: "done",
      directCertificate: certificate,
      directReviewSwitchedOff: {
        name: "PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP",
        value: "1",
      },
      directReviewSkipLanding: {
        name: "PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP_LAND",
        value: "1",
        operatorDecision: "allowed",
      },
    } as unknown as Outcome;
    return { outcome };
  },
);

const previousLand = process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
try {
  assert(result.outcome !== undefined, "the certificate row produced an outcome");
  assert(
    result.outcome.directCertificate?.causes.includes("review-incomplete") === true,
    "a missing ticket review remains a blocking certificate cause",
  );
  assert(
    loadedCertificate(result.outcome.directCertificate)?.causes.includes("review-incomplete") ===
      true,
    "the missing-ticket-review cause survives certificate reload",
  );
  const refusal = directLandRefusal(
    [
      {
        key: "7:review:0",
        state: "review",
        startedAt: 3,
        outcome: result.outcome,
      },
    ],
    capturedHead,
  );
  assert(
    refusal !== undefined,
    "an opted-in skipped head with no ticket review must remain blocked",
  );

  const current = result.outcome.directCertificate;
  assert(current !== undefined, "the certificate row has a certificate");
  const legacyFacts: CertificateFacts = {
    head: current.head,
    gate: current.gate,
    criteria: current.criteria,
    review: current.review,
    autoMerge: current.autoMerge,
    authorAllowed: current.authorAllowed,
    gateFiles: current.gateFiles,
    shas: current.shas,
  };
  const legacyOutcome = { ...result.outcome, directCertificate: certify(legacyFacts) };
  assert(
    directLandRefusal(
      [
        {
          key: "7:review:0",
          state: "review",
          startedAt: 3,
          outcome: legacyOutcome,
        },
      ],
      capturedHead,
    ) !== undefined,
    "a skipped certificate without the ticket-review fact cannot use the landing override",
  );
} finally {
  if (previousLand === undefined) delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
  else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = previousLand;
  cleanupRoots();
}
