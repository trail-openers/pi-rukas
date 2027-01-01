/** Shell environment state that affects the repository a later git call resolves. */

import { GIT_LOCATION_VARS } from "./git-env.ts";
import type { Word } from "./write-fence-bash-lex.ts";
import { ASSIGNMENT, KEYWORDS } from "./write-fence-bash-split.ts";

export interface ShellEnvState {
  values: Record<string, Word>;
  unknown: Set<string>;
}

const UNKNOWN_WORD: Word = { text: "", dyn: true };
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function emptyShellEnv(): ShellEnvState {
  return { values: {}, unknown: new Set() };
}

export function cloneShellEnv(state: ShellEnvState): ShellEnvState {
  return { values: { ...state.values }, unknown: new Set(state.unknown) };
}

/** The environment a git child inherits, with unreadable exports kept fail-closed. */
export function shellEnvForCall(state: ShellEnvState): Record<string, Word> {
  const values = { ...state.values };
  for (const name of state.unknown) values[name] = { ...UNKNOWN_WORD };
  if ([...state.unknown].some((name) => name.startsWith("GIT_CONFIG_"))) {
    // An unreadable config export can define an alias; make the root-commit
    // classifier refuse instead of treating the alias as absent.
    values.GIT_CONFIG_PARAMETERS = { text: "alias.", dyn: true };
  }
  return values;
}

/** Mark names whose values cannot be established after a conditional or failed branch. */
export function markShellEnvUnknown(state: ShellEnvState, names: Iterable<string>): void {
  for (const name of names) {
    state.unknown.add(name);
    delete state.values[name];
  }
}

/** Invalidate every location and config variable after an unreadable export. */
export function invalidateShellEnv(state: ShellEnvState): void {
  markShellEnvUnknown(state, [...GIT_LOCATION_VARS, "GIT_CONFIG_PARAMETERS"]);
}

function assignment(word: Word): { name: string; value: string } | undefined {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(word.text);
  return match?.[1] === undefined || match[2] === undefined
    ? undefined
    : { name: match[1], value: match[2] };
}

function unreadable(state: ShellEnvState, names: Set<string>): void {
  for (const name of GIT_LOCATION_VARS) names.add(name);
  names.add("GIT_CONFIG_PARAMETERS");
  markShellEnvUnknown(state, names);
}

/**
 * Apply an `export`, `unset`, or a standalone assignment to the persistent
 * shell environment. Command-local assignments before `git` are not persistent
 * and are deliberately ignored here; the scanner delivers those separately.
 * Returns the names whose state changed.
 */
export function applyShellEnvironment(state: ShellEnvState, words: Word[]): string[] {
  let index = 0;
  while (
    index < words.length &&
    (ASSIGNMENT.test(words[index]?.text ?? "") || KEYWORDS.has(words[index]?.text ?? ""))
  ) {
    index++;
  }
  const head = words[index]?.text;
  const changed = new Set<string>();
  if (head === undefined) {
    // A standalone assignment changes an already exported variable, but does
    // not export a new one. Assignments before an actual command are local.
    for (let i = 0; i < index; i++) {
      const word = words[i];
      const item = word === undefined ? undefined : assignment(word);
      if (item === undefined) continue;
      if (state.values[item.name] === undefined && !state.unknown.has(item.name)) continue;
      state.values[item.name] = { text: item.value, dyn: word?.dyn === true, glob: word?.glob };
      state.unknown.delete(item.name);
      changed.add(item.name);
    }
    return [...changed];
  }
  if (head !== "export" && head !== "unset") return [];

  let unexport = false;
  for (let i = index + 1; i < words.length; i++) {
    const word = words[i];
    if (word === undefined) continue;
    if (word.text === "--") continue;
    if (word.text === "-n" || word.text === "--no-export") {
      unexport = true;
      continue;
    }
    if (word.text.startsWith("-")) {
      if (head === "export" && (word.text === "-p" || word.text === "--names")) continue;
      unreadable(state, changed);
      continue;
    }
    const item = assignment(word);
    if (item !== undefined) {
      if (head === "export" && !unexport) {
        state.values[item.name] = { text: item.value, dyn: word.dyn, glob: word.glob };
        state.unknown.delete(item.name);
      } else {
        delete state.values[item.name];
        state.unknown.delete(item.name);
      }
      changed.add(item.name);
      continue;
    }
    if (!NAME.test(word.text) || word.dyn || word.glob === true) {
      unreadable(state, changed);
      continue;
    }
    if (head === "export" && !unexport) {
      // Exporting an already exported value keeps it known. Otherwise the
      // shell variable may have been assigned without export, so its value is
      // not available to this scanner.
      if (state.values[word.text] === undefined) state.unknown.add(word.text);
    } else {
      delete state.values[word.text];
      state.unknown.delete(word.text);
    }
    changed.add(word.text);
  }
  return [...changed];
}
