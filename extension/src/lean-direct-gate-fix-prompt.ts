import { isFullCommitSha } from "./commit-sha.ts";
import {
  COMMIT_BEFORE_MUTANT_RULE,
  LEAN_CHECKPOINT_RULE,
  MUTANT_RESTORE_RULE,
} from "./developer-mutant-doctrine.ts";
/**
 * The brief for the ONE fix round a direct head's own red gate buys (`lean-direct-step.ts`), and the rule
 * that says whether a red is worth one.
 *
 * The direct gate runs the project's OWN pre-existing tests beside its tiers, and its roster compares
 * head against the run's base commit. When a test that passed at the base fails at the head, the run broke
 * something that was working, and the seat that wrote the change is the only party who can repair it — yet
 * the names went only to telemetry: the developer never saw them and the red head shipped as a draft. One
 * round is bought, on the same worktree, before publish: the brief names the failing tests and the gate's
 * own words, and the fold the direct step already owns commits the result.
 */
import {
  DIRECT_TIER_NAME_CAP,
  DIRECT_VERIFY_REASON_CAP,
  type DirectTierRed,
  NEWLY_FAILING_MAX,
} from "./lean-direct-fields.ts";
import { protectedPromptBlock } from "./lean-direct-prompt.ts";
import { ROSTER_PATH_MAX_CHARS } from "./lean/state-outcome-maps.ts";
import { fenceText, promptText } from "./lean/text-fence.ts";

/**
 * Why a red buys nobody, and what the trace says instead; `undefined` is the one red worth a round on.
 *
 * The bound is the record, not judgement: a round is bought on the names the roster itself declares
 * newly failing, or on the one tier the base run passed and the head failed — a tier runs no per-test
 * report, so its own words are the only thing the seat can be briefed with, and they name a red that is
 * the run's as exactly as a changed test colour does. An unexplained red (a failure the base run never
 * observed, so the base cannot vouch for it), an `unknown` verdict, a roster whose base list sits at the
 * record's cap and a gate the clock cut all leave both empty or the reading unusable, and each keeps the
 * shipped behaviour: deliver, disclose, publish a draft. A round bought on a red nobody can name is the
 * #2748 lesson.
 */
