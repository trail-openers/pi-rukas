/** The path operands of `git worktree remove`, for the child deletion reader. */

import path from "node:path";
import type { Word } from "./write-fence-bash-lex.ts";
import { operands } from "./write-fence-bash-split.ts";
import { hasCoreWorktreeRedirect } from "./write-fence-deletion-git-config.ts";

function join(base: Word | undefined, value: Word): Word {
  if (base === undefined || value.text.startsWith("/")) return value;
  return {
    text: `${base.text}/${value.text}`,
    dyn: base.dyn || value.dyn,
    glob: base.glob || value.glob,
  };
}

/**
 * Read global directory/work-tree selectors and the paths after `worktree remove`.
 * Ambiguous option prefixes are refused rather than silently producing no positions.
 */
export function gitWorktreeRemovals(
  args: Word[],
  env: Record<string, Word> = {},
  dir = process.cwd(),
): Word[] {
  let cwd: Word | undefined;
  let workTree: Word | undefined = env.GIT_WORK_TREE;
  let gitDir: Word | undefined = env.GIT_DIR;
  let k = 0;
  const removes = args.some((arg, i) => arg.text === "worktree" && args[i + 1]?.text === "remove");
  const unreadableSelector = (word: Word | undefined): boolean =>
    word !== undefined && (word.dyn || word.glob || word.text === "");
  let ambiguous =
    removes &&
    (env.GIT_CONFIG_COUNT !== undefined ||
      env.GIT_CONFIG_PARAMETERS !== undefined ||
      unreadableSelector(env.GIT_DIR) ||
      unreadableSelector(env.GIT_WORK_TREE));
  while (k < args.length) {
    const arg = args[k];
    if (arg === undefined) break;
    if (arg.text === "-C") {
      const value = args[k + 1];
      if (value !== undefined) cwd = join(cwd, value);
      k += 2;
      continue;
    }
    if (arg.text.startsWith("-C") && arg.text.length > 2) {
      cwd = join(cwd, { text: arg.text.slice(2), dyn: arg.dyn, glob: arg.glob });
      k++;
      continue;
    }
    if (arg.text === "--work-tree") {
      const value = args[k + 1];
      if (value !== undefined) workTree = value;
      k += 2;
      continue;
    }
    if (arg.text.startsWith("--work-tree=")) {
      workTree = { text: arg.text.slice("--work-tree=".length), dyn: arg.dyn, glob: arg.glob };
      k++;
      continue;
    }
    if (arg.text === "--git-dir") {
      const value = args[k + 1];
      if (value !== undefined) gitDir = value;
      k += 2;
      continue;
    }
    if (arg.text.startsWith("--git-dir=")) {
      gitDir = { text: arg.text.slice("--git-dir=".length), dyn: arg.dyn, glob: arg.glob };
      k++;
      continue;
    }
    if (arg.text === "-c" || arg.text === "--namespace") {
      if (removes) ambiguous = true;
      k += 2;
      continue;
    }
    if (arg.text.startsWith("-")) {
      const next = args[k + 1];
      if (removes && next !== undefined && !next.text.startsWith("-") && next.text !== "worktree")
        ambiguous = true;
      k++;
      continue;
    }
    break;
  }
  if (
    !ambiguous &&
    removes &&
    gitDir === undefined &&
    workTree === undefined &&
    hasCoreWorktreeRedirect(cwd, dir, env)
  )
    ambiguous = true;
  if (args[k]?.text !== "worktree" || args[k + 1]?.text !== "remove") {
    if (ambiguous) {
      const at = args.findIndex(
        (arg, i) => arg.text === "worktree" && args[i + 1]?.text === "remove",
      );
      const targets = operands(args.slice(at + 2));
      return targets.length > 0
        ? targets.map((word) =>
            word.text.startsWith("/") || word.refusal !== undefined
              ? word
              : { ...word, refusal: "git options make the removal target unreadable" },
          )
        : [
            {
              text: "",
              dyn: false,
              glob: false,
              refusal: "git options make the removal target unreadable",
            },
          ];
    }
    return [];
  }
  const operandsAfter = operands(args.slice(k + 2));
  if (operandsAfter.length === 0)
    return [
      {
        text: "",
        dyn: false,
        glob: false,
        refusal:
          "git worktree remove has no literal target; targets from standard input cannot be judged",
      },
    ];
  let base: Word | undefined = cwd;
  let baseKnown = true;
  if (workTree !== undefined) {
    if (workTree.text === "") baseKnown = false;
    else base = join(cwd, workTree);
  } else if (gitDir !== undefined) {
    const combined = join(cwd, gitDir);
    if (!combined.dyn && !combined.glob && path.basename(combined.text) === ".git")
      base = { ...combined, text: path.dirname(combined.text) };
    // The gitdir's own config can redirect core.worktree; a relative operand is not safe to judge.
    baseKnown = false;
  }
  return operandsAfter.map((word) => {
    if (word.text.startsWith("/") || word.refusal !== undefined) return word;
    const targeted = base !== undefined ? join(base, word) : word;
    if (!baseKnown || ambiguous || targeted.dyn || targeted.glob)
      return { ...targeted, refusal: "git options make the relative removal target unreadable" };
    return targeted;
  });
}
