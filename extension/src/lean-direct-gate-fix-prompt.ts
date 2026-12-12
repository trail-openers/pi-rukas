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
import { DIRECT_VERIFY_REASON_CAP, NEWLY_FAILING_MAX } from "./lean-direct-fields.ts";
import { fenceText } from "./lean/text-fence.ts";

/** How many ids the brief lists before it says how many more there are — the record's own cap. */
const IDS_MAX = NEWLY_FAILING_MAX;

/**
 * Why a red buys nobody, and what the trace says instead; `undefined` is the one red worth a round on.
 *
 * The bound is the roster, not judgement: a round is bought ONLY on the names the roster itself declares
 * newly failing. A tier-only red (a linter, a type check — a leg that runs no per-test report), an
 * unexplained red (a failure the base run never observed, so the base cannot vouch for it), an `unknown`
 * verdict, a roster whose base list sits at the record's cap and a gate the clock cut all leave the list
 * empty or the reading unusable, and each keeps the shipped behaviour: deliver, disclose, publish a draft.
 * A round bought on a red nobody can name is the #2748 lesson.
 */
export function directGateFixSkip(verify: {
  verdict: string;
  newlyFailing?: string[];
  wallCut?: true;
  verifiedHead?: string;
}): string | undefined {
  if (verify.verdict !== "red") return `its gate was ${verify.verdict}, not red`;
  if ((verify.newlyFailing?.length ?? 0) === 0)
    return "its red gate names no test the base commit passed";
  if (verify.wallCut === true) return "its red gate was cut by the clock or a wall";
  if (!/^[0-9a-f]{40}$/.test(verify.verifiedHead ?? ""))
    return "its red gate named no commit it judged";
  return undefined;
}

/** The ids as the brief lists them: capped, and saying so when the cap cut them. */
function idLines(ids: readonly string[], truncated: boolean): string[] {
  const shown = ids.slice(0, IDS_MAX);
  const rows = shown.map((id) => `- \`${id}\``);
  const rest = ids.length - shown.length;
  const note = truncated
    ? `The gate records at most ${String(IDS_MAX)} of them, so this list may be a part of the whole.`
    : rest > 0
      ? `${String(rest)} more of them are not listed.`
      : "";
  return note === "" ? rows : [...rows, "", note];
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
  /** The gate's own words, as its record carries them — clipped at the cap the record enforces. */
  reason: string;
}): string {
  const runner =
    o.testRunner === undefined || o.testRunner.trim() === ""
      ? "No project test runner is configured, so use whatever command runs this repository's tests."
      : `The project runs one test file with \`${o.testRunner}\` — the literal \`{file}\` is replaced by the file's path.`;
  return [
    `You are fixing the direct build of issue #${String(o.issue)} in \`${o.worktree}\` — the same worktree, at the commit \`${o.head.slice(0, 12)}\` the build attempt left.`,
    "",
    "**The driver ran the project's own tests at this head and 1 or more that passed at the run's base commit now fail.** Your build is what broke them: the driver compared this head against the base commit and these are the tests that changed colour.",
    "",
    "## The failing tests",
    "",
    ...idLines(o.ids, o.truncated),
    "",
    "## Why the gate says so",
    "",
    fenceText(o.reason, DIRECT_VERIFY_REASON_CAP),
    "",
    "## Your job",
    "",
    `Run each test above and make it pass by **fixing the source**. ${runner}`,
    "",
    "**Do not edit, delete or rename any test file, and do not add one.** The driver holds its own copy of the project's tests and re-runs them: a test you change to make it pass is reverted, the round is lost, and the red ships anyway. Where a test asserts behaviour the issue asked to change, say so in your reply instead of editing it.",
    "",
    "Change nothing else the issue does not ask for. **Do not commit and do not push** — leave your edits in the working tree; the driver folds and commits them itself, then re-runs its gate at the new head.",
  ].join("\n");
}
