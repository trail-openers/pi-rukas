/** Git deletion operands for the child deletion reader. */

import path from "node:path";
import { hasRegisteredWorktreeGitMarker, hasWorktreeGitMarker } from "./worktree-deletion-audit.ts";
import { type Tok, type Word, lex } from "./write-fence-bash-lex.ts";
import { commandName, isWrapper, operands } from "./write-fence-bash-split.ts";
import { MAGIC_PATHSPEC_REASON } from "./write-fence-deletion-tokens.ts";
import { expandHome, safeResolve } from "./write-fence-path.ts";

const GIT_WORK_TREE_REASON =
  "its git options do not name a removable tree the rule can judge. Name the path literally";
const GIT_REMOVE_TARGET_REASON =
  "it removes worktree paths the command does not name, so the target cannot be judged. Name each path literally";

function refusal(reason: string): Word {
  return { text: reason, refusal: reason, dyn: false };
}

function absolute(word: Word, base: string): Word {
  const expanded = expandHome(word.text);
  return {
    ...word,
    text: path.isAbsolute(expanded) ? expanded : `${base}${path.sep}${expanded}`,
  };
}

interface Invocation {
  verb: string;
  rest: Word[];
  dir: string;
  workTree?: string;
  error?: Word;
}

function selectorDirectory(base: string, word: Word): string | undefined {
  if (word.dyn || word.glob) return undefined;
  const expanded = expandHome(word.text);
  const absolute = path.isAbsolute(expanded) ? expanded : `${base}${path.sep}${expanded}`;
  return safeResolve(absolute);
}

export interface GitEnvironment {
  workTree?: Word;
  error?: Word;
}

/** Collect command-written GIT_WORK_TREE values, including export and env -S forms. */
export function gitEnvironment(command: string, inherited: NodeJS.ProcessEnv = {}): GitEnvironment {
  let workTree: Word | undefined =
    inherited.GIT_WORK_TREE === undefined
      ? undefined
      : { text: inherited.GIT_WORK_TREE, dyn: false, glob: false };
  let error: Word | undefined =
    inherited.GIT_WORK_TREE === "" ? refusal(GIT_WORK_TREE_REASON) : undefined;
  let dynamicSelector = false;
  const workTreeValues = new Set<string | undefined>([inherited.GIT_WORK_TREE]);
  const visit = (toks: readonly Tok[], nested = false): void => {
    for (const tok of toks) {
      if (tok.kind !== "word") continue;
      const word = tok.word;
      if (word.text === "GIT_WORK_TREE") dynamicSelector = true;
      if (!nested && /\s/.test(word.text)) {
        const split = lex(word.text);
        if (split && split.toks.length > 1) {
          visit(split.toks, true);
          continue;
        }
      }
      const match = /^(GIT_WORK_TREE)=(.*)$/.exec(word.text);
      if (match !== null) {
        const value = match[2] ?? "";
        workTreeValues.add(value);
        if (word.dyn || word.glob || value.includes("$") || value.includes("`"))
          error = refusal(GIT_WORK_TREE_REASON);
        else
          workTree = {
            text: value,
            dyn: word.dyn,
            glob: word.glob,
          };
      }
    }
  };
  const visitSub = (sub: string, depth = 0): void => {
    if (depth > 8) return;
    const nested = lex(sub);
    if (!nested) return;
    visit(nested.toks, true);
    for (const inner of nested.subs) visitSub(inner, depth + 1);
  };
  const parsed = lex(command);
  if (parsed) {
    visit(parsed.toks);
    for (const sub of parsed.subs) visitSub(sub);
  }
  // A substitution runs at its own point in the shell, not at the end of the
  // line. If selectors can give it different trees, there is no single safe
  // environment for the reader to judge it with.
  if (error === undefined && (parsed?.subs.length ?? 0) > 0 && workTreeValues.size > 1)
    error = refusal(GIT_WORK_TREE_REASON);
  if (dynamicSelector && error === undefined) error = refusal(GIT_WORK_TREE_REASON);
  return {
    ...(workTree === undefined ? {} : { workTree }),
    ...(error === undefined ? {} : { error }),
  };
}

