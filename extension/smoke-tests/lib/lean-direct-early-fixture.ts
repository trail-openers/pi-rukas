/**
 * lib/lean-direct-early-fixture — a direct-only run whose proof reviewer was bought while the direct
 * gate ran (`lean-direct-early-review.ts`), then claimed or discarded by the real review step.
 *
 * A real repo: the direct head is committed but NOT yet on origin when the early reviewer starts, then
 * `publish` is emulated by the push a real publish makes, then the real `review` step runs. Both
 * children are stubs; a row reads the outcome, what each seat was briefed with, whether the early child
 * saw its abort, and what the run left on disk.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import {
  type EarlyStart,
  endEarlyReview,
  startEarlyReview,
} from "../../src/lean-direct-early-review.ts";
import { withEnv } from "./env-scope.ts";
import { put } from "./lean-build-fixture.ts";
import { DEFECT, withGreenSuite } from "./lean-direct-proof-fixture.ts";
import {
  BRANCH,
  type DispatchSpec,
  type ReviewDeps,
  ctxFor,
  depsWith,
  git,
  makeRepo,
  result,
  runStep,
  setup,
} from "./lean-review-fixtures.ts";

export const EARLY_ENV = "PI_ENSEMBLE_LEAN_DIRECT_EARLY_REVIEW";
export const BODY = "the issue body";

/** A child that waits until it is released or aborted; `aborted()` says which ended it. */
export function held(reply: string) {
  let release: () => void = () => {};
  // A child nobody releases or aborts ends on its own, so a wrong claim is a failed row, not a hang.
  const gate = new Promise<void>((r) => {
    release = r;
    setTimeout(r, 8_000).unref();
  });
  let aborted = false;
  let out: () => void = () => {};
  /** Resolves once the child is on the wire. */
  const started = new Promise<void>((r) => {
    out = r;
  });
  const dispatch: ReviewDeps["dispatch"] = async (_spec, o) => {
    out();
    await Promise.race([
      gate,
      new Promise<void>((r) =>
        o.signal?.addEventListener("abort", () => {
          aborted = true;
          r();
        }),
      ),
    ]);
    return aborted
      ? result({ role: "developer", ok: false, text: "", killCause: "aborted" })
      : result({ role: "developer", text: reply });
  };
  return { dispatch, started, release: () => release(), aborted: () => aborted };
}

export interface EarlyRowOpts {
  /** The switch's value; `undefined` unsets it. */
  env?: string;
  /** The child bought early, at the direct head. */
  early: ReviewDeps["dispatch"];
  /** The child the review step buys itself, if it does. */
  serial?: ReviewDeps["dispatch"];
  /** After the early start, before publish: a row moves a ref, edits the body, … */
  between?: (r: {
    repoRoot: string;
    wt: string;
    head: string;
    ctx: ReturnType<typeof ctxFor>;
  }) => void | Promise<void>;
  /** The sha publish pushes; the direct head by default. */
  publish?: (r: { wt: string; head: string }) => string;
  /** The review step's deps, over the shared ones (a changed body or config). */
  over?: Partial<ReviewDeps>;
  /** The cores the early start is told the host has. */
  cpus?: number;
  /** A second early start for the same run, after the first. */
  twice?: boolean;
  /** Before the review step runs (a release of a held child, an end of the run). */
  beforeReview?: (repoRoot: string) => void | Promise<void>;
}

export async function earlyRow(o: EarlyRowOpts) {
  const { repoRoot } = makeRepo();
  put(repoRoot, "green-suite/a_test.sh", "true\n");
  put(
    repoRoot,
    "green-suite/run.sh",
    'printf \'<testsuite><testcase classname="a_test" name="a"/></testsuite>\' > "$1"\n',
  );
  git(repoRoot, "add", "-A");
  git(repoRoot, "commit", "-q", "-m", "test: a green suite");
  git(repoRoot, "push", "-q", "origin", "main");
  const baseSha = git(repoRoot, "rev-parse", "HEAD");
  await setup({ repoRoot, baseSha, branch: BRANCH, feature: DEFECT });
  const wt = path.join(repoRoot, ".worktrees", "lean-7");
  put(wt, "a.ts", "export const a = 2;\nexport const two = 2;\n");
  git(wt, "commit", "-qam", "feat: a is 2");
  const head = git(wt, "rev-parse", "HEAD");
  const ctx = ctxFor(repoRoot, baseSha, BRANCH);
  ctx.steps.push({ key: "7:direct:0", state: "direct", startedAt: 1 });
  const earlyBriefs: DispatchSpec[] = [];
  const serialBriefs: DispatchSpec[] = [];
  const base = depsWith({ fetchIssueBody: async () => BODY });
  const shared = { ...base, loadConfig: withGreenSuite(base.loadConfig) };
  const env = {
    PI_ENSEMBLE_LEAN_DIRECT_REVIEW: undefined,
    PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: undefined,
    PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0",
    [EARLY_ENV]: o.env,
  };
  const starts: EarlyStart[] = [];
  const ran = await withEnv(env, async () => {
    const earlyDeps: ReviewDeps = {
      ...shared,
      dispatch: async (spec, d) => {
        earlyBriefs.push(spec);
        return o.early(spec, d);
      },
    };
    starts.push(startEarlyReview(ctx, earlyDeps, head, BODY, o.cpus ?? 8));
    if (o.twice === true) starts.push(startEarlyReview(ctx, earlyDeps, head, BODY, o.cpus ?? 8));
    await o.between?.({ repoRoot, wt, head, ctx });
    // What `publish` does to the refs: the head on origin's branch, and the tracking ref with it.
    const pushed = o.publish?.({ wt, head }) ?? head;
    git(wt, "push", "-q", "-f", "origin", `${pushed}:refs/heads/${BRANCH}`);
    git(repoRoot, "fetch", "-q", "origin", `+refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}`);
    const direct = ctx.steps[ctx.steps.length - 1];
    if (direct !== undefined)
      direct.outcome = {
        kind: "delivered",
        directHead: head,
        directVerify: { verdict: "green", reason: "tier unit: green at head" },
      };
    ctx.steps.push({
      key: "7:publish:0",
      state: "publish",
      startedAt: 2,
      outcome: { kind: "ok", publishedHead: pushed },
    });
    await o.beforeReview?.(repoRoot);
    const step = await runStep(ctx, {
      ...shared,
      ...o.over,
      dispatch: async (spec, d) => {
        serialBriefs.push(spec);
        return (o.serial ?? (async () => result({ role: "developer", text: "REVIEW: DONE" })))(
          spec,
          d,
        );
      },
    });
    await endEarlyReview(repoRoot, 7);
    return step;
  });
  return {
    ...ran,
    repoRoot,
    head,
    starts,
    earlyBriefs,
    serialBriefs,
    reason: ran.outcome?.reason ?? ran.threw?.message ?? "",
    rows: (ran.outcome?.dispatches ?? []).map((r) => r.role),
    leftovers: readdirSync(path.join(repoRoot, ".worktrees")).filter((n) => n !== "lean-7"),
  };
}
