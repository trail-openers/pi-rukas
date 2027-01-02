/** Resolve the target and visibility shared by every public-hygiene refusal arm. */

import type { DenylistRead } from "./public-denylist.ts";
import { boundedTarget } from "./public-hygiene-bounds.ts";
import { type RefusalContext, refusalContext } from "./public-hygiene-refusals.ts";
import { type Target, contextTarget, isRepoTarget } from "./public-hygiene-target.ts";
import {
  type VisibilityFn,
  type VisibilityState,
  visibilityState,
} from "./public-hygiene-visibility.ts";
import type { ExecFn } from "./worktree.ts";

export interface PublishContextOpts {
  remoteUrl?: (remote: string) => Promise<string>;
  visibility?: VisibilityFn;
  pushVerb?: string;
  target?: Target;
}

export async function publishContext(
  command: string,
  cwd: string,
  exec: ExecFn | undefined,
  opts: PublishContextOpts,
  deny: DenylistRead,
  lookup = true,
): Promise<{
  target: Target | undefined;
  state: VisibilityState;
  context: RefusalContext;
}> {
  const askTarget = exec !== undefined || opts.remoteUrl !== undefined;
  let target: Target | undefined = opts.target;
  if (target === undefined && askTarget) {
    const remoteUrl = opts.remoteUrl;
    const viaRemote: ((name: string, dir: string) => Promise<string>) | undefined =
      remoteUrl === undefined ? undefined : async (name: string) => await remoteUrl(name);
    target = await boundedTarget(command, cwd, exec, viaRemote, opts.pushVerb);
  }
  const repoTarget = target !== undefined && isRepoTarget(target) ? target : undefined;
  const state =
    lookup && repoTarget
      ? await visibilityState(repoTarget, { lookup: opts.visibility }).catch(
          () => "could-not-check" as const,
        )
      : "could-not-check";
  return { target, state, context: refusalContext(state, contextTarget(target), deny) };
}
