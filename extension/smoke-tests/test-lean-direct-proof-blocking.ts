/**
 * smoke-tests/test-lean-direct-proof-blocking — on a direct-only run, a HIGH red at the base too is disclosed and
 * never fixed, and MEDIUM, LOW and unreadable-base findings never block.
 *
 *  - (X8) a HIGH red at the base too is disclosed and never blocks: no fixer runs and the record is the
 *    disclose-only bytes;
 *  - (X19) a MEDIUM or LOW regression, and a HIGH whose base run proves nothing, never block;
 */

import path from "node:path";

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

// (X8) a HIGH red at the base too is disclosed and never blocks: no fixer runs, and the bytes are the
// disclose-only ones.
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

// (X19) what never blocks: a MEDIUM or LOW regression, and a HIGH red at the head whose base run could
// not be read. No fixer is bought.
for (const [tag, severity, check] of [
  ["MEDIUM", "MEDIUM", REGRESSION_CHECK],
  ["LOW", "LOW", REGRESSION_CHECK],
  [
    "unreadable base",
    "HIGH",
    'if grep -q "a = 1" a.ts; then echo boom; exit 3; fi\necho "AssertionError: x"; exit 1\n',
  ],
] as const) {
  const r = await direct(
    children(
      reviewer(
        { "proof-checks/a.sh": check },
        `${A_FINDING.replace("HIGH", severity)}\nREVIEW: DONE`,
      ),
      [
        (wt) => {
          put(wt, "a.ts", KEEP_A);
          return "fixed a";
        },
      ],
    ),
    deps,
    () => {},
    () => {},
    {},
  );
  assert(
    r.children === 1 &&
      r.sameHead &&
      r.outcome?.kind === "done",
    `(X19 ${tag}) never blocks (${r.children}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-blocking");
