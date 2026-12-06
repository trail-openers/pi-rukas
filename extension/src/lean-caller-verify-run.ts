/**
 * lean-caller-verify-run — a run's handlers with the caller's commands in reach (`lean-caller-verify.ts`),
 * and what `ready` asks of those commands before the issue is read and before any model call.
 */
import { constants, accessSync, statSync } from "node:fs";
import path from "node:path";
import { execp } from "./exec.ts";
import {
  CALLER_FLAGS,
  callerScope,
  inCallerVerify,
  isCallerCommand,
  usedFlags,
} from "./lean-caller-verify.ts";
import { recordIsTracked } from "./lean-land-grant.ts";
import { projectCommandEnv } from "./lean-project-env.ts";
import { testLocationOf } from "./lean/config-test-location.ts";
import type { WorkConfig } from "./lean/config.ts";
import type { LeanHandler, LeanHandlers } from "./lean/engine.ts";
import { listProjectTestFilesAtBase } from "./lean/verify-roster-base.ts";

/**
 * Every handler of a run that holds caller commands, run where the config loader finds them. A record the
 * repository ships is the project's word and not a caller's, so a step over one throws.
 */
export function withCallerCommands(handlers: LeanHandlers): LeanHandlers {
  const wrap =
    (handler: LeanHandler): LeanHandler =>
    async (ctx) => {
      const { repoRoot, run } = ctx;
      const caller = run.callerVerify;
      if (caller === undefined) return handler(ctx);
      if (await recordIsTracked(ctx))
        throw new Error(
          "the repository ships this run record, so the test commands in it are not a caller's",
        );
      return inCallerVerify(
        { repoRoot, baseSha: run.baseSha, caller, directFirst: run.directFirst === true },
        () => handler(ctx),
      );
    };
  return Object.fromEntries(Object.entries(handlers).map(([state, h]) => [state, wrap(h)]));
}

/** No such program: the shell's own lookup found none. Its other failures are not an answer. */
const NOT_FOUND = 3;

/**
 * Is the program this command starts not there? The first word alone is judged, by the shell's lookup in
 * the environment the gate runs project commands with. A path inside the tree is not asked (the project's
 * setup may make it), nor the first word of a shell line that is no plain name.
 */
async function missingInShell(word: string, cwd: string): Promise<string | undefined> {
  if (!/^\/?[A-Za-z0-9_][\w.+/-]*$/.test(word)) return undefined;
  if (word.includes("/") && !word.startsWith("/")) return undefined;
  const argv = ["-c", `command -v "$1" >/dev/null 2>&1 || exit ${String(NOT_FOUND)}`, "sh", word];
  try {
    await execp("sh", { argv, cwd, env: projectCommandEnv() });
    return undefined;
  } catch (err) {
    if ((err as { code?: unknown }).code === NOT_FOUND) return word;
    throw err;
  }
}

/** The same question of a command started without a shell: a file on PATH that may be executed. */
function missingOnPath(word: string, cwd: string): string | undefined {
  if (word.includes("/") && !word.startsWith("/")) return undefined;
  const dirs = word.startsWith("/") ? [""] : (projectCommandEnv().PATH ?? "").split(path.delimiter);
  const runs = (file: string): boolean => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  };
  return dirs.some((dir) => runs(path.resolve(cwd, dir, word))) ? undefined : word;
}

/** Why this command cannot start, or `undefined`. Only `verify.full` is given to a shell. */
async function startProblem(
  f: "test" | "roster" | "full",
  cmd: string,
  cwd: string,
): Promise<string | undefined> {
  const word = cmd.trim().split(/\s+/)[0] ?? "";
  const says = `${CALLER_FLAGS[f]} cannot start:`;
  if (f !== "full" && /^\w+=/.test(word))
    return `${says} it runs without a shell, so \`${word}\` would be the program; write env ${word} …`;
  const missing = f === "full" ? await missingInShell(word, cwd) : missingOnPath(word, cwd);
  return missing === undefined ? undefined : `${says} no program \`${missing}\` was found`;
}

/**
 * Why the caller's commands cannot judge this repository, or `undefined`: a program that is not there, a
 * test location that is missing or matches no file at the base, or no full tier on a run that begins on the
 * frozen route, whose `ci` needs one. What only a run can show is left to the gates, which
 * never colour a head on a caller's command that ran nothing.
 */
export async function callerSetupProblem({ verify }: WorkConfig): Promise<string | undefined> {
  const at = callerScope();
  if (at === undefined) return undefined;
  for (const f of ["test", "roster", "full"] as const) {
    const cmd = verify[f];
    if (cmd === undefined || !isCallerCommand(cmd)) continue;
    const problem = await startProblem(f, cmd, at.repoRoot);
    if (problem !== undefined) return problem;
  }
  const { testDir, testGlob } = verify;
  const used = usedFlags(at);
  const { test, roster, full, testDir: dir, testGlob: glob } = CALLER_FLAGS;
  if (testLocationOf(verify) === undefined && (used.includes(test) || used.includes(roster)))
    return `${dir} and ${glob} are missing: without them lean cannot list the project's tests, so no gate could vouch for a head`;
  if (used.length > 0 && !at.directFirst && !at.fullStated && verify.full === undefined)
    return `${full} is missing: this run begins on the frozen-test route, and its ci step needs a full tier`;
  if (testDir === undefined || testGlob === undefined) return undefined;
  if (!used.includes(CALLER_FLAGS.testDir)) return undefined;
  const loc = { testDirs: [testDir], testGlob };
  const listed = await listProjectTestFilesAtBase(execp, at.repoRoot, at.baseSha, loc);
  if ("reason" in listed) throw new Error(listed.reason);
  return listed.files.length > 0
    ? undefined
    : `${CALLER_FLAGS.testDir} and ${CALLER_FLAGS.testGlob} match no file at the run's base: ${testDir}/${testGlob}`;
}
