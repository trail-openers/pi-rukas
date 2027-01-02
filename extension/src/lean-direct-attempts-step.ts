/**
 * lean-direct-attempts-step — the `direct` step in the `attempts` mode: several blind sessions, a
 * cross-check of their tests, and one commit.
 *
 * Each session works in a scratch tree of its own at the run's base (`openScratch`: a local clone with
 * no remote), is given the ticket and nothing of the others, and is asked for the change and tests
 * for it. Then no model is asked anything: every attempt's test files are run with the project's
 * `verify.test` runner, in argv form, at the base, on the attempt's own change and on each other
 * attempt's complete change (`runTestFile`), in isolated copies of one provisioned scratch clone.
 * `lean-direct-attempts.ts` reads those runs for soundness, agreement and the pick.
 *
 * The pick's files, its tests included, are laid into the run's worktree and committed by the build
 * fold (`normaliseBuild`), so a protected path is reverted exactly as in every other fold; any path
 * the commit does not match is counted, because the cross-check then ran on other bytes than the commit.
 * The head's own gate is asked as the default step asks it.
 *
 * The sessions are not walled from each other's trees by more than their write fence and their
 * ignorance of the paths: this is a guardrail against a session copying, not a security boundary.
 */
import path from "node:path";
import { execWithSignal } from "./exec-cancel.ts";
import {
  CROSS_CHECK_CELL_WIDTH,
  CROSS_CHECK_FILE_WIDTH,
  type CrossCheckClock,
  type TaskLimiter,
  copyScratchCell,
  crossCheckClock,
  mapBounded,
  removeScratchCell,
  runAttemptFilesBounded,
  taskLimiter,
} from "./lean-direct-attempts-cross.ts";
import { attemptPrompt } from "./lean-direct-attempts-prompt.ts";
import {
  type AttemptSnapshot,
  differingPaths,
  lay,
  layCell,
  readSnapshot,
} from "./lean-direct-attempts-tree.ts";
import {
  ATTEMPT_COUNT,
  type AttemptRuns,
  type AttemptSplit,
  type AttemptsRecord,
  type Cell,
  judgeAttempts,
  recordPaths,
  recordWhy,
  runnableTest,
  splitChanged,
  steersChecks,
} from "./lean-direct-attempts.ts";
import { DIRECT_FELL_KILLED, combinedSignal, directKilled } from "./lean-direct-cancel.ts";
import { directSourceRoots, directTestFileProblem } from "./lean-direct-fold.ts";
import { directGateReserveMs } from "./lean-direct-gate-wall.ts";
import { closeScratch, openScratch, openScratchClone } from "./lean-direct-proof-review-tree.ts";
import { usableRunner } from "./lean-direct-proof-runner.ts";
import {
  DIRECT_FELL_EMPTY,
  DIRECT_FELL_NO_HEAD,
  type DirectConfig,
  type DirectCtx,
  type DirectStepDeps,
  type DirectVerdict,
  directWriteFence,
} from "./lean-direct-step.ts";
import { type DirectVerify, directVerifyDeps, directVerifyOutcome } from "./lean-direct-verify.ts";
import { personMergedPaths } from "./lean-land-grant.ts";
import { entryAt } from "./lean/build-capture.ts";
import { changedSet, headSha } from "./lean/build-git.ts";
import { normaliseBuild } from "./lean/build-normalise.ts";
import { handoffAllowanceMs } from "./lean/deadline.ts";
import { foldProtectedPredicate } from "./lean/protected-globs.ts";
import type { PiSpec } from "./lean/spec.ts";
import { CaptureBudget } from "./lean/specify-capture.ts";
import { type Proof, TEST_TIMEOUT_MS, runTestFile } from "./lean/specify-proof.ts";
import { resetWorktreeToBase } from "./lean/specify-reset.ts";
import { type DispatchUsageRow, dispatchUsageRow } from "./lean/step-budget.ts";
import { trace, traceWarn } from "./trace.ts";

/** Why the step fell through when no attempt left a non-test change. */
export const ATTEMPTS_FELL_EMPTY = "no attempt left a change";

export { attemptPrompt } from "./lean-direct-attempts-prompt.ts";

