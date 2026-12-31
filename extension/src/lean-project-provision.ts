/**
 * lean-project-provision — lean's way to provision a worktree: the shared provisioner, with the project's
 * `.pi/worktree-setup` hook run in {@link projectCommandEnv} rather than the driver's own environment. The
 * old work driver calls the shared functions directly and keeps its behaviour. A lean module imports these
 * three from here, never from the shared modules (`test-lean-project-env-guard.ts`).
 */
import { importEnv } from "./lean-import-env.ts";
import { projectCommandEnv } from "./lean-project-env.ts";
import { runHookProvisioning as runHook } from "./worktree-provision-hook.ts";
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
): Promise<ProvisionResult> {
  return runHook(exec, repoRoot, worktreeAbs, hook, projectCommandEnv(process.env, worktreeAbs));
}

export function worktreeCreate(
  exec: ExecFn,
  opts: WorktreeCreateOpts,
): Promise<WorktreeCreateResult> {
  const env = projectCommandEnv();
  const tree = worktreePath(opts.repoRoot, opts.name);
  return create(exec, {
    ...opts,
    // Read when the hook starts: what the tree holds is known only then.
    get hookEnv() {
      return { ...env, ...importEnv(tree, env) };
    },
  });
}