export interface GitEnvironmentUpdate {
  env: GitEnvironment;
  persist: GitEnvironment;
}

/** The selector environment of one simple command, plus assignments that persist to later commands. */
export function gitEnvironmentForWords(
  words: readonly Word[],
  inherited: GitEnvironment = {},
): GitEnvironmentUpdate {
  let env: GitEnvironment = { ...inherited };
  // Assignment-only segments must not erase an earlier ambiguous selector;
  // a command-prefix assignment still applies to its own command alone.
  let persist: GitEnvironment = { ...inherited };
  let assignmentOnly = true;
  const assign = (word: Word, value: string): void => {
    if (word.dyn || word.glob || value.includes("$") || value.includes("`") || value === "") {
      env = { error: refusal(GIT_WORK_TREE_REASON) };
      return;
    }
    env = { workTree: { text: value, dyn: word.dyn, glob: word.glob } };
  };
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as Word;
    const text = word.text;
    const match = /^(GIT_WORK_TREE)=(.*)$/.exec(text);
    if (match !== null) {
      assign(word, match[2] ?? "");
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(text)) continue;
    if (text === "export" || text === "readonly" || text === "declare") {
      for (const item of words.slice(i + 1)) {
        const itemMatch = /^(GIT_WORK_TREE)=(.*)$/.exec(item.text);
        if (itemMatch !== null) assign(item, itemMatch[2] ?? "");
        else if (item.text === "GIT_WORK_TREE" && env.workTree === undefined)
          env = { error: refusal(GIT_WORK_TREE_REASON) };
      }
      return { env, persist: inherited.error === undefined ? env : inherited };
    }
    if (text === "read") {
      if (words.slice(i + 1).some((item) => item.text === "GIT_WORK_TREE"))
        env = { error: refusal(GIT_WORK_TREE_REASON) };
      return { env, persist: inherited.error === undefined ? env : inherited };
    }
    if (isWrapper(commandName(text))) {
      assignmentOnly = false;
      continue;
    }
    if (text.startsWith("-")) continue;
    assignmentOnly = false;
    break;
  }
  if (assignmentOnly) persist = inherited.error === undefined ? env : inherited;
  return { env, persist };
}

/** Split git's global options from its verb, retaining the directory git runs in. */
function invocation(args: readonly Word[], dir: string, environment: GitEnvironment): Invocation {
  let current = dir;
  let workTree: string | undefined;
  const environmentWorkTree = environment.workTree;
  const result = (verb: string, rest: Word[]): Invocation => {
    let selected = workTree;
    if (selected === undefined && environmentWorkTree !== undefined) {
      const resolved = selectorDirectory(current, environmentWorkTree);
      if (resolved === undefined)
        return { verb: "", rest: [], dir: current, error: refusal(GIT_WORK_TREE_REASON) };
      selected = resolved;
    }
    return {
      verb,
      rest,
      dir: current,
      ...(selected === undefined ? {} : { workTree: selected }),
    };
  };
  let index = 0;
  while (index < args.length) {
    const word = args[index] as Word;
    const text = word.text;
    if (text === "-C" || text === "--git-dir" || text === "--work-tree") {
      const value = args[index + 1];
      if (value === undefined || value.dyn || value.glob)
        return {
          verb: "",
          rest: [],
          dir: current,
          error: refusal(GIT_WORK_TREE_REASON),
        };
      const resolved = selectorDirectory(current, value);
      if (resolved === undefined)
        return {
          verb: "",
          rest: [],
          dir: current,
          error: refusal(GIT_WORK_TREE_REASON),
        };
      if (text === "-C") current = resolved;
      else if (text === "--work-tree") workTree = resolved;
      index += 2;
      continue;
    }
    if (text.startsWith("-C") && text.length > 2) {
      if (word.dyn || word.glob)
        return {
          verb: "",
          rest: [],
          dir: current,
          error: refusal(GIT_WORK_TREE_REASON),
        };
      const resolved = selectorDirectory(current, { ...word, text: text.slice(2) });
      if (resolved === undefined)
        return {
          verb: "",
          rest: [],
          dir: current,
          error: refusal(GIT_WORK_TREE_REASON),
        };
      current = resolved;
      index++;
      continue;
    }
    if (text.startsWith("--git-dir=") || text.startsWith("--work-tree=")) {
      if (word.dyn || word.glob)
        return {
          verb: "",
          rest: [],
          dir: current,
          error: refusal(GIT_WORK_TREE_REASON),
        };
      const value = text.slice(text.indexOf("=") + 1);
      if (text.startsWith("--work-tree=")) {
        const resolved = selectorDirectory(current, { ...word, text: value });
        if (resolved === undefined)
          return {
            verb: "",
            rest: [],
            dir: current,
            error: refusal(GIT_WORK_TREE_REASON),
          };
        workTree = resolved;
      }
      index++;
      continue;
    }
    if (text === "-c" || text === "--namespace") {
      if (args[index + 1] === undefined)
        return {
          verb: "",
          rest: [],
          dir: current,
          error: refusal(GIT_WORK_TREE_REASON),
        };
      index += 2;
      continue;
    }
    if (text === "--no-pager" || text === "--paginate" || text === "--no-optional-locks") {
      index++;
      continue;
    }
    if (text.startsWith("-"))
      return {
        verb: "",
        rest: [],
        dir: current,
        error: refusal(GIT_WORK_TREE_REASON),
      };
    return result(text, args.slice(index + 1));
  }
  return result("", []);
}

