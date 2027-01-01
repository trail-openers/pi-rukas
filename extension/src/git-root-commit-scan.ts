/** Git calls plus the shell directory and environment visible at each call. */

import { commandEnvAssignments } from "./git-config-command-env.ts";
import { envSplitStringCall } from "./git-config-env-split.ts";
import { type GitCallFound, gitInvocation } from "./git-config-write-classify.ts";
import {
  type ScanContext,
  UNKNOWN,
  applyEnvironment,
  clone,
  commandShape,
  initial,
  markChainUnknown,
} from "./git-root-commit-state.ts";
import { type FunctionLibrary, extractShellFunctions } from "./git-shell-functions.ts";
import { bodyCarryingHead, decodedBodies, execBodies } from "./headless-driver-bodies.ts";
import { isEnvChdirLongOption } from "./write-fence-bash-env.ts";
import type { Lexed, Tok, Word } from "./write-fence-bash-lex.ts";
import { expandHomeWord, lex } from "./write-fence-bash-lex.ts";
import {
  ASSIGNMENT,
  KEYWORDS,
  commandName,
  isWrapper,
  simpleCommands,
  stripPrefix,
} from "./write-fence-bash-split.ts";

export interface RootGitCall extends GitCallFound {
  preceding?: string;
  /** The branch change may not have run, or may run in another shell. */
  speculative?: boolean;
}

interface ScanResult {
  calls: RootGitCall[];
  context: ScanContext;
}

const TARGET_WORDS = new Set([
  "add",
  "stage",
  "commit",
  "branch",
  "checkout",
  "switch",
  "update-ref",
]);

function unreadable(): RootGitCall[] {
  return [{ args: [], chdir: [], env: {}, dyn: true, unlexable: true }];
}

function changeDirectory(words: Word[], context: ScanContext): ScanContext | undefined {
  const prefixed = stripPrefix(words);
  // Only a literal shell builtin changes this shell's cwd. A wrapper such as
  // sudo/env/time can run cd in a child, and wrapper options can hide the real
  // operand; do not turn that into a definite parent-directory change.
  if (prefixed.words[0]?.text !== "cd") return undefined;
  const next = clone(context);
  const cdAt = words.findIndex((word) => word.text === "cd");
  const wrapped =
    cdAt > 0 &&
    words
      .slice(0, cdAt)
      .some((word) => isWrapper(commandName(word.text)) || commandName(word.text) === "time");
  if (wrapped || cdAt < 0) {
    next.chdir.push(UNKNOWN);
    next.uncertain = true;
    return next;
  }
  next.chdir.push(...prefixed.chdir);
  let operand: Word | undefined;
  for (const word of prefixed.words.slice(1)) {
    if (["-L", "-P", "--"].includes(word.text)) continue;
    if (operand !== undefined || word.text.startsWith("-")) {
      next.chdir.push(UNKNOWN);
      next.uncertain = true;
      return next;
    }
    operand = word;
  }
  if (operand === undefined || operand.text === "-") {
    next.chdir.push(UNKNOWN);
    next.uncertain = true;
  } else {
    next.chdir.push(operand);
  }
  return next;
}

function ambiguousGitWrapper(words: Word[]): boolean {
  const gitIndex = words.findIndex((word) => commandName(word.text) === "git");
  if (gitIndex < 0) return false;
  const first = words.find((word) => !ASSIGNMENT.test(word.text));
  if (first === undefined || (!KEYWORDS.has(first.text) && !isWrapper(commandName(first.text))))
    return false;
  const prefix = words.slice(0, gitIndex);
  const special = new Set(["sudo", "doas", "chroot", "unshare", "nsenter"]);
  const specialIndex = prefix.findIndex((word) => special.has(commandName(word.text)));
  if (specialIndex < 0) return false;
  const directoryOption = (word: Word): boolean =>
    ["-C", "--chdir", "-D", "-w", "--wd"].includes(word.text) ||
    word.text.startsWith("--chdir=") ||
    word.text.startsWith("--wd=") ||
    (word.text.startsWith("-D") && word.text.length > 2) ||
    (word.text.startsWith("-C") && word.text.length > 2) ||
    (word.text.startsWith("-w") && word.text.length > 2);
  if (prefix.some((word) => directoryOption(word) || ASSIGNMENT.test(word.text))) return true;
  return commandName(prefix[specialIndex]?.text ?? "") === "chroot" && specialIndex + 1 < gitIndex;
}

