/**
 * lean-roster-no-pass — a project roster in which no test passed at head proves nothing about the head.
 *
 * Every test failing at head, and at the base alike, is what a suite that cannot run here looks like,
 * so excusing each failure as pre-existing leaves no test that judged the head. A gate that reads such a
 * roster must not call the head green. One predicate, so every reader (the direct gate, the stored-record
 * readers behind it, and a caller-supplied suite) draws the line at the same place.
 */
import { ROSTER_NAMES_CAP } from "./lean/state-outcome-maps.ts";

/** No head test passed: `passed` is the roster's head-run passing names (a cap never empties it). */
export const passedNothing = (passed: readonly string[]): boolean => passed.length === 0;

/**
 * The same line over the compact roster a record keeps. `passed` is the count of passing names, recorded
 * since this rule; an older record has only `failed`, which stops at the name cap, so above the cap it
 * cannot show a pass and is read as showing none.
 */
export const compactPassedNothing = (r: {
  total: number;
  failed: number;
  passed?: number;
}): boolean =>
  r.passed === undefined ? r.failed >= Math.min(r.total, ROSTER_NAMES_CAP) : r.passed === 0;

/** Why the gate is `unknown` over such a roster. No count: the reason is the same whatever the roster holds. */
export const ROSTER_NO_PASS =
  "not one test of the project roster passed at head, so it proves nothing about the head, even where the base failed the same tests";

/** Is this gate reason the no-pass refusal, in this wording or the earlier one that carried a count? */
export const isNoPassReason = (reason: string): boolean =>
  reason.includes("not one test of the project roster passed at head");

/** A stored direct verdict as the rule reads it: a green no passing test stands behind is `unknown`. */
export const directVerdictOf = <V extends string>(record: {
  verdict: V;
  roster?: { total: number; failed: number; passed?: number };
}): V | "unknown" =>
  record.verdict === "green" && record.roster !== undefined && compactPassedNothing(record.roster)
    ? "unknown"
    : record.verdict;
