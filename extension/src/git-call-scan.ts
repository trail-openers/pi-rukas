/** Scan shell commands for git invocations and the shell state that locates them. */

import { type ScanState, UNKNOWN_CWD, advanceScanState, state } from "./git-call-scan-state.ts";
import { commandEnvAssignments } from "./git-config-command-env.ts";
import { envSplitStringCall } from "./git-config-env-split.ts";
import {
  type ShellEnvState,
  applyShellEnvironment,
  emptyShellEnv,
  invalidateShellEnv,
  markShellEnvUnknown,
  shellEnvForCall,
} from "./git-shell-env.ts";
import { type FunctionLibrary, extractShellFunctions } from "./git-shell-functions.ts";
import { decodedBodies, execBodies } from "./headless-driver-bodies.ts";
import type { Lexed, Tok, Word } from "./write-fence-bash-lex.ts";
import { lex } from "./write-fence-bash-lex.ts";
import { simpleCommands, stripPrefix } from "./write-fence-bash-split.ts";

/**
 * Globals whose value is the next word, or sits after `=` in this one.
 *
 * `--exec-path[=<path>]` is spelled with an OPTIONAL value in git's synopsis, so it
 * gets its own arm in `gitGlobalOptionSpan` rather than a place here: with `=` it
 * carries its path and spans one word, and bare it consumes no word of its own (git
 * prints the exec dir, exits 0 and runs no subcommand). Listing it as value-taking
 * made the bare form swallow the verb and report the config write behind it as a
 * read.
 */
export const VALUE_TAKING_GLOBAL = [
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
];

/** The basename of a word (`/usr/bin/git` is `git`). */
const base = (word: string): string => word.slice(word.lastIndexOf("/") + 1);

/** A `git` invocation found inside a command, with the directories that locate it. */
export interface GitCallFound {
  /**
   * The words after `git`, verbatim, with each `-C <dir>` ALSO collected into
   * `chdir`. A git global is kept in `args` rather than removed: the classifier's
   * span counts words by position, and a word dropped here shifted every later
   * global one place left, so `git -C d -c k=v config …` read `-c`'s "value" as the
   * verb and called a config write a read. Both readers therefore see the same
   * words, and neither has to guess what the other removed.
   */
  args: Word[];
  /** Shell `cd` words followed by each git `-C <dir>`, in application order. */
  chdir: Word[];
  /**
   * Environment variables visible to this invocation: command-word assignments
   * (`GIT_DIR=… git …`, and the `env GIT_DIR=… git …` spelling), read off the RAW
   * words before the shared prefix strip took them, plus exported shell state
   * carried by the scanner. A repeated assignment keeps its last value, as the
   * shell's does. Without these the resolver reads nothing, falls back to the
   * call's own directory, and reports a write aimed at the checkout from a scratch
   * directory as a scratch write.
   */
  env: Record<string, Word>;
  /** True when any word involved is a run-time expansion the caller cannot resolve. */
  dyn: boolean;
  /** True when the command did not lex at all: the caller refuses it without inspecting it. */
  unlexable: boolean;
  /** The shell operator immediately before this simple command, if it has one. */
  preceding?: string;
}

export interface GitCallScanContext {
  /** The operator introducing the command that contains a nested shell body. */
  preceding?: string;
}

/** Apply a shell `cd` to the lexical directory list used by targetDirectory. */
function changeDirectory(words: Word[], cwd: Word[]): { cwd: Word[]; changed: boolean } {
  const prefixed = stripPrefix(words);
  const argv = prefixed.words;
  if (argv[0]?.text !== "cd") return { cwd, changed: false };
  if (prefixed.chdir.length > 0) {
    return { cwd: [...cwd, ...prefixed.chdir, UNKNOWN_CWD], changed: true };
  }
  let operand: Word | undefined;
  let invalid = false;
  for (const word of argv.slice(1)) {
    if (word.text === "-L" || word.text === "-P" || word.text === "--") continue;
    if (operand !== undefined || word.text.startsWith("-")) {
      invalid = true;
      continue;
    }
    operand = word;
  }
  if (invalid || operand === undefined || operand.text === "-") {
    return { cwd: [...cwd, UNKNOWN_CWD], changed: true };
  }
  return { cwd: [...cwd, operand], changed: true };
}

/** Whether a git global option consumes the word after it. */
function globalTakesValue(word: string): boolean {
  if (word.includes("=")) return false;
  return VALUE_TAKING_GLOBAL.includes(word);
}

