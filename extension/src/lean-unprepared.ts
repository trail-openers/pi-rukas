/**
 * lean-unprepared — `work-lean --unprepared draft`: lean in a repository with no verify settings (#2676).
 *
 * Default `refuse`: `ready` ends such a run as a setup fault, as before the option. With `draft` the
 * direct step runs, its review runs, and the run ends as a draft that says it was not verified locally.
 *
 *   - only the headless verb reads the flag. There is no environment variable, no config key and no tool
 *     parameter, so neither the project nor a child of a run can ask for it;
 *   - the value is stored when the run is created (`LeanRun.unprepared`), so a resume cannot change it;
 *   - `ready` decides once and records `notConfigured` on its step. Every later reader asks that record
 *     ({@link isUnprepared}), never the config again: a detection switched on between two visits would
 *     otherwise hand a half-done run a test command, and with it the road to `land`;
 *   - an unprepared run cannot land: `landEarned` refuses its record whatever else is on it. Its direct
 *     gate (`lean-direct-verify.ts`) only compares the project's own tests at the head with the base, by a
 *     pytest detected at the base commit (`lean/config-detect.ts`). What cannot be compared is `unknown`.
 *
 * "No verify settings" is a base that states no test command at all. One that states some, and not what
 * lean needs, is half configured: that stays a setup fault a person fixes in the file. A leaf.
 */
import type { WorkConfig } from "./lean/config.ts";
import type { LeanRun, Step } from "./lean/state.ts";
import { traceWarn } from "./trace.ts";

/** What a run is created with. `refuse` is the absence of it, so such a record is the one it always was. */
export type Unprepared = "draft";
const VALUES: readonly string[] = ["draft", "refuse"];

/** The flag's value, or why the arguments are refused. */
export function takeUnprepared(
  argv: readonly string[],
  flag: string | undefined,
): { value?: Unprepared } | { error: string } {
  if (argv.filter((a) => a === "--unprepared").length > 1)
    return { error: "--unprepared was given twice" };
  if (flag !== undefined && !VALUES.includes(flag))
    return { error: `--unprepared must be one of ${VALUES.join(", ")}` };
  return flag === "draft" ? { value: flag } : {};
}

/** The run record's own field: kept when well-formed, no key when not stated, refused otherwise. */
export function unpreparedField(
  v: unknown,
  bad: (msg: string) => never,
): { unprepared?: Unprepared } {
  if (v === undefined) return {};
  return v === "draft" ? { unprepared: v } : bad("unprepared must be draft when present");
}

export interface UnpreparedFields {
  /** `ready` only: the base states no test command and the run was created with `--unprepared draft`. */
  notConfigured?: true;
}
export const UNPREPARED_RULES = {
  notConfigured: (v: unknown) => (v === true ? undefined : "outcome notConfigured must be true"),
};
export const unpreparedFields = (oc: Record<string, unknown>): UnpreparedFields =>
  oc.notConfigured === true ? { notConfigured: true } : {};

/** Did this run's `ready` admit a base with no verify settings? */
export const isUnprepared = (steps: readonly Step[]): boolean =>
  steps.some((s) => s.state === "ready" && s.outcome?.notConfigured === true);

/** What `ready` asks {@link admitUnprepared} about the run. */
export type UnpreparedRun = Partial<Pick<LeanRun, "baseSha" | "unprepared">>;

/**
 * For a base `ready` is about to refuse because `verify.test` is unset: admitted, or the words to add to
 * the refusal. Nothing is added to a run that did not ask.
 */
export function admitUnprepared(run: UnpreparedRun, { verify }: WorkConfig): true | string {
  if (run.unprepared !== "draft") return "";
  if ([verify.fast, verify.full, verify.roster].some((cmd) => cmd !== undefined))
    return "; --unprepared draft is for a base with no test command at all, and this one states some";
  traceWarn(
    `no verify settings at base ${run.baseSha ?? ""}: lean will at most compare the project's tests with the base, by a pytest detected there; this run can end only as a draft.`,
  );
  return true;
}

/** The config a later step of this run may read: without any test command when the run is unprepared. */
export function runConfig(steps: readonly Step[], config: WorkConfig): WorkConfig {
  if (!isUnprepared(steps)) return config;
  const { testDir, testDirs, testGlob } = config.verify;
  return { ...config, verify: { testDir, testDirs, testGlob } };
}

/** May this finished record give way to a run created with `--unprepared draft`? Only one `ready` refused
 * for the repository's setup: it read no issue, called no model and left no tree. */
export const refusedSetup = (run: LeanRun): boolean =>
  run.result !== undefined && run.steps.length === 1 && run.steps[0]?.outcome?.kind === "setup";

/** What the PR, the report and the result say of such a run. */
export const UNPREPARED_SENTENCE =
  "Not verified locally. Lean did not wait for the project's CI. Review checks, if any, are listed separately.";

/** The sentence as lines of the handback comment; none for any other run. */
export const unpreparedLines = (steps: readonly Step[]): string[] =>
  isUnprepared(steps) ? [UNPREPARED_SENTENCE, ""] : [];

/** What the direct gate's reason adds when it compared the tests by a detected command. */
export function detectedNote(
  from: string,
  verdict: string,
  roster?: {
    baseSkipped?: boolean;
    failed?: readonly string[];
    baseVersionRed?: readonly string[];
  },
): string {
  if (verdict === "unknown") return "; the project's tests are not verified";
  const red = roster?.baseVersionRed ?? [];
  // A full roster's failed list separates a head-green skip from the cap skip, which shares the flag.
  const headGreenSkip =
    roster?.baseSkipped === true && (roster.failed === undefined || roster.failed.length === 0);
  return [
    `; pytest was detected from ${from}, nobody confirmed it`,
    ...(headGreenSkip
      ? [
          "no test failed at the head, so the base was not run and a missing or skipped test is not seen",
        ]
      : []),
    ...(red.length === 0
      ? []
      : [
          `the base version of ${String(red.length)} weakened edited test file(s) fails: ${red.slice(0, 5).join(", ")}`,
        ]),
  ].join("; ");
}

/** Why the direct gate of such a run graded nothing. */
export const UNPREPARED_GATE =
  "no verify settings at the run's base, so no project test command was run";

/** Why the run ends where the direct step would have begun. */
export const noRunnerReason = (why: string): string =>
  `${why}; the base has no verify settings, so there is no other route to try`;

/** What the derived-contract comment says above its regression guards when no tier will check them. */
export const UNPREPARED_GUARDS =
  "Regression guards — not checked by this run: the repository has no verify settings. A person checks them on the draft:";

/** Why the merge gate refuses the record. */
export const UNPREPARED_LAND =
  "land refused: the run's base has no verify settings, so a person merges";
