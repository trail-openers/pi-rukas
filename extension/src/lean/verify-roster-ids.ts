/**
 * lean/verify-roster-ids — asking the BASE checkout's runner for the head's failing tests by name.
 *
 * The roster's base leg exists to answer two questions about the head run's failing tests: did the
 * base pass them (then this run broke them), and did the base name them at all (then it cannot
 * vouch for them). Both range over the head's own failing ids and nothing else, so the base leg can
 * be asked for exactly those ids instead of paying the whole suite a second time.
 *
 * The ask is the project's OWN derived roster command with the node ids appended as operands — the
 * runner's words, its report flag and its tree operand all kept, and the ids sitting after the tree.
 * It is ONE invocation carrying every id: a run per id would pay the runner's start cost (imports,
 * conftest, collection) once per failing test, which on a large failure set costs more than the
 * whole suite the narrowed run replaces.
 *
 * The whole base leg is narrowed or it is the whole suite: never a partial ask. The cap is judged on
 * the head run's UNCAPPED deduped failing list — the recorded list is cut at the same number and
 * would say "at the cap" for a suite that simply had that many failures.
 */
import { namesPytest } from "../lean-caller-verify.ts";
import { ROSTER_NAMES_CAP } from "./state-outcome-maps.ts";
import type { VerifyRosterConfig } from "./verify-types.ts";

/** A pytest node id: a file, then one or more `::`-separated names, none of them a path separator or blank. */
const NODE_ID = /^[^:\s]+(?:::[^:\s/\\]+)+$/;

/**
 * Why this roster's base leg cannot be asked for its tests by node id, or `undefined` when it can.
 *
 * The ask is the DERIVED command's own: `verify.test` with the report pair appended, which is the one
 * invocation this gate knows renders node ids. A configured `verify.roster` is the project's own
 * command — its flags may take a value word, so ids appended after its tree operand could land on an
 * option that swallows them — and a runner that is not pytest has no node-id grammar to speak. Either
 * answer sends the base leg back to the whole suite.
 */
export function idAskProblem(config: VerifyRosterConfig): string | undefined {
  if (config.roster !== undefined) return "the project configured its own verify.roster command";
  if (config.test === undefined) return "no verify.test runner template to derive the ask from";
  if (!namesPytest(config.test)) return "the derived roster command's runner is not pytest";
  return undefined;
}

/**
 * The base leg's ask, as words beside the roster's rendered command: the head run's failing ids, in
 * its stream order, deduped. `undefined` says the whole leg falls back to the suite — the cap
 * reached, or any single id the template cannot express, which is the fail-closed direction: a run
 * over 199 of 201 ids is a base verdict on a suite nobody watched.
 */
export function failingIdOperands(headFailed: readonly string[]): string[] | undefined {
  const ids = [...new Set(headFailed.filter((id) => id !== ""))];
  // The cap is a load rule on what a record may NAME, and its words are 'reach the cap': a failure
  // set of exactly 200 ids is already a suite this run could not name in full, so it is the whole
  // suite that answers, and no ask is ever taken down to the cap.
  if (ids.length >= ROSTER_NAMES_CAP) return undefined;
  if (!ids.every((id) => NODE_ID.test(id))) return undefined;
  return ids;
}
