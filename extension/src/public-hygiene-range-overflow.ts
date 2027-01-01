/**
 * public-hygiene-range-overflow — refusal text and confirmation for an outgoing
 * patch read that hit its byte buffer.
 *
 * A per-commit read can overflow because one commit is too large, or because the
 * read was asked for more than the buffer could hold. Confirmation reads every
 * commit on its own at the same bound, using `<sha>^!` so git does not include the
 * commit's ancestors. If every single-commit read fits, their byte counts measure
 * the aggregate range; any failed confirmation remains a refusal and names the
 * commit whose confirmation failed.
 */

import { codeOf } from "./public-hygiene-files.ts";
import {
  LISTING_OVERFLOW_CAUSE,
  carriedGitText,
  isListingOverflow,
} from "./public-hygiene-listing.ts";
import type { RangeFacts } from "./public-hygiene-range.ts";
import { HYGIENE_ESCAPE_HATCH } from "./public-hygiene-refusals.ts";
import type { ScanProblem } from "./public-hygiene-types.ts";

/** The clause every refusal opens with, as data; no leading article, which `subject()` adds. */
export const RANGE_READ_SUBJECT = "added lines of the outgoing range";

/** The location a problem of this read carries. */
export const RANGE_PROBLEM_LOCATION = "added lines";

/** The clause every refusal of this read opens with; the subject appears exactly once. */
export function subject(): string {
  return `The ${RANGE_READ_SUBJECT}`;
}

/**
 * The range, as the refusal may name it: the commit words the refspec reader resolved.
 *
 * The sources are agent-authored text — a refspec is what the operator typed — so they
 * reach the sentence only through the shared judged clause, exactly as the listing
 * refusal judges the argv it names. A range whose name carries a private entry is printed
 * as the withheld phrase rather than repeated into the transcript.
 */
export function namedRange(facts: RangeFacts): string {
  const named = facts.srcs.join(" ");
  if (named === "") return "(this clone's HEAD)";
  return carriedGitText(named, facts.denylist);
}

/**
 * A problem that owns its WHOLE refusal: the renderer prints these words verbatim and
 * adds neither its `The push …` subject nor the body-file remedy, neither of which
 * belongs on a sentence about a size bound.
 */
export function selfRefusal(body: readonly string[]): ScanProblem {
  return {
    location: RANGE_PROBLEM_LOCATION,
    reason: [
      "Refused: this publish could not be checked, and an unchecked publish is not a clean one.",
      ...body,
    ].join("\n"),
    selfRefusal: true,
  };
}

/** The remedy this read gives: split the range, never rewrite history. */
export function remedy(facts: RangeFacts): string {
  const verb = facts.pushVerb === undefined || facts.pushVerb === "" ? "" : ` ${facts.pushVerb}`;
  const dryRun = ["--", "dry-run"].join("");
  // Whole sentences, one entry each: a clause that could be dropped is a clause that
  // will be, and the two arms of this remedy — split the range, never rewrite history —
  // are both required advice.
  return [
    `Push it in smaller ranges so each range is scanned on its own, and check what each one publishes with \`git${verb} ${dryRun}\` and \`git log -1 <source>\`.`,
    `Do not rewrite the history to make it fit: a squash or a rebase moves the commit shas a review is keyed to. If this publish is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`,
  ].join(" ");
}

/** The aggregate-range remedy names the working push shape, not a history rewrite. */
function rangeOverflowRemedy(facts: RangeFacts): string {
  const verb = facts.pushVerb === undefined || facts.pushVerb === "" ? "" : ` ${facts.pushVerb}`;
  return `Push the branch in smaller consecutive ranges using plain refspecs (\`git${verb} <remote> <ref>\`, for example \`git${verb} origin <base>..<head>\` and \`git${verb} origin <ref>\`). Do not rewrite the history to make it fit.`;
}

/**
 * The refusal of the chunk that broke its own read.
 *
 * An overflow is the arm this module exists for, and it is classified from the rejection's
 * own shape (`isListingOverflow`). Anything else — a read the wall clock killed, git's own
 * exit, a spawn failure — keeps the bare sentence and names no bound it never broke:
 * naming bytes for a killed read would describe a breach that did not happen, and the
 * guard's scan bound already refuses it with the time-limit sentence. A single commit
 * cannot be split further, so the overflow sentence names its short sha: that commit is
 * what the operator has to push apart from the range. Aggregate-range attribution is
 * handled by `confirmRangeOverflow` and `rangeOverflowRefusal` below.
 */
