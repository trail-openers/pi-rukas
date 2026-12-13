import { isFullCommitSha } from "./commit-sha.ts";
/**
 * The brief for the ONE fix round a direct head's own red gate buys (`lean-direct-step.ts`), and the rule
 * that says whether a red is worth one.
 *
 * The direct gate runs the project's OWN pre-existing tests beside its tiers, and its roster compares
 * head against the run's base commit. Two reds have an oracle, and the round is bought on either:
 *
 *   - **a project tier red at head** — a type check or a linter that ran the work and failed it, which the
 *     gate's base probe already excused nowhere. Its colour needs no roster, and it is the signal a
 *     cascade buries: a run whose head imported names that did not exist reded 101 unrelated roster tests
 *     on top of the type check, and the test names were noise. The brief leads with the tier's own tail;
 *   - **the roster's own newly failing set** — tests that passed at the base and fail at the head, which
 *     names the seat's break test by test.
 *
 * A tier-only red used to buy nobody on the empty id list alone; with the tier's words in the brief it
 * buys the round like any other, and a red the roster cannot name is no longer a red nobody can name.
 */
import type { DirectRedTier } from "./lean-direct-fields.ts";
import {
  DIRECT_TIER_TAIL_CAP,
  DIRECT_VERIFY_REASON_CAP,
  NEWLY_FAILING_MAX,
} from "./lean-direct-fields.ts";
import { ROSTER_PATH_MAX_CHARS } from "./lean/state-outcome-maps.ts";
import { fenceText, promptText } from "./lean/text-fence.ts";

/**
 * Why a red buys nobody, and what the trace says instead; `undefined` is the one red worth a round on.
 *
 * The bound is the gate's own evidence, not judgement: a round is bought on the tier the gate charged
 * the run (red at the head on two runs, green at its own base probe) or on the names the roster itself
 * declares newly failing. A tier the base failed too, an unexplained red (a failure the base run never
 * observed, so the base cannot vouch for it), an `unknown` verdict, a roster whose base list sits at the
 * record's cap and a gate the clock cut all leave both empty, and each keeps the shipped behaviour:
 * deliver, disclose, publish a draft. A round bought on a red nobody can name is the #2748 lesson.
 */
export function directGateFixSkip(
  verify: {
    verdict: string;
    newlyFailing?: string[];
    redTier?: DirectRedTier;
    verifiedHead?: string;
  },
  /** Whether the gate's clock or a wall cut it — read once by the step, which holds the same reading for
   *  the room it gives the round. A cut gate's red is disclosed, never fixed by a child dispatched into a
   *  deadline with no room left. */
  cut: boolean,
): string | undefined {
  if (verify.verdict !== "red") return `its gate was ${verify.verdict}, not red`;
  if ((verify.newlyFailing?.length ?? 0) === 0 && verify.redTier === undefined)
    return "its red gate names no test the base commit passed and no tier it charged the run";
  if (cut) return "its red gate was cut by the clock or a wall";
  if (!isFullCommitSha(verify.verifiedHead ?? "")) return "its red gate named no commit it judged";
  return undefined;
}

/**
 * The ids as the brief lists them — one bullet each, the id rendered as inline code.
 *
 * A test id is outside input: the roster read it out of a report the project's own runner wrote. Printed
 * raw, a backtick run inside one closes the inline span the step opened and a `###` becomes a heading of
 * the fixer's brief — a prompt section written through a test name. `promptText` is the shape every other
 * untrusted value in a brief gets (one line, control characters gone) and carries the length bound the
 * roster's own names already hold (`ROSTER_PATH_MAX_CHARS` — the record's loader is looser); the backtick
 * swap to U+02CB is the same neutralisation `code()` in `work-driver-verify-develop-provenance-token.ts`
 * applies to a child-authored value inside backticks, and keeps the fence's own character unusable.
 *
 * The record builder owns the cap and set the marker when it cut, so nothing here re-slices: a second cap
 * would decide what the fixer sees independently of what the record says it kept.
 */
function idLines(ids: readonly string[], truncated: boolean): string[] {
  const rows = ids.map(
    (id) => `- \`${promptText(id, ROSTER_PATH_MAX_CHARS).replace(/`/g, "\u02cb")}\``,
  );
  const note = truncated
    ? `The gate records at most ${String(NEWLY_FAILING_MAX)} of them, so this list may be a part of the whole.`
    : "";
  return note === "" ? rows : [...rows, "", note];
}

