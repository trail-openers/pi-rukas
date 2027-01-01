/**
 * lean-project-provision — lean's way to provision a worktree: the shared provisioner, with the project's
 * `.pi/worktree-setup` hook run in {@link projectCommandEnv} rather than the driver's own environment. The
 * old work driver calls the shared functions directly and keeps its behaviour. A lean module imports these
 * three from here, never from the shared modules (`test-lean-project-env-guard.ts`).
 */
import { importEnv } from "./lean-import-env.ts";
import { projectCommandEnv } from "./lean-project-env.ts";
import {
  WORKTREE_SETUP_TIMEOUT_MS,
  runHookProvisioning as runHook,
} from "./worktree-provision-hook.ts";
import { type ProvisionResult, provisionWorktree as provision } from "./worktree-provision.ts";
import {
  type ExecFn,
  type WorktreeCreateOpts,
  type WorktreeCreateResult,
  worktreeCreate as create,
  worktreePath,
} from "./worktree.ts";

export function provisionWorktree(
  exec: ExecFn,
  repoRoot: string,
  worktreeAbs: string,
): Promise<ProvisionResult> {
  return provision(exec, repoRoot, worktreeAbs, projectCommandEnv(process.env, worktreeAbs));
}

export function runHookProvisioning(
  exec: ExecFn,
  repoRoot: string,
  worktreeAbs: string,
  hook: string,
  timeoutMs?: number,
  remainingMs?: () => number,
): Promise<ProvisionResult> {
  // The hook runner's preconditions use this executor too. Bound every call by the time
  // left, not just the hook process, and re-read the clock immediately before the hook.
  const boundedExec: ExecFn =
    remainingMs === undefined && timeoutMs === undefined
      ? exec
      : (cmd, opts) => {
          const left = Math.max(
            0,
            Math.floor(remainingMs?.() ?? timeoutMs ?? WORKTREE_SETUP_TIMEOUT_MS),
          );
          const timeout = Math.max(
            0,
            Math.min(opts?.timeout ?? timeoutMs ?? WORKTREE_SETUP_TIMEOUT_MS, left),
          );
          if (timeout < 1)
            return Promise.reject(
              Object.assign(new Error(`provisioning deadline exceeded: ${cmd}`), {
                code: null,
                timedOutKill: true,
                stdout: "",
                stderr: "",
              }),
            );
          return exec(cmd, { ...opts, timeout });
        };
  return runHook(
    boundedExec,
    repoRoot,
    worktreeAbs,
    hook,
    projectCommandEnv(process.env, worktreeAbs),
    timeoutMs,
  );
}

export function worktreeCreate(
  exec: ExecFn,
  opts: WorktreeCreateOpts,
): Promise<WorktreeCreateResult> {
  const env = projectCommandEnv();
  const tree = worktreePath(opts.repoRoot, opts.name);
  return create(exec, {
    ...opts,
    // The tree does not exist yet; read its layout when the hook starts.
    get hookEnv() {
      return { ...env, ...importEnv(tree, env) };
    },
  });
}
