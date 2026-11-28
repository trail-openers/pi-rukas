/**
 * The builder's exit valve, in the words the seat reads: the one sentence in the kickoff prompt that says what
 * to do when the frozen contract cannot be met, and the description `report_blocked` registers with.
 *
 * Two claim shapes, because the driver's proof does not distinguish them: it re-runs the named files with the
 * project's own runner and honours the claim only on a red it watched at the builder's head, with the bytes
 * still matching the freeze. A run whose child named one wrong test and a run whose children contradicted each
 * other are judged by the same executed fact, so an invitation that named only the second left the first with
 * nothing to do but probe until its turn ceiling ended the step.
 *
 * Each renderer is called by the process that prints its own text: the parent renders the prompt, the child
 * renders the tool description when Pi loads the companion. The choice is carried to the child by the dispatch
 * site (`lean/build-dispatch.ts`), which stamps the parent's reading onto that child's environment, so a child
 * always answers like the process that dispatched it.
 *
 * At the literal `0` both renderers return the bytes of the release that named only the conflict shape — the
 * golden in `fixtures/lean-state/blocked-single-claim-off-2680.json`.
 */
import { leanBuildBlockedSingleClaimEnabled } from "./lean-blocked-single-claim-switch.ts";

/** The stop the child owes the driver after reporting, as the tool description prints it. */
const STOP = "Call this ONCE, then stop \u2014 do not keep probing.";

/** The prompt's own stop clause: the release's words, which the off arm must keep byte for byte. */
const PROMPT_STOP =
  ", then stop. Do not edit a test to make it pass, and do not keep probing after you have reported it.";

/** The prompt's exit-valve sentence as the release printed it, the conflict shape alone. */
const PROMPT_CONFLICT_ONLY = `If the frozen tests cannot all pass together, call \`report_blocked\` naming each conflicting file and why${PROMPT_STOP}`;

/** The same sentence with one wrong frozen test named beside the conflict. */
const PROMPT_BOTH_SHAPES =
  "If the frozen tests cannot all pass together, or if ONE frozen test cannot pass for a reason the problem " +
  "statement contradicts, call `report_blocked` naming each file you mean and why, then stop. Do not edit a " +
  "test to make it pass, and do not keep probing after you have reported it.";

/** The example every arm carries: one complete call, because Pi's schema validation names a single missing
 *  key per rejection and a model that sends only `path` learns about `reason` a turn later. */
const TOOL_EXAMPLE =
  ' Example: {"conflicts": [{"path": "tests/AC1-identity.test.ts", "reason": "case 2 requires the array to ' +
  'stay mutable while case 3 mutates it in place and asserts the record is untouched"}]}.';

/** The keys every entry must carry: the release's wording for the conflict shape, and the widened wording for
 *  the arm that names a wrong test, where the contradiction is the statement's rather than another file's. */
const TOOL_REQUIRED_CONFLICT =
  " Every entry MUST carry both path (a frozen test file, relative to the working tree, never absolute) and " +
  "reason (one or two sentences on the contradiction).";

const TOOL_REQUIRED_BOTH =
  " Every entry MUST carry both path (a frozen test file, relative to the working tree, never absolute) and " +
  "reason (one or two sentences on what makes the file impossible).";

/** One sentence at a time: each text is the pieces below joined, so the arms differ by the clause they name
 *  and nothing else can drift between them. */
function toolText(lead: string, required: string, extraExample: string): string {
  return lead + STOP + required + TOOL_EXAMPLE + extraExample;
}

/** The description as the release registered it: the conflict shape and its one example. */
const TOOL_CONFLICT_ONLY = toolText(
  "Report that the frozen acceptance tests cannot ALL pass together, naming each conflicting file and why. ",
  TOOL_REQUIRED_CONFLICT,
  "",
);

/** The description widened to the second shape, with an example of it beside the conflict's. */
const TOOL_BOTH_SHAPES = toolText(
  "Report that the frozen acceptance tests cannot ALL pass together, or that ONE frozen test cannot pass for " +
    "a reason the problem statement contradicts, naming each file you mean and why. ",
  TOOL_REQUIRED_BOTH,
  ' Example: {"conflicts": [{"path": "tests/AC2-empty.test.ts", "reason": "the statement says an empty input ' +
    'returns an empty list, this case asserts it throws"}]}.',
);

/** The `path` parameter's description, both arms: a single named file is legal in either. */
export const BLOCKED_PATH_DESCRIPTION = "A frozen test file path, relative to the working tree.";

/** The `reason` parameter's description: the conflict shape alone, or both shapes. */
export function blockedReasonDescription(
  enabled: boolean = leanBuildBlockedSingleClaimEnabled(),
): string {
  return enabled
    ? "Why this file's assertions cannot hold: either with the other frozen tests, or against the problem statement."
    : "Why this file's assertions cannot hold at the same time as the others'.";
}

/**
 * The registration block the companion hands Pi, as text — the form the off-arm golden compares.
 *
 * The golden was captured from a source file that spelled the description and the parameter descriptions out
 * inline, so the live tree's block is rendered back into that exact shape: each call below is replaced by the
 * string its renderer returns for the arm under test, which is what Pi's schema carries either way. A byte
 * comparison against the base capture is only meaningful if the two sides print the same way.
 */
export function blockedToolRegistration(enabled: boolean): string {
  // The captured source wrote the long description in a single-quoted literal and the short parameter
  // descriptions in double-quoted ones; the rendering has to match or the byte comparison says nothing.
  const SQ = String.fromCharCode(39);
  const q = (v: string): string => SQ + v.split(SQ).join(BS + SQ) + SQ;
  const DQ = String.fromCharCode(34);
  const BS = String.fromCharCode(92);
  const qq = (v: string): string => DQ + v.split(DQ).join(BS + DQ) + DQ;
  const description = enabled ? TOOL_BOTH_SHAPES : TOOL_CONFLICT_ONLY;
  const reason = blockedReasonDescription(enabled);
  return [
    "pi.registerTool({",
    '    name: "report_blocked",',
    '    label: "Report Unsatisfiable Frozen Tests",',
    "    description:",
    "      // Both keys are spelled out with one complete call because Pi's schema",
    "      // validation names a single missing key per rejection.",
    `      ${q(description)},`,
    "    parameters: Type.Object({",
    "      conflicts: Type.Array(",
    "        Type.Object({",
    "          path: Type.String({",
    `            description: ${qq(BLOCKED_PATH_DESCRIPTION)},`,
    "          }),",
    "          reason: Type.String({",
    `            description: ${qq(reason)},`,
    "          }),",
    "        }),",
    "        { minItems: 1, maxItems: 32 },",
    "      ),",
    "    }),",
    // The four spaces that separated the parameter block from `async execute(` in the captured source: the
    // capture cut there, so the rendering ends at the same byte the source's block ends at.
    "    ",
  ].join("\n");
}

/** The builder's exit-valve sentence, as the kickoff prompt prints it. */
export function blockedClaimPromptSentence(
  enabled: boolean = leanBuildBlockedSingleClaimEnabled(),
): string {
  return enabled ? PROMPT_BOTH_SHAPES : PROMPT_CONFLICT_ONLY;
}

/** The description `report_blocked` registers with, as the child's schema carries it. */
export function blockedClaimToolDescription(
  enabled: boolean = leanBuildBlockedSingleClaimEnabled(),
): string {
  return enabled ? TOOL_BOTH_SHAPES : TOOL_CONFLICT_ONLY;
}
