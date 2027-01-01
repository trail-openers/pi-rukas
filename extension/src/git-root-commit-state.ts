/** Shell state used to locate git calls in the protected-checkout guard. */

import type { Word } from "./write-fence-bash-lex.ts";
import { ASSIGNMENT, stripPrefix } from "./write-fence-bash-split.ts";

export interface ScanContext {
  chdir: Word[];
  env: Record<string, Word>;
  preceding: string;
  uncertain: boolean;
  /** An && chain may have stopped before a later command changed the shell state. */
  chainUncertain: boolean;
  lastStatus: "success" | "failure" | "unknown";
  lastSideEffect: boolean;
}

export const UNKNOWN: Word = { text: "", dyn: true };

export function clone(context: ScanContext): ScanContext {
  return {
    chdir: [...context.chdir],
    env: { ...context.env },
    preceding: context.preceding,
    uncertain: context.uncertain,
    chainUncertain: context.chainUncertain,
    lastStatus: context.lastStatus,
    lastSideEffect: context.lastSideEffect,
  };
}

export function initial(ambient: NodeJS.ProcessEnv = {}): ScanContext {
  const env: Record<string, Word> = {};
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_CONFIG_GLOBAL"]) {
    const value = ambient[name];
    if (value !== undefined) env[name] = { text: value, dyn: false, glob: false };
  }
  if (ambient.HOME !== undefined) env.HOME = { text: ambient.HOME, dyn: false, glob: false };
  return {
    chdir: [],
    env,
    preceding: "start",
    uncertain: false,
    chainUncertain: false,
    lastStatus: "unknown",
    lastSideEffect: false,
  };
}

export function markChainUnknown(context: ScanContext): void {
  context.chdir.push(UNKNOWN);
  context.uncertain = true;
  context.chainUncertain = false;
}

export function commandShape(words: Word[]): {
  status: ScanContext["lastStatus"];
  sideEffect: boolean;
  head?: string;
} {
  const first = words.find((word) => !ASSIGNMENT.test(word.text));
  const control = first?.text ?? "";
  const prefixed = stripPrefix(words);
  const head = prefixed.words[0]?.text;
  const negated = control === "!";
  const conditional = [
    "if",
    "while",
    "until",
    "for",
    "select",
    "case",
    "then",
    "else",
    "elif",
    "do",
    "{",
    "}",
  ].includes(control);
  const status: ScanContext["lastStatus"] =
    !negated && !conditional && head === "true"
      ? "success"
      : !negated && !conditional && head === "false"
        ? "failure"
        : "unknown";
  const sideEffect =
    head === "cd" ||
    head === "export" ||
    head === "unset" ||
    head === "eval" ||
    head === "source" ||
    head === "." ||
    (head === undefined && words.some((word) => ASSIGNMENT.test(word.text)));
  return { status, sideEffect, head };
}

const STATE_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_CONFIG_GLOBAL",
  "HOME",
] as const;

function markLocationsUnknown(context: ScanContext): void {
  for (const name of STATE_VARS) context.env[name] = UNKNOWN;
}

/** Apply the shell environment visible to a subsequent git invocation. */
export function applyEnvironment(words: Word[], context: ScanContext): void {
  const stripped = stripPrefix(words).words;
  const head = stripped[0]?.text;
  if (head === undefined) {
    // A plain assignment changes an already-exported variable; it does not
    // export a new one. Keep the exported state in context.env, but do not
    // invent a variable that was only assigned without export.
    const assignments = words.filter((word) => ASSIGNMENT.test(word.text));
    for (const word of assignments) {
      const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(word.text);
      if (match?.[1] === undefined || match[2] === undefined) continue;
      if (context.env[match[1]] !== undefined) {
        context.env[match[1]] = {
          text: match[2],
          dyn: word.dyn,
          glob: word.glob,
        };
      }
    }
    if (assignments.length > 0 && assignments.length !== words.length)
      markLocationsUnknown(context);
    return;
  }
  if (["declare", "typeset", "readonly", "local", "read", "printf"].includes(head)) {
    if (
      words.some(
        (word) =>
          word.dyn ||
          word.glob === true ||
          STATE_VARS.some((name) => word.text === name || word.text.startsWith(`${name}=`)),
      )
    )
      markLocationsUnknown(context);
    return;
  }
  if (
    head === "set" &&
    (words.some((word) => word.dyn || word.glob === true) ||
      words.some((word) => word.text === "allexport" || /^[-+][A-Za-z]*a/.test(word.text)))
  ) {
    markLocationsUnknown(context);
    return;
  }
  if (head !== "export" && head !== "unset") return;
  for (const word of stripped.slice(1)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(word.text);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      if (head === "export") {
        context.env[match[1]] = {
          text: match[2],
          dyn: word.dyn,
          glob: word.glob,
        };
      } else {
        delete context.env[match[1]];
      }
      continue;
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(word.text) || word.dyn || word.glob === true) {
      markLocationsUnknown(context);
      continue;
    }
    if (head === "unset") delete context.env[word.text];
    else if (context.env[word.text] === undefined) context.env[word.text] = UNKNOWN;
  }
}