export function directGateFixSkip(
  verify: {
    verdict: string;
    newlyFailing?: string[];
    verifiedHead?: string;
    tierRed?: DirectTierRed;
    projectRoster?: { baseVersionRed?: string[] };
  },
  /** Whether the gate's clock or a wall cut it — read once by the step, which holds the same reading for
   *  the room it gives the round. A cut gate's red is disclosed, never fixed by a child dispatched into a
   *  deadline with no room left. */
  cut: boolean,
): string | undefined {
  // A weakened test holds the merge on a green gate and a red one alike. Its file is named, so the seat that
  // weakened it has something to mend even where the red itself names nothing.
  const weakened =
    verify.verdict !== "unknown" && (verify.projectRoster?.baseVersionRed?.length ?? 0) > 0;
  if (weakened && !cut && isFullCommitSha(verify.verifiedHead ?? "")) return undefined;
  if (verify.verdict !== "red") return `its gate was ${verify.verdict}, not red`;
  // A tier the base excuses is a red the roster cannot name, and it is still this run's: the round is
  // bought on the tier's own words when no test changed colour to be named instead.
  if ((verify.newlyFailing?.length ?? 0) === 0 && verify.tierRed === undefined)
    return "its red gate names no test the base commit passed";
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
 * swap to U+02CB is the same neutralisation `code()` applies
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

/** The existing tests that lost checks, and what to do about them. */
function weakenedLines(files: readonly string[], base: string): string[] {
  if (files.length === 0) return [];
  return [
    "## Existing tests your build weakened",
    "",
    "Each file below holds fewer assertions or more skips than at the base commit, or is gone. That blocks the change.",
    "",
    ...idLines(files, false),
    "",
    `\`git show ${base.slice(0, 12)}:<file>\` prints the file as it was. Bring every lost check back **in the same file**. Where the issue changes the behaviour a check is about, let the check assert the new behaviour. Where the issue removes it, assert what holds now instead. Do not add an assertion that proves nothing to make up the number.`,
    "",
  ];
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
  /** The tier the gate judged red at head and green at base, when a tier decided this red. Its tail
   *  leads the brief ahead of any test id: a tier runs no per-test report, and when the roster's ids
   *  are many and unrelated they are noise beside the one command that broke. */
  tierRed?: DirectTierRed;
  /** The existing test files that lost checks, and the run's base commit they are compared with. */
  weakened?: { files: readonly string[]; base: string };
  /** The gate's own words, as its record carries them — clipped at the cap the record enforces. */
  reason: string;
  /** The project's own protected globs (`.pi/work.json` `lean.protectedPaths`), named beside the
   *  built-ins so the round does not spend itself on an edit the fold reverts (#3269). */
  protectedPaths?: readonly string[];
}): string {
  const runner =
    o.testRunner === undefined || o.testRunner.trim() === ""
      ? "No project test runner is configured, so use whatever command runs this repository's tests."
      : `The project runs one test file with \`${o.testRunner}\` — the literal \`{file}\` is replaced by the file's path.`;
  const failing = o.ids.length > 0 || o.tierRed !== undefined;
  return [
    `You are fixing the direct build of issue #${String(o.issue)} in \`${o.worktree}\` — the same worktree, at the commit \`${o.head.slice(0, 12)}\` the build attempt left.`,
    "",
    ...(failing
      ? [
          "**The driver ran the project's own tests at this head and 1 or more that passed at the run's base commit now fail.** Your build is what broke them: the driver compared this head against the base commit and these are the tests that changed colour.",
        ]
      : []),
    // The tier first, whenever one decided the red — including when it decided it beside a roster that
    // reds a hundred unrelated tests, where the tier is the signal and the names are the noise. The
    // id list below may then be empty: a tier that runs no per-test report names no test at all.
    ...(o.tierRed === undefined
      ? []
      : [
          "## The project tier that is red",
          "",
          `The driver ran \`${promptText(o.tierRed.name, DIRECT_TIER_NAME_CAP).replace(/`/g, "\u02cb")}\` at this head and it failed there and passed at the base — the same command, both trees. Fix this before any test id below.`,
          "",
          // Pre-sliced to just past the fence's cap so the whole tail is scanned once instead of copied in
          // full to be softened and then dropped. The record already bounds the field at this cap; the
          // slack keeps the fence's own truncation marker reachable for a value that never went through
          // the record, and a reason already inside the cap slices to itself.
          fenceText(
            o.tierRed.reason.slice(0, DIRECT_VERIFY_REASON_CAP + 8),
            DIRECT_VERIFY_REASON_CAP,
          ),
          "",
        ]),
    ...(failing ? ["## The failing tests", "", ...idLines(o.ids, o.truncated), ""] : []),
    "## Why the gate says so",
    "",
    fenceText(o.reason, DIRECT_VERIFY_REASON_CAP),
    "",
    ...weakenedLines(o.weakened?.files ?? [], o.weakened?.base ?? ""),
    "## Your job",
    "",
    `Run each test named above and make it pass by **fixing the source**. ${runner}`,
    "",
    "**Fix the source, and update a test when the issue changes what it asserts.** Test edits ship with the change. Never delete a test, remove an assertion or skip a test to get a green run: that blocks the change.",
    "",
    "Change nothing else the issue does not ask for.",
    "",
    COMMIT_BEFORE_MUTANT_RULE,
    "",
    LEAN_CHECKPOINT_RULE,
    "",
    MUTANT_RESTORE_RULE,
    "",
    "**Do not push.** The driver folds checkpoint commits and commits the result itself, then re-runs its gate at the new head.",
    ...(protectedPromptBlock(o.protectedPaths) === ""
      ? []
      : ["", protectedPromptBlock(o.protectedPaths)]),
  ].join("\n");
}
