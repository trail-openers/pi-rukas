/**
 * lib/lean-direct-proof-fixture — the direct-only review run the proof-review suites share.
 *
 * A real repo with a direct head delivered and published, the review step driven through
 * `reviewOutcome`, the model children stubbed. What a row reads back is the outcome, how many
 * children ran, what the one child was briefed with, and whether the branch head, the run's worktree
 * and the scratch tree are what they were.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { outcomeProblem } from "../../src/lean/state-outcome.ts";
import { withEnv } from "./env-scope.ts";
import { put } from "./lean-build-fixture.ts";
import {
  BRANCH,
  type DispatchSpec,
  type ReviewDeps,
  ctxFor,
  depsWith,
  git,
  gitEnv,
  makeRepo,
  result,
  runStep,
  setup,
} from "./lean-review-fixtures.ts";

/** Every file of a tree, hashed by path, `.git` excluded: "byte-identical" as one string. */
export function treeDigest(root: string): string {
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
export function reviewer(checks: Record<string, string>, reply: string, over = {}) {
  return async (spec: DispatchSpec) => {
    for (const [name, body] of Object.entries(checks)) put(spec.cwd as string, name, body);
    return result({ role: "developer", text: reply, ...over });
  };
}

/** The head's change: `feature.ts` is new, and `a.ts`, which the base had, now says 2 and has `two`. */
export const DEFECT = "export const add = (a: number, b: number) => a - b;\n";
/** Red at the head and green at the base: a real regression of `a.ts`. */
export const REGRESSION_CHECK =
  'grep -q "a = 1" a.ts || { echo "AssertionError: a is no longer 1"; exit 1; }\n';
/** Red at the head and green at the base, where `feature.ts` is absent: fixed by making add() add. */
export const SUBTRACT_CHECK =
  '! grep -qs "a - b" feature.ts || { echo "AssertionError: add() subtracts"; exit 1; }\n';
/** Red at the head and red at the base: the new file is wrong, and absent at the base. */
export const NEW_BEHAVIOUR_CHECK =
  'grep -qs "a + b" feature.ts || { echo "AssertionError: add() subtracts"; exit 1; }\n';

/**
 * A project suite that is green at every commit. The direct gate always runs the project's roster, and
 * grades a project without one `unknown`, so a row about anything else needs a suite. A row whose config
 * names a `roster` of its own keeps it, and a row about a project without one passes `suite: "none"`.
 */
const GREEN_SUITE = {
  testDir: "green-suite",
  testGlob: "*_test.sh",
  roster: "sh green-suite/run.sh {report} {dir}",
};
const withGreenSuite =
  (load: ReviewDeps["loadConfig"]): ReviewDeps["loadConfig"] =>
  async (root, base) => {
    const c = await load(root, base);
    return c.verify.roster === undefined ? { ...c, verify: { ...c.verify, ...GREEN_SUITE } } : c;
  };

/** A row that diverges `main` needs a base with a parent: the branch is cut from the base's parent, and a
 *  root commit has none. Named rather than left to a git error, so a row that lost its suite says so. */
function assertDivergable(repoRoot: string): void {
  const r = spawnSync("git", ["rev-parse", "--verify", "HEAD~1"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: gitEnv(),
  });
  if (r.status !== 0)
    throw new Error(
      "direct(): divergeMain needs a base with a parent commit — run with the green suite," +
        " or have `arrange` commit one to the base first",
    );
}

/** What the readers that weigh a proven serious finding answer, by turn. With no answer they fail, which
 *  holds the change; they are never among a row's `children`. */
export const weighers: { replies: readonly string[] } = { replies: [] };

export async function direct(
  dispatch: ReviewDeps["dispatch"],
  over: Partial<ReviewDeps> = {},
  arrange: (repoRoot: string) => void = () => {},
  onCtx: (ctx: ReturnType<typeof ctxFor>) => void = () => {},
  /** More env for the step. */
  env2: Record<string, string | undefined> = {},
  /** What runs the review step; an engine row drives the whole run around it. */
  step: typeof runStep = runStep,
  suite: "green" | "none" = "green",
  /** Cut the run's branch from one commit BEHIND the run's recorded base, and let `main` carry one commit
   *  the base has. merge-base(base, head) is then the shared parent and NOT the base, which is the only
   *  shape that can catch a brief whose range fell back to the base: on a linear repo the two coincide and
   *  `base..head` is the right string either way, so such a row could never fail. */
  divergeMain = false,
) {
  const { repoRoot } = makeRepo();
  const green = suite === "green";
  if (green) {
    put(repoRoot, "green-suite/a_test.sh", "true\n");
    put(
      repoRoot,
      "green-suite/run.sh",
      'printf \'<testsuite><testcase classname="a_test" name="a"/></testsuite>\' > "$1"\n',
    );
    git(repoRoot, "add", "-A");
    git(repoRoot, "commit", "-q", "-m", "test: a green suite");
    git(repoRoot, "push", "-q", "origin", "main");
  }
  arrange(repoRoot);
  // Read after `arrange`, so a row can commit files (a suite) to the base.
  const baseSha = git(repoRoot, "rev-parse", "HEAD");
  if (divergeMain) {
    // A row asking for this needs at least two commits on `main`: the branch is about to be cut from the
    // base's PARENT, and with a root commit there is no parent and no sibling to be had.
    assertDivergable(repoRoot);
    // `main` gains a commit the branch never had, so the base's own history is no longer a straight line
    // to the head's. `commit-tree` + `update-ref` move only the ref: the working tree, the base's recorded
    // sha and the head's line all stay exactly as they are, and `main`'s tree is untouched.
    const ahead = git(
      repoRoot,
      "commit-tree",
      `${baseSha}^{tree}`,
      "-p",
      baseSha,
      "-m",
      "chore: a commit main alone carries",
    );
    git(repoRoot, "update-ref", "refs/heads/main", ahead);
    git(repoRoot, "push", "-q", "origin", "main");
  }
  // The branch starts one commit BEHIND the run's recorded base and the work is committed on top of it:
  // the head is then the base's sibling and their merge-base is the shared parent, not the base. Cutting
  // from BEHIND the base is the only shape that separates the two — advancing `main` alone changes nothing,
  // because git's merge-base is the oldest commit both sides share, and a base that is an ancestor of its
  // own head is always that answer.
  await setup({
    repoRoot,
    baseSha: divergeMain ? git(repoRoot, "rev-parse", `${baseSha}~1`) : baseSha,
    branch: BRANCH,
    feature: DEFECT,
  });
  const wt = path.join(repoRoot, ".worktrees", "lean-7");
  put(wt, "a.ts", "export const a = 2;\nexport const two = 2;\n");
  git(wt, "commit", "-qam", "feat: a is 2");
  git(wt, "push", "-q", "origin", `refs/heads/${BRANCH}`);
  const head = git(wt, "rev-parse", "HEAD");
  // What git itself says the scope's start is — the value a range row asserts the brief names, never a
  // value the row computes from `baseSha` (which would coincide with the base and read green either way).
  const mergeBase = git(repoRoot, "merge-base", baseSha, head);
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
        ticketReview: { rounds: 1, complete: true, left: [] },
      },
    },
    {
      key: "7:publish:0",
      state: "publish",
      startedAt: 2,
      outcome: { kind: "ok", publishedHead: head },
    },
  );
  onCtx(ctx);
  const before = { tree: treeDigest(wt), status: git(wt, "status", "--porcelain") };
  let children = 0;
  let weighed = 0;
  const briefs: DispatchSpec[] = [];
  const { outcome, threw } = await withEnv(
    {
      ...env2,
    },
    () => {
      const stubs = depsWith({
        dispatch: async (spec, o) => {
          if (spec.role === "explore") {
            const text = weighers.replies[weighed++];
            if (text === undefined) throw new Error("no weigher in this row");
            return result({ role: spec.role, text, stopReason: "stop" });
          }
          children++;
          briefs.push(spec);
          return dispatch(spec, o);
        },
        ...over,
      });
      return step(ctx, green ? { ...stubs, loadConfig: withGreenSuite(stubs.loadConfig) } : stubs);
    },
  );
  const leftovers = readdirSync(path.join(repoRoot, ".worktrees")).filter((n) => n !== "lean-7");
  return {
    repoRoot,
    baseSha,
    wt,
    outcome,
    threw,
    children,
    briefs,
    head,
    leftovers,
    mergeBase,
    worktrees: git(repoRoot, "worktree", "list"),
    sameHead:
      git(repoRoot, "rev-parse", `origin/${BRANCH}`) === head &&
      git(repoRoot, "rev-parse", BRANCH) === head &&
      git(wt, "rev-parse", "HEAD") === head,
    sameTree: treeDigest(wt) === before.tree && git(wt, "status", "--porcelain") === before.status,
  };
}

export type ProofRow = Awaited<ReturnType<typeof direct>>;

/** The invariants every proof-review row holds; `moved` rows skip the head/tree pair. */
export function invariants(
  assert: (c: boolean, m: string) => void,
  tag: string,
  r: ProofRow,
  opts: { moved?: boolean } = {},
): void {
  const problem =
    r.outcome === undefined ? "no outcome" : outcomeProblem({ ...r.outcome }, "review");
  assert(problem === undefined, `(${tag}) the state loader accepts the record (${problem})`);
  assert(r.children === 1, `(${tag}) exactly one child is dispatched (got ${r.children})`);
  if (opts.moved !== true) {
    assert(r.sameHead, `(${tag}) the branch head is the direct head before and after`);
    assert(r.sameTree, `(${tag}) the run's worktree is byte-identical before and after`);
  }
  assert(
    r.leftovers.length === 0 && !/proof/.test(r.worktrees),
    `(${tag}) the scratch tree is removed (${r.leftovers.join(",")})`,
  );
}
