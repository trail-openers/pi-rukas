/**
 * git-config-target — which repository a bash command's `git` would write, and
 * whether that question can be answered at all (#2880).
 *
 * The three-valued resolver behind `git-config-write-guard.ts`. One primitive,
 * exactly three answers, and the difference between two of them is the whole
 * incident this guard exists for:
 *
 * - `inside` — the target is the main checkout or one of its linked worktrees.
 *   Refuse.
 * - `outside` — git FOUND a repository and its real path is none of those. Allow:
 *   a throwaway a rig built, a clone under the temp dir. Reachable ONLY from a
 *   resolution that found a repository and compared real paths on both sides.
 * - `unresolved` — git could not be asked, or the question cannot be put to it:
 *   the directory is not itself a repository (git would walk UP and write the
 *   enclosing one), the path comes from a variable or a command substitution, an
 *   ancestor is unreadable, a symlink loops. Refuse.
 *
 * The rule that resolves the spec's collision: `outside` is never reached by
 * resolution returning nothing. A bare cwd that is in no repository is
 * `unresolved`, not `outside`, because git's own answer for such a directory is
 * "no repository here", and a `git config` issued there writes the config of
 * whatever encloses it — which is precisely how three identity leaks reached the
 * shared repository's config file in one day.
 *
 * ## A non-repo directory nested under the checkout resolves UP, and is refused
 *
 * The same walk is what makes a scratch directory inside a worktree dangerous: the
 * directory itself is not a repository, git walks up, and the write lands in the
 * checkout's config. So the resolution is git's, not a path-prefix test — the
 * toplevel git reports for a nested non-repo directory IS the checkout, and the
 * set test catches it.
 *
 * ## Every directory git would use is resolved, the way git resolves it
 *
 * The bash call's cwd; each `-C <dir>` applied in order (an absolute one restarts
 * the walk, as it does in git); `--git-dir` / `--work-tree` in both spellings; and
 * `GIT_DIR=` / `GIT_WORK_TREE=` assignments on the command word itself. Values are
 * compared by REAL path on both sides — the checkout set and the target — because
 * `git worktree list --porcelain` answers symlink-resolved paths while the caller
 * may name either form, and a symlinked view of the checkout is the case a prefix
 * comparison on lexical strings silently misses.
 *
 * The two git questions go through an injected `ExecFn`, the seam every sibling
 * guard uses, so the offline suite scripts both answers without a real git and a
 * production caller hands in `execp`.
 */

import path from "node:path";
import type { GitCallFound } from "./git-config-write-classify.ts";
import { trace } from "./trace.ts";
import { isInside, safeResolve } from "./write-fence-path.ts";

/**
 * The environment a target question is asked under.
 *
 * `GIT_CEILING_DIRECTORIES` bounds git's upward discovery at the directory the
 * command runs in, so `rev-parse --show-toplevel` answers what git would write
 * for THAT directory instead of walking out of it — which is exactly what
 * `execp`'s own environment carries after `scrubGitLocation` removed
 * `GIT_DIR` / `GIT_WORK_TREE`. Without the ceiling, the "no repository here"
 * answer the whole contract turns on would instead come back naming whatever
 * encloses the directory, and the resolver would report the enclosing
 * repository as the target rather than reporting `unresolved`.
 */
export function targetAskEnv(cwd: string): NodeJS.ProcessEnv {
  return { GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(cwd)) };
}

/**
 * The executor shape the sibling guards use: `execp` in the argv form.
 *
 * A resolver that asked git through the shell-string form would re-parse a
 * directory name the agent typed — `$(…)`, a backtick or a `;` inside a path
 * would execute. `argv` is required in the type so no implementation can
 * answer these two questions by joining words back into a shell string; the
 * production binding passes the argv form of `execp`, and a test scripts the
 * same shape.
 */
export type GitAsk = (
  cmd: string,
  opts: {
    cwd: string;
    timeout: number;
    maxBuffer: number;
    argv: string[];
    env?: NodeJS.ProcessEnv;
  },
) => Promise<{ stdout: string; stderr: string }>;

/** How long one of the resolver's two git questions may take before it counts as no answer. */
export const GIT_TARGET_TIMEOUT_MS = 10_000;

/** The three answers, and the caller's obligation for each: refuse, allow, refuse. */
export type TargetAnswer = "inside" | "outside" | "unresolved";

/** What the resolver answered, with the paths it compared (for the refusal, never for a trace). */
export interface TargetResolution {
  answer: TargetAnswer;
  /** The repository git reported, real path. Absent when nothing was found. */
  toplevel?: string;
  /** Why an `unresolved` answer is what it is — a category, never a secret. */
  why?: string;
}

/** The checkout the guard protects: the main worktree plus every linked worktree, real paths. */
export interface CheckoutSet {
  /** Real path of the main checkout's toplevel. */
  main: string;
  /** Real paths of every linked worktree, the main one included. */
  all: string[];
}

