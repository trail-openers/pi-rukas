/**
 * lean/review-log — the PR number the run's `publish` recorded, read back from the log.
 *
 * `ci` names the PR from the record, so a resumed run finds it without a forge read.
 */
import { validPrUrl } from "./state-outcome.ts";
import { type Step, newestDecided } from "./state.ts";

/**
 * The PR number from the URL `publish` recorded, or undefined when no `publish` has decided.
 *
 * Both forges spell the number as a trailing segment. The pattern is anchored with both forms named, so a
 * trailing path answers absent. `new URL()` is not used: a malformed value threw a `TypeError` out of the step.
 */
const PR_URL_TAIL = /(?:^|\/)(?:pull|merge_requests)\/(\d+)\/?$/;

export function prNumberFromLog(steps: Step[]): number | undefined {
  const url = validPrUrl(newestDecided(steps, "publish")?.outcome?.prUrl);
  if (url === undefined) return undefined;
  const tail = PR_URL_TAIL.exec(url)?.[1];
  if (tail === undefined) return undefined;
  const n = Number(tail);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}
