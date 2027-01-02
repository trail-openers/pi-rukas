/** Target resolution and visibility adaptation for the interactive hygiene guard. */
import { boundedTarget } from "./public-hygiene-bounds.ts";
import { type RefusalContext, SAFE_TARGET_RESOLUTION } from "./public-hygiene-refusals.ts";
import { type Target, isRepoTarget } from "./public-hygiene-target.ts";
import {
  type VisibilityDecision,
  type VisibilityFn,
  visibilityForTarget,
} from "./public-hygiene-visibility.ts";
import type { ExecFn } from "./worktree.ts";

export interface InspectTargetOpts {
  remoteUrl?: (remote: string) => Promise<string>;
  pushVerb?: string;
  visibility?: VisibilityFn;
  target?: Target;
}

/** Resolve the command's repository through the guard's bounded remote seam. */
export async function resolveInspectTarget(
  command: string,
  cwd: string,
  exec: ExecFn | undefined,
  opts: InspectTargetOpts,
): Promise<Target | undefined> {
  const askTarget = exec !== undefined || opts.remoteUrl !== undefined;
  let target: Target | undefined = opts.target;
  if (target === undefined && askTarget) {
    // The guard's `remoteUrl` seam takes only a remote name; the resolver also
    // wants to know WHICH directory it asked from, so the adapter drops it. The
    // non-optional local is what keeps the closure honest — an optional-chain on
    // `opts.remoteUrl` would type the return as `string | undefined`.
    const remoteUrl = opts.remoteUrl;
    const viaRemote: ((name: string, dir: string) => Promise<string>) | undefined =
      remoteUrl === undefined ? undefined : async (name: string) => await remoteUrl(name);
    // THE SAME WALL CLOCK AS EVERY OTHER READ IN THIS GUARD. The resolver asks
    // `git remote get-url` through a CALLER-SUPPLIED executor and awaits an
    // injected `remoteUrl` seam, and neither is obliged to answer: an `exec` that
    // ignores the timeout it is handed, or a fixture seam that never settles, used
    // to hold the `tool_call` hook open forever while every other read here
    // (`boundedScan` over the push scan, `isPrivateTarget`'s own bound) was
    // bounded. A guard that hangs a session is a guard an operator disables.
    //
    // A target this guard could not name in the budget is UNKNOWN, which the code
    // below already treats as "check": no name means no positive private answer,
    // so the text IS judged. That is the fail-closed direction the module header
    // states as this guard's standing rule, and it is why timing out costs a
    // checked private repository rather than a leak.
    target = await boundedTarget(command, cwd, exec, viaRemote, opts.pushVerb);
  }
  return target;
}

/** Ask visibility without turning a failed lookup into a public answer. */
export async function visibilityForInspectTarget(
  target: Target | undefined,
  opts: InspectTargetOpts,
): Promise<VisibilityDecision | undefined> {
  if (target === undefined || !isRepoTarget(target)) return undefined;
  if (opts.visibility === undefined) {
    return { isPrivate: false, state: "could-not-check", target };
  }
  return visibilityForTarget(target, { lookup: opts.visibility }).catch(() => ({
    isPrivate: false,
    state: "could-not-check" as const,
    target,
  }));
}

/** Build the one refusal context shared by early and ordinary guard arms. */
export function refusalContextForInspectTarget(
  target: Target | undefined,
  answer: VisibilityDecision | undefined,
): RefusalContext {
  const refusalTarget = answer?.target ?? target;
  return {
    visibility: answer?.state ?? "could-not-check",
    ...(refusalTarget !== undefined && isRepoTarget(refusalTarget)
      ? { target: refusalTarget }
      : {}),
    ...(refusalTarget !== undefined && !isRepoTarget(refusalTarget)
      ? { resolution: SAFE_TARGET_RESOLUTION }
      : {}),
  };
}
