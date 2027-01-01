/**
 * smoke-tests/test-lean-direct-certificate-run — the shadow certificate on a real review step (#2676).
 *
 * A real repo and a real proof review, only the children stubbed. (T), (N) and (I) are
 * `test-lean-direct-certificate-same-run.ts`:
 *  - (R) what the step met is what the record says: a clean head is certified; a proven HIGH
 *    withholds, red at the base too or not, while an unproven HIGH and a refused check are counted and
 *    merge; the direct record read at another head is not the direct head's; an incomplete review, a
 *    moved ref and the switched-off route each say so, and main moving during the review does not;
 */

import { defaultConfig } from "../src/lean/config.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { MAX_BUILD_ATTEMPTS } from "../src/lean/machine.ts";
import {
  A,
  DONE,
  G,
  certOf,
  gated,
  issue,
  row,
  run,
} from "./lib/lean-direct-certificate-run-rig.ts";
import { A_FINDING, G_FINDING, N_FINDING } from "./lib/lean-direct-proof-fix-fixture.ts";
import { NEW_BEHAVIOUR_CHECK, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const N = { "proof-checks/n.sh": NEW_BEHAVIOUR_CHECK };

await row(assert, "R1 clean", {}, "", (d, r) => {
  const { pr, ...six } = d.shas;
  return (
    d.causes.length === 0 &&
    d.head === r.head &&
    pr === null &&
    Object.values(six).every((s) => s === r.head) &&
    d.review.witnesses === null &&
    d.criteria?.test === 1
  );
});
await row(
  assert,
  "R2 disclose-only",
  { checks: A, findings: A_FINDING },
  "finding-remaining",
  (d) => d.review.blocking === 1,
);
await row(
  assert,
  "R2a proven HIGH red at base",
  { checks: N, findings: N_FINDING },
  "finding-remaining",
  (d) => d.review.blocking === 1 && d.review.unproven === 0,
);
/** The review after the last repair: the run has no build round left. */
const lastReview = {
  onCtx: (ctx: HandlerCtx) => {
    gated({})(ctx);
    ctx.run.counters.buildAttempts = MAX_BUILD_ATTEMPTS;
  },
};
await row(
  assert,
  "R2c a new HIGH red at base in the last review",
  { checks: N, findings: N_FINDING, ...lastReview },
  "",
  (d, r) => d.review.blocking === 0 && r.outcome?.reason?.includes("HIGH red at base too") === true,
);
await row(
  assert,
  "R2d a new CRITICAL red at base in the last review",
  { checks: N, findings: N_FINDING.replace("HIGH", "CRITICAL"), ...lastReview },
  "finding-remaining",
);
await row(
  assert,
  "R2e a HIGH regression in the last review",
  { checks: A, findings: A_FINDING, ...lastReview },
  "finding-remaining",
);
await row(
  assert,
  "R2b proven MEDIUM red at base",
  { checks: N, findings: N_FINDING.replace("HIGH", "MEDIUM") },
  "",
  (d) => d.review.blocking === 0 && d.review.unproven === 0,
);
await row(
  assert,
  "R3 unproven HIGH merges",
  { checks: G, findings: G_FINDING.replace("LOW", "HIGH") },
  "",
  (d) => d.review.unproven === 1 && d.review.blocking === 0,
);
await row(assert, "R3 unproven LOW", { checks: G, findings: G_FINDING }, "");
await row(
  assert,
  "R4 a refused check",
  { findings: "FINDING: LOW | a.ts | sh a.ts | tracked" },
  "",
  (d) => d.review.refused === 1 && d.review.unproven === 0,
);
await row(
  assert,
  "R7b the direct record read another head than the direct head",
  { onCtx: gated({ verifiedHead: "b".repeat(40) }) },
  "gate-not-at-head,shas-differ",
);
await row(
  assert,
  "R8 the reviewer failed",
  { reply: { ok: false, exitCode: 1 } },
  "review-incomplete",
  (_d, r) => r.outcome?.kind === "error",
);
await row(
  assert,
  "R9 a dependent ref moved under the reviewer",
  {
    over: {
      dispatch: async (spec) => {
        git(
          String(spec.cwd).replace(/\/\.worktrees\/.*/, ""),
          "update-ref",
          "refs/stash",
          "HEAD~1",
        );
        return reviewer({}, DONE)(spec);
      },
    },
  },
  "review-incomplete,ref-moved",
);
// main moving during the review is the other half: the checks are judged at the frozen base commit,
// so the review stays done and certifies the head.
await row(
  assert,
  "R9 main moves under the reviewer",
  {
    over: {
      dispatch: async (spec) => {
        git(
          String(spec.cwd).replace(/\/\.worktrees\/.*/, ""),
          "update-ref",
          "refs/heads/main",
          "HEAD~1",
        );
        return reviewer({}, DONE)(spec);
      },
    },
  },
  "",
  (_d, r) => r.outcome?.kind === "done",
);
// The other half of the pair (AC4): a move of a ref the run does not depend on — a tag — keeps the
// certificate clean: neither `ref-moved` nor `review-incomplete` fires for it.
await row(
  assert,
  "R9 an unrelated tag under the reviewer",
  {
    over: {
      dispatch: async (spec) => {
        git(String(spec.cwd).replace(/\/\.worktrees\/.*/, ""), "tag", "v9.9.9", "HEAD~1");
        return reviewer({}, DONE)(spec);
      },
    },
  },
  "",
  (_d, r) => r.outcome?.kind === "done",
);
await row(
  assert,
  "R10 a gate with no roster",
  { onCtx: gated({ roster: undefined }) },
  "roster-missing",
);
await row(
  assert,
  "R10 a cut gate",
  { onCtx: gated({ verdict: "unknown", wallCut: true }) },
  "gate-unknown,gate-cut",
);
await row(
  assert,
  "R11 manual and unrun criteria",
  {
    body: issue([
      { id: "AC1", text: "t", verify: "manual" },
      { id: "AC2", text: "t", verify: "command", command: "tests/x.sh" },
      { id: "AC3", text: "t", verify: "command", command: "tests/y.sh" },
      { id: "AC4", text: "t", verify: "command", command: "tests/z.sh" },
    ]),
    onCtx: gated({ commandCriteria: { AC2: "passed" }, commandNotRunnable: { AC3: "absent" } }),
  },
  "manual-criterion,command-criterion-not-passed",
  (d) =>
    JSON.stringify(d.criteria) ===
    '{"commands":{"AC2":"passed","AC3":"not-run","AC4":"unrecorded"},"manual":1,"test":0}',
);
await row(
  assert,
  "R12 autoMerge off and no spec",
  { body: "no spec", over: { loadConfig: async () => defaultConfig() } },
  "criteria-unread",
);

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-certificate-run");
