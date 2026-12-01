/**
 * smoke-tests/test-lean-direct-proof-fix — on a direct-only run, a proven HIGH/CRITICAL finding is
 * fixed in a loop bounded by progress, not by time (#2751).
 *
 *  - (X1) a proven regression is fixed, and the fixed head is delivered source only: the check file
 *    and a test file the fixer wrote are reverted, and origin holds the fixed head;
 *  - (X2) a dispute quoting the issue leaves the head and discloses; one that does not quote it is
 *    refused and the finding stays;
 *  - (X3) a round that turns an earlier green check red is rejected, and the delivered head is the
 *    newest ACCEPTED one;
 *  - (X4) a round the direct gate grades worse is rejected and the head restored;
 *  - (X5) a round that turns no blocking check green ends the loop with the head restored;
 *  - (X6) the switch at `0` is #2741's disclose-only arm, byte for byte; on, a run with nothing
 *    blocking is the same bytes;
 *  - (X7) the docs row and the headless flag exist.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { directReviewCause } from "../src/lean-direct-review-switch.ts";
import { defaultConfig } from "../src/lean/config.ts";
import type { Step } from "../src/lean/state.ts";
import { put } from "./lib/lean-build-fixture.ts";
import {
  NEW_BEHAVIOUR_CHECK,
  REGRESSION_CHECK,
  direct,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  BRANCH,
  type DispatchSpec,
  cleanupRoots,
  git,
  result,
} from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

/** The fix loop on, the roster off so the direct gate grades the fixture's tiers. */
const ON = { PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: undefined, PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" };
const ISSUE = "Make add() add.\n\nThe value of a must stay 1 for every caller.\n";

type Child = (spec: DispatchSpec) => Promise<ReturnType<typeof result>>;

/** The reviewer first, then each fixer in turn; a fixer past the list replies with nothing. */
function children(review: Child, fixers: ((wt: string) => string)[]): Child {
  let n = 0;
  return async (spec) => {
    if (/-proof-/.test(spec.cwd as string)) return review(spec);
    const fix = fixers[n++];
    return result({ role: "developer", text: fix === undefined ? "" : fix(spec.cwd as string) });
  };
}

const A_FINDING = "FINDING: HIGH | proof-checks/a.sh | sh proof-checks/a.sh | a changed";
const B_FINDING = "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | add subtracts";

const at = (repoRoot: string, rev: string, file: string): string | undefined => {
  try {
    return git(repoRoot, "show", `${rev}:${file}`);
  } catch {
    return undefined;
  }
};

// (X1) a proven regression is fixed; the fixed head is delivered, source only.
{
  let steps: Step[] = [];
  const r = await direct(
    children(reviewer({ "proof-checks/a.sh": REGRESSION_CHECK }, `${A_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "a.ts", "export const a = 1;\n");
        put(wt, "proof-checks/a.sh", "exit 0\n");
        put(wt, "a.test.ts", "// the fixer's own test\n");
        return "fixed a";
      },
    ]),
    undefined,
    { fetchIssueBody: async () => ISSUE },
    () => {},
    (ctx) => {
      steps = ctx.steps;
    },
    ON,
  );
  const origin = git(r.repoRoot, "rev-parse", `origin/${BRANCH}`);
  const reason = r.outcome?.reason ?? "";
  const cause = directReviewCause([
    ...steps,
    { key: "7:review:0", state: "review", startedAt: 3, ...(r.outcome && { outcome: r.outcome }) },
  ]);
  assert(
    /^review's proof fix: rounds=1 accepted=1 .*REMAINING: none; the head stays a draft because/.test(
      cause ?? "",
    ),
    `(X1) the handback's cause opens with the loop and the remaining findings (${cause})`,
  );
  assert(
    r.outcome?.kind === "done" && origin !== r.head,
    `(X1) the step is done and origin moved (${r.outcome?.kind}: ${reason || r.threw?.message})`,
  );
  assert(
    at(r.repoRoot, origin, "a.ts") === "export const a = 1;",
    "(X1) the delivered head carries the fix",
  );
  assert(
    at(r.repoRoot, origin, "proof-checks/a.sh") === undefined &&
      at(r.repoRoot, origin, "a.test.ts") === undefined,
    "(X1) the check and the fixer's test file are not delivered",
  );
  assert(
    git(r.wt, "rev-parse", "HEAD") === origin && git(r.wt, "status", "--porcelain") === "",
    "(X1) the run's worktree is clean at the delivered head",
  );
  assert(
    /proof fix: rounds=1 accepted=1 fixed=1 disputed=0 remaining=0/.test(reason) &&
      /REMAINING: none/.test(reason),
    `(X1) the reason states the loop (${reason})`,
  );
  assert(
    reason.indexOf("REMAINING:") < reason.indexOf("DISCLOSED:"),
    "(X1) the remaining findings lead the reason",
  );
  const fixer = r.briefs[1];
  assert(
    r.children === 2 &&
      fixer?.cwd === r.wt &&
      /proof-checks\/a\.sh/.test(fixer?.prompt ?? "") &&
      /sh proof-checks\/a\.sh/.test(fixer?.prompt ?? "") &&
      /DISPUTE: <check path> \| <the issue sentence>/.test(fixer?.prompt ?? "") &&
      (fixer?.prompt ?? "").includes("must stay 1"),
    `(X1) one fixer in the run's worktree, briefed with the issue, the check and the valve (${r.children})`,
  );
  assert(
    r.outcome?.dispatches?.map((d) => d.role).join(",") === "proof-reviewer,developer",
    `(X1) the fixer's row is billed (${r.outcome?.dispatches?.map((d) => d.role).join(",")})`,
  );
  assert(r.leftovers.length === 0, `(X1) no scratch tree is left (${r.leftovers.join(",")})`);
}

// (X2) a dispute that quotes the issue leaves the head and discloses; one that does not, is refused.
for (const [tag, sentence, honoured] of [
  ["X2a", "The value of a must stay 1 for every caller.", true],
  ["X2b", "The value of a may change freely as needed.", false],
] as const) {
  const r = await direct(
    children(reviewer({ "proof-checks/a.sh": REGRESSION_CHECK }, `${A_FINDING}\nREVIEW: DONE`), [
      () => `I will not change it.\nDISPUTE: proof-checks/a.sh | ${sentence}`,
    ]),
    undefined,
    { fetchIssueBody: async () => ISSUE },
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && r.sameHead && r.sameTree,
    `(${tag}) the head and the worktree stand (${r.outcome?.kind}: ${reason || r.threw?.message})`,
  );
  assert(
    honoured
      ? /disputed=1 remaining=0/.test(reason) &&
          /DISPUTED: proof-checks\/a\.sh \| The value of a must stay 1/.test(reason)
      : /disputed=0 remaining=1/.test(reason) && /REMAINING: HIGH a changed/.test(reason),
    `(${tag}) the dispute is ${honoured ? "honoured and disclosed" : "refused"} (${reason})`,
  );
}

// (X3) round 1 fixes A; round 2 fixes B but breaks A, so it is rejected: round 1's head ships.
{
  let round1 = "";
  const r = await direct(
    children(
      reviewer(
        { "proof-checks/a.sh": REGRESSION_CHECK, "proof-checks/b.sh": NEW_BEHAVIOUR_CHECK },
        `${A_FINDING}\n${B_FINDING}\nREVIEW: DONE`,
      ),
      [
        (wt) => {
          put(wt, "a.ts", "export const a = 1;\n");
          return "fixed a";
        },
        (wt) => {
          round1 = git(wt, "rev-parse", "HEAD");
          put(wt, "a.ts", "export const a = 2;\n");
          put(wt, "feature.ts", "export const add = (a: number, b: number) => a + b;\n");
          return "fixed b";
        },
      ],
    ),
    undefined,
    { fetchIssueBody: async () => ISSUE },
    () => {},
    () => {},
    ON,
  );
  const origin = git(r.repoRoot, "rev-parse", `origin/${BRANCH}`);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && round1 !== "" && round1 !== r.head && origin === round1,
    `(X3) origin holds round 1's head (${reason || r.threw?.message})`,
  );
  assert(
    git(r.wt, "rev-parse", "HEAD") === round1 && git(r.wt, "status", "--porcelain") === "",
    "(X3) the run's worktree is back on round 1's head",
  );
  assert(
    /rounds=2 accepted=1 fixed=1 disputed=0 remaining=1/.test(reason) &&
      /REMAINING: HIGH add subtracts/.test(reason) &&
      /round 2 rejected: .*green check turned red: proof-checks\/a\.sh/.test(reason),
    `(X3) the rejection is disclosed (${reason})`,
  );
}

// (X4) a fix the direct gate grades worse is rejected, and the head restored.
{
  const r = await direct(
    children(reviewer({ "proof-checks/a.sh": REGRESSION_CHECK }, `${A_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "a.ts", "export const a = 1; // BROKEN\n");
        return "fixed a";
      },
    ]),
    undefined,
    {
      fetchIssueBody: async () => ISSUE,
      loadConfig: async () => defaultConfig("! grep -q BROKEN a.ts"),
    },
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && r.sameHead && r.sameTree,
    `(X4) the head and the worktree are restored (${reason || r.threw?.message})`,
  );
  assert(
    /accepted=0 fixed=0/.test(reason) &&
      /round 1 rejected: the direct gate went green -> red/.test(reason),
    `(X4) the gate's regression is the rejection (${reason})`,
  );
}

// (X5) a round that turns nothing green ends the loop: one fixer, head restored.
{
  const r = await direct(
    children(reviewer({ "proof-checks/a.sh": REGRESSION_CHECK }, `${A_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "other.ts", "export const other = 1;\n");
        return "tried";
      },
      (wt) => {
        put(wt, "a.ts", "export const a = 1;\n");
        return "never asked";
      },
    ]),
    undefined,
    { fetchIssueBody: async () => ISSUE },
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && r.sameHead && r.sameTree && r.children === 2,
    `(X5) one fixer, the head restored (${r.children}: ${reason || r.threw?.message})`,
  );
  assert(
    /rounds=1 accepted=0/.test(reason) &&
      /round 1 rejected: no blocking check turned green/.test(reason),
    `(X5) the no-progress stop is disclosed (${reason})`,
  );
  assert(!existsSync(path.join(r.wt, "other.ts")), "(X5) the rejected round's bytes are gone");
}

// (X6) `0` is #2741's disclose-only arm, byte for byte; on with nothing blocking is the same bytes.
{
  const run = (env: Record<string, string | undefined>, severity: string) =>
    direct(
      children(
        reviewer(
          { "proof-checks/a.sh": REGRESSION_CHECK },
          `FINDING: ${severity} | proof-checks/a.sh | sh proof-checks/a.sh | a changed\nREVIEW: DONE`,
        ),
        [
          (wt) => {
            put(wt, "a.ts", "export const a = 1;\n");
            return "fixed a";
          },
        ],
      ),
      undefined,
      { fetchIssueBody: async () => ISSUE },
      () => {},
      () => {},
      env,
    );
  const off = await run({ ...ON, PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0" }, "HIGH");
  assert(
    off.children === 1 &&
      off.sameHead &&
      off.sameTree &&
      off.outcome?.kind === "done" &&
      off.outcome.reason ===
        `direct proof review at ${off.head.slice(0, 12)}, disclose-only: findings=1 proven=1 provenRegression=1 redAtBase=0 provenCritical=0 selfReview=true; DISCLOSED: HIGH proven regression: a changed (proof-checks/a.sh)`,
    `(X6) "0" is the disclose-only arm (${off.children}: ${off.outcome?.reason})`,
  );
  const medium = await run(ON, "MEDIUM");
  assert(
    medium.children === 1 &&
      medium.sameHead &&
      medium.outcome?.reason ===
        `direct proof review at ${medium.head.slice(0, 12)}, disclose-only: findings=1 proven=1 provenRegression=1 redAtBase=0 provenCritical=0 selfReview=true; DISCLOSED: MEDIUM proven regression: a changed (proof-checks/a.sh)`,
    `(X6) on, a run with nothing blocking is the disclose-only bytes (${medium.outcome?.reason})`,
  );
}

// (X7) the docs row and the headless flag.
{
  const root = path.join(import.meta.dirname, "..");
  const docs = readFileSync(path.join(root, "..", "docs", "configuration.md"), "utf8");
  const row = docs.split("\n").find((l) => l.startsWith("| `PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX`"));
  assert(
    row !== undefined && /DISPUTE:/.test(row) && /progress/.test(row),
    "(X7) the docs row names the valve and the progress rule",
  );
  const inputs = readFileSync(path.join(root, "src", "headless", "inputs-lean.ts"), "utf8");
  assert(
    inputs.includes('flag("LEAN_DIRECT_PROOF_FIX", true)'),
    "(X7) the headless flag is declared",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-fix");