function namedCoproc(words: Word[]): boolean {
  let index = words.findIndex((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word.text));
  while (index >= 0 && index < words.length) {
    const head = words[index]?.text;
    if (head === "coproc") {
      const rest = words.slice(index + 1);
      return rest.length > 1 && commandName(rest[0]?.text ?? "") !== "git";
    }
    if (head === "time") {
      index++;
      while (words[index]?.text === "-p" || words[index]?.text === "--") index++;
      continue;
    }
    if (["command", "builtin", "exec", "oo"].includes(head ?? "")) {
      index++;
      continue;
    }
    return false;
  }
  return false;
}

function environmentForCall(words: Word[], context: ScanContext): Record<string, Word> {
  const first = words.findIndex((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word.text));
  const runners = ["command", "builtin", "exec", "oo"];
  let envAt = first;
  // Only a runner whose operand is env (possibly through another runner) is
  // transparent here. `command GIT_DIR=…` is not an env assignment prefix.
  while (envAt >= 0 && runners.includes(commandName(words[envAt]?.text ?? ""))) {
    const next = commandName(words[envAt + 1]?.text ?? "");
    if (next === "env") {
      envAt++;
      break;
    }
    if (!runners.includes(next)) {
      envAt = -1;
      break;
    }
    envAt++;
  }
  if (envAt < 0 || commandName(words[envAt]?.text ?? "") !== "env") {
    return { ...context.env, ...commandEnvAssignments(words) };
  }
  const env = { ...context.env };
  for (let i = 0; i < envAt; i++) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(words[i]?.text ?? "");
    if (match?.[1] !== undefined && match[2] !== undefined) {
      env[match[1]] = {
        text: match[2],
        dyn: words[i]?.dyn === true,
        glob: words[i]?.glob,
      };
    }
  }
  for (let i = envAt + 1; i < words.length; i++) {
    const word = words[i];
    if (word === undefined) break;
    const text = word.text;
    if (text === "-i" || text === "--ignore-environment") {
      for (const key of Object.keys(env)) delete env[key];
      continue;
    }
    if (text === "-u" || text === "--unset") {
      const name = words[i + 1]?.text;
      if (name !== undefined) delete env[name];
      i++;
      continue;
    }
    if (text.startsWith("--unset=")) {
      delete env[text.slice("--unset=".length)];
      continue;
    }
    if (text.startsWith("-u") && text.length > 2) {
      delete env[text.slice(2)];
      continue;
    }
    if (text === "-C" || isEnvChdirLongOption(text)) {
      if (!text.includes("=")) i++;
      continue;
    }
    if (text.startsWith("-C") && text.length > 2) continue;
    if (text === "--") continue;
    if (text.startsWith("-")) {
      for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) env[name] = UNKNOWN;
      continue;
    }
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(text);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      env[match[1]] = { text: match[2], dyn: word.dyn, glob: word.glob };
      continue;
    }
    break;
  }
  return env;
}

function expandHomeWords(words: Word[], context: ScanContext): Word[] {
  const home = context.env.HOME;
  return words.map((word) => {
    if (word.homeTemplate === undefined) return word;
    const expanded = expandHomeWord(word, home === undefined || home.dyn ? undefined : home.text);
    return { ...expanded, homeTemplate: undefined };
  });
}

