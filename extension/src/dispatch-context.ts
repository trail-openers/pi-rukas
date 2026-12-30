/** Parent-only dispatch context propagated through async lean dispatches. */
import { AsyncLocalStorage } from "node:async_hooks";
import { resolveRepoRoot } from "./repo-root.ts";
import type { WriteFence } from "./write-fence-contract.ts";

export interface DispatchContext {
  repoRoot: string;
  issues: number[];
  cycleId: string | null;
}

const storage = new AsyncLocalStorage<DispatchContext>();

export function runWithDispatchContext<T>(context: DispatchContext, work: () => T): T {
  return storage.run(context, work);
}

export function currentDispatchContext(): DispatchContext | undefined {
  return storage.getStore();
}

export interface DispatchAttributionOptions {
  repoRoot?: string;
  issues?: number[];
  cycleId?: string | null;
  writeFence?: WriteFence;
  deck?: { cycleKey?: string };
  /** Child cwd, used only to resolve a repository when no explicit root exists. */
  cwd?: string;
}

export interface DispatchAttribution {
  repoRoot: string;
  issues: number[];
  cycleId: string | null;
}

/** Resolve sidecar attribution once at the parent dispatch seam. */
export function dispatchAttribution(opts: DispatchAttributionOptions): DispatchAttribution {
  const context = currentDispatchContext();
  return {
    repoRoot:
      opts.repoRoot ?? context?.repoRoot ?? opts.writeFence?.repo ?? opts.cwd ?? process.cwd(),
    // A process-wide cycle registry is not per-dispatch attribution. Only an
    // explicit dispatch context (or caller) may supply issues.
    issues: opts.issues ?? context?.issues ?? [],
    cycleId:
      opts.cycleId !== undefined ? opts.cycleId : (opts.deck?.cycleKey ?? context?.cycleId ?? null),
  };
}

/** Resolve the fallback repository in the parent, never in a child. */
export async function resolveDispatchAttribution(
  opts: DispatchAttributionOptions,
): Promise<DispatchAttribution> {
  const context = currentDispatchContext();
  const attribution = dispatchAttribution(opts);
  if (
    opts.repoRoot !== undefined ||
    context?.repoRoot !== undefined ||
    opts.writeFence?.repo !== undefined
  ) {
    return attribution;
  }
  try {
    return { ...attribution, repoRoot: await resolveRepoRoot(opts.cwd ?? process.cwd()) };
  } catch {
    return attribution;
  }
}
