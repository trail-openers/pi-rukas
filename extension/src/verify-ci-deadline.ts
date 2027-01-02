/** CI project commands, under the same per-spawn cycle-deadline bound as the direct gate. */
import type { CiDeps } from "./lean/ci-deps.ts";
import { CI_FULL_TIER, fullTierExcuse } from "./lean/ci-excuse.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import { verifyDeadlineExec } from "./verify-deadline-bound.ts";

export { CI_FULL_TIER, fullTierExcuse };

/** Run CI's project-command section with one fresh deadline read for every spawn. */
export async function withVerifyCiDeadline<D extends CiDeps, R>(
  ctx: Pick<HandlerCtx, "run" | "now">,
  deps: D,
  inner: (deps: D) => Promise<R>,
): Promise<R> {
  const bound = verifyDeadlineExec({ deadlineMs: ctx.run.deadlineMs, now: ctx.now }, deps.exec);
  try {
    const result = await inner({ ...deps, exec: bound.exec });
    bound.throwIfBounded();
    return result;
  } catch (err) {
    bound.throwIfBounded();
    throw err;
  }
}

/** Wrap a CI handler so its project commands, but not its forge or git reads, get the bound. */
export function withCiDeadline<R>(
  inner: (ctx: HandlerCtx, deps: CiDeps) => Promise<R>,
): (ctx: HandlerCtx, deps: CiDeps) => Promise<R> {
  return async (ctx, deps) =>
    await withVerifyCiDeadline(ctx, deps, async (projectDeps) => inner(ctx, projectDeps));
}

/** Run a CI full-tier base excuse with the same per-spawn wrapper. */
export async function fullTierExcuseBounded(
  opts: Parameters<typeof fullTierExcuse>[0],
): Promise<Awaited<ReturnType<typeof fullTierExcuse>>> {
  return await withVerifyCiDeadline(opts.ctx, opts.deps, async (deps) =>
    fullTierExcuse({ ...opts, deps }),
  );
}