function scanLexed(
  input: Lexed,
  inherited: ScanContext,
  depth: number,
  inheritedFunctions: FunctionLibrary,
  active: Set<string>,
): ScanResult {
  if (depth > 8) return { calls: unreadable(), context: inherited };
  const extracted = extractShellFunctions(input, inheritedFunctions);
  if (extracted.unreadable) return { calls: unreadable(), context: inherited };
  const source = extracted.lexed;
  const functions = extracted.functions;
  const definitions = new Map<number, (typeof extracted.definitions)[number]>();
  for (const definition of extracted.definitions) definitions.set(definition.token, definition);
  const calls: RootGitCall[] = [];
  let context = clone(inherited);
  const scopes: ScanContext[] = [];
  let preceding = context.preceding;
  let commandStart = clone(context);
  let pipelineBase: ScanContext | undefined;
  let inPipeline = false;
  let conditionalDepth = 0;
  let subshellDepth = 0;

  const process = (rawWords: Word[]): void => {
    const words = expandHomeWords(rawWords, context);
    if (ambiguousGitWrapper(words) || namedCoproc(words)) {
      calls.push(...unreadable());
      return;
    }
    commandStart = clone(context);
    context.preceding = preceding;
    const previousStatus = context.lastStatus;
    const shape = commandShape(words);
    const sideEffect = shape.sideEffect || (shape.head !== undefined && functions.has(shape.head));
    context.lastStatus = shape.status;
    context.lastSideEffect = sideEffect;
    if (context.preceding === "&&" && previousStatus !== "success" && sideEffect) {
      // The preceding command may have failed, so this cd/export may be
      // skipped. Do not let its new state clear a protected earlier state.
      context.chdir.push(UNKNOWN);
      context.uncertain = true;
      context.chainUncertain = true;
    }
    const control = words.find((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word.text))?.text;
    if (["if", "while", "until", "for", "select", "case"].includes(control ?? ""))
      conditionalDepth++;
    else if (["fi", "done", "esac"].includes(control ?? ""))
      conditionalDepth = Math.max(0, conditionalDepth - 1);
    applyEnvironment(words, context);
    const changed = changeDirectory(words, context);
    if (changed !== undefined) {
      if (conditionalDepth > 0) {
        changed.chdir.push(UNKNOWN);
        changed.uncertain = true;
      }
      context = changed;
      return;
    }
    if (envSplitStringCall(words)) {
      calls.push(...unreadable());
      return;
    }
    const assigned = environmentForCall(words, context);
    const prefixed = stripPrefix(words);
    const argv = prefixed.words;
    const head = argv[0]?.text;
    const xargsAt = words.findIndex((word) => commandName(word.text) === "xargs");
    const gitAt = words.findIndex((word) => commandName(word.text) === "git");
    if (xargsAt >= 0 && gitAt > xargsAt && head !== undefined && commandName(head) === "git") {
      // xargs appends its input as argv. A bare `xargs git` can therefore turn
      // input such as `add -A` into a protected write that the visible argv
      // does not contain.
      calls.push(...unreadable());
      return;
    }
    const bodyContext = clone(context);
    bodyContext.chdir.push(...prefixed.chdir);
    if (argv[0] !== undefined && (argv[0].dyn || argv[0].glob === true)) {
      calls.push(...unreadable());
      return;
    }
    if (head !== undefined && functions.has(head)) {
      if (active.has(head)) {
        calls.push(...unreadable());
        return;
      }
      const body = functions.get(head);
      if (body !== undefined) {
        const nested = scanLexed(
          body,
          bodyContext,
          depth + 1,
          functions,
          new Set([...active, head]),
        );
        calls.push(...nested.calls);
        context = nested.context;
      }
      return;
    }
    if (head !== undefined && commandName(head) === "git") {
      const call: RootGitCall = gitInvocation(argv.slice(1), assigned);
      call.chdir = [...bodyContext.chdir, ...call.chdir];
      call.preceding = preceding;
      if (conditionalDepth > 0 || subshellDepth > 0) call.speculative = true;
      if (context.uncertain) call.chdir.push(UNKNOWN);
      calls.push(call);
      return;
    }
    if (head === "alias" && textsIncludeTarget(argv)) {
      calls.push(...unreadable());
      return;
    }
    if (argv.length === 0) return;
    const texts = argv.map((word) => word.text);
    for (const body of decodedBodies([texts])) {
      const nestedFunctions = commandName(body.head) === "eval" ? functions : new Map(functions);
      const nested = scanCommand(body.body, bodyContext, depth + 1, nestedFunctions, active);
      calls.push(...nested.calls);
      if (commandName(body.head) === "eval") context = nested.context;
    }
    for (const body of execBodies([texts])) {
      const nested = scanCommand(
        body.map((word) => `'${word.replace(/'/g, "'\\''")}'`).join(" "),
        bodyContext,
        depth + 1,
        new Map(functions),
        active,
      );
      calls.push(...nested.calls);
    }
  };

  const applySeparator = (separator: string): void => {
    if (separator === "&&" && context.lastStatus === "unknown" && context.lastSideEffect)
      context.chainUncertain = true;
    if (
      (separator === "(" || separator === "&" || separator === "|" || separator === "|&") &&
      context.chainUncertain
    ) {
      markChainUnknown(context);
      commandStart = clone(context);
      pipelineBase = clone(context);
    }
    if (separator === "(") {
      scopes.push(clone(context));
      context = clone(context);
      context.chainUncertain = false;
      context.lastStatus = "unknown";
      context.lastSideEffect = false;
      subshellDepth++;
    } else if (separator === ")") {
      context = scopes.pop() ?? {
        ...clone(context),
        chdir: [...context.chdir, UNKNOWN],
      };
      subshellDepth = Math.max(0, subshellDepth - 1);
    } else if (separator === "&") {
      context = clone(commandStart);
      context.chainUncertain = false;
      context.lastStatus = "unknown";
      context.lastSideEffect = false;
    } else if (separator === "|" || separator === "|&") {
      pipelineBase ??= clone(commandStart);
      context = clone(pipelineBase);
      context.chainUncertain = false;
      context.lastStatus = "unknown";
      context.lastSideEffect = false;
      inPipeline = true;
    } else {
      if (inPipeline && pipelineBase !== undefined) context = clone(pipelineBase);
      if (separator === "||") {
        context.chdir.push(UNKNOWN);
        context.uncertain = true;
        context.chainUncertain = false;
      }
      if ((separator === ";" || separator === "\n") && context.chainUncertain)
        markChainUnknown(context);
      pipelineBase = undefined;
      inPipeline = false;
    }
    preceding = separator;
    context.preceding = separator;
  };

  const pending: Tok[] = [];
  const flush = (): void => {
    const steps = simpleCommands(pending);
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      if (step?.kind === "command") {
        const firstCall = calls.length;
        process(step.simple.words);
        const next = steps[index + 1];
        if (
          next?.kind === "sep" &&
          (next.text === "&" || next.text === "|" || next.text === "|&")
        ) {
          for (const call of calls.slice(firstCall)) call.speculative = true;
        }
      } else if (step !== undefined) {
        applySeparator(step.text);
      }
    }
    pending.length = 0;
  };
  const substitutions = new Map<number, string[]>();
  const heredocs = new Map<number, string[]>();
  const addEvent = (map: Map<number, string[]>, token: number | undefined, body: string): void => {
    if (token === undefined) return;
    const bodies = map.get(token) ?? [];
    bodies.push(body);
    map.set(token, bodies);
  };
  source.subs.forEach((body, index) => addEvent(substitutions, source.subTokens?.[index], body));
  source.bodies.forEach((body, index) => addEvent(heredocs, source.bodyTokens?.[index], body));

  for (let index = 0; index < source.toks.length; index++) {
    const definition = definitions.get(index);
    if (definition !== undefined) functions.set(definition.name, definition.body);
    for (const body of substitutions.get(index) ?? []) {
      calls.push(...scanCommand(body, clone(context), depth + 1, new Map(functions), active).calls);
    }
    for (const body of heredocs.get(index) ?? []) {
      const words = pending.flatMap((item) => (item.kind === "word" ? [item.word] : []));
      const head = stripPrefix(words).words[0]?.text;
      if (head !== undefined && bodyCarryingHead(head)) {
        calls.push(
          ...scanCommand(body, clone(context), depth + 1, new Map(functions), active).calls,
        );
      }
    }
    const token = source.toks[index];
    if (token === undefined) continue;
    if (
      token.kind === "word" ||
      token.text === ">" ||
      token.text === "<" ||
      token.text === "dup" ||
      token.text === "<<"
    ) {
      pending.push(token);
    } else {
      flush();
      applySeparator(token.text);
    }
  }
  flush();
  if (context.chainUncertain) markChainUnknown(context);
  return { calls, context };
}

function textsIncludeTarget(words: Word[]): boolean {
  return words.some((word) => word.text === "git" || TARGET_WORDS.has(word.text));
}

function scanCommand(
  command: string,
  inherited: ScanContext,
  depth: number,
  functions: FunctionLibrary,
  active: Set<string>,
): ScanResult {
  const lexed = lex(command);
  if (lexed === undefined) return { calls: unreadable(), context: inherited };
  return scanLexed(lexed, inherited, depth, functions, active);
}

/** Scan a bash command without losing cd, wrapper, substitution, or environment state. */
export function rootGitCalls(command: string, ambient: NodeJS.ProcessEnv = {}): RootGitCall[] {
  return scanCommand(command, initial(ambient), 0, new Map(), new Set()).calls;
}
