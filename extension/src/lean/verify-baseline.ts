/**
 * lean/verify-baseline — telling a tier the run broke from one that was already red.
 *
 * `verify` routes every tier `red` into a build round, which is only right when the tier was green before the
 * change existed. Two questions, both asked only AFTER a tier has gone red (a green tier pays nothing):
 *
 *   - **a re-run at HEAD** — green on the second run means the first observed nothing stable, so
 *     the tier counts green and the flake rides in the PR body's reason;
 *
 * The probe runs at `baseSha` and never at HEAD: probing at HEAD would let the builder's own commit decide what
 * counts as pre-existing.
 *
 * Both are settled by the child's exit code, read through {@link tierExitCode} — the verdict must be a value,
 * never an absence. A kill, an overflow or an un-startable command observed nothing: that is `unknown`, never a
 * colour. A base that cannot be checked out or provisioned is `unusable`, which the caller turns into a throw.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { callerTierAtBase } from "../lean-caller-verify.ts";
import { BASELINE_HEAD_SHA_ENV, projectCommandEnv } from "../lean-project-env.ts";
import { runHookProvisioning } from "../lean-project-provision.ts";
import { trace, traceWarn } from "../trace.ts";
import { verifyHostEnv } from "../work-driver-verify-cmd.ts";
import { WORKTREE_SETUP_TIMEOUT_MS } from "../worktree-provision-hook.ts";
import {
  WORKTREE_SETUP_HOOK,
  linkShareableDeps,
  looksLikeMissingDeps,
} from "../worktree-provision.ts";
import { worktreePath } from "../worktree.ts";
import { leanBaselineBaseSetupEnabled } from "./baseline-base-setup-switch.ts";
import { neverStarted, wasKilled } from "./specify-proof.ts";
import { NO_HOOKS } from "./specify-reset.ts";
import { undeliveredDeps } from "./verify-roster-base.ts";
import { withShellTier } from "./verify-roster-command.ts";
import type { VerifyExec } from "./verify-types.ts";

/** A base probe's answer: a colour, or the reason it has none. */
export type BaseProbe =
  | { status: "green" }
  | { status: "red" }
  | { status: "unknown"; reason: string }
  /** The probe could not run at all: checkout or project provisioning refused. */
  | {
      status: "unusable";
      reason: string;
      /** A hook refusal is infrastructure; a caller-command refusal is not. */
      infrastructure?: true;
    };

export { BASELINE_HEAD_SHA_ENV } from "../lean-project-env.ts";
/** Pytest's status for a run that collected no tests. */
export const BASELINE_NO_TESTS_EXIT_CODE = 5;
const NO_TESTS_SELECTED_REASON =
  "the base run reported no tests selected, so its result is unknown";

/**
 * The exit code a tier run ended with, or `undefined` when the executor did not stamp a numeric status —
 * the one place this step decides pass-from-fail, on the child's status rather than on which side of a
 * promise a value landed.
 */
export function tierExitCode(ran: unknown): number | undefined {
  const code = (ran as { code?: unknown } | undefined)?.code;
  return typeof code === "number" ? code : undefined;
}

/**
 * Did a tier run observe the work at all? `false` for the shapes where nobody ran anything: a kill, an
 * output overflow, or a command the shell could not start. Neither green nor red, at HEAD or base.
 */
export function tierObserved(ran: unknown): boolean {
  return (
    !wasKilled(ran) && !neverStarted(ran) && (ran as { overflow?: unknown })?.overflow === undefined
  );
}

