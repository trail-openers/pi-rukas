/**
 * Shared context for the public-hygiene tool-call inspection path.
 *
 * Keeping the visibility adapter and refusal-target context here lets the main
 * guard stay within its file-size budget without duplicating either contract.
 */
import type { DenylistRead } from "./public-denylist.ts";
import type { FirstHit } from "./public-hygiene-hit.ts";
import { refusalFor } from "./public-hygiene-refusals.ts";
import { type Target, isRepoTarget } from "./public-hygiene-target.ts";
import type { PublishScan, ScanProblem } from "./public-hygiene-types.ts";
import {
  type RefusalContext,
  type VisibilityFn,
  ghVisibilityAnswer,
} from "./public-hygiene-visibility.ts";
import type { ExecFn } from "./worktree.ts";

/**
 * The visibility question's own executor, resolved at registration.
 *
 * `undefined` means "do not ask": the guard then makes no visibility call and
 * checks every repository, which is the same outcome as a failed lookup and the
 * only honest answer for a process that never wired an executor. Splitting this
 * from `execFn` is what keeps an offline fixture's scripted git — one that
 * answers every command it is handed — from being asked `gh api` and replying
 * `true` for every repository.
 */
export function visibilityLookupFor(exec: ExecFn | undefined): VisibilityFn | undefined {
  if (exec === undefined) return undefined;
  return (target) => ghVisibilityAnswer(target, exec, process.cwd());
}

/** Qualify a scan's surface with its forge family without changing its verdict location. */
export function inspectionSurface(
  scan: Pick<PublishScan, "publishKind" | "publishSurface">,
  push: boolean,
): string {
  if (push) return "push";
  const kind = scan.publishKind ?? "publish";
  const prefix = scan.publishSurface;
  if (prefix !== undefined && /comment$/.test(prefix) && kind.startsWith("body")) return prefix;
  return prefix === undefined || kind === prefix || kind.startsWith(`${prefix} `)
    ? kind
    : `${prefix} ${kind}`;
}

/** Build the target/visibility input shared by every refusal arm. */
export function contextForTarget(target: Target | undefined, deny?: DenylistRead): RefusalContext {
  return {
    visibility: "could-not-check",
    ...(target !== undefined && isRepoTarget(target) ? { target } : {}),
    ...(deny === undefined ? {} : { deny }),
  };
}

/** Render the first unreadable problem or dirty operand with its own surface. */
export function inspectionRefusal(
  problem: ScanProblem | undefined,
  hit: FirstHit | undefined,
  context: RefusalContext,
  fallbackSurface: string,
  pushVerb: string,
): string | undefined {
  if (problem)
    return refusalFor(problem, undefined, undefined, pushVerb, {
      ...context,
      surface: problem.surface ?? fallbackSurface,
    });
  if (hit === undefined) return undefined;
  return refusalFor(undefined, hit.denylistHit, hit.genericHit, "", {
    ...context,
    surface: hit.surface ?? fallbackSurface,
  });
}
