/**
 * lean-direct-fell-cause — why the fold arm dropped the direct attempt, on the run's record.
 *
 * A direct fall-through used to say only "the direct attempt kept no source change" while the fold's
 * own account (which paths it reverted, what it kept, what it threw) was discarded at the `fell()`
 * call, visible only under `PI_ENSEMBLE_DEBUG`. The handback had no reader for a fell-through step, so
 * the posted comment said "the run ended without recording why".
 *
 * This module owns the field that closes that gap: the TWO fold arms only — the fold kept nothing and
 * the fold threw. The purse, config and no-head arms keep their reasons with no new field, because
 * there the reason already is the whole cause and no fold report exists to record.
 *
 * The field is `direct`-owned like `directVerify` and `directHead` (see `lean/state-outcome.ts`), and
 * its rules mirror {@link directVerifyProblem}'s cap-and-screen discipline: a path list bounded like
 * `newlyFailing` — the reverted paths ARE child text, and a handback prints them — and the throw's
 * message held to the reason cap, control-character screened. {@link directFellCauseSentence} is the
 * one renderer, and the reader is `lean-handback-cause.ts`.
 */
import { inert } from "./lean-derive-inert.ts";
import type { NormaliseReport } from "./lean/build-types.ts";
import { ROSTER_PATH_MAX_CHARS } from "./lean/state-outcome-maps.ts";
import type { Step } from "./lean/state.ts";

/** How many reverted paths the record may name — the {@link NEWLY_FAILING_MAX} precedent for a list
 *  the handback prints, and the list exists to tell an operator what to look at, not to be a manifest. */
export const DIRECT_FELL_PATHS_MAX = 25;

/** How long the fold's throw message may read on the record — the direct gate's own reason cap. */
export const DIRECT_FELL_THROW_CAP = 1200;

/** Which fold arm dropped the work. `kept-nothing` is a fold that accounted for the tree and kept no
 *  source file; `threw` is a fold that refused to account for it (`BuildInfraError`), whose tree the
 *  step reset back to the base. */
export type DirectFellArm = "kept-nothing" | "threw";