/**
 * The `git` invocation one stripped word list carries.
 *
 * Words before the first option or operand that are environment assignments
 * (`GIT_DIR=… git config …`) belong to the command rather than to git's argument
 * parser, so they are recorded for the resolver and kept out of the argument list.
 * The command-WORD assignments (`GIT_DIR=… git …`, before the strip ran) are seeded
 * in by the caller, and an assignment typed after the command word overrides one
 * read before it — the shell's own last-wins rule, and the reason a later
 * `GIT_DIR=` cannot re-open a target the earlier one settled.
 * Each `-C <dir>` is collected in order — git applies them one after another, so the
 * last wins — and BOTH its words leave the arguments, where they would otherwise read
 * as the subcommand.
 *
 * Two rules the classifier's span depends on, both learned red:
 *
 * - A git global leaves in git's PAIR. Dropping `-C` but keeping its value (or the
 *   reverse) shifted every later global one place left, so
 *   `git -C d -c k=v config …` read `-c`'s "value" as the verb and called a config
 *   write a read.
 * - An assignment-looking word that is a global's VALUE is not an environment
 *   assignment. `git -c k=v config …` is a config write, but `k=v` recorded as
 *   `env["k"]` also left the list, and the same slide made the verb look like `-c`'s
 *   value. Git sends a word to the environment only while it is still consuming
 *   prefix, which means before the first option; from the first option on, a word is
 *   an operand or a global's value. So an assignment is read as an assignment only
 *   before the first option, and a value-taking global always carries its value with
 *   it. Observed red on the `-c k=v` rows, for both single and `-C`-prefixed spellings.
 */
function gitInvocation(args: Word[], assigned: Record<string, Word> = {}): GitCallFound {
  const rest: Word[] = [];
  const dirs: Word[] = [];
  const env: Record<string, Word> = { ...assigned };
  let seenOptionOrOperand = false;
  // Git accepts global options in any order, not only before the first one. Keep
  // collecting -C while the argument list is still in its global-option section.
  let globalOptions = true;
  // True when the previous word was a global that takes a value, so this word is
  // that value and git consumes it as part of the global.
  let expectingValue = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === undefined) break;
    if (!seenOptionOrOperand && !expectingValue) {
      const assign = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(a.text);
      if (assign?.[1] !== undefined && assign[2] !== undefined) {
        env[assign[1]] = { text: assign[2], dyn: a.dyn };
        continue;
      }
    }
    if (expectingValue) {
      rest.push(a);
      expectingValue = false;
      continue;
    }
    if (globalOptions && a.text === "--") {
      seenOptionOrOperand = true;
      globalOptions = false;
      rest.push(a);
      continue;
    }
    if (globalOptions && a.text === "-C") {
      const dir = args[k + 1];
      if (dir !== undefined) dirs.push(dir);
      seenOptionOrOperand = true;
      k++;
      continue;
    }
    if (globalOptions && a.text.startsWith("-C") && a.text.length > 2 && !a.text.startsWith("--")) {
      dirs.push({ text: a.text.slice(2), dyn: a.dyn });
      seenOptionOrOperand = true;
      continue;
    }
    if (globalOptions && a.text.startsWith("-") && a.text !== "-") {
      seenOptionOrOperand = true;
      rest.push(a);
      expectingValue = globalTakesValue(a.text);
      continue;
    }
    seenOptionOrOperand = true;
    globalOptions = false;
    rest.push(a);
  }
  return { args: rest, chdir: dirs, env, dyn: args.some((w) => w.dyn), unlexable: false };
}

