/**
 * gh-failure: is a failed `gh` call an answer, or did the answer never come?
 *
 * A caller that may ask again needs the difference. An answer (a refused login, a missing permission, a
 * thing that is not there, a flag this gh does not know) is the same the next time. Everything else, the
 * network, a server fault, a rate limit, a time-out or words nobody has seen, may be different in a minute.
 */
import { oneLine } from "./lean/text-fence.ts";

/** gh's own exit for "log in first", then the shell's two for a command it cannot run. */
const ANSWER_EXITS: readonly unknown[] = [4, 126, 127];
/** GitHub refuses a caller that asks too often with a 403 as well as a 429. */
const RATE_LIMIT = /rate limit/i;
/** A 4xx but a request time-out and "too many requests"; any GraphQL error but GitHub's own fault. */
const ANSWER =
  /\bHTTP 4(?!08|29)\d\d\b|\bGraphQL: (?!Something went wrong)|^unknown (shorthand )?(flag|command|JSON field)/im;
const LAST_LINE_CHARS = 300;

interface GhError {
  code?: unknown;
  killed?: unknown;
  stderr?: unknown;
}

/** True when asking again would get the same failure. */
export function ghAnswered(err: unknown): boolean {
  const e = (err ?? {}) as GhError;
  const said = String(e.stderr ?? "");
  return ANSWER_EXITS.includes(e.code) || (!RATE_LIMIT.test(said) && ANSWER.test(said));
}

/** The last line gh wrote, as inert text for a reason. */
export function ghLastLine(err: unknown): string {
  const e = (err ?? {}) as GhError;
  const last = String(e.stderr ?? "")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .pop();
  if (last !== undefined) return oneLine(last, LAST_LINE_CHARS);
  return e.killed === true ? "nothing: it was stopped at its time limit" : "nothing";
}