/** The cause one fold fall-through records. */
export interface DirectFellCause {
  arm: DirectFellArm;
  /** The paths the fold reverted that read as tests, capped at {@link DIRECT_FELL_PATHS_MAX} by
   *  {@link directFellCauseProblem} — the way `newlyFailing` is held to its cap. */
  revertedTestPaths?: string[];
  /** {@link DIRECT_FELL_PATHS_MAX} cut the list, so the sentence discloses how many more the fold
   *  reverted without naming them. On a record the cap cut, it counts what fell off; a field that
   *  capped below the bound without the marker says "and more" rather than a number nobody can check. */
  revertedTestPathsTruncated?: boolean;
  /** How many paths the fold reverted, recorded only when the cap cut the list — the count beside
   *  the marker, so the sentence can say how many more without naming them. */
  revertedTestPathCount?: number;
  /** How many changed paths were NOT tests when the fold ran — 0 is the sentence's "test files only". */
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
    // The list a record may CARRY is capped — the cap is the loader's rule (the `newlyFailing`
    // precedent), and `directFellCauseField` applies it to whatever the step's own verdict carried.
    if (v.revertedTestPaths.length > DIRECT_FELL_PATHS_MAX)
      return `outcome directFellCause.revertedTestPaths must hold at most ${String(DIRECT_FELL_PATHS_MAX)} entries`;
    for (const p of v.revertedTestPaths as unknown[]) {
      // The same screening the newly-failing list is held to: a path here is printed into a comment.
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
  // The marker and the count are one claim — how many the cap cut — so the pair must agree with the
  // list it counts, or the sentence renders "(+N more)" over a list that lost nothing.
  if (v.revertedTestPathsTruncated === true) {
    if (v.revertedTestPaths === undefined)
      return "outcome directFellCause.revertedTestPathsTruncated requires revertedTestPaths";
    if (
      v.revertedTestPathCount === undefined ||
      (v.revertedTestPathCount as number) <= (v.revertedTestPaths as string[]).length
    )
      return "outcome directFellCause.revertedTestPathCount must exceed the named paths when revertedTestPathsTruncated is true";
  } else if (
    v.revertedTestPathCount !== undefined &&
    v.revertedTestPathCount !== (v.revertedTestPaths as string[] | undefined)?.length
  )
    return "outcome directFellCause.revertedTestPathCount must equal the named paths without revertedTestPathsTruncated";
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

/** A name list as the builder may keep it — every entry one the loader would admit, so the builder
 *  cannot keep a path the load rule would have refused (the `isNameList` precedent). */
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
 * The fold's report as the record's cause, built at the fall-through itself — the one place the
 * report exists. Paths go through the loader's own screen before they are kept (the same rule
 * `buildDirectVerify` applies to `newlyFailing`), and the throw's message through it too; a message
 * that will not survive the load rules is sanitised into one that does: control characters become
 * spaces, the message is trimmed, the cap applies. A message nothing can sanitise into keeps the
 * fixed fallback, so the threw arm always carries its refusal.
 */
export function buildDirectFellCause(opts: {
  arm: DirectFellArm;
  report?: NormaliseReport;
  nonTestFilesChanged: number;
  throwMessage?: string;
}): DirectFellCause {
  const paths =
    opts.report === undefined || !isPathList(opts.report.reverted) ? [] : opts.report.reverted;
  return {
    arm: opts.arm,
    // The fold's whole list rides to the cap here, and the marker is what says the cap cut it — the
    // `newlyFailing` shape exactly: the builder owns the cap, every later reader sees one list and
    // one marker, and the count beside the marker is the fold's own total, not a rebuilt guess.
    ...(paths.length === 0
      ? {}
      : {
          revertedTestPaths: paths.slice(0, DIRECT_FELL_PATHS_MAX),
          ...(paths.length > DIRECT_FELL_PATHS_MAX
            ? { revertedTestPathsTruncated: true, revertedTestPathCount: paths.length }
            : {}),
        }),
    nonTestFilesChanged: opts.nonTestFilesChanged,
    ...(opts.arm === "threw" ? { throwMessage: sanitiseThrowMessage(opts.throwMessage) } : {}),
  };
}

/** The fold's refusal as the record may carry it — the loader's own rules applied on the way in, so a
 *  refusal with a control character keeps its cause instead of being dropped by the screen. */
function sanitiseThrowMessage(message: string | undefined): string {
  const sanitised = (message ?? "")
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, DIRECT_FELL_THROW_CAP);
  return sanitised === "" ? "the fold threw with no message" : sanitised;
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
 * The cause in the handback's words. A path that would read as a test in ANY project's words — `#`,
 * a backtick run, a leading `---` — goes through the same {@link inert} every other child-written
 * text passes through before the operator reads it; a plain path prints unchanged, so the usual case
 * is exactly the path.
 */
export function directFellCauseSentence(cause: DirectFellCause): string {
  // The cap is the field's rule and the builder owns it (the `newlyFailing` precedent: the builder
  // slices, the marker says it was cut), so the sentence trusts the marker and the list it holds.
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
  if (cause.nonTestFilesChanged === 0 && shown.length > 0)
    return `only test files were edited and the fold reverted them (${list})`;
  if (cause.nonTestFilesChanged === 0)
    // No reverted test path and no non-test file: the child wrote nothing worth folding, which is
    // the step's own empty answer, not a test-only edit — the wording stays the step's reason.
    return "the attempt changed nothing the fold could keep";
  return `the fold kept no source change across ${String(cause.nonTestFilesChanged)} non-test file(s)${
    shown.length === 0 ? "" : `, and the fold reverted ${list}`
  }`;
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
