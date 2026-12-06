/**
 * smoke-tests/test-lean-direct-proof-fix — on a direct-only run, a HIGH/CRITICAL finding whose
 * check is red at the head and GREEN at the base is fixed in a loop bounded by progress, not by time
 * (#2751).
 *
 *  - (X1) such a finding is fixed FORWARD and the fixed head is delivered source only: the check file
 *    and a test file the fixer wrote are reverted, origin holds the fixed head, and the reason names
 *    the full delivered sha and the gate's before/after;
 *  - (X2) a disputed regression ships undisturbed: a dispute quoting the issue leaves the head and discloses; one that does not is refused;
 *  - (X6) the switch at `0` is #2741's disclose-only arm, byte for byte;
 *  - (X7) the docs row and the headless flag exist;
 *  - (X8) a HIGH red at the base too is disclosed and never blocks: alone, no fixer runs and the
 *    record is the disclose-only bytes; beside a regression, the fixer is not briefed with it;
 *  - (X9) a round that puts the whole change back to its base bytes is rejected and the first head
 *    kept, though every blocking check is green (one file put back: `test-lean-direct-proof-fix-judge.ts`, H2);
 *  - (X19) a MEDIUM or LOW regression, and a HIGH whose base run proves nothing, never block;
 *  - (X18) a round that turns a check its fixer disputed green undid what the issue asked: rejected.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { directReviewCause } from "../src/lean-direct-review-switch.ts";
import type { Step } from "../src/lean/state.ts";
import { put } from "./lib/lean-build-fixture.ts";
import {
  ADD,
  A_FINDING,
  B_FINDING,
  ISSUE,
  KEEP_A,
  N_FINDING,
  ON,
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
import { BRANCH, cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const deps = { fetchIssueBody: async () => ISSUE };
const B = { "proof-checks/b.sh": SUBTRACT_CHECK };
const A = { "proof-checks/a.sh": REGRESSION_CHECK };
const N = { "proof-checks/n.sh": NEW_BEHAVIOUR_CHECK };

// (X1) a regression is fixed forward; the fixed head ships, source only.
{
  let steps: Step[] = [];
  const opts: unknown[] = [];
  const r = await direct(
    children(
      reviewer(B, `${B_FINDING}\nREVIEW: DONE`),
      [
        (wt) => {
          put(wt, "feature.ts", ADD);
          put(wt, "proof-checks/b.sh", "exit 0\n");
          put(wt, "feature.test.ts", "// the fixer's own test\n");
          return "fixed add";
        },
      ],
      opts as never[],
    ),
    undefined,
    deps,
    () => {},
    (ctx) => {
      steps = ctx.steps;
    },
    ON,
  );
  const origin = git(r.repoRoot, "rev-parse", `origin/${BRANCH}`);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && origin !== r.head,
    `(X1) the step is done and origin moved (${r.outcome?.kind}: ${reason || r.threw?.message})`,
  );
  assert(at(r.repoRoot, origin, "feature.ts") === ADD.trim(), "(X1) the delivered head is the fix");
  assert(
    at(r.repoRoot, origin, "proof-checks/b.sh") === undefined &&
      at(r.repoRoot, origin, "feature.test.ts") === undefined,
    "(X1) the check and the fixer's test file are not delivered",
  );
  assert(
    git(r.wt, "rev-parse", "HEAD") === origin && git(r.wt, "status", "--porcelain") === "",
    "(X1) the run's worktree is clean at the delivered head",
  );
  assert(
    reason.includes(
      `proof fix: rounds=1 accepted=1 fixed=1 disputed=0 remaining=0 gate=green→green delivered=${origin}; REMAINING: none; WITNESS (same model, may be narrow): proof-witness/w.sh holds (proof-witness/w.sh)`,
    ),
    `(X1) the reason states the loop, the gate and the full delivered sha (${reason})`,
  );
  assert(
    reason.indexOf("REMAINING:") < reason.indexOf("DISCLOSED:"),
    "(X1) the remaining findings lead the reason",
  );
  const cause = directReviewCause([
    ...steps,
    { key: "7:review:0", state: "review", startedAt: 3, ...(r.outcome && { outcome: r.outcome }) },
  ]);
  assert(
    /^review's proof fix: rounds=1 accepted=1 .*REMAINING: none; WITNESS [^;]*; the head stays a draft because/.test(
      cause ?? "",
    ),
    `(X1) the handback's cause opens with the loop and the remaining findings (${cause})`,
  );
  const fixer = r.briefs[2];
  assert(
    r.children === 3 &&
      fixer?.cwd === r.wt &&
      /proof-checks\/b\.sh/.test(fixer?.prompt ?? "") &&
      /sh proof-checks\/b\.sh/.test(fixer?.prompt ?? "") &&
      /DISPUTE: <check path> \| <the issue sentence>/.test(fixer?.prompt ?? "") &&
      (fixer?.prompt ?? "").includes("must stay 1"),
    `(X1) one fixer in the run's worktree, briefed with the issue, the check and the valve (${r.children})`,
  );
  const brief = fixer?.prompt ?? "";
  assert(
    /may be wrong/.test(brief) &&
      /the one run at the base commit [0-9a-f]{40} passed/.test(brief) &&
      /That is all the runs prove/.test(brief) &&
      !/so the change made for this issue broke|the change broke something/.test(brief) &&
      !/still differs from the base|back to its base content/.test(brief) &&
      /Weigh the issue first/.test(brief) &&
      /putting that back is a right repair/.test(brief) &&
      !/The round before this one/.test(brief) &&
      brief.includes(`git diff ${r.baseSha}`),
    `(X1) the brief says only what the runs prove, the issue is weighed first, and no padding is asked for (${brief})`,
  );
  const extra = (opts[0] as { extraArgs?: readonly string[] } | undefined)?.extraArgs ?? [];
  assert(
    extra.includes("--no-skills"),
    `(X1) the fixer runs with --no-skills (${extra.join(" ")})`,
  );
  assert(
    r.outcome?.dispatches?.map((d) => d.role).join(",") ===
      "proof-reviewer,proof-witness,developer",
    `(X1) the fixer's row is billed (${r.outcome?.dispatches?.map((d) => d.role).join(",")})`,
  );
  assert(r.leftovers.length === 0, `(X1) no scratch tree is left (${r.leftovers.join(",")})`);
}

// (X2) a dispute that quotes the issue leaves the head and discloses (X2c: another of the issue's
// sentences; X2d, X2e: part of one, or parts of two, refused); one that does not quote it, is refused.
for (const [tag, sentence, honoured] of [
  ["X2a", "Make add() add its two numbers.", true],
  ["X2b", "Make add() subtract its two numbers.", false],
  ["X2c", "The value of a must stay 1 for every caller.", true],
  ["X2d", "must stay 1 for every caller", false],
  ["X2e", "its two numbers. The value of a", false],
] as const) {
  const r = await direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [
      () => `I will not change it.\nDISPUTE: proof-checks/b.sh | ${sentence}`,
    ]),
    undefined,
    deps,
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
      ? /fixed=0 disputed=1 remaining=0/.test(reason) &&
          new RegExp(
            `DISPUTED: HIGH add subtracts \\(proof-checks/b\\.sh\\) \\| ${sentence.replace(/[()]/g, "\\$&")}`,
          ).test(reason)
      : /disputed=0 remaining=1/.test(reason) && /REMAINING: HIGH add subtracts/.test(reason),
    `(${tag}) the dispute is ${honoured ? "honoured and disclosed" : "refused"} (${reason})`,
  );
}

// The reason names the evidence record (#2758) on both arms; the rest is #2741's bytes.
const disclosed = (head: string, rows: string, counts: string) =>
  `direct proof review at ${head.slice(0, 12)}, disclose-only: findings=1 proven=1 ${counts} provenCritical=0 selfReview=true checks=.pi/lean-state/7-proof-1.jsonl; DISCLOSED: ${rows}`;

// (X6) `0` is #2741's disclose-only arm, byte for byte, over a finding the loop would fix.
{
  const off = await direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "feature.ts", ADD);
        return "fixed add";
      },
    ]),
    undefined,
    deps,
    () => {},
    () => {},
    { ...ON, PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0" },
  );
  assert(
    off.children === 1 &&
      off.sameHead &&
      off.sameTree &&
      off.outcome?.kind === "done" &&
      off.outcome.reason ===
        disclosed(
          off.head,
          "HIGH proven regression: add subtracts (proof-checks/b.sh)",
          "provenRegression=1 redAtBase=0",
        ),
    `(X6) "0" is the disclose-only arm (${off.children}: ${off.outcome?.reason})`,
  );
}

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
    undefined,
    deps,
    () => {},
    () => {},
    ON,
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

// (X8) beside a regression, the red-at-base HIGH is not in the brief and never remains.
{
  const r = await direct(
    children(reviewer({ ...A, ...N }, `${A_FINDING}\n${N_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "a.ts", KEEP_A);
        return "fixed a";
      },
    ]),
    undefined,
    deps,
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.children === 3 &&
      !/proof-checks\/n\.sh/.test(r.briefs[2]?.prompt ?? "") &&
      /rounds=1 accepted=1 fixed=1 disputed=0 remaining=0/.test(reason) &&
      /HIGH red at base too: add is new/.test(reason),
    `(X8) only the regression is fixed; the red-at-base HIGH is disclosed (${r.children}: ${reason || r.threw?.message})`,
  );
}

// (X9) a revert turns every blocking check green and is still rejected: the first head is kept.
{
  const revert = (wt: string) => {
    git(wt, "rm", "-q", "feature.ts");
    put(wt, "a.ts", "export const a = 1;\n");
    put(wt, "other.ts", "export const other = 1;\n");
    return "reverted";
  };
  const r = await direct(
    children(reviewer({ ...A, ...B }, `${A_FINDING}\n${B_FINDING}\nREVIEW: DONE`), [
      revert,
      revert,
    ]),
    undefined,
    deps,
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      r.sameHead &&
      r.sameTree &&
      /rounds=2 accepted=0 fixed=0 disputed=0 remaining=2/.test(reason) &&
      /round 1 rejected: a witness of the requested behaviour turned red/.test(reason),
    `(X9) a revert is not progress (${reason || r.threw?.message})`,
  );
}

// (X19) what never blocks: a MEDIUM or LOW regression, and a HIGH red at the head whose base run could
// not be read. No witness child and no fixer is bought.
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
    undefined,
    deps,
    () => {},
    () => {},
    ON,
  );
  assert(
    r.children === 1 &&
      r.sameHead &&
      r.outcome?.kind === "done" &&
      !/proof fix:/.test(r.outcome.reason ?? ""),
    `(X19 ${tag}) never blocks (${r.children}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (X18) the fixer disputes a check and its edits turn that check green: the round is rejected, the
// dispute stands, and the undisputed finding remains.
{
  const r = await direct(
    children(reviewer({ ...A, ...B }, `${A_FINDING}\n${B_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "feature.ts", ADD);
        put(wt, "a.ts", KEEP_A);
        return "DISPUTE: proof-checks/a.sh | Make add() add its two numbers.";
      },
    ]),
    undefined,
    deps,
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.sameHead &&
      r.sameTree &&
      /accepted=0 fixed=0 disputed=1 remaining=1/.test(reason) &&
      /round 1 rejected: a disputed check turned green: proof-checks\/a\.sh/.test(reason),
    `(X18) a disputed regression is not undone (${reason || r.threw?.message})`,
  );
}

// (X7) the docs row and the headless flag.
{
  const root = path.join(import.meta.dirname, "..");
  const docs = readFileSync(path.join(root, "..", "docs", "configuration.md"), "utf8");
  const row = docs.split("\n").find((l) => l.startsWith("| `PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX`"));
  assert(
    row !== undefined &&
      /DISPUTE:/.test(row) &&
      /progress/.test(row) &&
      /green at the base/.test(row) &&
      /red at the base too is disclosed and never blocks/.test(row),
    "(X7) the docs row names the valve, the progress rule and the regression-only blocking set",
  );
  const inputs = readFileSync(path.join(root, "src", "headless", "inputs-lean.ts"), "utf8");
  assert(
    inputs.includes('flag("LEAN_DIRECT_PROOF_FIX", false)'),
    "(X7) the headless flag is declared off by default",
  );
  assert(
    row !== undefined && /OFF by default/.test(row) && /literal `1`/.test(row),
    "(X7) the docs row says the loop is off by default and `1` turns it on",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-fix");
