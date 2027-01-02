import { projectCommandEnv } from "../lean-project-env.ts";
/**
 * lean/verify-steps — the two things the verify step EXECUTES, and the boundary between
 * "the code failed" and "the machine could not answer".
 *
 * That boundary is the whole design of this step. A tier that exits non-zero is a verdict about the work
 * and comes back as `red` with the tail that says why. A tier that was killed, timed out, or could not be
 * started is not a verdict — it is the environment refusing to answer, and the step throws so the engine
 * hands the run back rather than routing a build round on a result nobody observed.
 *
 * Two executors, two reasons for their options:
 *
 *   - **the toolchain canary** runs first, before any verdict is recorded: a type-checker stubbed to
 *     `exit 0` produces exactly the green this step must never report;
 *   - **the project tiers** run as shell commands with the driver's knobs scrubbed from the child env, in
 *     their own process group (`killGroup`) so a timeout kills the tree a build spawns, under a wall clock.
 */
import { guardCompilerIntegrity, packageDirFor } from "../work-driver-toolchain-canary.ts";
import { neverStarted, wasKilled } from "./specify-proof.ts";
import { verifyProcessTimeoutMs } from "./tier-minutes.ts";
import { withShellTier } from "./verify-roster-command.ts";
import { type VerifyExec, VerifyInfraError, type VerifyTiers } from "./verify-types.ts";

/** The last lines of a tier's output — the part that says what actually broke. */
export const TIER_TAIL_LINES = 40;

/**
 * What one executed thing said about the work.
 *
 * `fail` is a VERDICT — something observed the code and the code did not hold. `infra` is not a verdict:
 * nothing was observed, and the caller turns it into a throw so the engine hands the run back. Keeping the
 * two apart in the type is what stops a "could not tell" being read as an `undefined` and then a green.
 *
 * "Nothing was observed" is narrower than it looks and `frozenTestFailure` is where the line sits: a
 * frozen test that exits non-zero without echoing its path is a `fail` (proven red at freeze time), and so
 * is one the head's code made HANG. The `infra` shapes are where NOTHING RAN. The shell's 126 and 127 are
 * NOT a third shape: a real test can exit 127 after printing its failure, so routing on the number alone
 * hides genuine reds.
 *
 * When a tier throws, the `VerifyInfraError`'s `kind` names WHICH infra refusal it was — `killed`,
 * `overflow` or `never-started` — so a caller that answers refusals instead of throwing (the direct
 * gate) can tell a killed tier's leftovers from a command that never wrote anything.
 *
 * The asymmetry that makes the split worth keeping: a `fail` is evidence a later green can answer, while
 * an `infra` is the absence of evidence at all — so a caller that conflated them would let a suite that
 * never started be reported as one that passed.
 */
export type Executed =
  | { kind: "pass" }
  | { kind: "fail"; reason: string; stream?: string; exitCode?: number }
  | { kind: "infra"; reason: string };

/** Join whatever a command printed into one block for a tail. */
function outputOf(parts: Array<string | undefined>): string {
  return parts.filter((s): s is string => typeof s === "string" && s !== "").join("\n");
}

/** The last `n` non-empty lines, so a stack of blank padding is not a tail. */
export function tailLines(out: string, n: number = TIER_TAIL_LINES): string {
  const lines = out.split(/\r?\n/).filter((l) => l.trim() !== "");
  return lines.slice(Math.max(0, lines.length - n)).join("\n");
}

/**
 * Did the toolchain canary PROVE the compiler unsound? Only `failure` is a throw:
 * `guardCompilerIntegrity` reports an unaskable canary as a `note`, so "could not look" never
 * accuses a compiler.
 */
async function canaryReason(
  cmd: string,
  cwd: string,
  exec: VerifyExec,
): Promise<string | undefined> {
  const guarded = await guardCompilerIntegrity({
    cmd,
    cwd,
    where: `the lean verify step in ${cwd}`,
    run: exec,
    env: projectCommandEnv(process.env, cwd),
  });
  return guarded?.failure;
}

