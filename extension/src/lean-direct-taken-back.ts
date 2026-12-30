import { inert } from "./lean-derive-inert.ts";
/**
 * lean-direct-taken-back — the protected paths the direct step's fold took back, on the run's record (#3269).
 *
 * The fold reverts every edit to a protected path — the built-in list and the project's own
 * `.pi/work.json` `lean.protectedPaths` — and that is right, but before this field a DELIVERED run
 * said so nowhere: no PR body line, no record field, and the person who owns the file never learnt
 * that the child changed it. This module owns the field that closes that gap, on both verdicts of
 * the `direct` step: the PR body prints it under "Verification" (`lean/publish-body.ts`), and a
 * fall-through's handback prints the same line (`lean-handback-cause.ts`).
 *
 * The rules mirror `directFellCause`'s path list: the paths ARE child text a comment prints, so the
 * list is capped at {@link DIRECT_FELL_PATHS_MAX} with the fold's own total beside it, and every
 * entry is screened the way `newlyFailing` is. {@link takenBackLine} is the one renderer.
 */
import { DIRECT_FELL_PATHS_MAX } from "./lean-direct-fell-cause.ts";
import { isBuiltInProtectedPath } from "./lean/protected-globs.ts";
import { ROSTER_PATH_MAX_CHARS } from "./lean/state-outcome-maps.ts";
import type { Step } from "./lean/state.ts";
import { trace } from "./trace.ts";

/** What the direct step's folds took back as protected. */
export interface DirectTakenBack {
  /** The paths, capped at {@link DIRECT_FELL_PATHS_MAX}, in the order the folds reported them. */
  paths: string[];
  /** How many paths the folds took back, recorded only when the cap cut `paths`. */
  total?: number;
}

/** One path the record may carry: what a comment can print as itself. */
function pathProblem(p: unknown): string | undefined {
  if (typeof p !== "string" || p === "")
    return "outcome directTakenBack.paths entries must be non-empty strings";
  if (/\p{Cc}/u.test(p))
    return "outcome directTakenBack.paths entry must not contain a control character";
  if (p.length > ROSTER_PATH_MAX_CHARS)
    return `outcome directTakenBack.paths entry must be at most ${String(ROSTER_PATH_MAX_CHARS)} characters`;
  return undefined;
}

/** Why a `directTakenBack` record is not one this run may carry, or `undefined`. */
export function directTakenBackProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome directTakenBack must be an object";
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.paths) || v.paths.length === 0)
    return "outcome directTakenBack.paths must be a non-empty string[]";
  if (v.paths.length > DIRECT_FELL_PATHS_MAX)
    return `outcome directTakenBack.paths must hold at most ${String(DIRECT_FELL_PATHS_MAX)} entries`;
  for (const p of v.paths as unknown[]) {
    const problem = pathProblem(p);
    if (problem !== undefined) return problem;
  }
  if (v.total !== undefined)
    if (!Number.isSafeInteger(v.total) || (v.total as number) < v.paths.length)
      return "outcome directTakenBack.total must be an integer no smaller than the paths it counts";
  return undefined;
}

/**
 * The record's field from the paths the step's folds took back, or `undefined` when there were
 * none. Duplicates go (a fix round can take back the same path twice); an entry the load rule would
 * refuse is dropped here, so the builder cannot keep what the loader would throw out.
 */
export function buildDirectTakenBack(paths: readonly string[]): DirectTakenBack | undefined {
  const kept = [...new Set(paths)].filter((p) => pathProblem(p) === undefined);
  if (kept.length === 0) return undefined;
  return kept.length > DIRECT_FELL_PATHS_MAX
    ? { paths: kept.slice(0, DIRECT_FELL_PATHS_MAX), total: kept.length }
    : { paths: kept };
}

/** The field, rebuilt from what {@link directTakenBackProblem} admitted. */
export function directTakenBackField(oc: Record<string, unknown>): {
  directTakenBack?: DirectTakenBack;
} {
  if (oc.directTakenBack === undefined || directTakenBackProblem(oc.directTakenBack) !== undefined)
    return {};
  const v = oc.directTakenBack as DirectTakenBack;
  return {
    directTakenBack: {
      paths: [...v.paths],
      ...(v.total === undefined || v.total <= v.paths.length ? {} : { total: v.total }),
    },
  };
}

/**
 * The lines a person reads: one for the paths the PROJECT protects (`.pi/work.json`
 * `lean.protectedPaths`) and one for the built-in paths pi-rukas protects in every project, each
 * only when it names something, so no line credits a rule to the wrong owner; a count the cap cut
 * stands on a line of its own, since the cut paths' owners are not known. `markdown` is the PR
 * body's spelling (each path in a code span, so a `__init__.py` cannot turn bold); `plain` is the
 * handback's, which sits inside a fenced block, where a markup-shaped path still goes through
 * {@link inert} the way the fell cause's paths do.
 */
export function takenBackLines(tb: DirectTakenBack, style: "markdown" | "plain"): string[] {
  const show =
    style === "markdown"
      ? (p: string) => `\`${p.replace(/`/g, "\u02cb")}\``
      : (p: string) => (/[`#$@<[\]|*&^~=+%{}]|^\s*[#>\-*_~]/.test(p) ? inert(p) : p);
  const own = tb.paths.filter((p) => !isBuiltInProtectedPath(p));
  const builtIn = tb.paths.filter((p) => isBuiltInProtectedPath(p));
  const more = (tb.total ?? tb.paths.length) - tb.paths.length;
  return [
    ...(own.length === 0
      ? []
      : [
          `Taken back: these files are protected by the project and were not changed: ${own.map(show).join(", ")}`,
        ]),
    ...(builtIn.length === 0
      ? []
      : [
          `Taken back: these files are protected by pi-rukas in every project and were not changed: ${builtIn.map(show).join(", ")}`,
        ]),
    ...(more > 0 ? [`Taken back: ${String(more)} more protected file(s), not listed`] : []),
  ];
}

/**
 * What every decided `direct` row of the run took back, merged: a run that visited `direct` more
 * than once (a resume, a retry) took paths back on each visit, and the PR and the hand-back speak
 * for the run, not for its newest visit alone.
 */
export function runTakenBack(steps: readonly Step[]): DirectTakenBack | undefined {
  const paths: string[] = [];
  // The visits cut their lists alike, so their extra paths are mostly the same ones: the run took
  // back at least as many as its largest visit did, and summing the cuts would count them twice.
  let largest = 0;
  for (const step of steps) {
    if (step.state !== "direct" || step.outcome === undefined) continue;
    const tb = directTakenBackField(
      step.outcome as unknown as Record<string, unknown>,
    ).directTakenBack;
    if (tb === undefined) continue;
    paths.push(...tb.paths);
    largest = Math.max(largest, tb.total ?? tb.paths.length);
  }
  const merged = buildDirectTakenBack(paths);
  if (merged === undefined) return undefined;
  const total = Math.max(merged.total ?? merged.paths.length, largest);
  return total > merged.paths.length ? { ...merged, total } : merged;
}

/** The step's gatherer: every fold of one visit adds what it took back, in order, once each. */
export function takenBackCollector(): {
  add: (paths: readonly string[] | undefined) => void;
  field: () => { takenBack?: string[] };
} {
  const seen = new Set<string>();
  return {
    add: (paths) => {
      if (paths === undefined || paths.length === 0) return;
      trace(`lean/direct: the fold took back protected path(s): ${paths.join(", ")}`);
      for (const rel of paths) seen.add(rel);
    },
    field: () => (seen.size === 0 ? {} : { takenBack: [...seen] }),
  };
}
