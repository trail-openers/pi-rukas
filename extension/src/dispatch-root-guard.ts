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
  /** The parent session checkout, when it differs from process.cwd(). */
  sessionRepoRoot?: string;
}

function needsWorktree(role: string): boolean {
  return isRoleName(role) && ROLES[role].cwd === "worktree";
}

function refusal(role: string): string {
  return `Refused: a ${role} child cannot be dispatched with its cwd in the protected main checkout. The root-checkout commit guard protects that checkout from staging and commits. Dispatch this child with a linked worktree (or a scratch repository outside every worktree). Ops keeps the repository root for fetch, checkout, pull, branch creation and worktree management, but does not commit there.`;
}

/** Return the dispatch refusal for a role/cwd pair, or undefined when allowed. */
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
  // An unresolved directory is left to the command-level fail-closed guard;
  // dispatch refuses only a positively identified protected main checkout.
  return location.answer === "main" ? refusal(role) : undefined;
}

/** Refuse a worktree-role dispatch whose resolved cwd is the protected main checkout. */
export async function assertDispatchRootCwd(
  spec: DispatchSpec,
  opts: DispatchRootGuardOpts = {},
): Promise<void> {
  if (!needsWorktree(spec.role)) return;
  const ask = opts.ask ?? gitAsk;
  const env = opts.env ?? process.env;
  const context: GuardContext & { ready?: () => Promise<void> } =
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