/** Resolve a path the way the OS does, or `undefined` when it cannot be resolved (unreadable ancestor, symlink loop). */
function real(p: string): string | undefined {
  return safeResolve(p);
}

/**
 * Apply one `-C <dir>` the way git applies it: relative to the directory the last
 * `-C` left us in, absolute restarting the walk.
 */
function applyChdir(cwd: string, dir: string): string {
  return path.isAbsolute(dir) ? path.normalize(dir) : path.resolve(cwd, dir);
}

/**
 * The directory the invocation would run in: the call's cwd with each `-C` applied
 * in order, then the command's own `--git-dir` / `--work-tree` (a `--work-tree`
 * locates the working tree git discovers from; a `--git-dir` names the repository
 * directly), then the `GIT_DIR` / `GIT_WORK_TREE` the command word assigned.
 *
 * `undefined` — the caller's `unresolved` — when a value is a run-time expansion or
 * a glob, since a directory built from either is a directory the resolver cannot
 * name and must not guess.
 */
export function targetDirectory(
  call: GitCallFound,
  cwd: string,
  ambient: NodeJS.ProcessEnv = process.env,
): { dir?: string; why?: string } {
  let dir = cwd;
  for (const w of call.chdir) {
    if (w.dyn || w.glob) return { why: "a -C directory built from a run-time expansion" };
    dir = applyChdir(dir, w.text);
  }
  const location = treeLocation(call, ambient, dir);
  if (location.overrides) return location;
  if (location.dir !== undefined) dir = location.dir;
  return { dir };
}

/**
 * The repository the command points git at directly, if it points it anywhere.
 *
 * `--git-dir` (in either spelling), `--work-tree`, and the command word's own
 * `GIT_DIR=` / `GIT_WORK_TREE=` assignments. A `--git-dir` is the repository
 * itself, so it is resolved as the target; a `--work-tree` names the working tree
 * and git still has to find the repository, so it becomes the directory to ask from.
 * An assignment whose value is empty is no assignment (git ignores it), and a value
 * that is dynamic or a glob is `unresolved` rather than a guess.
 */
function treeLocation(
  call: GitCallFound,
  ambient: NodeJS.ProcessEnv,
  /** The directory the command runs in — what a relative `--git-dir` is relative to. */
  runDir: string,
): { dir?: string; overrides: boolean; why?: string } {
  const named: Array<{ value: string; dyn: boolean; glob: boolean; repository: boolean }> = [];
  for (const w of call.args) {
    const opt = /^(--git-dir|(--?)-?work-tree)=(.*)$/.exec(w.text);
    if (w.text === "--git-dir" || w.text === "--work-tree") {
      const value = call.args[call.args.indexOf(w) + 1];
      if (value !== undefined) {
        named.push({
          value: value.text,
          dyn: value.dyn,
          glob: value.glob === true,
          repository: w.text === "--git-dir",
        });
      }
      continue;
    }
    if (opt?.[3] !== undefined) {
      named.push({
        value: opt[3],
        dyn: w.dyn,
        glob: w.glob === true,
        repository: w.text.startsWith("--git-dir="),
      });
    }
  }
  for (const name of ["GIT_DIR", "GIT_WORK_TREE"] as const) {
    const w = call.env[name];
    if (w !== undefined && w.text !== "") {
      named.push({
        value: w.text,
        dyn: w.dyn,
        glob: w.glob === true,
        repository: name === "GIT_DIR",
      });
    }
  }
  const repository = named.find((n) => n.repository && n.value !== "");
  const tree = named.find((n) => !n.repository && n.value !== "");
  const chosen = repository ?? tree;
  if (chosen === undefined) return { overrides: false };
  if (chosen.dyn || chosen.glob) {
    return {
      overrides: true,
      why: `a ${repository === undefined ? "--work-tree" : "--git-dir"} built from a run-time expansion`,
    };
  }
  // A relative `--git-dir` / `--work-tree` is relative to the directory the command
  // runs in, which is the cwd after its `-C` options; the caller folds that in.
  const raw = chosen.value;
  const dir = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(runDir, raw);
  return { dir, overrides: true, why: undefined };
}

/**
 * Ask git which repository contains `dir`, through the injected executor.
 *
 * `git rev-parse --show-toplevel` answers the toplevel for a working tree and the
 * repository itself for a bare one; it exits non-zero and prints nothing where git
 * finds no repository, which is the answer the incident turned on. A non-zero exit,
 * an unreadable directory and a timeout are all "no answer" and belong to the
 * caller's `unresolved` arm — never to `outside`.
 */
