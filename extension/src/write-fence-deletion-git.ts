/** The path operands of `git worktree remove`, for the child deletion reader. */

import type { Word } from "./write-fence-bash-lex.ts";
import { operands } from "./write-fence-bash-split.ts";

const GIT_ENV = new Set(["GIT_DIR", "GIT_WORK_TREE", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"]);
const SAFE_GLOBAL_OPTIONS = new Set([
  "--no-pager",
  "--no-replace-objects",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
]);
const UNREADABLE = "git options or environment make the worktree removal target unreadable";

function refusal(text = ""): Word {
  return { text, dyn: false, glob: false, refusal: UNREADABLE };
}

function join(base: Word | undefined, value: Word): Word {
  if (base === undefined || value.text.startsWith("/")) return value;
  return {
    text: `${base.text}/${value.text}`,
    dyn: base.dyn || value.dyn,
    glob: base.glob || value.glob,
  };
}

function unreadable(words: Word[]): Word[] {
  return words.length > 0 ? words.map((word) => ({ ...word, refusal: UNREADABLE })) : [refusal()];
}

/**
 * Read only the unambiguous git spellings. Selectors such as GIT_DIR, GIT_WORK_TREE,
 * core.worktree and unknown global options can change which repository or relative
 * path git uses; refusing those is safer than guessing and failing open.
 */
export function gitWorktreeRemovals(args: Word[], env: Record<string, Word> = {}): Word[] {
  const at = args.findIndex((arg, i) => arg.text === "worktree" && args[i + 1]?.text === "remove");
  if (at < 0) return [];
  const targets = operands(args.slice(at + 2));

  let cwd: Word | undefined;
  let selectors = false;
  for (let k = 0; k < at; k++) {
    const arg = args[k];
    if (arg === undefined) continue;
    if (arg.text === "-C") {
      const value = args[k + 1];
      if (value === undefined) selectors = true;
      else cwd = join(cwd, value);
      k++;
      continue;
    }
    if (arg.text.startsWith("-C") && arg.text.length > 2) {
      cwd = join(cwd, {
        text: arg.text.slice(2),
        dyn: arg.dyn,
        glob: arg.glob,
      });
      continue;
    }
    if (SAFE_GLOBAL_OPTIONS.has(arg.text)) continue;
    selectors = true;
  }
  const resolved = targets.map((word) => join(cwd, word));
  if (Object.keys(env).some((name) => GIT_ENV.has(name)) || selectors || targets.length === 0)
    return unreadable(resolved);
  return resolved;
}
