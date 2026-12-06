/**
 * lean-caller-verify — the test commands whoever STARTED a run gave it, for a repository that commits none
 * (#2676, #2800): `work-lean --verify-full|--verify-test|--verify-roster <cmd> --test-dir <dir> --test-glob <glob>`.
 *
 * Per field, at the run's base commit: `.pi/work.json`, then `.pi/verify-cmd` (full only), then the caller,
 * then detection, then none. The caller fills gaps. A committed command is never replaced, and neither is
 * the report command the gate derives from a committed pytest ({@link namesPytest}).
 *
 * The values are on the run record (`LeanRun.callerVerify`), and every step reads its config through
 * `loadWorkConfig`. {@link inCallerVerify} carries them there for the length of one handler, so no loader
 * seam takes a new argument and a config read outside a run, the old driver's included, never sees them.
 *
 * A command nobody committed may be a typo, and a typo is red at the head and at the base alike. So the base
 * probe both gates share (`probeTierAtBase`), and the roster, ask {@link isCallerCommand} before such a red is
 * read as "already broken". Which options apply is always the config read's own answer ({@link Scope}), never
 * the record's. A leaf: `lean/config.ts`
 * imports it. The options and the record are `lean-caller-verify-args.ts`, the start check
 * `lean-caller-verify-run.ts`.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import type { WorkConfig } from "./lean/config.ts";

/** The options, by the config key each one stands in for. */
export const CALLER_FLAGS = {
  full: "--verify-full",
  test: "--verify-test",
  roster: "--verify-roster",
  testDir: "--test-dir",
  testGlob: "--test-glob",
} as const;
export type CallerField = keyof typeof CALLER_FLAGS;
export const CALLER_FIELDS = Object.keys(CALLER_FLAGS) as CallerField[];

/** What the run record holds: the values, and nothing about which of them count. */
export type CallerVerify = Partial<Record<CallerField, string>>;

export interface Scope {
  repoRoot: string;
  baseSha: string;
  caller: CallerVerify;
  /** The options the newest config read found answered by the base commit. */
  ignored?: string[];
  /** Does the base state a full tier, `.pi/verify-cmd` included? Set by that read too. */
  fullStated?: boolean;
  /** The run begins with the direct step, which needs no full tier. */
  directFirst?: boolean;
}
const scope = new AsyncLocalStorage<Scope>();

/** Run `fn` with this run's caller commands in reach of the config loader. */
export const inCallerVerify = <T>(s: Scope, fn: () => Promise<T>): Promise<T> => scope.run(s, fn);
export const callerScope = (): Scope | undefined => scope.getStore();

/** The options given, as names. */
export const givenFlags = (caller: CallerVerify | undefined): string[] =>
  CALLER_FIELDS.filter((f) => caller?.[f] !== undefined).map((f) => CALLER_FLAGS[f]);
/** The options that apply: those given and not answered by the base commit. Before any config read of this
 * scope, all of them: the strict reading. */
export const usedFlags = (at: Pick<Scope, "caller" | "ignored"> | undefined): string[] =>
  givenFlags(at?.caller).filter((flag) => at?.ignored?.includes(flag) !== true);

/** Does this runner template name pytest, the one runner the roster can ask for a report by itself? */
export const namesPytest = (template: string): boolean =>
  template.split(/\s+/).some((word) => /^py\.?test$/.test(path.basename(word)));

/**
 * `config` with the caller's values in its gaps, and the options that found none. `verifyCmd` is the
 * command of the committed `.pi/verify-cmd`. Beside a `work.json` without `verify.full` the steps that read
 * that file still do, as in any run: the caller's full is ignored, and an ignored value changes nothing.
 */
function fillCallerVerify(
  config: WorkConfig,
  verifyCmd: string | undefined,
  caller: CallerVerify,
): { config: WorkConfig; ignored: string[]; fullStated: boolean } {
  // `detection` is set only where nothing was committed, and the caller comes before detection.
  const committed = config.detection === undefined ? config.verify : {};
  const full = committed.full ?? verifyCmd;
  const located = committed.testDir !== undefined || committed.testDirs !== undefined;
  const stated: Record<CallerField, boolean> = {
    full: full !== undefined,
    test: committed.test !== undefined,
    roster:
      committed.roster !== undefined ||
      (committed.test !== undefined && namesPytest(committed.test)),
    testDir: located,
    testGlob: located,
  };
  const given = CALLER_FIELDS.filter((f) => caller[f] !== undefined);
  const verify = { ...config.verify };
  for (const f of given) if (!stated[f]) verify[f] = caller[f];
  return {
    config: { ...config, verify },
    ignored: given.filter((f) => stated[f]).map((f) => CALLER_FLAGS[f]),
    fullStated: stated.full,
  };
}

/** What the loader answers: the committed config itself outside a run that was given commands. */
export async function withCallerVerify(
  config: WorkConfig,
  verifyCmd: () => Promise<string | undefined>,
): Promise<WorkConfig> {
  const at = callerScope();
  if (at === undefined) return config;
  const filled = fillCallerVerify(config, await verifyCmd(), at.caller);
  at.ignored = filled.ignored;
  at.fullStated = filled.fullStated;
  return filled.config;
}

/** Is this command the caller's, and not one the base commit states? */
export function isCallerCommand(cmd: string | undefined): boolean {
  const at = callerScope();
  const used = usedFlags(at);
  return (
    cmd !== undefined &&
    (["full", "test", "roster"] as const).some(
      (f) => at?.caller[f] === cmd && used.includes(CALLER_FLAGS[f]),
    )
  );
}

/**
 * The base probe's answer for a caller's tier the base did not pass: no colour and no text, so no gate can
 * excuse the head's red by it, not even by the same named failures. Nothing for any other command.
 */
export const callerTierAtBase = (
  cmd: string,
  status: string,
): { status: "unusable"; reason: string } | undefined =>
  status !== "green" && isCallerCommand(cmd)
    ? {
        status: "unusable",
        reason:
          "the base did not pass either, and this is the caller's command: it may never have run a test, so it is not taken as already broken",
      }
    : undefined;

/**
 * Why a roster in which nothing passed is no roster, when the command is the caller's: every test failing
 * at head and at base alike is also what a suite that cannot run looks like.
 */
export const idleCallerSuite = (
  { roster, test }: { roster?: string; test?: string },
  passed: readonly string[],
): string | undefined =>
  passed.length === 0 && isCallerCommand(roster ?? test)
    ? "not one test passed at head or was newly broken by it, and the suite is the caller's command: it may not be able to run here"
    : undefined;

/** Words about the config's keys, in the options' names. */
export const inOptions = (text: string): string =>
  text
    .replaceAll(" or verify.testDirs", "")
    .replace(
      /\bverify\.(full|test|roster|testDir|testGlob)\b/g,
      (_key, f: CallerField) => CALLER_FLAGS[f],
    );

/** A setup refusal as the run's caller reads it: for a run that was given commands it speaks of the options
 * and names those given; for any other it is the rule itself. */
export function setupRule(rule: string): string {
  const given = givenFlags(callerScope()?.caller);
  return given.length === 0 ? rule : `${inOptions(rule)}; the caller gave ${given.join(", ")}`;
}
