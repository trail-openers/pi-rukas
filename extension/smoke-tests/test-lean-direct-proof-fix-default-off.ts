#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-direct-proof-fix-default-off — the direct proof-fix loop is OFF unless the
 * operator asks for it (`PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX` must be the literal `1`).
 *
 * A direct proof review is disclose-only by default: over a finding the loop would fix, the review
 * dispatches its one reviewer, records `disclose-only`, and moves neither the branch nor the worktree.
 * Only `1` buys the witness and fixer children; anything else — absent, `0`, `""`, `true` — is off.
 *
 *  - (D1) unset: the switch reads off, and over a proven regression the review is the disclose-only
 *    record with the head, the tree and one child unchanged;
 *  - (D2) `1`: the loop is enabled;
 *  - (D3) `0`, `""` and `true`: each reads off.
 */
import { leanDirectProofFixEnabled } from "../src/lean-direct-proof-fix.ts";
import {
  ADD,
  B_FINDING,
  ISSUE,
  children,
} from "./lib/lean-direct-proof-fix-fixture.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { SUBTRACT_CHECK, direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { BRANCH, cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const deps = { fetchIssueBody: async () => ISSUE };
const B = { "proof-checks/b.sh": SUBTRACT_CHECK };

const disclosed = (head: string) =>
  `direct proof review at ${head.slice(0, 12)}, disclose-only: findings=1 proven=1 provenRegression=1 redAtBase=0 provenCritical=0 selfReview=true checks=.pi/lean-state/7-proof-1.jsonl; DISCLOSED: HIGH proven regression: add subtracts (proof-checks/b.sh)`;

// (D1) with the variable UNSET, the reader says off and the loop never runs.
{
  const unset = await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: undefined }, async () =>
    leanDirectProofFixEnabled(),
  );
  assert(unset === false, `(D1) unset reads off (got ${String(unset)})`);

  const r = await direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "feature.ts", ADD);
        return "fixed add";
      },
    ]),
    undefined,
    deps,
  );
  const origin = git(r.repoRoot, "rev-parse", `origin/${BRANCH}`);
  assert(
    r.outcome?.kind === "done" && r.outcome.reason === disclosed(r.head),
    `(D1) unset leaves the review disclose-only (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
  assert(r.children === 1, `(D1) no witness or fixer child is bought (got ${r.children})`);
  assert(r.sameHead && r.sameTree, "(D1) the head and the worktree are unchanged");
  assert(origin === r.head, "(D1) origin still holds the delivered direct head");
}

// (D2) the literal `1` turns the loop on.
{
  const on = await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "1" }, async () =>
    leanDirectProofFixEnabled(),
  );
  assert(on === true, `(D2) "1" reads on (got ${String(on)})`);
}

// (D3) every other spelling is off, `true` included — only the literal `1` enables.
for (const value of ["0", "", "true"]) {
  const read = await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: value }, async () =>
    leanDirectProofFixEnabled(),
  );
  assert(read === false, `(D3) "${value}" reads off (got ${String(read)})`);
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-fix-default-off");