/** The tier's own words, as the gate's tail holds them — the brief's leading evidence when a tier is red. */
function tierSection(tier: DirectRedTier): string[] {
  return [
    `## The red project tier: \`${tier.name}\``,
    "",
    "**This is the failure to fix first.** A tier runs the project's own checker over the whole tree, so one error here (an import that does not resolve, a type that no longer checks) is what makes suites of unrelated tests fail beside it. The tail below is what the checker itself said; the test ids after it are the cascade, not the cause.",
    "",
    fenceText(tier.tail, DIRECT_TIER_TAIL_CAP, TIER_TRUNCATION_NOTICE(tier.name)),
    "",
  ];
}

/** The notice a cut tier tail says inside its fence, naming the leg whose output was cut. */
function TIER_TRUNCATION_NOTICE(name: string): string {
  return `[the ${name} tail was cut at ${String(DIRECT_TIER_TAIL_CAP)} characters — re-run the tier for the rest]`;
}

export function directGateFixPrompt(o: {
  issue: number;
  worktree: string;
  /** The head the gate judged — the commit the fold made for the build attempt. */
  head: string;
  /** The project's `verify.test` runner template, when the project configured one. */
  testRunner?: string;
  ids: readonly string[];
  truncated: boolean;
  /** The tier the gate charged to this run, when one was red at head. Its tail leads the brief. */
  redTier?: DirectRedTier;
  /** The gate's own words, as its record carries them — clipped at the cap the record enforces. */
  reason: string;
}): string {
  const runner =
    o.testRunner === undefined || o.testRunner.trim() === ""
      ? "No project test runner is configured, so use whatever command runs this repository's tests."
      : `The project runs one test file with \`${o.testRunner}\` — the literal \`{file}\` is replaced by the file's path.`;
  const tier = o.redTier === undefined ? [] : tierSection(o.redTier);
  const tests =
    o.ids.length === 0
      ? [
          "## The failing tests",
          "",
          "The gate records no test that PASSED at the run's base commit and fails here — which is what a tier red usually means: the checker stopped before the suite could say anything. Nothing below to run; the tier's words above are the whole of the work.",
        ]
      : [
          "## The failing tests",
          "",
          ...(o.redTier === undefined
            ? []
            : [
                "The roster's base comparison says these changed colour. Where they fail for a reason the tier's tail already names, fixing the tier is the whole job — do not chase them one by one.",
                "",
              ]),
          ...idLines(o.ids, o.truncated),
        ];
  return [
    `You are fixing the direct build of issue #${String(o.issue)} in \`${o.worktree}\` — the same worktree, at the commit \`${o.head.slice(0, 12)}\` the build attempt left.`,
    "",
    o.redTier === undefined
      ? "**The driver ran the project's own tests at this head and 1 or more that passed at the run's base commit now fail.** Your build is what broke them: the driver compared this head against the base commit and these are the tests that changed colour."
      : `**The driver ran the project's own checks at this head and the \`${o.redTier.name}\` tier failed it** — and, where its roster ran, the tests below that passed at the run's base commit fail here too. Your build is what broke them: the driver compared this head against the base commit, and the same checks passed at the base.`,
    "",
    ...tier,
    ...tests,
    "",
    "## Why the gate says so",
    "",
    fenceText(o.reason, DIRECT_VERIFY_REASON_CAP),
    "",
    "## Your job",
    "",
    o.redTier === undefined
      ? `Run each test above and make it pass by **fixing the source**. ${runner}`
      : `Make \`${o.redTier.name}\` pass by **fixing the source**, then re-run it and the tests above. ${runner}`,
    "",
    "**Do not edit, delete or rename any test file, and do not add one.** The driver holds its own copy of the project's tests and re-runs them: a test you change to make it pass is reverted, the round is lost, and the red ships anyway. Where a test asserts behaviour the issue asked to change, say so in your reply instead of editing it.",
    "",
    "Change nothing else the issue does not ask for. **Do not commit and do not push** — leave your edits in the working tree; the driver folds and commits them itself, then re-runs its gate at the new head.",
  ].join("\n");
}
