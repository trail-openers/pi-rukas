/**
 * smoke-tests/test-lean-direct-proof-review — on a direct-only run, review is ONE test-grounded
 * reviewer whose checks the driver runs, report-only.
 *
 * Acceptance checks 1 (end to end) and 2 of `PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW`, and the off arm:
 *
 *  - a seeded defect the stub reviewer's check proves red at head is a proven finding; a proven
 *    CRITICAL hands back naming it, a proven HIGH is disclosed on a `done`;
 *  - across clean / proven CRITICAL / unreadable reply / budget stop, exactly one child is
 *    dispatched, the branch head and the run's worktree are byte-identical before and after, the
 *    scratch tree is gone, and the unreadable and stopped rows are `error` with a non-empty
 *    `reason`, never `done`;
 *  - `"0"` runs today's adversarial + six-lens review.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { defaultConfig } from "../src/lean/config.ts";
import { outcomeProblem } from "../src/lean/state-outcome.ts";
import { withEnv } from "./lib/env-scope.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  BRANCH,
  type DispatchSpec,
  type ReviewDeps,
  cleanLensRound,
  cleanupRoots,
  ctxFor,
  depsWith,
  git,
  makeRepo,
  result,
  runStep,
  setup,
} from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

/** Every file of a tree, hashed by path, `.git` excluded: "byte-identical" as one string. */
function treeDigest(root: string): string {
  const h = createHash("sha256");
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      if (name === ".git") continue;
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else
        h.update(`${path.relative(root, p)}\0`)
          .update(readFileSync(p))
          .update("\0");
    }
  };
  walk(root);
  return h.digest("hex");
}

/** A stub reviewer: writes `checks` into the tree it was dispatched to and replies `reply`. */
function reviewer(checks: Record<string, string>, reply: string, over = {}) {
  return async (spec: DispatchSpec) => {
    for (const [name, body] of Object.entries(checks)) put(spec.cwd as string, name, body);
    return result({ role: "developer", text: reply, ...over });
  };
}

/** The defect: `add` subtracts. The check reads the head's own bytes, so it is red only on it. */
const DEFECT = "export const add = (a: number, b: number) => a - b;\n";
const CHECK = 'grep -q "a + b" feature.ts || { echo "AssertionError: add() subtracts"; exit 1; }\n';

async function direct(
  dispatch: ReviewDeps["dispatch"],
  env: string | undefined,
  over: Partial<ReviewDeps> = {},
) {
  const { repoRoot, baseSha } = makeRepo();
  const head = await setup({ repoRoot, baseSha, branch: BRANCH, feature: DEFECT });
  const ctx = ctxFor(repoRoot, baseSha, BRANCH);
  ctx.steps.push(
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 1,
      outcome: {
        kind: "delivered",
        directHead: head,
        directVerify: { verdict: "green", reason: "tier unit: green at head" },
      },
    },
    {
      key: "7:publish:0",
      state: "publish",
      startedAt: 2,
      outcome: { kind: "ok", publishedHead: head },
    },
  );
  const wt = path.join(repoRoot, ".worktrees", "lean-7");
  const before = { tree: treeDigest(wt), status: git(wt, "status", "--porcelain") };
  let children = 0;
  const briefs: DispatchSpec[] = [];
  const { outcome, threw } = await withEnv(
    { PI_ENSEMBLE_LEAN_DIRECT_REVIEW: undefined, PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: env },
    () =>
      runStep(
        ctx,
        depsWith({
          adversarial: async () => {
            children++;
            return result({ loopOutcome: "approved" });
          },
          lens: async () => {
            children++;
            return cleanLensRound();
          },
          dispatch: async (spec, o) => {
            children++;
            briefs.push(spec);
            return dispatch(spec, o);
          },
          ...over,
        }),
      ),
  );
  const leftovers = readdirSync(path.join(repoRoot, ".worktrees")).filter((n) => n !== "lean-7");
  return {
    outcome,
    threw,
    children,
    briefs,
    head,
    leftovers,
    worktrees: git(repoRoot, "worktree", "list"),
    sameHead:
      git(repoRoot, "rev-parse", `origin/${BRANCH}`) === head &&
      git(repoRoot, "rev-parse", BRANCH) === head &&
      git(wt, "rev-parse", "HEAD") === head,
    sameTree: treeDigest(wt) === before.tree && git(wt, "status", "--porcelain") === before.status,
  };
}

type Row = Awaited<ReturnType<typeof direct>>;
function invariants(tag: string, r: Row): void {
  const problem =
    r.outcome === undefined ? "no outcome" : outcomeProblem({ ...r.outcome }, "review");
  assert(problem === undefined, `(${tag}) the state loader accepts the record (${problem})`);
  assert(r.children === 1, `(${tag}) exactly one child is dispatched (got ${r.children})`);
  assert(r.sameHead, `(${tag}) the branch head is the direct head before and after`);
  assert(r.sameTree, `(${tag}) the run's worktree is byte-identical before and after`);
  assert(
    r.leftovers.length === 0 && !/proof/.test(r.worktrees),
    `(${tag}) the scratch tree is removed (${r.leftovers.join(",")})`,
  );
}

