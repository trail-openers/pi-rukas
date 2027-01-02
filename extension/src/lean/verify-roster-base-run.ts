import { existsSync } from "node:fs";
import path from "node:path";
import { runHookProvisioning } from "../lean-project-provision.ts";
import { verifyHostEnv } from "../work-driver-verify-cmd.ts";
import { WORKTREE_SETUP_TIMEOUT_MS } from "../worktree-provision-hook.ts";
import { WORKTREE_SETUP_HOOK, linkShareableDeps } from "../worktree-provision.ts";
import { leanRosterBaseSetupEnabled } from "./roster-base-setup-switch.ts";
import { NO_HOOKS } from "./specify-reset.ts";
import { probeWorktreePath } from "./verify-baseline.ts";
import { undeliveredDeps } from "./verify-roster-base.ts";
import { type SuiteRun, retargetRosterCommand, runProjectSuite } from "./verify-roster-command.ts";
import {
  type RosterRoomOpts,
  rosterBoundedExec,
  rosterRoomMs,
  rosterRoomRefusal,
} from "./verify-roster-room.ts";
import type { VerifyExec } from "./verify-types.ts";

/**
 * The project suite at the base commit, in a throwaway checkout.
 *
 * The tree is at `probeWorktreePath`, under the repo's `.worktrees/`. A project with a
 * `.pi/worktree-setup` gets it run there, as its own worktree did: a base missing what the hook
 * generates fails the tests that need it, and a head failure on them would then be excused. Without
 * one, dependencies are symlinked (`linkShareableDeps`). The report is read BEFORE the `finally`
 * removes the tree: a roster re-read after teardown is a roster read from nothing.
 */
export async function runProjectSuiteAtBase(
  opts: {
    exec: VerifyExec;
    repoRoot: string;
    baseSha: string;
    issue: number;
    timeoutMs: number;
    command: { bin: string; args: string[]; report: string };
    headTree: string;
    /** The test files to run (`verify-roster-ids.ts`); absent is the whole suite. */
    files?: readonly string[];
  } & RosterRoomOpts,
): Promise<SuiteRun> {
  const { exec, repoRoot, baseSha, timeoutMs } = opts;
  const bounded = rosterBoundedExec(exec, opts);
  const cleanup = rosterBoundedExec(exec, opts, true);
  const abs = probeWorktreePath(repoRoot, opts.issue, "roster");
  const run = retargetRosterCommand(opts.command, opts.headTree, abs, opts.files);
  const hostEnv = verifyHostEnv();
  const remove = () =>
    cleanup("git", {
      argv: [...NO_HOOKS, "worktree", "remove", "--force", abs],
      cwd: repoRoot,
      timeout: 60_000,
      maxBuffer: 256 * 1024,
      env: hostEnv,
    }).catch(() => undefined);
  const refused = (action: string): SuiteRun | undefined => {
    const reason = rosterRoomRefusal(opts, timeoutMs, action);
    return reason === undefined ? undefined : { ran: false, reason };
  };
  const early = refused("check out the base suite");
  if (early !== undefined) return early;
  // A registration a killed run left behind makes the next `worktree add` at this path refuse.
  await remove();
  try {
    const checkout = refused("check out the base commit");
    if (checkout !== undefined) return checkout;
    try {
      await bounded("git", {
        argv: [...NO_HOOKS, "worktree", "add", "--detach", abs, baseSha],
        cwd: repoRoot,
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
        env: hostEnv,
      });
    } catch (err) {
      const room = refused("check out the base commit");
      if (room !== undefined) return room;
      return {
        ran: false,
        reason: `the base commit ${baseSha.slice(0, 12)} could not be checked out: ${(err as Error)?.message ?? String(err)}`,
      };
    }
    // A configured template with no `{report}` reports to a path this gate cannot predict; reading
    // the head tree's report as the base's is the one reading that would grade a green on bytes
    // from the wrong tree, so the base run is not run at all.
    if (run.bin === "")
      return {
        ran: false,
        reason:
          "the roster command writes no report the base run can be asked for, so the base run's per-test verdicts cannot be read",
      };
    // A base run is only evidence about the project's suite if the suite could actually run, so the
    // dependencies are verified HERE — before the command is asked, and after provisioning has had its
    // turn. `linkShareableDeps` never throws and reports no problem for the shape that matters: it
    // checks a candidate at its SOURCE, so a checkout whose dependency tree never landed is recorded as
    // a success. A base that cannot import its own suite fails every test, and a head failure naming the
    // same tests is then excused as "already failing at base" — a green graded on a run nobody watched.
    // So the checkout is asked directly, in its own cwd, before it is believed: every dependency the
    // repo carries at its root or in a package dir must be a directory here. A project with nothing to
    // link has no expected locations, no problem, and is not this refusal.
    const hook = path.join(repoRoot, WORKTREE_SETUP_HOOK);
    const viaHook = leanRosterBaseSetupEnabled() && existsSync(hook);
    const provisionTimeout = viaHook ? Math.min(timeoutMs, WORKTREE_SETUP_TIMEOUT_MS) : timeoutMs;
    const provisionMs = rosterRoomMs(opts, provisionTimeout);
    const provisioning = refused("provision the base checkout");
    if (provisioning !== undefined) return provisioning;
    const provisioned = await (viaHook
      ? runHookProvisioning(bounded, repoRoot, abs, hook, provisionMs, opts.remainingMs)
      : linkShareableDeps(bounded, repoRoot, abs)
    ).catch(
      (err: unknown) =>
        ({
          problem: `the provisioner itself failed: ${(err as Error)?.message ?? String(err)}`,
        }) as const,
    );
    const afterProvisioning = refused("inspect the provisioned base checkout");
    if (afterProvisioning !== undefined) return afterProvisioning;
    // On the hook path only the hook's own failure refuses: its other problems are judged against
    // repoRoot (a hook that installs from scratch has no source there), which the run's own worktree
    // only traces, and `undeliveredDeps` below asks what this checkout actually received.
    const problem = viaHook && !("hookFailed" in provisioned) ? undefined : provisioned.problem;
    const undelivered = await undeliveredDeps(bounded, repoRoot, baseSha, abs);
    const afterRead = refused("read the base dependencies");
    if (afterRead !== undefined) return afterRead;
    if (undelivered === undefined)
      return {
        ran: false,
        reason: `the base commit's dependency listing could not be read at ${baseSha.slice(0, 12)}, so no base run may excuse a head failure`,
      };
    if (problem !== undefined || undelivered.length > 0)
      return {
        ran: false,
        reason: `the base checkout ${abs} never received the project's dependencies (${
          problem ?? `never arrived: ${clip(undelivered)}`
        }), so its suite could not have run and no head failure may be excused against it`,
      };
    const test = refused("run the base suite");
    if (test !== undefined) return test;
    const ms = rosterRoomMs(opts, timeoutMs);
    return await runProjectSuite(bounded, { cwd: abs, ...run, timeoutMs: ms, reportCwd: abs });
  } finally {
    await remove();
  }
}

/** A short list for a reason line; the record carries the full capped sets. */
export function clip(names: readonly string[]): string {
  const shown = names.slice(0, 10);
  const rest = names.length - shown.length;
  return `${shown.join(", ")}${rest > 0 ? ` (+${String(rest)} more)` : ""}`;
}