/**
 * Ask git which repository contains `dir`, through the injected executor.
 *
 * `git rev-parse --show-toplevel` answers the toplevel for a working tree and the
 * repository itself for a bare one. A non-zero exit, an unreadable directory and a
 * timeout are all "no answer" and belong to the caller's `unresolved` arm — never
 * to `outside`.
 *
 * Git's own "this directory is in no repository" answer is NOT a rejection, and
 * that is the arm the whole contract turns on: with git 2.x the command prints
 * `fatal: not a git repository …` on stderr and exits 128 while still printing an
 * empty line on stdout, which `promisify(execFile)` hands back as a rejection and
 * `promisify(exec)` would hand back as a resolve. A resolver that read stdout
 * alone would take the empty line as "a repository with no name" or as an answer,
 * and the incident's own spelling — a bare non-repo cwd — would be allowed. So
 * `cwd` must itself be inside a repository for this to answer at all: the ceiling
 * in {@link targetAskEnv} makes git's discovery stop at the command's own
 * directory, and the exit status is what decides, never the printed text.
 */
async function askToplevel(ask: GitAsk, dir: string): Promise<{ toplevel?: string; why?: string }> {
  try {
    const { stdout } = await ask("git", {
      argv: ["rev-parse", "--show-toplevel"],
      cwd: dir,
      env: targetAskEnv(dir),
      timeout: GIT_TARGET_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const top = stdout.trim();
    if (top === "") return { why: "git named no repository for that directory" };
    return { toplevel: top };
  } catch (err) {
    // The trace names the directory and the fault message, never anything from
    // the agent's command text (the sibling guards' rule for a stderr line).
    trace(`git-config-target: rev-parse failed in ${dir}: ${(err as Error).message}`);
    return { why: "git could not be asked about that directory" };
  }
}

/**
 * The checkout set: the main worktree plus every linked worktree, as real paths.
 *
 * `git worktree list --porcelain` is the same read `worktree-listing.ts` runs, and
 * carries the fact that record states twice: it answers symlink-resolved paths, so
 * the set is built from resolved paths and the compared target must be resolved too.
 * An unreadable listing is `undefined`, which the caller treats as `unresolved`:
 * a guard that cannot enumerate the worktrees cannot clear a write into them.
 */
export async function checkoutSet(ask: GitAsk, dir: string): Promise<CheckoutSet | undefined> {
  let stdout: string;
  try {
    const r = await ask("git", {
      argv: ["worktree", "list", "--porcelain"],
      cwd: dir,
      env: targetAskEnv(dir),
      timeout: GIT_TARGET_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    stdout = r.stdout;
  } catch (err) {
    trace(`git-config-target: worktree list failed: ${(err as Error).message}`);
    return undefined;
  }
  const paths: string[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const raw = line.slice("worktree ".length).trim();
    if (raw === "") continue;
    const resolved = real(raw);
    if (resolved === undefined) {
      // A worktree the listing names but the resolver cannot resolve is a worktree
      // this guard cannot rule out, so the whole set is unanswerable.
      trace(`git-config-target: worktree path ${raw} could not be resolved`);
      return undefined;
    }
    paths.push(resolved);
  }
  const main = paths[0];
  if (main === undefined) return undefined;
  return { main, all: paths };
}

/** Whether `top` is the checkout or one of its worktrees, by real path both sides. */
function inSet(top: string, set: CheckoutSet): boolean {
  return set.all.some((w) => top === w || isInside(top, w));
}

/**
 * Resolve one `git` invocation's target against the checkout set. THE primitive.
 *
 * `dir` is the bash call's own working directory; `cwd` names it for the refusal.
 * Every arm that cannot reach an answer returns `unresolved` — a dynamic or globbed
 * directory, a path that cannot be resolved, a git that would not answer, a
 * worktree listing that could not be read. Only an answer that FOUND a repository
 * and compared real paths may return `outside`.
 */
export async function resolveTarget(
  call: GitCallFound,
  cwd: string,
  ask: GitAsk,
  env: NodeJS.ProcessEnv = process.env,
): Promise<TargetResolution> {
  const located = targetDirectory(call, cwd, env);
  if (located.dir === undefined) {
    return {
      answer: "unresolved",
      why: located.why ?? "the command's target directory is unknown",
    };
  }
  const target = real(located.dir);
  if (target === undefined) {
    return { answer: "unresolved", why: "the target directory could not be resolved" };
  }
  const asked = await askToplevel(ask, target);
  if (asked.toplevel === undefined) {
    return { answer: "unresolved", why: asked.why ?? "git named no repository" };
  }
  const top = real(asked.toplevel);
  if (top === undefined) {
    return { answer: "unresolved", why: "the repository git named could not be resolved" };
  }
  const set = await checkoutSet(ask, target);
  if (set === undefined) {
    return { answer: "unresolved", why: "the checkout's worktree list could not be read" };
  }
  return inSet(top, set)
    ? { answer: "inside", toplevel: top }
    : { answer: "outside", toplevel: top };
}
