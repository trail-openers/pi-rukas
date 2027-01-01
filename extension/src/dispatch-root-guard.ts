/** Dispatch-time refusal for roles whose work belongs in a linked worktree. */

import { resolveDirectoryLocation } from "./git-checkout-location.ts";
import { type GitAsk, type GuardContext, processCheckoutContext } from "./git-config-target.ts";
import { gitAsk } from "./git-config-write-guard.ts";
import { ROLES, isRoleName } from "./roles.ts";
import { currentSessionRepoRoot } from "./session-repo-root.ts";
import type { DispatchSpec } from "./types.ts";

export interface DispatchRootGuardOpts {
  ask?: GitAsk;
  env?: NodeJS.ProcessEnv;
  context?: GuardContext & { ready?: () => Promise<void> };
  sessionRepoRoot?: string;
}

function needsWorktree(role: string): boolean {
  return isRoleName(role) && ROLES[role].cwd === "worktree";
}

function refusal(role: string): string {
  return `Refused: a ${role} child cannot be dispatched with its cwd in the protected main checkout. The root-checkout commit guard protects that checkout from staging and commits. Dispatch this child with a linked worktree (or a scratch repository outside every worktree). Ops keeps the repository root for fetch, checkout, pull, branch creation and worktree management, but does not commit there.`;
}

export async function rootDispatchCwdRefusal(
  role: string,
  cwd: string,
  ask: GitAsk,
  env: NodeJS.ProcessEnv = process.env,
  context: GuardContext & { ready?: () => Promise<void> } = {
    protectedRoot: () => process.cwd(),
  },
): Promise<string | undefined> {
  if (!needsWorktree(role)) return undefined;
  await context.ready?.();
  const location = await resolveDirectoryLocation(cwd, ask, env, context);
  return location.answer === "main" ? refusal(role) : undefined;
}

export async function assertDispatchRootCwd(
  spec: DispatchSpec,
  opts: DispatchRootGuardOpts = {},
): Promise<void> {
  if (!needsWorktree(spec.role)) return;
  const ask = opts.ask ?? gitAsk;
  const env = opts.env ?? process.env;
  const context =
    opts.context ??
    processCheckoutContext(ask, opts.sessionRepoRoot ?? currentSessionRepoRoot() ?? process.cwd());
  const reason = await rootDispatchCwdRefusal(
    spec.role,
    spec.cwd ?? process.cwd(),
    ask,
    env,
    context,
  );
  if (reason !== undefined) throw new Error(reason);
}