/** Collect one simple command, returning the cwd a following command inherits. */
function collect(
  words: Word[],
  out: GitCallFound[],
  cwd: Word[],
  env: ShellEnvState,
  context: GitCallScanContext,
  functions: FunctionLibrary,
  active: Set<string>,
): { cwd: Word[]; changed: boolean; env?: ShellEnvState; envChanged?: boolean } {
  // The fail-closed rule for `env`'s split-string flag: an `env` call (`env`, `/usr/bin/env`,
  // `command env`, `\env` — whatever `stripPrefix` below walks past) carrying the flag in ANY
  // spelling is an unreadable git call, and so is one whose OPTION words hold a dynamic word
  // where the flag could have stood. The flag's operand is a command line env re-splits and
  // execs, and a scan that JUDGED that operand was wrong five times over — spaced payload,
  // glued payload, bare flag with an assignment word, a run-time-built head word, and a quote
  // pair env removes itself — each round finding a spelling whose payload read as nothing
  // while env wrote `.git/config`. Nothing here reads the payload; see
  // `git-config-env-split.ts`.
  if (envSplitStringCall(words)) {
    out.push({ args: [], chdir: [], env: {}, dyn: true, unlexable: true });
    return { cwd, changed: false };
  }
  const changed = changeDirectory(words, cwd);
  if (changed.changed) return changed;
  // The assignments are read from the words BEFORE the strip. `stripPrefix` drops
  // them (correctly, for every other guard of this family), and an assignment the
  // resolver never sees is a target the resolver never asked about.
  const assigned = commandEnvAssignments(words);
  const prefixed = stripPrefix(words);
  const argv = prefixed.words;
  const bodyCwd = [...cwd, ...prefixed.chdir];
  const head = argv[0]?.text;
  const nested = { preceding: context.preceding ?? "start" };
  if (head !== undefined && functions.has(head)) {
    if (active.has(head)) {
      out.push({ args: [], chdir: [], env: {}, dyn: true, unlexable: true });
      return { cwd, changed: false };
    }
    const body = functions.get(head);
    if (body !== undefined) {
      const functionState: {
        cwd: Word[];
        changed: boolean;
        env?: ShellEnvState;
        envChanged?: boolean;
      } = { cwd: bodyCwd, changed: false };
      out.push(
        ...scanLexed(
          body,
          bodyCwd,
          nested,
          functions,
          new Set([...active, head]),
          functionState,
          env,
        ),
      );
      return {
        cwd: functionState.cwd,
        changed: functionState.changed,
        env: functionState.env,
        envChanged: functionState.envChanged,
      };
    }
    return { cwd, changed: false };
  }
  if (head !== undefined && base(head) === "git") {
    const invocation = gitInvocation(argv.slice(1), { ...shellEnvForCall(env), ...assigned });
    invocation.chdir = [...bodyCwd, ...invocation.chdir];
    invocation.preceding = context.preceding ?? "start";
    out.push(invocation);
    return { cwd, changed: false };
  }
  if (argv.length === 0) return { cwd, changed: false };
  const texts = argv.map((w) => w.text);
  let evalState:
    | { cwd: Word[]; changed: boolean; env?: ShellEnvState; envChanged?: boolean }
    | undefined;
  for (const body of decodedBodies([texts])) {
    if (base(body.head) === "eval") {
      const stateOut = { cwd: bodyCwd, changed: false };
      out.push(...scanCommand(body.body, bodyCwd, nested, functions, active, env, stateOut));
      evalState = stateOut;
    } else {
      out.push(...scanCommand(body.body, bodyCwd, nested, functions, active, env));
    }
  }
  for (const body of execBodies([texts])) {
    out.push(
      ...scanCommand(
        body.map((t) => `'${t.replace(/'/g, "'\\''")}'`).join(" "),
        bodyCwd,
        nested,
        functions,
        active,
        env,
      ),
    );
  }
  if (evalState !== undefined) {
    return {
      cwd: evalState.cwd,
      changed: evalState.changed,
      env: evalState.env,
      envChanged: evalState.envChanged,
    };
  }
  return { cwd, changed: false };
}

/**
 * Every `git` invocation a command runs, in the order the command runs them.
 *
 * Chains (`&&`, `;`, `|`), subshells and command substitutions are split into simple
 * commands by the fence's own splitter and each is stripped to its command word;
 * shell bodies (`bash -c '…'`, `eval`, `parallel '…'`, `su -c`) and `find -exec`
 * actions are decoded and asked as commands of their own, which is the shape a
 * word-stripping scan alone misses. An `env` call carrying the split-string flag
 * (`-S`, `--split-string`, glued or abbreviated) yields one `unlexable` call whatever its
 * operand says: env re-splits it and execs the words it gets, so that operand is a command
 * line this scan does not read at all (`git-config-env-split.ts`). A command that does not
 * lex (an unterminated quote, substitution or ANSI-C string) yields one `unlexable`
 * call: the caller refuses rather than guessing its shape, because a command that will
 * not parse is not a command the guard can clear.
 *
 * Shell `cd` is part of the target resolution too. The scanner carries its lexical
 * directory through chains, keeps pipeline and subshell scopes separate, and marks
 * an unresolved `cd` (including one on the left of `||`) dynamic so the caller fails
 * closed instead of judging the command from the wrong repository.
 */