export function chunkFailureRefusal(
  err: unknown,
  facts: RangeFacts,
  maxBuffer: number,
  commit: string,
): ScanProblem {
  if (!isListingOverflow(err)) {
    // A read the wall clock killed, git's own exit, or a spawn failure: none of them
    // broke a byte bound, so none may name one — the clause stays bare and the
    // renderer supplies its usual subject and remedy.
    return {
      location: RANGE_PROBLEM_LOCATION,
      reason: `the ${RANGE_READ_SUBJECT} could not be read (${codeOf(err)})`,
    };
  }
  const bound = boundOf(err, maxBuffer);
  return selfRefusal([
    `${subject()} could not be read: ${LISTING_OVERFLOW_CAUSE}${bound}-byte buffer for commit ${shortOf(commit)} of the range ${namedRange(facts)} — one commit is the smallest piece this scan can read, so it cannot be split further; the read measured at least ${bound} bytes of patch text.`,
    `${carryClause(err, facts)}${remedy(facts)}`,
  ]);
}

/**
 * The refusal of an aggregate range overflow. The listing supplies the endpoints
 * and count; the confirming reads supply the measured patch total.
 */
export function rangeOverflowRefusal(
  err: unknown,
  facts: RangeFacts,
  maxBuffer: number,
  commits: readonly string[],
  measuredBytes: number,
): ScanProblem {
  const bound = boundOf(err, maxBuffer);
  const first = commits[0] ?? "";
  const last = commits[commits.length - 1] ?? first;
  const range = `${namedRange(facts)} (${commits.length} commits: first ${shortOf(first)}, last ${shortOf(last)})`;
  return selfRefusal([
    `${subject()} could not be read: ${LISTING_OVERFLOW_CAUSE}${bound}-byte buffer for the range ${range}; the measured range total was ${measuredBytes} bytes of patch text across ${commits.length} commits.`,
    `${carryClause(err, facts)}${rangeOverflowRemedy(facts)}`,
  ]);
}

/**
 * Confirm an overflowing multi-commit read without ever returning a clean result.
 * The caller supplies a read of ONE commit (`<sha>^!`), not a cumulative `git log`
 * range. Every commit is read at the same bound; if all succeed, their byte counts
 * give the range total. A failed confirmation remains a refusal and keeps its own
 * error classification, so a kill is not mislabeled as a size overflow.
 */
export async function confirmRangeOverflow(
  facts: RangeFacts,
  commits: readonly string[],
  failingIndex: number,
  maxBuffer: number,
  read: (commit: string) => Promise<string>,
  err: unknown,
): Promise<ScanProblem> {
  if (!isListingOverflow(err)) {
    return chunkFailureRefusal(err, facts, maxBuffer, commits[failingIndex] ?? "");
  }
  const sizes: number[] = [];
  for (const commit of commits) {
    try {
      sizes.push(Buffer.byteLength(await read(commit), "utf8"));
    } catch (confirmationError) {
      return chunkFailureRefusal(confirmationError, facts, maxBuffer, commit);
    }
  }
  return rangeOverflowRefusal(err, facts, maxBuffer, commits, sum(sizes));
}

/** Sum the measured chunk sizes without losing the running total. */
function sum(sizes: readonly number[]): number {
  return sizes.reduce((total, size) => total + size, 0);
}

/** A chunk's commit, in the form a refusal may name it. */
function shortOf(commit: string): string {
  return commit.slice(0, 9);
}

/**
 * The byte ceiling the rejection named, or the ceiling the read was given.
 *
 * `exec.ts`'s group-kill stamp carries `maxBuffer` as a STRING, while node's own overflow
 * rejection carries a number; a reader that accepted only the number would print
 * `undefined-byte` on one of the two shapes, so both are read.
 */
function boundOf(err: unknown, asked: number): number {
  const named = (err as { maxBuffer?: unknown } | null)?.maxBuffer;
  const n = typeof named === "string" ? Number(named) : named;
  return typeof n === "number" && n > 0 ? n : asked;
}

/** The "Git said: …" clause, or "" when the rejection carried no standard error. */
function carryClause(err: unknown, facts: RangeFacts): string {
  const stderr = stderrOf(err);
  if (stderr === undefined) return "";
  const fragment = carriedGitText(stderr, facts.denylist);
  return fragment === "" ? "" : `Git said: ${fragment}. `;
}

/** git's standard error, when the rejection carried one as text. */
function stderrOf(err: unknown): string | undefined {
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  if (typeof stderr !== "string") return undefined;
  const trimmed = stderr.trim();
  return trimmed === "" ? undefined : trimmed;
}
