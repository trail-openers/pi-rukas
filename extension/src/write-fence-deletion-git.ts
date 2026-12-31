/** The path operands of `git worktree remove`, for the child deletion reader. */

import path from "node:path";
import type { Word } from "./write-fence-bash-lex.ts";
import { operands } from "./write-fence-bash-split.ts";

/**
 * Read the global directory and work-tree selectors and the paths after `worktree remove`.
 * Ambiguous option prefixes are refused rather than silently producing no deletion positions.
 */
function join(base: Word | undefined, value: Word): Word {
  if (base === undefined || value.text.startsWith("/")) return value;
  return {
    text: `${base.text}/${value.text}`,
    dyn: base.dyn || value.dyn,
    glob: base.glob || value.glob,
  };
}

export function gitWorktreeRemovals(args: Word[], env: Record<string, Word> = {}): Word[] {
  let cwd: Word | undefined;
  let workTree: Word | undefined = env.GIT_WORK_TREE;
  let gitDir: Word | undefined = env.GIT_DIR;
  let k = 0;
  const removes = args.some((arg, i) => arg.text === "worktree" && args[i + 1]?.text === "remove");
  let ambiguous =
    removes && (env.GIT_CONFIG_COUNT !== undefined || env.GIT_CONFIG_PARAMETERS !== undefined);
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
  if (args[k]?.text !== "worktree" || args[k + 1]?.text !== "remove") {
    if (ambiguous) {
      const at = args.findIndex(
        (arg, i) => arg.text === "worktree" && args[i + 1]?.text === "remove",
      );
      const targets = operands(args.slice(at + 2));
      return targets.length > 0
        ? targets.map((word) => ({
            ...word,
            refusal: "git options make the removal target unreadable",
          }))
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
  // A relative worktree operand is resolved from --work-tree, or from the
  // checkout named by a literal main .git directory. A linked/custom gitdir
  // does not identify that checkout from the command alone.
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
  if (ambiguous)
    return operandsAfter.map((word) =>
      word.text.startsWith("/") || word.refusal !== undefined
        ? word
        : { ...word, refusal: "git options make the relative removal target unreadable" },
    );
  if (workTree === undefined && gitDir !== undefined) {
    const combined = join(cwd, gitDir);
    if (combined.text === "")
      return operandsAfter.map((word) =>
        word.text.startsWith("/") || word.refusal !== undefined
          ? word
          : { ...word, refusal: "the relative worktree path has an unresolved git directory" },
      );
    if (!combined.dyn && !combined.glob && path.basename(combined.text) === ".git") {
      const base = { ...combined, text: path.dirname(combined.text) };
      return operandsAfter.map((word) => join(base, word));
    }
    return operandsAfter.map((word) =>
      word.text.startsWith("/") || word.refusal !== undefined
        ? word
        : {
            ...word,
            refusal: "the relative worktree path cannot be resolved from this --git-dir",
          },
    );
  }
  if (workTree?.text === "")
    return operandsAfter.map((word) =>
      word.text.startsWith("/") || word.refusal !== undefined
        ? word
        : { ...word, refusal: "the relative worktree path has an unresolved work tree" },
    );
  const base = workTree === undefined ? cwd : join(cwd, workTree);
  return operandsAfter.map((word) => join(base, word));
}