function scanLexed(
  sourceLexed: Lexed,
  inherited: Word[] = [],
  context: GitCallScanContext = {},
  inheritedFunctions: FunctionLibrary = new Map(),
  active: Set<string> = new Set(),
  stateOut?: { cwd: Word[]; changed: boolean; env?: ShellEnvState; envChanged?: boolean },
  inheritedEnv: ShellEnvState = emptyShellEnv(),
): GitCallFound[] {
  const extracted = extractShellFunctions(sourceLexed, inheritedFunctions);
  if (extracted.unreadable) {
    if (stateOut !== undefined) {
      stateOut.cwd = [UNKNOWN_CWD];
      stateOut.changed = true;
    }
    return [{ args: [], chdir: [], env: {}, dyn: true, unlexable: true }];
  }
  const lexed = extracted.lexed;
  const functions = extracted.functions;
  const found: GitCallFound[] = [];
  let changed = false;
  let environmentChanged = false;
  let current = state(inherited, inheritedEnv);
  let preceding = context.preceding ?? "start";
  const scopes: ScanState[] = [];

  const applySeparator = (separator: string): void => {
    current = advanceScanState(current, separator, scopes);
    preceding = separator;
  };

  let conditionalDepth = 0;
  const processCommand = (words: Word[]): void => {
    const control = words[0]?.text;
    if (["if", "while", "until", "for", "select", "case"].includes(control ?? "")) {
      conditionalDepth++;
    } else if (["fi", "done", "esac"].includes(control ?? "")) {
      conditionalDepth = Math.max(0, conditionalDepth - 1);
    }
    const envNames = applyShellEnvironment(current.env, words);
    if (envNames.length > 0) {
      current.envChanged = true;
      environmentChanged = true;
      if (conditionalDepth > 0) markShellEnvUnknown(current.env, envNames);
    }
    const result = collect(
      words,
      found,
      current.cwd,
      current.env,
      { preceding },
      functions,
      active,
    );
    current.cwd = result.cwd;
    if (result.env !== undefined) current.env = result.env;
    if (result.envChanged === true) {
      current.envChanged = true;
      environmentChanged = true;
      if (conditionalDepth > 0) invalidateShellEnv(current.env);
    }
    if (result.changed) {
      current.cdSinceSeparator = true;
      changed = true;
      if (conditionalDepth > 0) current.cwd = [UNKNOWN_CWD];
    }
  };

  // A substitution is expanded while its containing simple command is read, not
  // after the whole command line. Keep the tokens pending until their separator,
  // but scan each substitution at its token position with the cwd at that point.
  const pending: Tok[] = [];
  const flush = (): void => {
    if (pending.length === 0) return;
    const steps = simpleCommands(pending);
    pending.length = 0;
    for (const step of steps) {
      if (step.kind === "command") processCommand(step.simple.words);
      else applySeparator(step.text);
    }
  };
  const events = new Map<number, string[]>();
  const addEvent = (token: number | undefined, body: string): void => {
    if (token === undefined) return;
    const bodies = events.get(token) ?? [];
    bodies.push(body);
    events.set(token, bodies);
  };
  lexed.subs.forEach((body, index) => addEvent(lexed.subTokens?.[index], body));
  lexed.bodies.forEach((body, index) => addEvent(lexed.bodyTokens?.[index], body));

  for (let index = 0; index < lexed.toks.length; index++) {
    for (const body of events.get(index) ?? []) {
      found.push(...scanCommand(body, current.cwd, { preceding }, functions, active, current.env));
    }
    const token = lexed.toks[index];
    if (token === undefined) continue;
    if (
      token.kind === "word" ||
      token.text === ">" ||
      token.text === "<" ||
      token.text === "dup" ||
      token.text === "<<"
    ) {
      pending.push(token);
      continue;
    }
    flush();
    applySeparator(token.text);
  }
  flush();
  if (stateOut !== undefined) {
    stateOut.cwd = current.cwd;
    stateOut.changed = changed;
    stateOut.env = current.env;
    stateOut.envChanged = environmentChanged;
  }
  return found;
}

function scanCommand(
  command: string,
  inherited: Word[],
  context: GitCallScanContext,
  functions: FunctionLibrary,
  active: Set<string>,
  inheritedEnv: ShellEnvState = emptyShellEnv(),
  stateOut?: { cwd: Word[]; changed: boolean; env?: ShellEnvState; envChanged?: boolean },
): GitCallFound[] {
  const lexed = lex(command);
  if (lexed === undefined) {
    return [{ args: [], chdir: [], env: {}, dyn: true, unlexable: true }];
  }
  return scanLexed(lexed, inherited, context, functions, active, stateOut, inheritedEnv);
}

export function gitCalls(
  command: string,
  inherited: Word[] = [],
  context: GitCallScanContext = {},
): GitCallFound[] {
  return scanCommand(command, inherited, context, new Map(), new Set());
}
