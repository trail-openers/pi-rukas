/**
 * lean/issue-prose — the issue's own words in front of Lean's three seats.
 *
 * The `specify` and `challenge` oracles and the `build` builder are each given the issue body as a fenced
 * section, between the problem and the criteria. A constraint written as prose in `Context & motivation` —
 * a non-obvious "never do X", an accessibility or perf requirement no AC bullet states — is otherwise
 * invisible to all three, so either oracle can call a spec complete while the prose contradicts it.
 *
 * Five rules make that safe:
 *
 *   1. the pi-spec block is stripped (`stripPiSpecBlocks`) — the criteria are already rendered, verbatim, one
 *      line below, so repeating the block would hand the model a second copy of the contract to disagree with;
 *   2. the body is bounded BEFORE it is fenced (`boundedIssueBody`) — the fence renders a truncation notice
 *      INSIDE the code span, where it is content, not a marker the model could read as closing the section;
 *   3. the fence itself is rendered by `fencedIssueBody`, the reviewer path's renderer — every backtick run of
 *      3+ in the body is replaced by a same-width look-alike (`fenceText`), so no run inside the issue can
 *      close the block the prompt opened;
 *   4. the builder's seat refuses a body that only restates its own `problem` line (`problemFor`), which the
 *      oracle seats do not ask about;
 *   5. the person's original request (a `pi-original v1` fence, kept verbatim by planning) is taken out of the
 *      issue text and printed in a section of its own under {@link LEAN_ORIGINAL_LEAD}: it shows what was
 *      asked, while the criteria and the planned prose say what is to be built. Left in the issue text it would
 *      be authority, and the words from before planning could override what planning settled. The proof
 *      reviewer, which prints the body whole, takes the original out the same way (`leanOriginalSplit`).
 */
import { fencedIssueBody } from "../adversarial-prompts.ts";
import {
  hasSurvivingSpecShapedFence,
  normalizeProse,
  stripFencedBlocks,
  stripPiSpecBlocks,
} from "./spec.ts";

/** The section heading. */
export const LEAN_ISSUE_HEADING = "## The issue";

/** The one line telling the oracle what to do with the prose. */
export const LEAN_ISSUE_LEAD =
  "The issue text below is the authority on everything the criteria do not state, so an acceptance test that contradicts it is wrong. A constraint stated in prose is a constraint.";

/** The heading of the original request's section. */
export const LEAN_ORIGINAL_HEADING = "## The original request";

/** The one line that makes the original request background, never authority. */
export const LEAN_ORIGINAL_LEAD =
  "The text below is the person's request as written before planning. It is background: it shows what was asked, not what is to be built. Where it differs from the acceptance criteria or the issue text, they win and it does not.";

/** A fence opens the original request when its info string is `pi-original v1`, alone or followed by a space. */
function opensOriginalFence(info: string): boolean {
  const t = info.trim();
  return t === "pi-original v1" || t.startsWith("pi-original v1 ");
}

/**
 * The body with its original request taken out (`rest`), and that request's background section, or "" when
 * the body carries none. Every seat that prints the issue body prints `rest` as the issue and `background`
 * apart from it, so no seat reads the words from before planning as the issue's own.
 */
export function leanOriginalSplit(issueBody: string): { rest: string; background: string } {
  const originals: string[] = [];
  const rest = stripFencedBlocks(issueBody, opensOriginalFence, originals);
  const original = fencedIssueBody(originals.join("\n\n"));
  const background =
    original === "" ? "" : `${LEAN_ORIGINAL_HEADING}\n\n${LEAN_ORIGINAL_LEAD}\n\n${original}\n`;
  return { rest, background };
}

/**
 * The issue section of a lean prompt, followed by the original request's background section when the body
 * carries one; "" when it has nothing to say.
 *
 * Two answers of "no issue section" belong to every seat: the body is blank once its `pi-spec` and
 * `pi-original` blocks are stripped, or a spec-SHAPED FENCE survived that strip (which refuses the
 * background too). The builder's seat adds a third of its own by passing `problemFor`: a body whose prose is
 * the spec's own `problem` line restated says nothing the brief does not already print. Without an issue
 * section the result is the background section alone. `lead` is the seat's own instruction; it defaults to
 * the oracle's.
 */
export function leanIssueSection(
  issueBody: string | undefined,
  lead: string = LEAN_ISSUE_LEAD,
  problemFor?: string,
): string {
  const { rest: stripped, background } = leanOriginalSplit(stripPiSpecBlocks(issueBody ?? ""));
  // A fence whose info merely STARTS with `pi-spec v1` is not the block, so it survives the strip and would
  // reprint the contract. Refuse the whole section rather than print a second copy. The predicate is a
  // SURVIVING FENCE LINE, not the substring.
  if (hasSurvivingSpecShapedFence(stripped)) return "";
  const prose = fencedIssueBody(stripped);
  if (prose === "") return background;
  if (problemFor !== undefined && normalizeProse(stripped) === normalizeProse(problemFor))
    return background;
  const section = `${LEAN_ISSUE_HEADING}\n\n${lead}\n\n${prose}\n`;
  return background === "" ? section : `${section}\n${background}`;
}
