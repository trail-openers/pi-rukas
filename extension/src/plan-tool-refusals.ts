/** Pre-dispatch refusal shapes for the compiled plan tool. */
import { trace } from "./trace.ts";

/**
 * #1856: the `sourceIssue` parameter, narrowed. A positive safe integer or a
 * named problem; `undefined` is the legitimate absent case. Kept beside the
 * other pre-dispatch validators so no caller reaches the pipeline with a number
 * this module never examined.
 */
export function parseSourceIssueParam(
  v: unknown,
): { ok: true; value?: number } | { ok: false; problem: string } {
  if (v === undefined || v === null) return { ok: true };
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) {
    return {
      ok: false,
      problem: `sourceIssue must be a positive integer issue number (got ${JSON.stringify(v)})`,
    };
  }
  return { ok: true, value: v };
}

/**
 * #1854: the pre-dispatch refusal of an unusable target repository. Shaped like
 * the `invalid-input` refusal above — `started: false`, an `error` naming the
 * cause — because the caller's remedy is the same in both cases: fix the
 * parameter and re-call. It differs in carrying BOTH identities in the text, and
 * in being reached after resolution rather than from a syntax check: the value
 * can be well-formed and still not be a repository this machine can file into.
 */
export function invalidTarget(requested: unknown, problem: string) {
  const text = `start_plan_driver refused: targetRepository ${JSON.stringify(requested)} cannot be used. ${problem}`;
  trace(`start_plan_driver refused targetRepository=${JSON.stringify(requested)}: ${problem}`);
  return {
    content: [{ type: "text" as const, text }],
    details: {
      started: false,
      error: "invalid-target-repository",
      requested: typeof requested === "string" ? requested : String(requested),
      problems: [problem],
    },
  };
}

/**
 * #1377: the pre-dispatch rejection of malformed labels / provenance. A NAMED
 * error (`invalid-input`) with every problem listed, and `started: false` so a
 * caller can tell a refused call from a run that filed nothing.
 */
export function invalidInput(field: string, problems: string[]) {
  const text = `start_plan_driver refused: invalid ${field}. ${problems.join("; ")}`;
  trace(`start_plan_driver: invalid ${field} — ${problems.join("; ")}`);
  return {
    content: [{ type: "text" as const, text }],
    details: { started: false, error: `invalid-input: ${field}`, problems },
  };
}

/**
 * #1541 review (LOW): the named refusal when `startJob` is at its MAX_JOBS
 * cap. The registry throws a raw Error (every other startJob caller relies on
 * that — `test-async-dispatch.ts` pins the message), so the tool path
 * translates it into the shape its callers already read: `started: false` plus
 * an `error` naming the cause.
 */
export function jobSaturation(err: unknown) {
  const detail = err instanceof Error ? err.message : String(err);
  trace(`start_plan_driver refused: ${detail}`);
  return {
    content: [{ type: "text" as const, text: `start_plan_driver refused: ${detail}` }],
    details: { started: false, error: "jobs-saturated" },
  };
}
