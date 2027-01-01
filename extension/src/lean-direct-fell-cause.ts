/**
 * lean-direct-fell-cause — why the fold arm dropped the direct attempt, on the run's record.
 *
 * This module owns the TWO fold arms: the fold kept nothing and the fold threw. The purse, config
 * and no-head arms keep their reasons with no new field, because there the reason already is the
 * whole cause and no fold report exists to record. A cause names only what the fold itself saw:
 * which files it kept, which it reverted, what it threw. Who moved the tree is not knowable from its
 * bytes, so no cause ever says so.
 *
 * The field is `direct`-owned like `directVerify` and `directHead` (see `lean/state-outcome.ts`).
 * The throw's message is held to the reason cap and control-character screened.
 * {@link directFellCauseSentence} is the one renderer, and the reader is `lean-handback-cause.ts`.
 */
import { inert } from "./lean-derive-inert.ts";
import type { DirectTakenBack } from "./lean-direct-taken-back.ts";
import type { NormaliseReport } from "./lean/build-types.ts";
import { isBuiltInProtectedPath } from "./lean/protected-globs.ts";
import { ROSTER_PATH_MAX_CHARS } from "./lean/state-outcome-maps.ts";
import type { Step } from "./lean/state.ts";

/** How long the fold's throw message may read on the record — the direct gate's own reason cap. */
export const DIRECT_FELL_THROW_CAP = 1200;

/** How many reverted test paths the record may name in a handback. */
export const DIRECT_FELL_PATHS_MAX = 25;

/** Which fold arm dropped the work. `kept-nothing` is a fold that accounted for the tree and kept no
 *  file; `threw` is a fold that refused to account for it (`BuildInfraError`), whose tree the step
 *  reset back to the base. */
export type DirectFellArm = "kept-nothing" | "threw";

/** The cause one fold fall-through records. */
export interface DirectFellCause {
  arm: DirectFellArm;
  /** The paths the fold reverted that read as tests, capped at {@link DIRECT_FELL_PATHS_MAX}. */
  revertedTestPaths?: string[];
  /** Whether {@link DIRECT_FELL_PATHS_MAX} cut the list. */
  revertedTestPathsTruncated?: boolean;
  /** The fold's total when the list was cut. */
  revertedTestPathCount?: number;
  /** How many changed paths were neither test-side nor protected when the fold ran. */
  nonTestFilesChanged: number;
  /** The fold's own refusal, arm `threw` only. */
  throwMessage?: string;
}

/** Why a `directFellCause` record is not one this run may carry, or `undefined`. */
export function directFellCauseProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome directFellCause must be an object";
  const v = value as Record<string, unknown>;
  if (v.arm !== "kept-nothing" && v.arm !== "threw")
    return 'outcome directFellCause.arm must be "kept-nothing" or "threw"';
  if (!Number.isSafeInteger(v.nonTestFilesChanged) || (v.nonTestFilesChanged as number) < 0)
    return "outcome directFellCause.nonTestFilesChanged must be a non-negative integer";
  if (v.revertedTestPaths !== undefined) {
    if (!Array.isArray(v.revertedTestPaths))
      return "outcome directFellCause.revertedTestPaths must be a string[]";
    if (v.revertedTestPaths.length > DIRECT_FELL_PATHS_MAX)
      return `outcome directFellCause.revertedTestPaths must hold at most ${String(DIRECT_FELL_PATHS_MAX)} entries`;
    for (const p of v.revertedTestPaths as unknown[]) {
      if (typeof p !== "string" || p === "")
        return "outcome directFellCause.revertedTestPaths entries must be non-empty strings";
      if (/\p{Cc}/u.test(p))
        return "outcome directFellCause.revertedTestPaths entry must not contain a control character";
      if (p.length > ROSTER_PATH_MAX_CHARS)
        return `outcome directFellCause.revertedTestPaths entry must be at most ${String(ROSTER_PATH_MAX_CHARS)} characters`;
    }
  }
  if (
    v.revertedTestPathsTruncated !== undefined &&
    typeof v.revertedTestPathsTruncated !== "boolean"
  )
    return "outcome directFellCause.revertedTestPathsTruncated must be a boolean";
  if (v.revertedTestPathCount !== undefined)
    if (!Number.isSafeInteger(v.revertedTestPathCount) || (v.revertedTestPathCount as number) < 0)
      return "outcome directFellCause.revertedTestPathCount must be a non-negative integer";
  if (v.arm === "threw") {
    if (typeof v.throwMessage !== "string" || v.throwMessage.trim() === "")
      return "outcome directFellCause.throwMessage must be a non-empty string on the threw arm";
    if (/\p{Cc}/u.test(v.throwMessage))
      return "outcome directFellCause.throwMessage must not contain a control character";
    if (v.throwMessage.length > DIRECT_FELL_THROW_CAP)
      return `outcome directFellCause.throwMessage must be at most ${String(DIRECT_FELL_THROW_CAP)} characters`;
  } else if (v.throwMessage !== undefined) {
    return "outcome directFellCause.throwMessage belongs to the threw arm";
  }
  return undefined;
}