/** Run one tier's command and return its exit code, `undefined` for a clean exit. */
async function tierCode(
  exec: VerifyExec,
  cmd: string,
  cwd: string,
  timeoutMs: number,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<unknown> {
  return await exec(cmd, {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    killGroup: true,
    env: { ...projectCommandEnv(process.env, cwd), ...extraEnv },
  }).catch((err: unknown) => err);
}

/**
 * What provisioning changed in the probe's tracked bytes, or `undefined` when git could not answer.
 * Assume-unchanged and skip-worktree entries are refused explicitly: a diff alone would let either
 * flag hide a hook's edit. Untracked generated inputs are deliberately not part of this check.
 */
async function trackedChangesAtBase(
  exec: VerifyExec,
  cwd: string,
  baseSha: string,
  env: NodeJS.ProcessEnv,
): Promise<{ changes: string[]; flagged: string[] } | undefined> {
  const read = async (argv: string[]) =>
    await exec("git", {
      argv: [...NO_HOOKS, ...argv],
      cwd,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      env,
    }).catch(() => undefined);
  const flags = await read(["ls-files", "-v", "-z"]);
  if (flags === undefined) return undefined;
  const flagged = (flags.stdout ?? "")
    .split("\0")
    .filter((entry) => entry.length > 2 && entry[0] !== "H")
    .map((entry) => entry.slice(2));
  if (flagged.length > 0) return { changes: [], flagged };
  const diff = await read([
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--ignore-submodules=none",
    "--name-only",
    "-z",
    baseSha,
    "--",
  ]);
  const cached = await read([
    "diff",
    "--cached",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--ignore-submodules=none",
    "--name-only",
    "-z",
    baseSha,
    "--",
  ]);
  if (diff === undefined || cached === undefined) return undefined;
  const changes = [
    ...new Set(
      [...(diff.stdout ?? "").split("\0"), ...(cached.stdout ?? "").split("\0")].filter(
        (name) => name !== "",
      ),
    ),
  ];
  return { changes, flagged: [] };
}

/**
 * Did the tier's second run at HEAD agree with its first?
 *
 * `false` — the re-run exited 0 — is the flake: the caller counts the tier green and records it. `true` is a
 * second red, and also a re-run that observed nothing. "Exited 0" is the ONLY answer that excuses, and it is
 * asked for positively — the executor's kill, timeout, overflow and `ENOENT` rejections all carry a non-numeric
 * `code`. {@link classifyBaseRun} asks the same question the same way.
 */

/**
 * What one tier's command does at the run's base commit, in a throwaway checkout.
 *
 * The tree is at {@link probeWorktreePath}, under the repo's `.worktrees/`. It is removed in a `finally` and
 * before the add.
 *
 * The answer carries the base run's COMBINED stream (`stream`) beside its colour: the caller decides from those
 * bytes whether the base NAMED the head run's failures, and the tree is gone by the time it reads them.
 */
export async function probeTierAtBase(opts: {
  repoRoot: string;
  baseSha: string;
  issue: number;
  cmd: string;
  timeoutMs: number;
  /** The head commit a changed-test runner can diff against the base checkout. */
  headSha?: string;
  /** Time left to the run deadline, read immediately before the project setup hook. */
  remainingMs?: () => number;
  exec: VerifyExec;
}): Promise<BaseProbe & { stream?: string; exitCode?: number }> {
  const { repoRoot, baseSha, cmd, timeoutMs, exec, remainingMs } = opts;
  const abs = baselineProbeWorktreePath(repoRoot, opts.issue);
  // The probe's OWN git calls are the driver's, so they keep `verifyHostEnv`'s knob; the
  // project command below runs scrubbed.
  const hostEnv = verifyHostEnv();
  const remove = () =>
    exec("git", {
      argv: [...NO_HOOKS, "worktree", "remove", "--force", abs],
      cwd: repoRoot,
      timeout: 60_000,
      maxBuffer: 256 * 1024,
      env: hostEnv,
    }).catch(() => undefined);
  // A registration a killed run left behind makes the next `worktree add` at this path refuse.
  await remove();
  try {
    await exec("git", {
      argv: [...NO_HOOKS, "worktree", "add", "--detach", abs, baseSha],
      cwd: repoRoot,
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
      env: hostEnv,
    });
  } catch (err) {
    return {
      status: "unusable",
      reason: `the base commit ${baseSha} could not be checked out for the baseline probe: ${(err as Error)?.message ?? String(err)}`,
    };
  }
  try {
    let dependencyProblem: string | undefined;
    let symlinkProblem: string | undefined;
    const hook = path.join(repoRoot, WORKTREE_SETUP_HOOK);
    const viaHook = leanBaselineBaseSetupEnabled() && existsSync(hook);
    if (viaHook) {
      const hookTimeoutMs = Math.floor(
        Math.min(timeoutMs, remainingMs?.() ?? timeoutMs, WORKTREE_SETUP_TIMEOUT_MS),
      );
      if (hookTimeoutMs < 1)
        return {
          status: "unusable",
          reason: `the baseline probe has no time left to run ${WORKTREE_SETUP_HOOK}`,
          infrastructure: true,
        };
      const provisioned = await runHookProvisioning(
        exec,
        repoRoot,
        abs,
        hook,
        hookTimeoutMs,
        remainingMs,
      ).catch(
        (err: unknown) =>
          ({
            via: "hook" as const,
            linked: [],
            problem: `${WORKTREE_SETUP_HOOK} could not be provisioned: ${(err as Error)?.message ?? String(err)}`,
            hookFailed: true as const,
          }) as const,
      );
      if (provisioned.hookFailed === true)
        return {
          status: "unusable",
          reason: provisioned.problem ?? `${WORKTREE_SETUP_HOOK} failed`,
          infrastructure: true,
        };
    } else {
      // With no hook (or the lever off), provision with symlinks only. Its result is not
      // discarded: a failed link must not turn into an excuse-eligible base colour below.
      const provisioned = await linkShareableDeps(exec, repoRoot, abs).catch(
        (err: unknown) =>
          ({
            via: "none" as const,
            linked: [],
            problem: `the provisioner itself failed: ${(err as Error)?.message ?? String(err)}`,
          }) as const,
      );
      symlinkProblem = provisioned.problem;
    }

    // Ask the BASE COMMIT what dependencies this checkout actually received. The hook runner's
    // source-side problem is not a verdict on a hook that installs from scratch; on the symlink
    // path, however, its own problem is retained and makes the result unknown rather than red.
    const undelivered = await undeliveredDeps(exec, repoRoot, baseSha, abs).catch(() => undefined);
    if (undelivered === undefined)
      dependencyProblem =
        symlinkProblem === undefined
          ? "the base commit's dependency listing could not be read"
          : `${symlinkProblem}; the base commit's dependency listing could not be read`;
    else if (undelivered.length > 0) dependencyProblem = `missing: ${undelivered.join(", ")}`;
    else if (symlinkProblem !== undefined) dependencyProblem = symlinkProblem;

    if (viaHook) {
      // Generated untracked inputs are provisioning. Tracked edits or hidden index flags are not:
      // the probe must never judge bytes other than the base commit's. A missing dependency gets
      // the more specific refusal below; either way the tier result is not a base colour.
      const tracked = await trackedChangesAtBase(exec, abs, baseSha, hostEnv);
      if (tracked === undefined)
        return {
          status: "unknown",
          reason: `the base checkout's tracked state could not be confirmed after ${WORKTREE_SETUP_HOOK}, so its tier result is not a base colour`,
        };
      if (tracked.flagged.length > 0 || tracked.changes.length > 0) {
        const changed = [...tracked.flagged, ...tracked.changes];
        return {
          status: "unknown",
          reason:
            dependencyProblem === undefined
              ? `the base checkout was not confirmed at the base commit after ${WORKTREE_SETUP_HOOK}: tracked changes or index flags (${changed.slice(0, 8).join(", ")}); its tier result is not a base colour`
              : `the base checkout's dependencies were not confirmed (${dependencyProblem}), so its tier result is not a base colour`,
        };
      }
    }
    trace(`lean/verify: baseline probe — running \`${cmd}\` at base ${baseSha.slice(0, 12)}`);
    // Provisioning consumes the same run budget as the tier. The symlink-only path keeps its
    // original bound and does not read the deadline at all.
    const tierTimeoutMs = viaHook
      ? Math.max(0, Math.min(timeoutMs, Math.floor(remainingMs?.() ?? timeoutMs)))
      : timeoutMs;
    const ran = await withShellTier(cmd, abs, (command) =>
      tierCode(exec, command, abs, tierTimeoutMs, {
        ...(opts.headSha === undefined ? {} : { [BASELINE_HEAD_SHA_ENV]: opts.headSha }),
      }),
    );
    const verdict: BaseProbe =
      dependencyProblem === undefined
        ? classifyBaseRun(ran)
        : {
            status: "unknown",
            reason: `the base checkout's dependencies were not confirmed (${dependencyProblem}), so its tier result is not a base colour`,
          };
    const caller = callerTierAtBase(
      cmd,
      verdict.status,
      verdict.status === "unknown" && verdict.reason === NO_TESTS_SELECTED_REASON
        ? verdict.reason
        : undefined,
    );
    if (caller !== undefined) return caller;
    const e = ran as { stdout?: string; stderr?: string } | undefined;
    const stream = [e?.stdout, e?.stderr].filter((s) => typeof s === "string").join("\n");
    const exitCode = tierExitCode(ran);
    const answer = exitCode === undefined ? verdict : { ...verdict, exitCode };
    return stream === "" ? answer : { ...answer, stream };
  } finally {
    // Not swallowed: a tree git still holds makes the NEXT probe at this path refuse its add.
    await remove().catch((err: unknown) =>
      traceWarn(
        `verify-baseline: probe tree cleanup failed — ${(err as Error)?.message ?? String(err)}`,
      ),
    );
  }
}

/**
 * A base tier run's colour, from the same exit code the HEAD runs are judged by.
 *
 * The optional `stream` carries the base run's combined output so the caller can ask WHICH tests
 * the base failed; the classification below never reads it. Exported for the smoke test that
 * judges this function's ORDER directly: `verify` reads `unknown` and `green` identically.
 *
 * Observation is asked FIRST: a killed, timed-out, un-startable or overflowed run has no exit
 * code, and an exit-code test ahead of it handed `{status: "green"}` to every one of those shapes.
 * `confirmTierRed` asks in the same order.
 *
 * A red base needs the child's OWN output: a run that exited non-zero having printed nothing but
 * the executor's message is a harness speaking, not a gate. The three no-colour families name
 * which, because the operator fixes different things.
 */
export function classifyBaseRun(ran: unknown): BaseProbe {
  if (!tierObserved(ran)) {
    const e = ran as { overflow?: string };
    return {
      status: "unknown",
      reason:
        e?.overflow !== undefined
          ? `the base run exceeded its output bound on ${e.overflow}`
          : "the base run was killed, timed out, or could not be started",
    };
  }
  const e = ran as {
    stdout?: string;
    stderr?: string;
    message?: string;
    overflow?: string;
  };
  const out = [e.stdout, e.stderr].filter((s) => typeof s === "string").join("\n");
  const noTestsOut = [out, e.message].filter((s) => typeof s === "string").join("\n");
  // A changed-test runner can explicitly report an empty selection. Pytest also has a
  // dedicated status for collecting no tests; an ordinary green run has no such output.
  const noTests =
    [
      /\bno\s+(?:tests?|test cases?|test files?|checks?)\s+(?:were\s+)?(?:selected|chosen|found|collected|ran|run|to run|to test|to execute|changed|executed|discovered)\b/i,
      /\b(?:0|zero)\s+(?:tests?|test cases?|test files?|checks?|items?)\s+(?:were\s+)?(?:selected|chosen|found|collected|ran|run|changed|executed|discovered)\b/i,
      /\b(?:selected|chosen|found|collected|ran|running)\s+(?:no|zero|0)\s+(?:tests?|test cases?|test files?|checks?|items?)\b/i,
      /\bNO_TESTS_(?:SELECTED|FOUND|RAN)\b/i,
    ].some((re) => re.test(noTestsOut)) || tierExitCode(ran) === BASELINE_NO_TESTS_EXIT_CODE;
  if (noTests) return { status: "unknown", reason: NO_TESTS_SELECTED_REASON };
  const exitCode = tierExitCode(ran);
  const silent = out.trim() === "";
  // A successful exec resolves without a numeric code. An empty successful stream is still no
  // evidence that any test ran, so it is an unknown empty selection rather than a green baseline.
  if (silent && (exitCode === undefined || exitCode === 0))
    return { status: "unknown", reason: NO_TESTS_SELECTED_REASON };
  // A resolved success with output has no code; retain that executor shape's existing meaning.
  if (exitCode === undefined) return { status: "green" };
  if (looksLikeMissingDeps(out))
    return { status: "unknown", reason: "the base checkout failed for want of dependencies" };
  if (silent)
    return { status: "unknown", reason: "the base run returned no output from the tier itself" };
  // A stub may stamp code 0; only an observed, non-empty, dependency-complete run is green.
  if (exitCode === 0) return { status: "green" };
  return { status: "red" };
}

/**
 * The throwaway tree one probe checks the base commit out into: `<repoRoot>/.worktrees/lean-<issue>-<kind>-base`.
 *
 * Under the repo, beside lean's own trees, because a sandboxed cycle may mount only the repository writable,
 * so its parent is not a place lean can create anything. The run's porcelain scans read the head worktree,
 * and a sibling linked tree is not part of it. `kind` names which probe owns the tree (the baseline tier
 * probe, the roster's base suite and the freeze check run for the same issue, and one registration cannot
 * serve two checkouts).
 */
export function probeWorktreePath(repoRoot: string, issue: number, kind: string): string {
  return worktreePath(repoRoot, `lean-${issue}-${kind}-base`);
}

/** The probe tree for one issue's baseline comparison. */
export function baselineProbeWorktreePath(repoRoot: string, issue: number): string {
  return probeWorktreePath(repoRoot, issue, "baseline");
}

/**
 * The judgement `verify` makes of the tier re-run it spawns through `tierRunStream`, asked of
 * the result after that call has already captured the output. "A kill is not a pass."
 */
export function confirmTierRedFrom(ran: unknown): boolean {
  // An excuse needs a re-run that SAW the work and came back clean: two positive facts, not
  // the absence of an exit code.
  if (!tierObserved(ran)) return true;
  // A run that observed the work still has to have ANSWERED: `tierCode` folds a rejection
  // into the value it returns, so a rejection that stamped nothing would read as a clean exit
  // by `tierExitCode` alone.
  if (ran !== undefined && typeof ran === "object" && !("stdout" in (ran as object))) return true;
  return tierExitCode(ran) !== undefined;
}
