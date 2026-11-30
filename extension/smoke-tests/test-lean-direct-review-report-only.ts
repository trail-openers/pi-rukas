/**
 * smoke-tests/test-lean-direct-review-report-only — a blocking review of a direct head is reported,
 * not fixed.
 *
 * pi-ab-bench c45: review's fix wave pushed on 2 of 9 direct heads and hurt both on the hidden tests,
 * with no gate checking the pushed head. With `PI_ENSEMBLE_LEAN_DIRECT_REVIEW_REPORT_ONLY` on (the
 * default), a blocking review of a direct-only run ends the step with no fixer dispatched and nothing
 * pushed. Off (`"0"`), the one fix wave runs, as before. An ordinary run is untouched either way.
 */
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  BRANCH,
  blockingFinding,
  cleanupRoots,
  ctxFor,
  depsWith,
  fixerThatCommits,
  git,
  lensRoundFor,
  lensRoundWith,
  makeRepo,
  runStep,
  setup,
} from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

async function directReview(reportOnly: string | undefined) {
  const { repoRoot, baseSha } = makeRepo();
  const head = await setup({ repoRoot, baseSha, branch: BRANCH, feature: "export const x = 1;\n" });
  const ctx = ctxFor(repoRoot, baseSha, BRANCH);
  // A direct-only run: the direct step delivered this head and no verify was ever decided.
  ctx.steps.push(
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 1,
      outcome: { kind: "delivered", directHead: head },
    },
    {
      key: "7:publish:0",
      state: "publish",
      startedAt: 2,
      outcome: { kind: "ok", publishedHead: head },
    },
  );
  let fixers = 0;
  const fixer = fixerThatCommits("fix");
  const { outcome, threw } = await withEnv(
    {
      PI_ENSEMBLE_LEAN_DIRECT_REVIEW: undefined,
      PI_ENSEMBLE_LEAN_DIRECT_REVIEW_REPORT_ONLY: reportOnly,
      // These rows pin the adversarial + six-lens seats; the proof review replaces them when on.
      PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: "0",
    },
    () =>
      runStep(
        ctx,
        depsWith({
          lens: async (a) =>
            a.wave === "fix"
              ? lensRoundFor(a, "APPROVED", [])
              : lensRoundWith("ISSUES_FOUND", [blockingFinding()]),
          dispatch: async (...args: Parameters<typeof fixer>) => {
            fixers++;
            return fixer(...args);
          },
        }),
      ),
  );
  return { outcome, threw, fixers, head, origin: git(repoRoot, "rev-parse", `origin/${BRANCH}`) };
}

// (1) On: no fixer, nothing pushed, the step ends naming the block.
{
  const r = await directReview(undefined);
  assert(r.fixers === 0, `(1) no fixer is dispatched (got ${r.fixers})`);
  assert(r.origin === r.head, "(1) origin still holds the direct head");
  assert(
    /review blocked the direct head .*report only/.test(r.threw?.message ?? ""),
    `(1) the step ends naming the block (${r.threw?.message ?? r.outcome?.kind})`,
  );
}

// (2) Off: the one fix wave runs and pushes, as before.
{
  const r = await directReview("0");
  assert(r.fixers >= 1, `(2) off: the fixer runs (got ${r.fixers})`);
  assert(
    r.outcome?.kind === "fixed",
    `(2) off: the wave fixed (${r.outcome?.kind} ${r.threw?.message ?? ""})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-review-report-only");