/** One attempt after its session: its tree, its captured bytes, and what it changed there. */
interface Attempt extends AttemptSplit {
  n: number;
  dir: string;
  tokens: number;
  ran: boolean;
  snapshot: AttemptSnapshot;
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A cleanup refusal is warned about and never prevents the remaining scratch trees being removed. */
export function cleanupScratch(dir: string, close: (dir: string) => void = closeScratch): void {
  try {
    close(dir);
  } catch (err) {
    traceWarn(
      `lean/direct attempts: scratch tree ${dir} could not be removed: ${errorMessage(err)}`,
    );
  }
}

/** Remove every tree even when an earlier removal fails. */
export function cleanupScratches(
  dirs: readonly string[],
  close: (dir: string) => void = closeScratch,
): void {
  for (const dir of dirs) cleanupScratch(dir, close);
}

/** The normal per-file bound, further cut to the room left outside the direct gate's reserve. */
export function attemptTestTimeoutMs(
  ctx: DirectCtx,
  remainingMs?: () => number,
): number | undefined {
  if (remainingMs === undefined && ctx.run.deadlineMs === undefined) return TEST_TIMEOUT_MS;
  const now = ctx.now();
  const left =
    remainingMs?.() ??
    (ctx.run.deadlineMs === undefined
      ? Number.POSITIVE_INFINITY
      : ctx.run.deadlineMs -
        now -
        handoffAllowanceMs() -
        directGateReserveMs(ctx.run.deadlineMs, now));
  if (Number.isNaN(left) || left === Number.NEGATIVE_INFINITY) return undefined;
  if (left === Number.POSITIVE_INFINITY) return TEST_TIMEOUT_MS;
  const whole = Math.floor(left);
  return whole <= 0 ? undefined : Math.min(TEST_TIMEOUT_MS, whole);
}

/** Run every file in a set. An unreadable proof is an error; a real red is a failure. */
export async function runAttemptFiles(
  files: readonly string[],
  run: (file: string) => Promise<Proof>,
  onError: (file: string, proof: Proof) => void,
  limiter: TaskLimiter = taskLimiter(CROSS_CHECK_FILE_WIDTH),
): Promise<Cell> {
  return await runAttemptFilesBounded(files, run, onError, limiter);
}

/** Run the `attempts` mode's direct step. Called by `runDirectAttempt` once the purse and the config allow a child. */
export async function runAttempts(
  ctx: DirectCtx,
  deps: DirectStepDeps,
  o: { wt: string; headBefore: string; spec: PiSpec; cfg: DirectConfig },
): Promise<DirectVerdict> {
  const { wt, headBefore, cfg } = o;
  const base = ctx.run.baseSha;
  const tree = (name: string): string =>
    path.join(path.dirname(wt), `lean-${String(ctx.issue)}-${name}`);
  const numbers = Array.from({ length: ATTEMPT_COUNT }, (_, i) => i + 1);
  const cross = tree("cross");
  const crossCells: string[] = [];
  let crossClock: CrossCheckClock | undefined;
  const rows: DispatchUsageRow[] = [];
  const exec = execWithSignal(deps.exec, ctx.signal);
  // The protected paths the commit's fold took back (#3269), said on either verdict.
  let takenBack: string[] = [];
  const takenBackField = () => (takenBack.length === 0 ? {} : { takenBack });
  const fell = (reason: string, attempts?: AttemptsRecord): DirectVerdict => ({
    kind: "fell-through",
    reason,
    ...takenBackField(),
    ...(rows.length === 0 ? {} : { dispatches: rows }),
    ...(attempts === undefined ? {} : { attempts }),
  });
  if (directKilled(ctx.signal)) return fell(DIRECT_FELL_KILLED);
  try {
    const roots = await directSourceRoots(deps.exec, wt, headBefore, cfg.verify);
    const runs = runnableTest(cfg.verify);
    const steers = steersChecks(cfg.checkCommands ?? []);
    const template = usableRunner(cfg.testRunner);
    let unverified: string | undefined =
      template === undefined ? "no usable verify.test runner is configured" : undefined;
    let crossStopped = false;
    // The sessions, in parallel. A session that could not be given a tree, or whose dispatch
    // rejected, is not an empty attempt: the record must say that it could not run.
    const attempts = await Promise.all(
      numbers.map(async (n): Promise<Attempt> => {
        const dir = tree(`attempt-${String(n)}`);
        const none: Attempt = {
          n,
          dir,
          tokens: 0,
          tests: [],
          other: [],
          run: [],
          support: [],
          ran: false,
          snapshot: new Map(),
        };
        let opened: boolean;
        try {
          opened = await openScratch(deps, ctx.repoRoot, dir, base);
        } catch (err) {
          trace(
            `lean/direct attempts: attempt ${String(n)} tree could not be made: ${errorMessage(err)}`,
          );
          return none;
        }
        if (!opened) return none;
        if (directKilled(ctx.signal)) return none;
        const fence = directWriteFence(dir, ctx.repoRoot, ctx.issue);
        const budget = deps.arm(cfg.buildRow);
        if (directKilled(ctx.signal)) return none;
        const signal = combinedSignal(ctx.signal, budget.opts.signal);
        const result = await deps
          .dispatch(
            {
              role: "developer",
              prompt: attemptPrompt({
                issue: ctx.issue,
                spec: o.spec,
                worktree: dir,
                ...(cfg.testRunner === undefined ? {} : { testRunner: cfg.testRunner }),
                ...(deps.issueBody === undefined ? {} : { issueBody: deps.issueBody }),
                ...(cfg.protectedPaths === undefined ? {} : { protectedPaths: cfg.protectedPaths }),
              }),
              cwd: dir,
            },
            {
              writeFence: { ...fence, scratch: `${fence.scratch}-attempt-${String(n)}` },
              ...budget.opts,
              ...(signal === undefined ? {} : { signal }),
              extraArgs: ["--no-skills"],
            },
          )
          .catch((err: unknown) => {
            trace(
              `lean/direct attempts: attempt ${String(n)} dispatch rejected: ${errorMessage(err)}`,
            );
            return undefined;
          });
        if (result === undefined) return none;
        const row = dispatchUsageRow(result);
        rows.push(row);
        if (directKilled(ctx.signal)) return { ...none, tokens: row.usage.output };
        const found = await changedSet(deps.exec, dir, base).catch((err: unknown) => {
          trace(
            `lean/direct attempts: attempt ${String(n)} paths could not be read: ${errorMessage(err)}`,
          );
          return undefined;
        });
        if (found === undefined) return none;
        // A link or a directory is not carried: the runs and the commit both go without it.
        const changed = found.filter((rel) => entryAt(dir, rel).kind !== "other");
        const captured = readSnapshot(dir, changed, new CaptureBudget());
        if (captured.problem !== undefined || captured.snapshot === undefined) {
          trace(
            `lean/direct attempts: attempt ${String(n)} could not be captured: ${captured.problem ?? "unknown capture refusal"}`,
          );
          return { ...none, tokens: row.usage.output };
        }
        const snapshot = captured.snapshot;
        const split = splitChanged(changed, {
          isTest: (rel) => directTestFileProblem(rel, cfg.verify, roots) !== undefined,
          runs,
          exists: (rel) => snapshot.has(rel) && snapshot.get(rel) !== null,
          steers,
        });
        // A session that died (a provider fault, a ceiling) before it changed anything says nothing
        // about the ticket; what one wrote before it died is kept, as the default step keeps it.
        const ran = result.ok || changed.length > 0;
        return { ...none, ...split, snapshot, tokens: row.usage.output, ran };
      }),
    );
    if (directKilled(ctx.signal)) return fell(DIRECT_FELL_KILLED);

    // One provisioned scratch tree is the template. Each cell is a separate copy, so its overlays
    // and test outputs cannot become another cell's inputs. Both cells and their files have their
    // own bounded limiters; the file limiter is shared so nested parallelism cannot multiply without bound.
    crossClock = crossCheckClock(ctx, undefined, () => {
      crossStopped = true;
      unverified ??= "the cross-check exceeded its time bound";
    });
    const crossExec = execWithSignal(exec, crossClock.signal);
    const crossDeps = { ...deps, exec: crossExec };
    let templateReady = false;
    try {
      templateReady = await openScratchClone(
        crossDeps,
        ctx.repoRoot,
        cross,
        base,
        ctx.repoRoot,
        crossClock.signal,
      );
    } catch (err) {
      trace(`lean/direct attempts: cross-check template could not be made: ${errorMessage(err)}`);
    }
    if (!templateReady) {
      crossStopped = true;
      unverified ??= "the cross-check scratch tree could not be provisioned";
    }
    const cellLimiter = taskLimiter(CROSS_CHECK_CELL_WIDTH);
    const fileLimiter = taskLimiter(CROSS_CHECK_FILE_WIDTH);
    let cellNumber = 0;
    const cell = async (tests: Attempt, change?: Attempt): Promise<Cell> => {
      if (
        directKilled(ctx.signal) ||
        template === undefined ||
        crossStopped ||
        crossClock?.expired() === true
      )
        return "error";
      const where =
        change === undefined ? "base" : `attempt ${String(tests.n)} on attempt ${String(change.n)}`;
      // A cell's parent contains only that cell, not the template or a sibling.
      const cellRoot = tree(`cross-cell-${String(++cellNumber)}`);
      const dir = path.join(cellRoot, "cell");
      crossCells.push(cellRoot);
      try {
        await removeScratchCell(cellRoot, crossClock?.signal);
        await copyScratchCell(cross, dir, crossClock?.signal);
        // The other attempt contributes its complete change, including its test-side files. The
        // tests being judged are then overlaid, so a shared path has the intended bytes.
        layCell(dir, tests, change);
        return await runAttemptFiles(
          tests.run,
          async (file) => {
            const timeoutMs = attemptTestTimeoutMs(ctx, crossClock?.remainingMs);
            if (timeoutMs === undefined) {
              crossStopped = true;
              unverified ??=
                "the cross-check ran out of time before the direct gate's deadline reserve";
              throw new Error("no deadline room remains for the cross-check");
            }
            return await runTestFile(crossExec, {
              wt: dir,
              template,
              file,
              limits: { timeoutMs },
            });
          },
          (file, proof) =>
            trace(
              `lean/direct attempts: ${where} cell error on ${file}: ${proof.kind} — ${proof.detail}`,
            ),
          fileLimiter,
        );
      } catch (err) {
        trace(`lean/direct attempts: ${where} cell could not run: ${errorMessage(err)}`);
        return "error";
      } finally {
        await removeScratchCell(cellRoot, crossClock?.signal).catch((err: unknown) => {
          traceWarn(
            `lean/direct attempts: scratch tree ${cellRoot} could not be removed: ${errorMessage(err)}`,
          );
        });
      }
    };
    const observed: Array<AttemptRuns & { on: Record<number, Cell> }> = attempts.map((a) => ({
      n: a.n,
      ran: a.ran,
      changed: a.ran && a.other.length > 0,
      on: {},
      tokens: a.tokens,
    }));
    // Each attempt's own/base cells retain their dependency order, while independent attempts and
    // all eligible other-attempt cells share the same bounded cell limiter.
    await Promise.all(
      attempts.map(async (a) => {
        const seen = observed[a.n - 1];
        if (seen === undefined || crossStopped || !seen.ran || !seen.changed || a.run.length === 0)
          return;
        seen.own = await cellLimiter.run(() => cell(a, a));
        if (seen.own !== "pass" || crossStopped || crossClock?.expired() === true) return;
        seen.atBase = await cellLimiter.run(() => cell(a));
        if (seen.atBase !== "fail" || crossStopped || crossClock?.expired() === true) return;
        const others = attempts.filter(
          (b) => b.ran && b.n !== a.n && b.other.length > 0 && !crossStopped,
        );
        await mapBounded(
          others,
          async (b) => {
            seen.on[b.n] = await cell(a, b);
          },
          cellLimiter,
        );
      }),
    );
    // The wall belongs to the cross-check, not to the fold or the head's own gate.
    crossClock.dispose();
    if (directKilled(ctx.signal)) return fell(DIRECT_FELL_KILLED);
    const judged = judgeAttempts(observed);
    const record: AttemptsRecord = {
      rows: judged.rows,
      agreement: judged.agreement,
      differing: 0,
      supportFiles: 0,
      ...(unverified === undefined ? {} : { unverified }),
    };
    const pick = attempts.find((a) => a.n === judged.pick);
    trace(
      `lean/direct attempts: ${judged.rows.map((r) => `${String(r.n)}:${r.changed ? (r.sound ? "sound" : "unsound") : "empty"}/${String(r.passed)}`).join(" ")} — pick ${String(judged.pick)} (${judged.agreement})`,
    );
    if (pick === undefined) return fell(ATTEMPTS_FELL_EMPTY, record);
    record.pick = pick.n;
    record.supportFiles = pick.support.length;
    if (pick.support.length > 0) record.supportPaths = recordPaths(pick.support);

    // The pick becomes the run's commit, through the fold every other build goes through. Reset
    // first: an interrupted visit may have preserved files that are not part of this pick.
    const wanted = [...pick.other, ...pick.tests];
    if (directKilled(ctx.signal)) return fell(DIRECT_FELL_KILLED, record);
    try {
      await resetWorktreeToBase(exec, wt, headBefore, ctx.run.branch);
      if (directKilled(ctx.signal)) return fell(DIRECT_FELL_KILLED, record);
      lay(pick.snapshot, wt, wanted);
      if (directKilled(ctx.signal)) return fell(DIRECT_FELL_KILLED, record);
    } catch (err) {
      trace(`lean/direct attempts: the pick could not be laid after reset (${errorMessage(err)})`);
      record.differing = wanted.length;
      if (wanted.length > 0) record.differs = recordPaths(wanted);
      return fell(DIRECT_FELL_NO_HEAD, record);
    }
    if (directKilled(ctx.signal)) return fell(DIRECT_FELL_KILLED, record);
    const fold = await normaliseBuild({
      exec: deps.exec,
      ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      wt,
      repoRoot: ctx.repoRoot,
      branch: ctx.run.branch,
      headBefore,
      frozen: {},
      attempt: deps.buildAttempts + 1,
      issue: ctx.issue,
      ...(cfg.protectedPaths === undefined ? {} : { protected: cfg.protectedPaths }),
    }).catch((err: unknown) => {
      trace(`lean/direct attempts: the fold refused the pick (${(err as Error).message})`);
      return undefined;
    });
    if (directKilled(ctx.signal)) return fell(DIRECT_FELL_KILLED, record);
    if (fold === undefined) {
      record.differing = wanted.length;
      if (wanted.length > 0) record.differs = recordPaths(wanted);
      return fell(DIRECT_FELL_NO_HEAD, record);
    }
    takenBack = fold.reverted.filter(foldProtectedPredicate(cfg.protectedPaths));
    if (takenBack.length > 0)
      trace(`lean/direct attempts: the fold took back protected path(s): ${takenBack.join(", ")}`);
    const kept = [...fold.files, ...fold.deleted];
    const differs = differingPaths(wt, wanted, kept, pick.snapshot);
    record.differing = differs.length;
    if (differs.length > 0) record.differs = recordPaths(differs);
    if (kept.length === 0) return fell(DIRECT_FELL_EMPTY, record);
    const head = await headSha(deps.exec, wt).catch(() => "");
    if (!/^[0-9a-f]{40}$/.test(head) || head === headBefore)
      return fell(DIRECT_FELL_NO_HEAD, record);
    const person = await personMergedPaths(
      ctx.repoRoot,
      base,
      kept,
      cfg.protectedPaths ?? [],
    ).catch(() => undefined);
    // A list the record's cap would cut is not a list the verdict may read as complete.
    if (person !== undefined && recordPaths(person).length === person.length)
      record.personPaths = person;

    let verify: DirectVerify;
    try {
      verify = await directVerifyOutcome(
        {
          ...ctx,
          reserveMs: directGateReserveMs(ctx.run.deadlineMs, ctx.now()),
          concurrentBaseHead: true,
        },
        deps.verifyDeps ?? directVerifyDeps(),
      );
    } catch (err) {
      verify = {
        verdict: "unknown",
        reason: recordWhy(`the gate could not run (${(err as Error).message})`),
      };
    }
    if (directKilled(ctx.signal)) return fell(DIRECT_FELL_KILLED, record);
    return {
      kind: "delivered",
      head,
      verify,
      ...takenBackField(),
      dispatches: rows,
      attempts: record,
    };
  } finally {
    crossClock?.dispose();
    cleanupScratches([cross, ...crossCells, ...numbers.map((n) => tree(`attempt-${String(n)}`))]);
  }
}
