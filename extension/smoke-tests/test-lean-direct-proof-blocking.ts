/**
 * smoke-tests/test-lean-direct-proof-blocking — on a direct-only run, a proven HIGH or CRITICAL finding blocks
 * the certificate, a regression and an unmet requirement alike.
 *
 *  - (X8) a HIGH red at the base too is disclosed in the disclose-only bytes, no fixer runs, and it blocks;
 *  - (R) after a repair the driver runs the earlier checks again: one that is still red holds the head although
 *    the second reviewer finds nothing, one that passes on every run is settled;
 *  - (X8, X19) an unproven finding and any MEDIUM or LOW never block;
 */

import path from "node:path";

import { blockingOf } from "../src/lean-direct-certificate-read.ts";
import type { ProofFinding, ProofVerdict } from "../src/lean-direct-proof-review-checks.ts";
import { put } from "./lib/lean-build-fixture.ts";
import {
  ADD,
  A_FINDING,
  ISSUE,
  KEEP_A,
  N_FINDING,
  at,
  children,
} from "./lib/lean-direct-proof-fix-fixture.ts";
import {
  NEW_BEHAVIOUR_CHECK,
  REGRESSION_CHECK,
  SUBTRACT_CHECK,
  direct,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const deps = { fetchIssueBody: async () => ISSUE };
const B = { "proof-checks/b.sh": SUBTRACT_CHECK };
const A = { "proof-checks/a.sh": REGRESSION_CHECK };
const N = { "proof-checks/n.sh": NEW_BEHAVIOUR_CHECK };

// The reason names the evidence record (#2758) on both arms; the rest is #2741's bytes.
const disclosed = (head: string, rows: string, counts: string) =>
  `direct proof review at ${head.slice(0, 12)}, disclose-only: findings=1 proven=1 ${counts} provenCritical=0 selfReview=true checks=.pi/lean-state/7-proof-1.jsonl; DISCLOSED: ${rows}`;

// (X8) a HIGH red at the base too is disclosed and blocks: no fixer runs, and the
// bytes are the disclose-only ones.
{
  const r = await direct(
    children(reviewer(N, `${N_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "feature.ts", ADD);
        return "fixed add";
      },
    ]),
    deps,
    () => {},
    () => {},
    {},
  );
  assert(
    r.children === 1 &&
      r.sameHead &&
      r.sameTree &&
      r.outcome?.reason ===
        disclosed(
          r.head,
          "HIGH red at base too: add is new (proof-checks/n.sh)",
          "provenRegression=0 redAtBase=1",
        ),
    `(X8) a red-at-base HIGH is disclosed, never fixed (${r.children}: ${r.outcome?.reason})`,
  );
}

// (R) the second reviewer says nothing; the earlier check decides.
const again = (check: string, checkText: string) =>
  direct(
    reviewer({}, "REVIEW: DONE"),
    deps,
    () => {},
    (ctx) => {
      ctx.steps.unshift({
        key: "7:review:0",
        state: "review",
        startedAt: 0,
        outcome: {
          kind: "done",
          proofBlocking: [
            {
              severity: "HIGH",
              claim: "an earlier fault",
              check,
              command: `sh ${check}`,
              checkText,
            },
          ],
        },
      });
    },
  );
{
  const [red, broken, tracked, green] = await Promise.all([
    again("proof-checks/a.sh", REGRESSION_CHECK),
    again("proof-checks/a.sh", "exit 127\n"),
    // The repair committed its own version at the check's path: the bytes that proved the fault decide.
    again("a.ts", REGRESSION_CHECK.replace("a.ts", "gone.ts")),
    again("proof-checks/a.sh", "test -f feature.ts\n"),
  ]);
  for (const [name, r] of Object.entries({ red, broken, tracked }))
    assert(
      r.outcome?.reason?.includes("findings=1 proven=1") === true &&
        r.outcome.reason.includes("an earlier fault") &&
        r.leftovers.length === 0,
      `(R) ${name}: an earlier fault whose check does not pass still holds (${r.outcome?.reason ?? r.threw})`,
    );
  assert(
    green.outcome?.reason?.includes("findings=0 proven=0") === true,
    `(R) an earlier fault whose check passes is settled (${green.outcome?.reason ?? green.threw})`,
  );
}

// (X8, X19) what blocks, answered by the function the certificate counts with. A HIGH or CRITICAL blocks
// when its check fails at the head, whatever the base says; MEDIUM or LOW never do.
const finding = (severity: ProofFinding["severity"]): ProofFinding => ({
  severity,
  check: "proof-checks/a.sh",
  command: "sh proof-checks/a.sh",
  claim: "a = 1 is wrong",
});
const judged = (severity: ProofFinding["severity"], verdict: ProofVerdict) => ({
  finding: finding(severity),
  verdict,
});
const RED_HEAD_GREEN_BASE: ProofVerdict = { proven: true, regression: true, why: "" };
const RED_AT_BASE: ProofVerdict = { proven: true, regression: false, why: "" };
const BASE_UNREAD: ProofVerdict = { proven: true, why: "" };
const blocks = (severity: ProofFinding["severity"], verdict: ProofVerdict): number =>
  blockingOf([judged(severity, verdict)]).length;
assert(
  blocks("HIGH", RED_HEAD_GREEN_BASE) === 1,
  "(X8) control: a HIGH red at head, green at base blocks",
);
assert(
  blocks("CRITICAL", RED_HEAD_GREEN_BASE) === 1,
  "(X8) control: a CRITICAL red at head, green at base blocks",
);
assert(blocks("HIGH", RED_AT_BASE) === 1, "(X8) a proven HIGH red at the base too blocks");
assert(blocks("CRITICAL", RED_AT_BASE) === 1, "(X8) a proven CRITICAL red at the base too blocks");
assert(
  blockingOf([judged("HIGH", { proven: false, why: "" })]).length === 0,
  "(U) an unproven HIGH does not block",
);
assert(blocks("MEDIUM", RED_AT_BASE) === 0, "(X19) a MEDIUM red at the base too never blocks");
assert(blocks("MEDIUM", RED_HEAD_GREEN_BASE) === 0, "(X19) a MEDIUM regression never blocks");
assert(blocks("LOW", RED_HEAD_GREEN_BASE) === 0, "(X19) a LOW regression never blocks");
assert(
  blocks("HIGH", BASE_UNREAD) === 1,
  "(X8) a proven HIGH blocks when its base run proves nothing",
);

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-blocking");
