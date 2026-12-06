/**
 * lib/lean-verified-handback-fixture — the rig the verified-handback tests drive the
 * direct-only handback with.
 *
 * The route is `direct` only: a delivered direct head goes to `publish` and then
 * `review`, and `verify` is reached only through a `fixed` review. So a review in this
 * rig always has the DIRECT head behind it and no decided gate, and a direct-only run
 * that reaches review hands back (`lean-direct-review-switch.ts`). The rule reads the
 * step log (`src/lean/handback-heads.ts`), so every case hands it a log a real drive
 * wrote, plus a real repo whose origin a real `git push` moves for the rewind.
 *
 * The logs are BUILT by the engine: `driveTo` writes the prefix a delivered direct step
 * leaves (the fold's own position for it) and runs `runLean` with scripted handlers from
 * `review` on, so the verdict is the drive's and not a typed array's.
 *
 * The rewind is driven against a REAL repo with a REAL bare origin through the real
 * executor, so "nothing moved" is a fact about the ref origin holds afterwards. Every git
 * call, the fixture's own and the step's, carries `stepGitEnv()`.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import type { HandlerCtx, LeanHandlers } from "../../src/lean/engine.ts";
import { runLean } from "../../src/lean/engine.ts";
import { type LeanRun, type LeanState, type Outcome, type Step, createRun } from "../../src/lean/state.ts";
import { foldOf, writeForged } from "./lean-real-log-fixture.ts";
import { stepGitEnv } from "./lean-review-fixtures.ts";

/** The run's branch; `specifyBranch` prints it verbatim, so the rewind's ref is this. */
export const BRANCH = "lean/issue-2242";

/** The issue every case drives, so a ref or a record names one value. */
export const ISSUE = 2242;

/** The direct head a case's run delivered: a full commit shape no real repo produced. */
export const FAKE_VERIFIED = "1".repeat(40);

/** The executor the rewind is driven with: the real one, on an isolated git view. */
export const exec = ((cmd, opts) =>
  execp(cmd, { ...(opts ?? {}), env: stepGitEnv() })) as typeof execp;

/** Every temp dir this file's fixtures made, removed by the test at its end. */
export const ROOTS: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "lean-handback-drive-"));
  ROOTS.push(dir);
  return dir;
}

/** The handback step's context: the run, its log, and the repo the rewind acts on. */
export function handbackCtx(
  steps: Step[],
  repoRoot: string,
  issue = ISSUE,
  branch = BRANCH,
): HandlerCtx {
  const run: LeanRun = {
    ...createRun({ issue, version: "test", models: {}, baseSha: FAKE_VERIFIED, branch }),
    steps,
  };
  return { repoRoot, issue, run, steps, stepKey: `${String(issue)}:handback:0`, now: () => 5 };
}

/**
 * The prefix a delivered direct step leaves: ready, direct (naming its head), and the
 * first publish. The engine routes `direct` to `publish` and `publish` to `review`, so a
 * run stands at `review` after it.
 */
function directPrefix(head: string): Step[] {
  const at = (state: LeanState, outcome: Outcome): Step => ({
    key: `${String(ISSUE)}:${state}:0`,
    state,
    startedAt: 1,
    endedAt: 2,
    outcome,
  });
  return [
    at("ready", { kind: "ok" }),
    at("direct", { kind: "delivered", directHead: head }),
    at("publish", { kind: "ok", prUrl: "https://github.com/o/r/pull/1" }),
  ];
}

/** The run file a drive resumes: the direct prefix, with the position the fold derives for it. */
function directRun(head: string): LeanRun {
  const run: LeanRun = {
    ...createRun({ issue: ISSUE, version: "test", models: {}, baseSha: FAKE_VERIFIED, branch: BRANCH }),
    steps: directPrefix(head),
  };
  const position = foldOf(run);
  return { ...run, state: position.state, counters: position.counters };
}

/** The last index satisfying `pred`, without `Array#findLastIndex` (lib is ES2022). */
function lastDecidedIndex(steps: Step[], pred: (s: Step) => boolean): number {
  for (let i = steps.length - 1; i >= 0; i--) if (pred(steps[i] as Step)) return i;
  return -1;
}

/**
 * The log as the run held it while it stood at the LAST step of `state` that decided
 * `kind`: that step's own entry, which carries its verdict, and nothing the route after
 * it wrote. The engine writes a step ahead and fills its outcome in when the handler
 * returns, so the prefix ends at that entry.
 */
export function heldAt(steps: Step[], state: LeanState, kind: string): Step[] {
  const at = lastDecidedIndex(steps, (s) => s.state === state && s.outcome?.kind === kind);
  if (at < 0) throw new Error(`the driven log has no ${state} step that decided ${kind}`);
  return steps.slice(0, at + 1);
}

/**
 * Drive a direct-delivered run to its review and return the log it wrote. A review
 * verdict of `fixed` or `done` ends the run at handback (a direct-only review always
 * does), so the drive's own end is the handback step, which the callers cut away.
 */
async function driveReview(head: string, review: Outcome): Promise<Step[]> {
  const dir = scratch();
  writeForged(dir, directRun(head));
  const handlers: LeanHandlers = {
    review: async () => review,
  };
  const r = await runLean({ repoRoot: dir, issue: ISSUE, handlers, maxSteps: 24 });
  if (r.state !== "handed-back")
    throw new Error(
      `the direct-only drive ended ${r.state}, not handed-back: ${r.run.steps.map((s) => `${s.key}=${String(s.outcome?.kind ?? "?")}`).join(" ")}`,
    );
  return heldAt([...r.run.steps], "review", review.kind ?? "");
}

/** The log whose newest work step is a `fixed` review of a direct-delivered head. */
export async function fixedReviewLog(head = FAKE_VERIFIED): Promise<Step[]> {
  return driveReview(head, { kind: "fixed", reason: "one fix wave" });
}

/** The log of a direct-delivered run whose review decided `done`: clean, no fix wave. */
export async function reviewDoneLog(head = FAKE_VERIFIED): Promise<Step[]> {
  return driveReview(head, { kind: "done", reason: "review clean, no findings" });
}

/**
 * The log of a direct-only run whose review entry was written ahead and never answered:
 * the bytes a kill leaves between the review's start and its verdict. Hand-built, since
 * no drive stops there on purpose; the rule is pure over the log, so the shape is the
 * point.
 */
export function unaskedReviewLog(head = FAKE_VERIFIED): Step[] {
  return [
    ...directPrefix(head).slice(0, 2),
    { key: `${String(ISSUE)}:publish:0`, state: "publish", startedAt: 3, endedAt: 4, outcome: { kind: "ok" } },
    { key: `${String(ISSUE)}:review:0`, state: "review", startedAt: 9 },
  ];
}
