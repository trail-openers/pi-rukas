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
 * The bash call's cwd; shell `cd` words and each `-C <dir>` applied in order (an
 * absolute one restarts the walk, as it does in git); and the `--git-dir` / `GIT_DIR=`
 * that names the repository. A `--work-tree` / `GIT_WORK_TREE=` moves nothing on its own — see
 * {@link treeLocation}. Values are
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
/** One of the resolver's two git questions, with how it is asked. */
export interface GitAskSpec {
  cwd: string;
  timeout: number;
  maxBuffer: number;
  argv: string[];
  env?: NodeJS.ProcessEnv;
}

/**
 * The environment for a question that must be answered by the directory it is asked
 * FROM, and nothing above it.
 *
 * `GIT_CEILING_DIRECTORIES` stops git's upward discovery at `cwd`'s parent, so a
 * directory that holds no repository cannot be rescued by an ancestor that does —
 * the collision the open point of the issue named, and the reason a bare cwd in no
 * repository is a refusal rather than a pass. A `--git-dir` question gets no ceiling
 * for the same reason in reverse: the directory was NAMED, so the ceiling would stop
 * git reading the very repository the agent pointed at, and a write an agent aims at
 * a throwaway repository outside the checkout is the arm that must be allowed.
 */
export function targetAskEnv(cwd: string): NodeJS.ProcessEnv {
  return { GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(cwd)) };
}

