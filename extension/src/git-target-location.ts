/** Resolve the repository directory named by one git invocation. */

import path from "node:path";
import type { GitCallFound } from "./git-config-write-classify.ts";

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
  const named: Array<{
    value: string;
    dyn: boolean;
    glob: boolean;
    repository: boolean;
    argument: boolean;
  }> = [];
  for (let i = 0; i < call.args.length; i++) {
    const w = call.args[i];
    if (w === undefined) continue;
    const opt = /^(--git-dir|(--?)-?work-tree)=(.*)$/.exec(w.text);
    if (w.text === "--git-dir" || w.text === "--work-tree") {
      const value = call.args[i + 1];
      if (value !== undefined) {
        named.push({
          value: value.text,
          dyn: value.dyn,
          glob: value.glob === true,
          repository: w.text === "--git-dir",
          argument: true,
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
        argument: true,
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
        argument: false,
      });
      continue;
    }
    named.push({
      value: w.text,
      dyn: w.dyn,
      glob: w.glob === true,
      repository: name === "GIT_DIR",
      argument: false,
    });
  }
  // An UNKNOWABLE entry (one the scan could not read) wins over everything, and a
  // NAMED git directory over the run directory. A work tree is never `chosen`: git
  // discovers the repository it writes from the run directory, so asking the tree
  // would answer for a repository the write never touches — and `--show-toplevel`
  // prints the tree verbatim, whether or not it exists.
  const unknowable = named.find((n) => n.dyn || n.glob);
  // Git uses the last command-line --git-dir. An environment GIT_DIR is only
  // the fallback when no command-line option was supplied; an empty explicit
  // option is an error, not a reason to fall back to the environment.
  let repository: (typeof named)[number] | undefined;
  for (const entry of named) if (entry.argument && entry.repository) repository = entry;
  if (repository === undefined) {
    for (const entry of named)
      if (!entry.argument && entry.repository && entry.value !== "") repository = entry;
  }
  const chosen = unknowable ?? repository;
  if (chosen === undefined) return { overrides: false };
  if (chosen.dyn || chosen.glob) {
    return {
      overrides: true,
      why: `a ${repository === undefined ? "--work-tree" : "--git-dir"} built from a run-time expansion`,
    };
  }
  if (chosen.repository && chosen.argument && chosen.value === "") {
    return { overrides: true, named: true, why: "an empty --git-dir" };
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