/** The trees a forcing `git clean` removes, as absolute lexical paths. */
function cleanTrees(inv: Invocation): Word[] {
  const rest = inv.rest;
  const forcing =
    rest.some(
      (word) => word.text === "--force" || (/^-[^-]/.test(word.text) && word.text.includes("f")),
    ) && !rest.some((word) => word.text === "-n" || word.text === "--dry-run");
  if (!forcing) return [];
  if (rest.some((word) => word.text.startsWith(":"))) return [refusal(MAGIC_PATHSPEC_REASON)];
  const base = inv.workTree ?? inv.dir;
  const paths = operands(rest);
  return [absolute({ text: ".", dyn: false }, base), ...paths.map((word) => absolute(word, base))];
}

/** The paths `git worktree remove` names, as absolute lexical paths. */
function worktreeRemovals(inv: Invocation): Word[] {
  if (inv.verb !== "worktree" || inv.rest[0]?.text !== "remove") return [];
  const args = inv.rest.slice(1);
  if (args.some((word) => word.text === "-n" || word.text === "--dry-run")) return [];
  const paths = operands(args);
  if (paths.length === 0) return [refusal(GIT_REMOVE_TARGET_REASON)];
  const base = inv.workTree ?? inv.dir;
  return paths.map((word) => {
    const expanded = expandHome(word.text);
    const direct = absolute(word, base);
    // git prefers a directly named registered worktree, then a registered
    // worktree with that basename under .worktrees; an ordinary directory or a
    // stale .git marker does not mask the latter.
    const directPath = path.resolve(base, expanded);
    const conventional = path.join(base, ".worktrees", expanded);
    if (
      !path.isAbsolute(expanded) &&
      expanded !== "" &&
      expanded !== "." &&
      expanded !== ".." &&
      !expanded.includes("/") &&
      !hasRegisteredWorktreeGitMarker(directPath, base) &&
      hasWorktreeGitMarker(conventional)
    )
      return { ...word, text: conventional };
    return direct;
  });
}

/** Every deletion position named by one git simple command. */
export function gitDeletionWords(
  args: readonly Word[],
  dir: string,
  environment?: GitEnvironment,
): Word[] {
  const inv = invocation(args, dir, environment ?? { workTree: undefined });
  if (inv.error !== undefined) return [inv.error];
  const removes =
    inv.verb === "clean" || (inv.verb === "worktree" && inv.rest[0]?.text === "remove");
  if (removes && environment?.error !== undefined) return [environment.error];
  if (inv.verb === "clean") return cleanTrees(inv);
  return worktreeRemovals(inv);
}
