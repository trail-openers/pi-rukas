/** Parent-only dispatch context propagated through async lean dispatches. */
import { AsyncLocalStorage } from "node:async_hooks";
import { liveCycleIssues } from "./work-driver-registry.ts";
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

/** Resolve sidecar attribution once at the parent dispatch seam. */
export function dispatchAttribution(opts: {
  repoRoot?: string;
  issues?: number[];
  cycleId?: string | null;
  writeFence?: WriteFence;
  deck?: { cycleKey?: string };
}): { repoRoot: string; issues: number[]; cycleId: string | null } {
  const context = currentDispatchContext();
  return {
    repoRoot: opts.repoRoot ?? context?.repoRoot ?? opts.writeFence?.repo ?? process.cwd(),
    issues: opts.issues ?? context?.issues ?? liveCycleIssues(),
    cycleId:
      opts.cycleId !== undefined ? opts.cycleId : (opts.deck?.cycleKey ?? context?.cycleId ?? null),
  };
}