/**
 * Run every configured tier's compiler-integrity canary, each at the directory ITS command resolves the
 * pinned compiler against (`packageDirFor`).
 */
export async function canaryFailure(
  tiers: string[],
  wt: string,
  exec: VerifyExec,
): Promise<string | undefined> {
  for (const cmd of tiers) {
    const dir = packageDirFor(cmd, wt);
    const failure = await canaryReason(cmd, dir, exec);
    if (failure !== undefined) return failure;
  }
  return undefined;
}

/**
 * Run one project verify tier as a shell command in the worktree.
 *
 * `env` is the scrubbed child env: the driver's own knobs are stripped so a headless runner's
 * configuration cannot flip behaviour inside the project's tests. `killGroup` makes the timeout real: a
 * grandchild holding stdout keeps the pipe open past Node's own kill, so the whole group is killed.
 */
export async function runTier(
  name: string,
  cmd: string,
  wt: string,
  exec: VerifyExec,
  timeoutMs?: number,
): Promise<Executed> {
  const processTimeoutMs = verifyProcessTimeoutMs(timeoutMs);
  const ran = await withShellTier(cmd, wt, (command) =>
    exec(command, {
      cwd: wt,
      timeout: processTimeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      killGroup: true,
      env: projectCommandEnv(process.env, wt),
    }),
  ).catch((err: unknown) => ({ __err: err }) as never);
  const err = (ran as { __err?: unknown })?.__err;
  if (err === undefined) return { kind: "pass" };
  const e = err as {
    code?: unknown;
    stdout?: string;
    stderr?: string;
    message?: string;
    overflow?: string;
  };
  const out = outputOf([e.stdout, e.stderr, e.message]);
  // A kill or timeout means nobody observed the work, so no verdict may be recorded.
  // The phrase is load-bearing: it is what the run record and the handback quote to name a gate
  // timeout (`verify.<tier> ... was killed or timed out`), so this wording is a contract, not prose.
  if (wasKilled(err))
    throw new VerifyInfraError(
      `the verify.${name} tier was killed or timed out at ${processTimeoutMs}ms: ${cmd}`,
      "killed",
    );
  // `execp` stamps `overflow` on the maxBuffer path and NOT `timedOutKill`, so a chatty tier is not
  // mistaken for a hung one. Nor is it a verdict: the output was truncated.
  if (e.overflow !== undefined)
    throw new VerifyInfraError(
      `the verify.${name} tier exceeded its output bound on ${e.overflow}: ${cmd}`,
      "overflow",
    );
  // A command that never started (ENOENT, EACCES) rejects with a string code and no exit status.
  if (neverStarted(err))
    throw new VerifyInfraError(
      `the verify.${name} tier could not be started: ${cmd}: ${out.slice(0, 300)}`,
      "never-started",
    );
  return {
    kind: "fail",
    reason: `verify.${name} exited ${e.code}: ${cmd}\n${tailLines(out)}`,
    // The baseline comparison reads the tier's own streams, not the executor's error message.
    stream: outputOf([e.stdout, e.stderr]),
    exitCode: typeof e.code === "number" ? e.code : undefined,
  };
}

/**
 * The tiers this run executes, in order: configured `fast` then `full`, or the repo's committed
 * `.pi/verify-cmd` when neither is configured.
 *
 * `verify.full` alone is not a fallback target here — `loadWorkConfig` already fills it from
 * `.pi/verify-cmd` with no `.pi/work.json` at all.
 */
export function tiersOf(
  configured: VerifyTiers,
  verifyCmd: string | undefined,
): [string, string][] {
  const tiers: [string, string][] = [];
  if (configured.fast !== undefined && configured.fast.trim() !== "")
    tiers.push(["fast", configured.fast]);
  if (configured.full !== undefined && configured.full.trim() !== "")
    tiers.push(["full", configured.full]);
  if (tiers.length > 0) return tiers;
  if (verifyCmd !== undefined && verifyCmd.trim() !== "") return [["verify-cmd", verifyCmd]];
  return [];
}
