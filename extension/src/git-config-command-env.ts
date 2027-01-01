/**
 * git-config-command-env — the environment assignments a simple command carries
 * on its own command word (#2880).
 *
 * `GIT_DIR=<checkout>/.git git config user.name x` is the shared-config write the
 * guard exists to refuse, and it is the ONE write form whose target lives OUTSIDE
 * git's argument list: the assignment sits before the command word, where the
 * shell — not git — reads it. The shared strip that every bash guard of this
 * family uses (`stripPrefix` in `write-fence-bash-split.ts`) removes those words
 * before any reader sees them, which is correct for a write-root or deletion rule
 * (an assignment is not a path) and fatal for a target question: the resolver then
 * reads an empty `call.env`, falls back to the call's own directory, and answers
 * that a write aimed at the checkout from a scratch directory targets the scratch
 * directory. A refusal that comes from the fallback reads exactly like a refusal
 * that came from the assignment, so only the ARM the assignment opens — a verified
 * repository outside the set, which is the one write this guard must ALLOW — is
 * observably wrong.
 *
 * The fix lives here rather than in the shared strip, because the strip's
 * behaviour is load-bearing for four other guards. This module reads the leading
 * words off the RAW simple-command words — the same list `stripPrefix` was handed,
 * before anything was taken from it — and keeps each assignment's own `dyn` flag so
 * the caller can refuse a `GIT_DIR` whose value came from a variable or a
 * substitution instead of guessing at it.
 *
 * ## What counts as an assignment, and where the scan stops
 *
 * - Leading words are assignments for as long as they look like one
 *   (`NAME=…`, the same test the shared strip uses). The shell assigns them to the
 *   command's own environment and the scan continues through KEYWORDS (`if`,
 *   `while`, `!`, `time`, …) which precede a command without being one.
 * - `env` continues the scan through its OWN assignments (it sets the environment
 *   of the program it runs, so `env GIT_DIR=… git …` is the same write), but its
 *   OPTIONS do not: a `env -i GIT_DIR=… git …` runs with a cleared environment
 *   before the assignment is applied, so what the assignment would have said is
 *   unknown and it is reported dynamic — refused, never reasoned about.
 * - `env -S …` / `env --split-string …`, in any spelling, stop the scan where the flag is
 *   MET, and no assignment is read from the words behind it. env re-splits its operand and
 *   execs the words it gets — the whole command line, options and assignments alike — so
 *   the words after the flag are not the words the shell wrote, and an `NAME=` word among
 *   them is indistinguishable from an option cluster. An `env` call carrying the flag whose
 *   words mention `git` is refused outright by the fail-closed rule in
 *   `git-config-env-split.ts` (used by `gitCalls`) rather than resolved, so nothing here
 *   ever has to read a word env re-tokenised.
 * - Every other wrapper (`sudo`, `nice`, `timeout`, …) stops the scan: `sudo`
 *   resets the environment by policy, so an assignment before it is not reliably
 *   the command's own.
 * - A repeated assignment is git's own last-wins rule; the later word overwrites
 *   the earlier one.
 */

import { envSplitStringCall, isSplitStringFlag } from "./git-config-env-split.ts";
import type { Word } from "./write-fence-bash-lex.ts";
import {
  ASSIGNMENT,
  KEYWORDS,
  commandName,
  isWrapper,
  stripPrefix,
  wrapperArgCount,
} from "./write-fence-bash-split.ts";

/** A `NAME=value` assignment read off the front of a simple command. */
export interface CommandAssignment {
  name: string;
  word: Word;
}

/** The `NAME=` part of an assignment word, or `undefined` when it is a plain word. */
function assignmentName(text: string): string | undefined {
  if (!ASSIGNMENT.test(text)) return undefined;
  return /^[A-Za-z_][A-Za-z0-9_]*(?==)/.exec(text)?.[0].replace(/=$/, "");
}

/**
 * Every leading assignment of one simple command, in the order the command wrote
 * them. The caller folds them left to right, so a repeated name keeps its LAST
 * value — which is what the shell hands the process.
 */
