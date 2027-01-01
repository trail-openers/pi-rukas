/** Validate the engine outcome before the headless verb publishes it. */
import { EXIT_CODES, exitCodeFor } from "../lean/machine.ts";
import { EXIT } from "./exit-code.ts";
import type { LeanRunOutcome } from "./work-lean.ts";

/**
 * Does this object have the shape `RunLeanResult` says it has? The engine's
 * return value is the host's document, so a field that is missing or of the
 * wrong type is reported as a crash rather than thrown at the caller.
 *
 * `summary` and `code` are checked here rather than where they are printed:
 * both are typed non-optional and both are values this verb puts in front of a
 * host, so a `null` from a JSON round-trip is a malformed outcome, judged once
 * and before anything reads it.
 *
 * Ordinary codes are judged against `EXIT_CODES` and `exitCodeFor` rather than
 * being range-checked: those two ARE the state→code contract. A signal stop is
 * the separate exception: code 21 requires `stopCode: 21` and no stamped result.
 * `{code: 99, state: "landed"}` is a malformed outcome, not a document that
 * tells the host to exit 99 for work that landed.
 */
export function wellFormed(outcome: unknown): outcome is LeanRunOutcome {
  const o = outcome as LeanRunOutcome | undefined;
  const result = o?.result;
  if (
    typeof o?.summary !== "string" ||
    typeof result !== "object" ||
    result === null ||
    result.run === undefined ||
    !Array.isArray(result.run?.steps) ||
    typeof result.code !== "number" ||
    typeof result.state !== "string" ||
    !Object.hasOwn(EXIT_CODES, result.state)
  )
    return false;
  const signalStop =
    result.code === EXIT.interrupted &&
    result.state === result.run.state &&
    result.run.stopCode === EXIT.interrupted &&
    result.run.result === undefined;
  if (result.run.stopCode !== undefined) return signalStop;
  // A terminal answer must agree with both the run snapshot and its own stamp.
  // `exitCodeFor` throws on a non-terminal state, which the `hasOwn` test above
  // already refused, so this only ever compares two numbers.
  return (
    result.state === result.run.state &&
    result.run.result?.code === result.code &&
    result.code === exitCodeFor(result.state)
  );
}
