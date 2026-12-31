/** The path operands of a forcing `git clean`, for the child deletion reader. */

import type { Word } from "./write-fence-bash-lex.ts";
import { operands } from "./write-fence-bash-split.ts";
import { MAGIC_PATHSPEC_REASON } from "./write-fence-deletion-tokens.ts";

/**
 * The trees a forcing `git clean` would remove, or undefined when the command is not
 * one. A forcing clean (`-f`/`--force`, never `-n`) is judged by the tree it removes
 * in — the last `-C`/`--work-tree` it names, or the directory the command runs in —
 * which is what makes `git clean -fdx` under the shared temp root a deletion rather
 * than a git command (#2200 D1), AND by every PATH OPERAND after the verb: `git clean
 * -fdx <dir>` removes that pathspec's tree wherever it sits, and `git clean -fdx ..`
 * removes the parent of the directory it runs in. A clean with no operand is still
 * judged by its base (`base ?? "."`), which is the no-path case. A forcing clean carrying
 * a MAGIC PATHSPEC (`:/`, `:(top)…`) is refused, because git takes those pathspecs from the
 * repository top, so no directory this reader can name is the tree it removes.
 */
export function gitCleanTrees(args: Word[], env: Record<string, Word> = {}): Word[] | undefined {
  let cwd: Word | undefined;
  let workTree: Word | undefined = env.GIT_WORK_TREE;
  let k = 0;
  const cleans = args.some((arg) => arg.text === "clean");
  let ambiguous =
    cleans && (env.GIT_CONFIG_COUNT !== undefined || env.GIT_CONFIG_PARAMETERS !== undefined);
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
  const rest = args.slice(k + 1);
  const forcing =
    rest.some((a) => a.text === "--force" || (/^-[^-]/.test(a.text) && a.text.includes("f"))) &&
    !rest.some((a) => a.text === "-n" || a.text === "--dry-run");
  if (!forcing) return undefined;
  // A magic pathspec (`:/`, `:(top)…`, `:(literal)/abs`) is resolved by git from the top of the
  // worktree, not from the directory the command runs in, so no reading of it here can name the
  // tree it removes — the forcing case is refused on the operand rather than judged on a guess.
  if (rest.some((a) => a.text.startsWith(":"))) {
    return [{ text: ":", dyn: false, refusal: MAGIC_PATHSPEC_REASON }];
  }
  if (workTree?.text === "")
    return [{ text: "", dyn: false, refusal: "the clean work tree is unresolved" }];
  // --git-dir selects the object database, not the work tree. A selected work tree is
  // composed with -C; otherwise the clean is anchored to the command's cwd.
  const base = workTree === undefined ? cwd : join(cwd, workTree);
  const targets = [...operands(rest), base ?? { text: ".", dyn: false }];
  if (ambiguous)
    return targets.map((word) => ({
      ...word,
      refusal: "git options make the clean target unreadable",
    }));
  return targets;
}
