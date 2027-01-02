/**
 * lean/ready-setup — can this REPOSITORY run lean at all? Asked first at `ready`.
 *
 * A setup fault is the repository's, never the ticket's, so it is judged before the issue body is
 * read and before any model call, and its verdict is the `setup` kind: the machine ends the run
 * `handed-back` (exit 10) without a reporting step, so nothing is posted on an issue that is not at
 * fault. A host keys its fallback to another driver on that one kind (`failure.kind: "setup"`), which
 * is why every cause here is one a person fixes in the repository and no issue cause is.
 *
 * The causes: `.pi/work.json` cannot be read or parsed at the base (`LeanConfigError`); it is absent
 * or sets no `verify.test`, the per-file runner every acceptance test is proved red through; or the
 * roster cannot get a report from it (`rosterStartProblem`); or the caller's own commands cannot start or
 * match no test (`callerSetupProblem`); or, when the run will reach CI, neither
 * `verify.full` nor `.pi/verify-cmd` supplies a full tier. Any other throw from the read is not a setup answer and
 * propagates: the engine hands back on it as the crash it is.
 *
 * A base with no test command at all passes, marked `notConfigured`, on a run created with
 * `--unprepared draft` (`lean-unprepared.ts`).
 *
 * `skipRosterRule` asks the second question of a run that has no roster at all, so a runner that
 * writes no JUnit report starts: the pre-roster goldens drive such a run, and a step that builds no
 * roster has no report to demand of the project's runner.
 */
import { callerSetupProblem } from "../lean-caller-verify-run.ts";
import { setupRule } from "../lean-caller-verify.ts";
import { leanDirectLandEnabled } from "../lean-direct-land-switch.ts";
import { type UnpreparedRun, admitUnprepared } from "../lean-unprepared.ts";
import { LeanConfigError, type WorkConfig } from "./config.ts";
import { oneLine } from "./text-fence.ts";
import { toVerifyCmdInfra } from "./verify-cmd.ts";
import { rosterStartProblem } from "./verify-roster-command.ts";

// Re-exported so `command.ts` routes the option through the module that enforces its `ready` half,
// and the type has one declaration site.
export type { LeanRunOpts } from "./run-opts.ts";

/** The rule for a base whose config names no per-file runner, absent file included. */
export const NO_TEST_RUNNER_RULE =
  "verify.test is unset at the run's base (no .pi/work.json, or one without verify.test): lean proves every acceptance test red through the project's per-file runner";

/** A run that reaches CI cannot grant green without a full verification tier. */
export const NO_FULL_TIER_RULE =
  "no full verify tier is configured at the run's base (verify.full or .pi/verify-cmd): the ci step needs one before it can grant green";

/** The run's config at its base, or the rule naming why the repository cannot run lean. */
export async function readySetup(
  load: () => Promise<WorkConfig>,
  skipRosterRule = false,
  run: UnpreparedRun = {},
  readVerifyCmd?: () => Promise<string | undefined>,
): Promise<{ config: WorkConfig; notConfigured?: true } | { rule: string }> {
  let config: WorkConfig;
  try {
    config = await load();
  } catch (err) {
    if (!(err instanceof LeanConfigError)) throw err;
    return { rule: `.pi/work.json at the run's base is unusable: ${oneLine(err.message, 200)}` };
  }
  if ((config.verify.full?.trim() ?? "") === "" && readVerifyCmd !== undefined) {
    const verifyCmd = await readVerifyCmd().catch((err: unknown) => {
      throw toVerifyCmdInfra(err);
    });
    if (verifyCmd?.trim()) config = { ...config, verify: { ...config.verify, full: verifyCmd } };
  }
  // A direct run with landing off ends at review and never reaches CI. Attempts
  // always go to CI, including an unprepared draft that would otherwise be admitted below.
  const missingFullTier =
    (config.lean?.direct === "attempts" || leanDirectLandEnabled()) &&
    (config.verify.full?.trim() ?? "") === "";
  if (config.verify.test === undefined) {
    const admitted = admitUnprepared(run, config);
    if (admitted === true) {
      if (config.lean?.direct === "attempts" && missingFullTier)
        return { rule: setupRule(NO_FULL_TIER_RULE) };
      return { config, notConfigured: true };
    }
    return { rule: setupRule(`${NO_TEST_RUNNER_RULE}${admitted}`) };
  }
  if (skipRosterRule) return missingFullTier ? { rule: setupRule(NO_FULL_TIER_RULE) } : { config };
  const roster = rosterStartProblem(config.verify);
  if (roster !== undefined) return { rule: setupRule(roster) };
  const caller = await callerSetupProblem(config);
  if (caller !== undefined) return { rule: caller };
  return missingFullTier ? { rule: setupRule(NO_FULL_TIER_RULE) } : { config };
}