/** The record's own field as a cause, or `undefined` when the row carries none (every arm but the
 *  fold's, and every record older than the field). */
export function directFellCauseOf(
  oc:
    | {
        directFellCause?: DirectFellCause;
      }
    | undefined,
): DirectFellCause | undefined {
  const c = oc?.directFellCause;
  if (c === undefined || directFellCauseProblem(c) !== undefined) return undefined;
  return c;
}

/** A path list the builder may keep without producing a record the loader refuses. */
function isPathList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every(
      (p) =>
        typeof p === "string" &&
        p !== "" &&
        !/\p{Cc}/u.test(p) &&
        p.length <= ROSTER_PATH_MAX_CHARS,
    )
  );
}

/**
 * The fold's cause, built at the fall-through itself. The throw's message is flattened to one line,
 * trimmed, capped and given a fallback when empty, so every `threw` record passes the load rule.
 */
export function buildDirectFellCause(opts: {
  arm: DirectFellArm;
  report?: NormaliseReport;
  nonTestFilesChanged: number;
  throwMessage?: string;
}): DirectFellCause {
  // Protected paths have their own `directTakenBack` record and owner. Only the direct
  // rule's test reverts belong in this list; otherwise a protected workflow is reported as a test.
  const taken = new Set(opts.report?.protectedReverted ?? []);
  const paths =
    opts.report === undefined || !isPathList(opts.report.reverted)
      ? []
      : opts.report.reverted.filter((p) => !taken.has(p));
  const throwMessage =
    (opts.throwMessage ?? "").replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim() ||
    "the fold threw without an error message";
  return {
    arm: opts.arm,
    ...(paths.length === 0
      ? {}
      : {
          revertedTestPaths: paths.slice(0, DIRECT_FELL_PATHS_MAX),
          ...(paths.length > DIRECT_FELL_PATHS_MAX
            ? { revertedTestPathsTruncated: true, revertedTestPathCount: paths.length }
            : {}),
        }),
    nonTestFilesChanged: opts.nonTestFilesChanged,
    ...(opts.arm === "threw"
      ? { throwMessage: throwMessage.slice(0, DIRECT_FELL_THROW_CAP).trim() }
      : {}),
  };
}

/** The cause, rebuilt from the fields {@link directFellCauseProblem} admitted — the `buildOutcome`
 *  discipline: a caller trusts every field it reads because only validated values were kept. */
export function directFellCauseField(oc: Record<string, unknown>): {
  directFellCause?: DirectFellCause;
} {
  if (oc.directFellCause === undefined || directFellCauseProblem(oc.directFellCause) !== undefined)
    return {};
  const v = oc.directFellCause as Record<string, unknown>;
  const paths = (v.revertedTestPaths as string[] | undefined) ?? [];
  return {
    directFellCause: {
      arm: v.arm as DirectFellArm,
      ...(paths.length === 0 ? {} : { revertedTestPaths: [...paths] }),
      ...(v.revertedTestPathsTruncated === true ? { revertedTestPathsTruncated: true } : {}),
      ...(typeof v.revertedTestPathCount === "number" &&
      Number.isSafeInteger(v.revertedTestPathCount) &&
      v.revertedTestPathCount > 0
        ? { revertedTestPathCount: v.revertedTestPathCount }
        : {}),
      nonTestFilesChanged: v.nonTestFilesChanged as number,
      ...(v.throwMessage === undefined ? {} : { throwMessage: v.throwMessage as string }),
    },
  };
}

