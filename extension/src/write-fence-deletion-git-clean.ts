/** The path operands of a forcing `git clean`, for the child deletion reader. */

import type { Word } from "./write-fence-bash-lex.ts";
import { operands } from "./write-fence-bash-split.ts";
import { hasCoreWorktreeRedirect } from "./write-fence-deletion-git-config.ts";
import { MAGIC_PATHSPEC_REASON } from "./write-fence-deletion-tokens.ts";

/** Read the trees a forcing clean removes, or undefined when it is not one. */
export function gitCleanTrees(
  args: Word[],
  env: Record<string, Word> = {},
  dir = process.cwd(),
): Word[] | undefined {
  let cwd: Word | undefined;
  let workTree: Word | undefined = env.GIT_WORK_TREE;
  let gitDir: Word | undefined = env.GIT_DIR;
  let k = 0;
  const cleans = args.some((arg) => arg.text === "clean");
  const unreadableSelector = (word: Word | undefined): boolean =>
    word !== undefined && (word.dyn || word.glob || word.text === "");
  let ambiguous =
    cleans &&
    (env.GIT_CONFIG_COUNT !== undefined ||
      env.GIT_CONFIG_PARAMETERS !== undefined ||
      unreadableSelector(env.GIT_DIR) ||
      unreadableSelector(env.GIT_WORK_TREE));
  const join = (base: Word | undefined, value: Word): Word =>
    base === undefined || value.text.startsWith("/")
      ? value
      : {
          text: `${base.text}/${value.text}`,
          dyn: base.dyn || value.dyn,
          glob: base.glob || value.glob,
        };
  while (k < args.length) {
    const a = args[k] as Word;
    if (a.text === "-C") {
      const v = args[k + 1];
      if (v !== undefined) cwd = join(cwd, v);
      k += 2;
      continue;
    }
    if (a.text === "--work-tree") {
      const v = args[k + 1];
      if (v !== undefined) workTree = v;
      k += 2;
      continue;
    }
    if (a.text === "--git-dir") {
      const v = args[k + 1];
      gitDir = v;
      if (cleans && unreadableSelector(v)) ambiguous = true;
      k += 2;
      continue;
    }
    if (a.text.startsWith("-C") && a.text.length > 2) {
      cwd = join(cwd, { text: a.text.slice(2), dyn: a.dyn, glob: a.glob });
      k++;
      continue;
    }
    if (a.text.startsWith("--work-tree=")) {
      workTree = { text: a.text.slice("--work-tree=".length), dyn: a.dyn, glob: a.glob };
      k++;
      continue;
    }
    if (a.text.startsWith("--git-dir=")) {
      const value = {
        text: a.text.slice("--git-dir=".length),
        dyn: a.dyn,
        glob: a.glob,
      };
      gitDir = value;
      if (cleans && unreadableSelector(value)) ambiguous = true;
      k++;
      continue;
    }
    if (a.text === "-c" || a.text === "--namespace") {
      if (cleans) ambiguous = true;
      k += 2;
      continue;
    }
    if (a.text.startsWith("-")) {
      const next = args[k + 1];
      if (cleans && next !== undefined && !next.text.startsWith("-") && next.text !== "clean")
        ambiguous = true;
      k++;
      continue;
    }
    break;
  }
  if (
    !ambiguous &&
    cleans &&
    gitDir === undefined &&
    workTree === undefined &&
    hasCoreWorktreeRedirect(cwd, dir, env)
  )
    ambiguous = true;
  if (args[k]?.text !== "clean") {
    if (ambiguous) {
      const at = args.findIndex((arg) => arg.text === "clean");
      const targets = operands(args.slice(at + 1));
      return targets.length > 0
        ? targets.map((word) => ({
            ...word,
            refusal: "git options make the clean target unreadable",
          }))
        : [
            {
              text: "",
              dyn: false,
              glob: false,
              refusal: "git options make the clean target unreadable",
            },
          ];
    }
    return undefined;
  }
  // A gitdir's own config can name core.worktree. Without an explicit work tree,
  // the cwd is not a safe answer; an explicit literal work tree overrides it.
  if (cleans && gitDir !== undefined && workTree === undefined) ambiguous = true;
  const rest = args.slice(k + 1);
  const forcing =
    rest.some((a) => a.text === "--force" || (/^-[^-]/.test(a.text) && a.text.includes("f"))) &&
    !rest.some((a) => a.text === "-n" || a.text === "--dry-run");
  if (!forcing) return undefined;
  if (rest.some((a) => a.text.startsWith(":")))
    return [{ text: ":", dyn: false, refusal: MAGIC_PATHSPEC_REASON }];
  if (workTree?.text === "")
    return [{ text: "", dyn: false, refusal: "the clean work tree is unresolved" }];
  const base = workTree === undefined ? cwd : join(cwd, workTree);
  const targets = [...operands(rest), base ?? { text: ".", dyn: false }];
  if (ambiguous)
    return targets.map((word) => ({
      ...word,
      refusal: "git options make the clean target unreadable",
    }));
  return targets;
}
