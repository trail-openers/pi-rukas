/**
 * lean-caller-verify-args — the options of `lean-caller-verify.ts` as the verb takes them, the result's
 * field, the record's own field, and which record may supply them at all.
 *
 * Like `--merge` they are the word of whoever starts the process: only the headless verb reads them, from
 * its own argv. No variable, committed file, issue text or tool parameter can give them, and a child of a run that
 * starts another one is refused. A resume reads the record and nothing else, and a
 * record is a run only once it has taken a step ({@link startedCaller}).
 *
 * A rule, not a sandbox, as for `--merge`: the record is an untracked file of this user, and a process with the
 * same rights that writes one with a step in it is taken at its word.
 */
import { execp } from "./exec.ts";
import { insideRun } from "./lean-caller-merge.ts";
import {
  CALLER_FIELDS,
  CALLER_FLAGS,
  type CallerVerify,
  type Scope,
  givenFlags,
  inCallerVerify,
  inOptions,
  usedFlags,
} from "./lean-caller-verify.ts";
import { refusedSetup } from "./lean-unprepared.ts";
import { LeanConfigError, loadWorkConfig, validate } from "./lean/config.ts";
import { LeanLockError } from "./lean/lock.ts";
import type { LeanRun } from "./lean/state.ts";
import { traceWarn } from "./trace.ts";

/** The config loader's own answer to these values, in the options' names. */
function problemOf(caller: CallerVerify): string | undefined {
  if (caller.full !== undefined && caller.full.trim() === "")
    return `${CALLER_FLAGS.full} must not be empty`;
  const problem = validate({ version: 1, verify: caller });
  return problem === undefined ? undefined : inOptions(problem.replaceAll(".pi/work.json ", ""));
}

/** The options' values, or why the arguments are refused. No value: none was given. */
export function takeCallerVerify(
  argv: readonly string[],
  flags: ReadonlyMap<string, string>,
  env: NodeJS.ProcessEnv = process.env,
): { value?: CallerVerify } | { error: string } {
  const value: CallerVerify = {};
  for (const f of CALLER_FIELDS) {
    const flag = CALLER_FLAGS[f];
    if (argv.filter((a) => a === flag).length > 1) return { error: `${flag} was given twice` };
    const said = flags.get(flag);
    if (said !== undefined) value[f] = said;
  }
  if (givenFlags(value).length === 0) return {};
  const problem = problemOf(value);
  if (problem !== undefined) return { error: problem };
  if (insideRun(env))
    return {
      error: `${givenFlags(value).join(", ")} refused inside a run: only the person or host starting it`,
    };
  return { value };
}

/**
 * The result's own field: which options apply and which the base commit already answers, read at the run's
 * base now. No field when the run holds no commands, or when that base could not be read (traced); a config
 * that cannot be used applied none of them.
 */
export async function callerCommandsOf(
  repoRoot: string,
  run: Pick<LeanRun, "baseSha" | "callerVerify">,
): Promise<{ callerCommands?: { used: string[]; ignored: string[] } }> {
  const { baseSha, callerVerify: caller } = run;
  if (caller === undefined) return {};
  const at: Scope = { repoRoot, baseSha, caller };
  try {
    await inCallerVerify(at, () => loadWorkConfig(execp, repoRoot, baseSha));
  } catch (err) {
    if (err instanceof LeanConfigError) return { callerCommands: { used: [], ignored: [] } };
    traceWarn(`which caller commands applied could not be read: ${(err as Error).message}`);
    return {};
  }
  return { callerCommands: { used: usedFlags(at), ignored: at.ignored ?? [] } };
}

/** A start that brings other commands than the run was created with: refused as a held lock is (exit 40). */
export interface CallerDiffers extends LeanLockError {
  callerCommands: { differ: string[] };
}
export const callerDiffers = (err: unknown): err is CallerDiffers =>
  err instanceof LeanLockError && "callerCommands" in err;

/** Throw when `given` is not what the run holds. A start that gives none asks for what the run holds. */
export function assertSameCaller(
  { issue, callerVerify: kept }: Pick<LeanRun, "issue" | "callerVerify">,
  given: CallerVerify | undefined,
): void {
  if (given === undefined) return;
  const differ = CALLER_FIELDS.filter((f) => given[f] !== kept?.[f]).map((f) => CALLER_FLAGS[f]);
  if (differ.length === 0) return;
  const names = givenFlags(kept).join(", ") || "none";
  const error = new LeanLockError(
    `the run of issue ${String(issue)} was created with other test commands (${names}); these differ: ${differ.join(", ")}. Start it with the same ones or with none, or remove its record for a new run. No step ran`,
  );
  throw Object.assign(error, { callerCommands: { differ } });
}

/**
 * The commands a loaded record goes on with. One that has taken a step, decided or not, is a run being
 * resumed: it keeps its own, and a start that brings others is refused. One with no step is no run anybody
 * started (the first step is written before it runs), so it gets what this start gave and no command a file
 * in the checkout says.
 */
export function startedCaller(
  run: LeanRun,
  given: Partial<Pick<LeanRun, "callerVerify">> | undefined,
): LeanRun {
  if (run.steps.length > 0) {
    assertSameCaller(run, given?.callerVerify);
    return run;
  }
  const { callerVerify: stored, ...rest } = run;
  if (stored !== undefined)
    traceWarn(
      `lean #${String(run.issue)}: the run record holds test commands and no step, so they are not taken from it`,
    );
  return given?.callerVerify === undefined ? rest : { ...rest, callerVerify: given.callerVerify };
}

/** May a finished record give way to this start? One `ready` refused for the repository's setup, when the
 * caller brings what such a repository lacks: its commands, or `--unprepared draft`. */
export const bringsSetup = (
  opts: Partial<Pick<LeanRun, "unprepared" | "callerVerify">>,
  run: LeanRun,
): boolean =>
  (opts.unprepared !== undefined || opts.callerVerify !== undefined) && refusedSetup(run);

/** The record's own field: kept when well-formed, no key when not stated, refused otherwise. */
export function callerVerifyField(
  v: unknown,
  bad: (msg: string) => never,
): { callerVerify?: CallerVerify } {
  if (v === undefined) return {};
  if (typeof v !== "object" || v === null || Array.isArray(v))
    return bad("callerVerify must be an object");
  const given = v as Record<string, unknown>;
  const keys = Object.keys(given);
  if (keys.length === 0 || keys.some((k) => !Object.hasOwn(CALLER_FLAGS, k)))
    return bad(`callerVerify must hold some of ${CALLER_FIELDS.join(", ")}`);
  if (Object.values(given).some((value) => typeof value !== "string"))
    return bad("callerVerify values must be strings");
  const caller = given as CallerVerify;
  const problem = problemOf(caller);
  return problem === undefined ? { callerVerify: caller } : bad(`callerVerify: ${problem}`);
}