export function leadingAssignments(words: readonly Word[]): CommandAssignment[] {
  const out: CommandAssignment[] = [];
  // An `env` whose own options were passed makes every assignment after it
  // unknowable: `-i` clears the environment and `-u` removes named entries, and
  // git — like the shell — applies the command's own assignments AFTER `env` has
  // set up its environment, so a `GIT_DIR=` written after an `-i` really IS in
  // force and must never be mistaken for "no assignment was written". `stripPrefix`
  // consumes those options (and any value they take) to reach the command behind
  // them, so the scan follows that walk and marks whatever it walked past rather
  // than reading a word the shell may not have read at all.
  let envOptionsSeen = false;
  let sawEnv = false;
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (w === undefined) break;
    const name = assignmentName(w.text);
    if (name !== undefined) {
      out.push({
        name,
        word: envOptionsSeen
          ? UNKNOWABLE_ASSIGNMENT
          : { text: w.text.slice(name.length + 1), dyn: w.dyn, glob: w.glob },
      });
      continue;
    }
    if (w.text.startsWith("-")) {
      // An option of `env` itself. Before any `env` word this is the command's own
      // option (`git -C …`), which ends the assignment prefix. A split-string flag ends
      // the scan wherever it is met: the words behind it are env's operand, re-tokenised
      // by env and not words the shell wrote.
      if (!sawEnv) break;
      if (isSplitStringFlag(w.text)) break;
      envOptionsSeen = true;
      if (ENV_VALUED_OPTIONS.includes(w.text) && words[k + 1] !== undefined) k++;
      continue;
    }
    if (KEYWORDS.has(w.text)) continue;
    if (w.text === "env") {
      sawEnv = true;
      continue;
    }
    // The command word, or a wrapper other than `env` (`sudo`, `nice`, `timeout`,
    // …) which resets the environment by policy: what an assignment before it said
    // is not reliably the command's own, so the scan stops and the resolver judges
    // the call by its directory as it always has.
    break;
  }
  return out;
}

/** `env` options that take a separate word (`VALUE_OPTIONS.env`) — the walk consumes their value. */
const ENV_VALUED_OPTIONS = ["-u", "--unset", "-S", "--split-string"];

/**
 * The marker the resolver reads as UNRESOLVED: a value that is never a directory,
 * so an `env` whose own options were passed makes the write's target a question no
 * answer settles.
 *
 * The alternative — reporting no assignment at all — is a fail-OPEN. The resolver
 * then falls back to the call's own directory, and a write from a scratch directory
 * is judged by the scratch directory rather than by the repository the command
 * named: `env -i GIT_DIR=<checkout>/.git git config user.name x` came back
 * VERIFIED-REPOSITORY-OUTSIDE-SET and ALLOWED, and git — which applies `env`'s own
 * `-i` before the command's assignments, exactly as the shell does — wrote the
 * checkout's config. A word no path can equal is the only shape that cannot be
 * mistaken for a resolution.
 */
export const UNKNOWABLE_ASSIGNMENT: CommandAssignment["word"] = {
  text: "",
  dyn: true,
  glob: false,
};

/**
 * The assignments folded into the map the resolver reads: the variable name to the
 * word that named its value. A later assignment to the same name wins, exactly as a
 * later shell assignment wins.
 */
export function commandEnvAssignments(words: readonly Word[]): Record<string, Word> {
  const env: Record<string, Word> = {};
  for (const { name, word } of leadingAssignments(words)) env[name] = word;
  return env;
}

/** The assignments and command words after following the wrappers a simple command uses. */
export function commandPrefixThroughWrappers(words: readonly Word[]): {
  assignments: CommandAssignment[];
  words: Word[];
  unreadable: boolean;
} {
  let rest = [...words];
  const assignments: CommandAssignment[] = [];
  let unreadable = false;
  for (;;) {
    unreadable ||= envSplitStringCall(rest);
    assignments.push(...leadingAssignments(rest));
    const stripped = stripPrefix(rest).words;
    const first = rest[0];
    if (first === undefined || !isWrapper(commandName(first.text))) {
      // An assignment before another wrapper can make the simple strip finish
      // before it reaches a later env. Read that env suffix too, but only when
      // it leads to the same command; an env argument is not a new command.
      for (let i = 1; i < rest.length; i++) {
        if (commandName(rest[i]?.text ?? "") !== "env") continue;
        const suffix = rest.slice(i);
        const candidate = stripPrefix(suffix).words;
        if (
          candidate.length !== stripped.length ||
          candidate.some((word, j) => word.text !== stripped[j]?.text)
        )
          continue;
        assignments.push(...leadingAssignments(suffix));
        unreadable ||= envSplitStringCall(suffix);
      }
      return { assignments, words: stripped, unreadable };
    }
    const count = 1 + wrapperArgCount(commandName(first.text), rest.slice(1), []);
    if (count >= rest.length) return { assignments, words: [], unreadable: true };
    rest = rest.slice(count);
  }
}