/** The environment for a question about a directory the command itself named. */
export function namedAskEnv(): NodeJS.ProcessEnv {
  return {};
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
export type GitAsk = (cmd: string, opts: GitAskSpec) => Promise<{ stdout: string; stderr: string }>;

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

/**
 * Where the protected checkout lives, and how the resolver learns it.
 *
 * The guard protects ONE checkout: the one the process it is loaded into belongs
 * to. The two git questions are therefore asked of two different directories, and
 * conflating them is the bug this interface makes impossible: `git worktree list
 * --porcelain` answers the worktrees of whatever repository it is asked FROM, so
 * asking it in the command's OWN target directory — a throwaway the contract
 * permits writing — reported that repository as the checkout and refused the very
 * write the guard exists to allow.
 *
 * `protectedRoot()` is the protected checkout's directory, from which its
 * worktrees are listed. For a /work child that is its own worktree, and the
 * listing then names the main checkout and every linked worktree of it. An empty
 * string says this process sits in no repository at all, and the resolver reads
 * that as `unresolved`: a guard with no checkout to compare against cannot clear
 * a write either.
 */
export interface GuardContext {
  /** The directory the protected checkout's worktrees are listed from. */
  protectedRoot(): string;
}

/**
 * The production context: the process's own directory, moved to its toplevel.
 *
 * The protected checkout is where this extension was loaded — the /work child's
 * own worktree for a child, the session's directory for the parent — and its
 * worktree listing is what names the main checkout and every sibling tree. The
 * answer is settled by a `ready()` promise because it takes a git call: the hook
 * waits for the first one before it judges anything, so there is no window in
 * which an unfinished lookup is read as "not in a repository" and allows a write.
 * A directory that is in no repository settles to the empty string, which the
 * resolver turns into `unresolved`.
 */
export function processCheckoutContext(
  ask: GitAsk,
  cwd: string = process.cwd(),
): GuardContext & { ready(): Promise<void> } {
  let known: string | undefined;
  // The protected checkout is DISCOVERED from the process's own directory. Ask
  // without a ceiling: the process may be in a nested directory, where a ceiling
  // at its parent would hide the checkout root from git.
  const settled = askToplevel(ask, cwd, false, {}).then((r) => {
    known = r.toplevel ?? "";
  });
  return {
    protectedRoot: () => known ?? "",
    ready: () => settled,
  };
}

/** Resolve a path the way the OS does, or `undefined` when it cannot be resolved (unreadable ancestor, symlink loop). */
export function real(p: string): string | undefined {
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
 * Where the invocation's repository lives: the call's cwd with each `-C` applied in
 * order, or the `--git-dir` / `GIT_DIR=` the command named. A work tree names no
 * repository and moves nothing.
 *
 * `undefined` — the caller's `unresolved` — when a value is a run-time expansion or
 * a glob, since a directory built from either is a directory the resolver cannot
 * name and must not guess.
 *
 * `named` says the directory came from `--git-dir` / `GIT_DIR=` rather than from
 * discovery, which decides which of git's two questions the resolver asks — see
 * {@link askToplevel}.
 */
export function targetDirectory(
  call: GitCallFound,
  cwd: string,
  ambient: NodeJS.ProcessEnv = process.env,
): { dir?: string; named?: boolean; why?: string; runDir?: string } {
  let dir = cwd;
  for (const w of call.chdir) {
    if (w.dyn || w.glob) return { why: "a -C directory built from a run-time expansion" };
    dir = applyChdir(dir, w.text);
  }
  const location = treeLocation(call, ambient, dir);
  if (location.overrides) return { ...location, runDir: dir };
  if (location.dir !== undefined) dir = location.dir;
  return { dir, runDir: dir };
}

/**
 * The repository the command points git at, if it points it anywhere.
 *
 * A `--git-dir` (either spelling) or a command-word `GIT_DIR=` names the repository
 * and answers for the target; a `--work-tree` / `GIT_WORK_TREE=` moves nothing, since
 * git discovers the repository it writes from the run directory while
 * `rev-parse --show-toplevel` prints such an override verbatim — even for a path
 * holding no repository — so asking the tree answers for a repository the write never
 * touches. An empty assignment is none (git ignores it); a dynamic or globbed value
 * is `unresolved` rather than a guess.
 */
function treeLocation(
  call: GitCallFound,
  ambient: NodeJS.ProcessEnv,
  /** The directory the command runs in — what a relative `--git-dir` is relative to. */
  runDir: string,
): { dir?: string; overrides: boolean; named?: boolean; why?: string } {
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
    if (w === undefined) continue;
    if (w.text === "") {
      // Two readings reach here and they are NOT the same command. `GIT_DIR= git
      // config …` is no assignment at all — git ignores an empty one — so the call
      // is judged by its directory, as if the word had not been written. An EMPTY
      // value marked DYNAMIC is the scan's unknowable marker: an `env` option made
      // the value unreadable, so the target is a question the resolver must not
      // answer by falling back to the directory (which would call a write aimed at
      // the checkout a scratch write). Failing open here is what let
      // `env -i GIT_DIR=<checkout>/.git git config user.name x` through.
      if (!w.dyn) continue;
      named.push({
        value: "",
        dyn: true,
        glob: w.glob === true,
        repository: name === "GIT_DIR",
      });
      continue;
    }
    named.push({
      value: w.text,
      dyn: w.dyn,
      glob: w.glob === true,
      repository: name === "GIT_DIR",
    });
  }
  // An UNKNOWABLE entry (one the scan could not read) wins over everything, and a
  // NAMED git directory over the run directory. A work tree is never `chosen`: git
  // discovers the repository it writes from the run directory, so asking the tree
  // would answer for a repository the write never touches — and `--show-toplevel`
  // prints the tree verbatim, whether or not it exists.
  const unknowable = named.find((n) => n.dyn || n.glob);
  const repository = named.find((n) => n.repository && n.value !== "");
  const chosen = unknowable ?? repository;
  if (chosen === undefined) return { overrides: false };
  if (chosen.dyn || chosen.glob) {
    return {
      overrides: true,
      why: `a ${repository === undefined ? "--work-tree" : "--git-dir"} built from a run-time expansion`,
    };
  }
  // A relative `--git-dir` is relative to the directory the command runs in, which is
  // the cwd after its `-C` options; the caller folds that in.
  const raw = chosen.value;
  const dir = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(runDir, raw);
  // Only a NAMED repository (`--git-dir` / `GIT_DIR=`) is asked about without the
  // ceiling; the run directory's repository is discovered, which is what the ceiling
  // in {@link targetAskEnv} exists to bound.
  return { dir, overrides: true, named: repository !== undefined, why: undefined };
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
 * Ask git which repository a directory IS or CONTAINS, through the injected executor.
 *
 * The question differs by how the directory was obtained, because git answers the two
 * differently and each question is wrong for the other case:
 *
 * - **Discovered** (the call's own cwd, or a `-C`): `rev-parse --show-toplevel`, under
 *   the ceiling in {@link targetAskEnv}. `--show-toplevel` prints nothing and exits
 *   non-zero where git finds no repository, which is the answer the incident turned
 *   on. Git 2.x prints `fatal: not a git repository …` on stderr while still printing
 *   an empty line on stdout, so the EXIT STATUS decides and never the printed text: a
 *   resolver that trusted stdout alone would take that empty line for a repository and
 *   let the incident's own spelling — a bare non-repo cwd — through.
 * - **Named** (`--git-dir`, `GIT_DIR=`): `rev-parse --git-dir`, with no ceiling.
 *   `--show-toplevel` cannot be asked of a named repository because the named
 *   directory usually IS the repository, and git answers that question with
 *   `fatal: this operation must be run in a work tree` — a refusal that is not
 *   evidence of anything, and which made the one write the issue requires to be
 *   allowed (`git --git-dir=<throwaway>/.git config …`, aimed outside every
 *   worktree) come back `unresolved` and refused. `--git-dir` answers for a bare
 *   repository, for a linked worktree's admin directory, and for a plain checkout
 *   alike, and its answer is the repository the write lands in, which is what the
 *   comparison needs. A non-zero exit, an unreadable directory and a timeout are all
 *   "no answer" for either question, and belong to the caller's `unresolved` arm —
 *   never to `outside`.
 */
export async function askToplevel(
  ask: GitAsk,
  dir: string,
  /**
   * True when the command NAMED this directory (`--git-dir`, `GIT_DIR=`), so git is
   * reading a repository the agent pointed at rather than discovering one upward.
   * A named ask runs without the ceiling: the ceiling exists to stop discovery, and
   * there is nothing to stop here — with it, `git --git-dir=<throwaway>/.git config …`
   * was refused as `unresolved` because git would not read a repository above the
   * ceiling, which is the one arm the issue requires to be allowed.
   */
  named: boolean,
  /** Override the discovery environment; the root-checkout resolver uses no ceiling. */
  environment?: NodeJS.ProcessEnv,
): Promise<{ toplevel?: string; why?: string }> {
  // The two questions, and what each one's answer has to be turned into.
  // A discovered toplevel is the working-tree root; a named `--git-dir` is the
  // repository itself, and its parent is the working tree git would have reported.
  const argv = named ? ["rev-parse", "--git-dir"] : ["rev-parse", "--show-toplevel"];
  try {
    const { stdout } = await ask("git", {
      argv,
      cwd: dir,
      env: environment ?? (named ? namedAskEnv() : targetAskEnv(dir)),
      timeout: GIT_TARGET_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const answer = stdout.trim();
    if (answer === "") return { why: "git named no repository for that directory" };
    if (!named) return { toplevel: answer };
    // `--git-dir` may answer relative to `cwd` (git prints it as it was given). The
    // repository is what the set comparison needs, so resolve it and take its parent
    // as the working tree; for a bare repository the parent is one level out, which is
    // the same directory `--show-toplevel` reports for a bare repository.
    const repository = path.isAbsolute(answer) ? path.normalize(answer) : path.resolve(dir, answer);
    return { toplevel: path.dirname(repository) };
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
  context: GuardContext = { protectedRoot: () => cwd },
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
  const protectedRoot = real(context.protectedRoot());
  if (protectedRoot === undefined || protectedRoot === "") {
    // Nothing to compare against. A guard that cannot name the checkout it
    // protects cannot clear a write, and "this session is in no repository" is
    // not evidence that a config write is safe.
    return { answer: "unresolved", why: "the protected checkout could not be located" };
  }
  const asked = await askToplevel(ask, target, located.named === true);
  if (asked.toplevel === undefined) {
    return { answer: "unresolved", why: asked.why ?? "git named no repository" };
  }
  const top = real(asked.toplevel);
  if (top === undefined) {
    return { answer: "unresolved", why: "the repository git named could not be resolved" };
  }
  // The worktrees of the PROTECTED checkout, never of the command's target: see
  // {@link GuardContext}.
  const set = await checkoutSet(ask, protectedRoot);
  if (set === undefined) {
    return { answer: "unresolved", why: "the checkout's worktree list could not be read" };
  }
  return inSet(top, set)
    ? { answer: "inside", toplevel: top }
    : { answer: "outside", toplevel: top };
}