/**
 * The cause in the handback's words. A protected path that would read as markup in ANY project's words — `#`,
 * a backtick run, a leading `---` — goes through the same {@link inert} every other child-written
 * text passes through before the operator reads it; a plain path prints unchanged, so the usual case
 * is exactly the path.
 */
export function directFellCauseSentence(
  cause: DirectFellCause,
  takenBack?: DirectTakenBack,
): string {
  const shown = cause.revertedTestPaths ?? [];
  const list = shown
    .map((p) => (needsInert(p) ? inert(p) : p))
    .join(", ")
    .concat(
      cause.revertedTestPathsTruncated === true
        ? ` (+${String(Math.max(0, (cause.revertedTestPathCount ?? shown.length) - shown.length))} more)`
        : "",
    );
  if (cause.arm === "threw")
    return `the fold could not account for the tree and threw: ${cause.throwMessage ?? ""}${
      shown.length === 0 ? "" : `; the fold reverted ${list}`
    }`;
  const asked = protectedAsk(cause, takenBack);
  if (asked !== undefined) return asked;
  // A protected path is named too, so this never contradicts the "Taken back" line printed under it.
  const guarded =
    takenBack === undefined || takenBack.paths.length === 0
      ? ""
      : takenBack.paths.map((p) => (needsInert(p) ? inert(p) : p)).join(", ");
  if (cause.nonTestFilesChanged === 0 && shown.length > 0)
    return `only test files were edited and the fold reverted them (${list})`;
  if (cause.nonTestFilesChanged === 0)
    // An empty fold says so; the handback appends this to the step's own reason rather than replacing it.
    return guarded === ""
      ? "the fold kept no files and reverted none"
      : `the fold kept no files and reverted only protected files (${guarded})`;
  if (shown.length === 0)
    return `the fold kept no change across ${String(cause.nonTestFilesChanged)} changed file(s)`;
  return `the fold kept no source change across ${String(cause.nonTestFilesChanged)} non-test file(s), and the fold reverted ${list}`;
}

/**
 * The kept-nothing fold whose only changes were protected paths it took back (#3269): the
 * issue asked for a change the run may not make, and the person who owns the file makes it. Each
 * path is named with WHO protects it — the project's `lean.protectedPaths`, or the built-in list
 * every project carries — or `undefined` when any other changed path was something else.
 */
function protectedAsk(cause: DirectFellCause, tb: DirectTakenBack | undefined): string | undefined {
  if (cause.arm !== "kept-nothing" || tb === undefined || tb.paths.length === 0) return undefined;
  const total = tb.total ?? tb.paths.length;
  if (cause.nonTestFilesChanged !== 0) return undefined;
  if ((cause.revertedTestPaths ?? []).some((p) => !tb.paths.includes(p))) return undefined;
  const show = (ps: string[]) => ps.map((p) => (needsInert(p) ? inert(p) : p)).join(", ");
  const own = tb.paths.filter((p) => !isBuiltInProtectedPath(p));
  const builtIn = tb.paths.filter((p) => isBuiltInProtectedPath(p));
  const more = total - tb.paths.length;
  const parts = [
    ...(own.length === 0
      ? []
      : [`${show(own)}, which this project protects (.pi/work.json lean.protectedPaths)`]),
    ...(builtIn.length === 0 ? [] : [`${show(builtIn)}, which pi-rukas protects in every project`]),
  ];
  return `the issue asks for a change to ${parts.join(", and to ")}${
    more > 0 ? ` (+${String(more)} more)` : ""
  }; a person makes that change`;
}

/** Would this path stop reading as itself when posted? The cheap test for whether {@link inert} must
 *  run over it, so a normal path reaches the comment byte for byte. */
function needsInert(p: string): boolean {
  return /[#`$@<[\]|*&^~=+%{}]/.test(p) || /^\s*[#>\-*_~]/.test(p);
}

/** The newest decided `direct` row that fell through on a fold arm, or `undefined`. */
export function newestDirectFellCause(steps: readonly Step[]): DirectFellCause | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.state !== "direct" || step.outcome?.kind !== "fell-through") continue;
    return directFellCauseOf(step.outcome);
  }
  return undefined;
}