/**
 * The environment a deletion command actually receives, including env's
 * `-u`/`--unset` and `-i` operations. The write-fence assignment reader is
 * deliberately conservative about env options; deletion must instead distinguish
 * an unset selector from a stale inherited one.
 */
export function commandEnvironmentForDeletion(
  words: readonly Word[],
  inherited: Record<string, Word> = {},
): Record<string, Word> {
  const env: Record<string, Word> = { ...inherited };
  let rest = [...words];
  const unreadable = (): Record<string, Word> => ({
    ...env,
    GIT_DIR: UNKNOWABLE_ASSIGNMENT,
    GIT_WORK_TREE: UNKNOWABLE_ASSIGNMENT,
  });
  for (;;) {
    const first = rest[0];
    if (first === undefined) return env;
    const assigned = assignmentName(first.text);
    if (assigned !== undefined) {
      env[assigned] = {
        text: first.text.slice(assigned.length + 1),
        dyn: first.dyn,
        glob: first.glob,
      };
      rest = rest.slice(1);
      continue;
    }
    if (KEYWORDS.has(first.text)) {
      rest = rest.slice(1);
      continue;
    }
    const name = commandName(first.text);
    if (name !== "env") {
      if (!isWrapper(name)) return env;
      const count = 1 + wrapperArgCount(name, rest.slice(1), []);
      if (count >= rest.length) return unreadable();
      rest = rest.slice(count);
      continue;
    }
    rest = rest.slice(1);
    while (rest[0] !== undefined) {
      const word = rest[0];
      const envAssignment = assignmentName(word.text);
      if (envAssignment !== undefined) {
        env[envAssignment] = {
          text: word.text.slice(envAssignment.length + 1),
          dyn: word.dyn,
          glob: word.glob,
        };
        rest = rest.slice(1);
        continue;
      }
      if (word.text === "--") {
        rest = rest.slice(1);
        break;
      }
      if (word.text === "-u" || word.text === "--unset") {
        const variable = rest[1]?.text;
        if (variable === undefined) return unreadable();
        delete env[variable];
        rest = rest.slice(2);
        continue;
      }
      if (word.text.startsWith("--unset=")) {
        delete env[word.text.slice("--unset=".length)];
        rest = rest.slice(1);
        continue;
      }
      if (word.text.startsWith("-u") && word.text.length > 2) {
        delete env[word.text.slice(2)];
        rest = rest.slice(1);
        continue;
      }
      if (word.text === "-i" || word.text === "--ignore-environment") {
        for (const key of Object.keys(env)) delete env[key];
        rest = rest.slice(1);
        continue;
      }
      if (word.text === "-C" || word.text === "--chdir") {
        if (rest[1] === undefined) return unreadable();
        rest = rest.slice(2);
        continue;
      }
      if (
        word.text.startsWith("--chdir=") ||
        (word.text.startsWith("-C") && word.text.length > 2)
      ) {
        rest = rest.slice(1);
        continue;
      }
      if (isSplitStringFlag(word.text) || word.dyn) return unreadable();
      if (word.text.startsWith("-")) {
        if (["-f", "--file", "-a", "--argv0"].includes(word.text)) {
          if (rest[1] === undefined) return unreadable();
          rest = rest.slice(2);
          continue;
        }
        if (["-0", "--null", "-v", "--debug"].includes(word.text)) {
          rest = rest.slice(1);
          continue;
        }
        return unreadable();
      }
      break;
    }
  }
}
