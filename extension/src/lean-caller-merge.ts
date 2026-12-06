/**
 * lean-caller-merge — may this run merge, in the words of whoever STARTED it (#2676).
 *
 * `work-lean --merge allowed|never`, or `PI_ENSEMBLE_LEAN_MERGE` for a host that cannot pass a flag. Not
 * set means "not stated". It is the one permission that needs no file in the project, so it must never be
 * something the project or a child of a run can say:
 *
 *   - only the headless verb reads it, from its own argv and environment. No file and no issue text is
 *     read, and the `start_lean_driver` tool has no such parameter;
 *   - the verb takes the variable OUT of its environment before anything starts, and every model child's
 *     env is built without it (`child-forge-env.ts`), so nothing a run starts inherits it;
 *   - while a run lasts its environment carries {@link LEAN_RUN_ENV}. A verb that finds it, or the marks a
 *     model child carries, refuses `allowed`: a run cannot start another run with a grant.
 *
 * The last point is a rule, not a sandbox. A process with this user's own rights can clear a variable, as
 * it can call the forge itself; a host that needs a boundary there runs lean in its own container.
 */
import { CHILD_ROLE_ENV } from "./child-role-env.ts";
import { traceWarn } from "./trace.ts";

export type CallerMerge = "allowed" | "never";
const VALUES: readonly string[] = ["allowed", "never"];
const isCallerMerge = (v: unknown): v is CallerMerge => VALUES.includes(v as string);

/** The variable that says what `--merge` says. */
export const CALLER_MERGE_ENV = "PI_ENSEMBLE_LEAN_MERGE";
/** Set by the verb for as long as its run lasts; never a host's to set. */
const LEAN_RUN_ENV = "PI_ENSEMBLE_LEAN_RUN";

/** Is this process part of a run: its own process, or a model child of one? */
export const insideRun = (env: NodeJS.ProcessEnv): boolean =>
  Boolean(env[LEAN_RUN_ENV] || env[CHILD_ROLE_ENV] || env.PI_ENSEMBLE_SUBAGENT_MODE === "1");

/** Drop the variable from an environment a child will get. */
export function withoutCallerMerge(env: NodeJS.ProcessEnv): void {
  Reflect.deleteProperty(env, CALLER_MERGE_ENV);
}

/**
 * The caller's word for this run, or why the arguments are refused. Takes the variable out of `env`. Where
 * the flag and the variable disagree, `never` wins.
 */
export function takeCallerMerge(
  argv: readonly string[],
  flag: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { value?: CallerMerge } | { error: string } {
  const fromEnv = env[CALLER_MERGE_ENV];
  withoutCallerMerge(env);
  if (argv.filter((a) => a === "--merge").length > 1) return { error: "--merge was given twice" };
  const said: CallerMerge[] = [];
  for (const [where, v] of [
    ["--merge", flag],
    [CALLER_MERGE_ENV, fromEnv],
  ] as const) {
    if (v === undefined) continue;
    if (!isCallerMerge(v)) return { error: `${where} must be one of ${VALUES.join(", ")}` };
    said.push(v);
  }
  if (said.length === 0) return {};
  if (said.includes("never")) return { value: "never" };
  if (insideRun(env))
    return {
      error: "--merge allowed is refused inside a run: only the person or host starting it",
    };
  return { value: "allowed" };
}

/** Run `fn` with this process marked as a lean run, so what it starts cannot grant a merge. */
export async function asLeanRun<T>(fn: () => Promise<T>): Promise<T> {
  const before = process.env[LEAN_RUN_ENV];
  process.env[LEAN_RUN_ENV] = "1";
  try {
    return await fn();
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, LEAN_RUN_ENV);
    else process.env[LEAN_RUN_ENV] = before;
  }
}

/**
 * The word given at a resume. `never` wins over whatever the run was created with: it is on the record, then
 * said, before any step runs, and a write that fails throws, so the run stops. Nothing else changes the
 * record: a resume may take the permission away and never give it.
 */
export function lowerCallerMerge<R extends { issue: number; callerMerge?: CallerMerge }>(
  run: R,
  said: CallerMerge | undefined,
  save: (run: R) => void,
): R {
  if (said !== "never" || run.callerMerge === "never") return run;
  const lowered: R = { ...run, callerMerge: "never" };
  save(lowered);
  traceWarn(
    `lean #${String(run.issue)}: resumed with --merge never (was ${run.callerMerge ?? "not stated"}); this run does not merge`,
  );
  return lowered;
}

/** The record's own field: kept when well-formed, no key when not stated, refused otherwise. */
export function callerMergeField(
  v: unknown,
  bad: (msg: string) => never,
): { callerMerge?: CallerMerge } {
  if (v === undefined) return {};
  return isCallerMerge(v)
    ? { callerMerge: v }
    : bad(`callerMerge must be one of ${VALUES.join(", ")}`);
}