// (B1) clean: no findings → done, with the telemetry on the reason.
{
  const r = await direct(reviewer({}, "REVIEW: DONE"), undefined);
  invariants("B1 clean", r);
  assert(
    r.outcome?.kind === "done",
    `(B1) a clean reply is done (${r.outcome?.kind} ${r.threw?.message ?? ""})`,
  );
  assert(
    /findings=0 proven=0 provenCritical=0 selfReview=true/.test(r.outcome?.reason ?? ""),
    `(B1) the reason carries the telemetry (${r.outcome?.reason})`,
  );
  const brief = r.briefs[0];
  assert(
    brief !== undefined &&
      /\.worktrees\/lean-7-proof-/.test(brief.cwd ?? "") &&
      brief.prompt.includes(r.head) &&
      brief.prompt.includes("tier unit: green at head") &&
      brief.prompt.includes("FINDING:") &&
      brief.prompt.includes("REVIEW: DONE"),
    "(B1) the one child is briefed in a scratch tree with the range, the direct gate record and the reply format",
  );
}

// (A/B2) a seeded defect, proven CRITICAL → the report-only handback naming it; never done.
{
  const r = await direct(
    reviewer(
      { "proof-checks/add.sh": CHECK },
      "FINDING: CRITICAL | proof-checks/add.sh | sh proof-checks/add.sh | add() subtracts its operands\nREVIEW: DONE",
    ),
    undefined,
  );
  invariants("B2 proven CRITICAL", r);
  assert(
    r.outcome?.kind === "error" &&
      /review blocked the direct head \(proven CRITICAL: add\(\) subtracts its operands/.test(
        r.outcome?.message ?? "",
      ) &&
      /provenCritical=1/.test(r.outcome?.reason ?? ""),
    `(B2) a proven CRITICAL hands back naming it (${r.outcome?.kind}: ${r.outcome?.message ?? r.threw?.message})`,
  );
  assert(
    (r.outcome?.dispatches ?? []).length === 1,
    "(B2) the reviewer's cost row rides the record",
  );
}

// (A) the same defect at HIGH, plus an unproven green CRITICAL: done, both disclosed.
{
  const r = await direct(
    reviewer(
      { "proof-checks/add.sh": CHECK, "proof-checks/ok.sh": "exit 0\n" },
      [
        "FINDING: HIGH | proof-checks/add.sh | sh proof-checks/add.sh | add() subtracts",
        "FINDING: CRITICAL | proof-checks/ok.sh | sh proof-checks/ok.sh | imagined bug",
        "REVIEW: DONE",
      ].join("\n"),
    ),
    undefined,
  );
  invariants("A high", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /findings=2 proven=1 provenCritical=0/.test(reason) &&
      /HIGH proven.*add\(\) subtracts/.test(reason) &&
      /CRITICAL unproven.*imagined bug/.test(reason),
    `(A) a proven HIGH and an unproven CRITICAL ship the head, disclosed (${r.outcome?.kind}: ${reason})`,
  );
}

// (B3) an unreadable reply → error with a non-empty reason, never done.
{
  const r = await direct(reviewer({}, "I read the diff and it looks fine."), undefined);
  invariants("B3 unreadable", r);
  assert(
    r.outcome?.kind === "error" &&
      /review incomplete/.test(r.outcome?.reason ?? "") &&
      /selfReview=true/.test(r.outcome?.reason ?? ""),
    `(B3) an unreadable reply is incomplete with a reason (${r.outcome?.kind}: ${r.outcome?.reason})`,
  );
}

// (B4) a budget stop → error with a non-empty reason, never done.
{
  const cfg = defaultConfig();
  cfg.budgets.review = { turns: 0, tokens: 0, minutes: 1 };
  const r = await direct(
    reviewer({}, "REVIEW: DONE", { killCause: "child-bound", ms: 2 * 60_000 }),
    undefined,
    { loadConfig: async () => cfg },
  );
  invariants("B4 budget", r);
  assert(
    r.outcome?.kind === "error" &&
      /review incomplete: review stopped: minutes budget 1 exceeded/.test(r.outcome?.reason ?? ""),
    `(B4) a budget stop is incomplete with a reason (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (C) off: today's adversarial + six-lens review runs, and no proof reviewer.
{
  const r = await direct(reviewer({}, "REVIEW: DONE"), "0");
  assert(r.children >= 2, `(C) off: the old seats run (${r.children} children)`);
  assert(r.briefs.length === 0, "(C) off: no proof reviewer is dispatched");
  assert(
    r.outcome?.kind === "done",
    `(C) off: the old clean pass (${r.outcome?.kind} ${r.threw?.message ?? ""})`,
  );
  assert(
    /adversarial and six-lens review clean/.test(r.outcome?.reason ?? ""),
    "(C) off: the old reason",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review");
