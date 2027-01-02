/**
 * write-fence-reviewer-git — the ref-moving git boundary for read-only children.
 *
 * The reviewer write fence already owns bash lexing and the child-to-driver
 * refusal log. This module adds only the git half: which invocation moves a ref,
 * and the first such invocation in a command line. It deliberately does not
 * try to be a shell; it walks the same lexer/splitter as the write fence and
 * recursively reads literal command bodies and substitutions.
 */

import type { Word } from "./write-fence-bash-lex.ts";
import { lex } from "./write-fence-bash-lex.ts";
import {
  ASSIGNMENT,
  commandName,
  isWrapper,
  optionValues,
  simpleCommands,
  stripPrefix,
} from "./write-fence-bash-split.ts";
import { embeddedBody } from "./write-fence-bash-writers.ts";
import { interpreterBody, interpreterFlags } from "./write-fence-interpreter-flags.ts";
import { gitCall, movesRef } from "./write-fence-reviewer-git-verbs.ts";

/** The log's fixed, non-path token for a reviewer ref-mutation attempt. */
export const REVIEWER_REF_MOVE_LOG_TOKEN = "(ref move)";

/** The boundary shared by the child-facing refusal and the driver record. */
export const REVIEWER_REF_MOVE_REASON =
  "reviewer roles may not move git refs; use read-only git or report the need to the PM";

/** One refused ref-moving invocation, with the full command retained as evidence. */
export interface ReviewerRefMoveHit {
  token: typeof REVIEWER_REF_MOVE_LOG_TOKEN;
  /** Child-facing text: the command and the boundary, using production vocabulary. */
  reason: string;
  /** The public log reason names the verb, not message/path operands. */
  logReason: string;
  command: string;
  subcommand: string;
}

function refusal(command: string, subcommand: string, git = true): ReviewerRefMoveHit {
  const logBoundary = git
    ? `${REVIEWER_REF_MOVE_REASON}. Offending git subcommand: \`${subcommand}\`.`
    : `${REVIEWER_REF_MOVE_REASON}. The command body could not be read, so the ref-moving boundary cannot be judged.`;
  return {
    token: REVIEWER_REF_MOVE_LOG_TOKEN,
    reason: git
      ? `${logBoundary} Offending command: \`${command}\`.`
      : `${REVIEWER_REF_MOVE_REASON}. Offending command: \`${command}\`.`,
    logReason: logBoundary,
    command,
    subcommand,
  };
}

function opaqueRefusal(command: string, subcommand: string): ReviewerRefMoveHit {
  return refusal(command, subcommand, false);
}

/** The simple commands a `find` will execute, up to each `;` or `+` terminator. */
function execClauses(args: Word[]): Word[][] {
  const clauses: Word[][] = [];
  let at = 0;
  while (at < args.length) {
    if (!["-exec", "-execdir", "-ok", "-okdir"].includes(args[at]?.text ?? "")) {
      at++;
      continue;
    }
    const start = at + 1;
    let end = start;
    while (end < args.length && ![";", "+"].includes(args[end]?.text ?? "")) end++;
    clauses.push(args.slice(start, end));
    at = end < args.length ? end + 1 : end;
  }
  return clauses;
}

function continuesFindExpression(raw: Word[]): boolean {
  const first = raw[0]?.text ?? "";
  return first !== "" && first !== "-" && /^[-(]/.test(first);
}

function findHasOpenExec(args: Word[]): boolean {
  let at = 0;
  while (at < args.length) {
    if (!["-exec", "-execdir", "-ok", "-okdir"].includes(args[at]?.text ?? "")) {
      at++;
      continue;
    }
    let end = at + 1;
    while (end < args.length && ![";", "+"].includes(args[end]?.text ?? "")) end++;
    if (end === args.length) return true;
    at = end + 1;
  }
  return false;
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const OWNED_NESTED = new Set(["git", "eval", "find", ...SHELLS]);

function hasShellC(args: Word[]): boolean {
  return args.some((arg) => /^-[A-Za-z]*c[A-Za-z]*$/.test(arg.text));
}

function hasInterpreterFlag(name: string, args: Word[]): boolean {
  const flags = interpreterFlags(name);
  return (
    flags?.some((flag) =>
      args.some((arg) => arg.text === flag || arg.text.startsWith(`${flag}=`)),
    ) ?? false
  );
}

function readsStdinProgram(name: string, args: Word[], heredoc = false): boolean {
  if (SHELLS.has(name)) return !hasShellC(args);
  if (interpreterFlags(name) === undefined) return false;
  if (interpreterBody(args, interpreterFlags(name) ?? []) !== undefined) return false;
  if (hasInterpreterFlag(name, args) || heredoc) return true;
  return args.length === 0 || args.some((arg) => arg.text === "-");
}

/** A wrapper can hide its operand behind options the generic strip does not know. */
function wrapperCandidate(raw: Word[]): Word[] | undefined {
  const first = raw.find((word) => !ASSIGNMENT.test(word.text));
  if (first === undefined || !isWrapper(commandName(first.text))) return undefined;
  for (let k = raw.indexOf(first) + 1; k < raw.length; k++) {
    const name = commandName(raw[k]?.text ?? "");
    if (OWNED_NESTED.has(name) || interpreterFlags(name) !== undefined) return raw.slice(k);
  }
  return undefined;
}

function rawCommandName(raw: Word[]): string {
  let { words } = stripPrefix(raw);
  if (commandName(words[0]?.text ?? "") === "oo") words = words.slice(1);
  return commandName(words[0]?.text ?? "");
}

/** Inspect one already-lexed simple command, returning the first ref move. */
function inspectStripped(
  raw: Word[],
  rootCommand: string,
  seen: Set<string>,
): ReviewerRefMoveHit | undefined {
  let { words } = stripPrefix(raw);
  if (commandName(words[0]?.text ?? "") === "oo") words = words.slice(1);
  const first = words[0];
  if (first === undefined) return undefined;
  // A dynamic command word can expand to git after this walker has looked at
  // it. There is no safe literal subcommand to judge, so fail closed.
  if (first.dyn) return opaqueRefusal(rootCommand, commandName(first.text) || "dynamic");
  const name = commandName(first.text);
  const args = words.slice(1);
  if (name === "git") {
    const call = gitCall(words);
    if (call !== undefined && movesRef(call)) return refusal(rootCommand, call.subcommand);
  }
  const body = embeddedBody(name, args);
  if (body !== undefined) {
    if (body.dyn) return opaqueRefusal(rootCommand, name);
    const hit = walk(body.text, rootCommand, seen);
    if (hit !== undefined) return hit;
  } else if (SHELLS.has(name) && hasShellC(args)) {
    return opaqueRefusal(rootCommand, name);
  }
  const flags = interpreterFlags(name);
  if (flags !== undefined) {
    const body = interpreterBody(args, flags);
    if (body !== undefined) {
      if (body.dyn) return opaqueRefusal(rootCommand, name);
      const hit = walkInterpreter(body.text, rootCommand, seen);
      if (hit !== undefined) return hit;
    } else if (hasInterpreterFlag(name, args)) {
      return opaqueRefusal(rootCommand, name);
    }
  }
  if (name === "find") {
    for (const clause of execClauses(args)) {
      const hit = inspectWords(clause, rootCommand, seen);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

function inspectWords(
  raw: Word[],
  rootCommand: string,
  seen: Set<string>,
): ReviewerRefMoveHit | undefined {
  const hit = inspectStripped(raw, rootCommand, seen);
  if (hit !== undefined) return hit;
  const candidate = wrapperCandidate(raw);
  if (candidate !== undefined) return inspectStripped(candidate, rootCommand, seen);
  return undefined;
}

/** String literals inside an interpreter body are commands when the runtime evaluates them. */
function quotedBodies(text: string): string[] {
  const out: string[] = [];
  let quote: string | undefined;
  let start = 0;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (quote !== undefined) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) {
        out.push(text.slice(start, i));
        quote = undefined;
      }
    } else if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      start = i + 1;
    }
  }
  return out;
}

/** Read a literal interpreter body, where git may be nested in a subprocess call. */
function opaqueInterpreterExecution(body: string): boolean {
  if (/atob|base64|decode|unescape|fromcharcode/i.test(body)) return true;
  if (/\b(?:eval|Function)\b/.test(body)) return true;
  // A subprocess command assembled from a variable, template or concatenation
  // is not a literal command body the walker can judge.
  return /\$[A-Za-z_(]|`|\+|\bprocess\.|\bargv\b/.test(body);
}

function walkInterpreter(
  body: string,
  rootCommand: string,
  seen: Set<string>,
): ReviewerRefMoveHit | undefined {
  if (seen.has(body)) return undefined;
  const direct = walk(body, rootCommand, new Set(seen));
  if (direct !== undefined) return direct;
  seen.add(body);
  const lexed = lex(body);
  if (lexed === undefined) {
    return body.includes("git") ? opaqueRefusal(rootCommand, "git") : undefined;
  }
  // A subprocess API executes a command string or an argv array. Do not treat
  // an ordinary log string as a command merely because it mentions git.
  const executes =
    /\b(?:exec(?:Sync|File|FileSync)?|spawn(?:Sync)?|system|popen|subprocess|child_process|eval|Function)\b/.test(
      body,
    );
  if (!executes) return undefined;
  if (opaqueInterpreterExecution(body)) return opaqueRefusal(rootCommand, "git");
  const literals = quotedBodies(body);
  for (const literal of literals) {
    if (!literal.includes("git")) continue;
    const hit = walk(literal, rootCommand, seen);
    if (hit !== undefined) return hit;
  }
  for (let i = 0; i < literals.length; i++) {
    const literal = literals[i] ?? "";
    if (commandName(literal) !== "git") continue;
    const words = literals.slice(i, i + 16).map((text) => ({ text, dyn: false }));
    const call = gitCall(words);
    if (call !== undefined && movesRef(call)) return refusal(rootCommand, call.subcommand);
  }
  return undefined;
}

/** Whether this simple command reads its program from stdin rather than a file. */
function commandReadsStdin(raw: Word[], heredoc = false): boolean {
  let { words } = stripPrefix(raw);
  if (commandName(words[0]?.text ?? "") === "oo") words = words.slice(1);
  const first = words[0];
  if (first === undefined) return false;
  return readsStdinProgram(commandName(first.text), words.slice(1), heredoc);
}

const MAX_NESTING = 32;

/** Walk one command string and every literal nested command body. */
function walk(
  command: string,
  rootCommand: string,
  seen: Set<string>,
  depth = 0,
): ReviewerRefMoveHit | undefined {
  // Re-lexing every nested substitution suffix is quadratic. Beyond a small
  // bounded depth, a literal git or dynamic command word fails closed; a
  // nesting-only read-only command can stand down without scanning the suffix.
  if (depth > MAX_NESTING) {
    return command.includes("git") || /\$[A-Za-z_]/.test(command)
      ? opaqueRefusal(rootCommand, "git")
      : undefined;
  }
  if (seen.has(command)) return undefined;
  seen.add(command);
  const lexed = lex(command);
  if (lexed === undefined) {
    // A malformed command containing git is not a reason to let it run. `git`
    // is present in that command, so the refusal never invents a token.
    return command.includes("git") ? opaqueRefusal(rootCommand, "git") : undefined;
  }
  let piped = false;
  let readsProgram = false;
  let readsInterpreter = false;
  let openFind: Word[] | undefined;
  for (const step of simpleCommands(lexed.toks)) {
    if (step.kind !== "command") {
      if (step.text !== ";") openFind = undefined;
      piped = step.text === "|" || step.text === "|&";
      continue;
    }
    const raw = step.simple.words;
    if (openFind !== undefined) {
      if (continuesFindExpression(raw)) {
        // The shell consumed the unescaped `;`; put a terminator back between
        // find clauses so the next `-exec` is not swallowed into the first
        // command's arguments.
        if (findHasOpenExec(openFind)) openFind.push({ text: ";", dyn: false });
        openFind.push(...raw);
        piped = false;
        for (const clause of execClauses(openFind)) {
          const hit = inspectWords(clause, rootCommand, seen);
          if (hit !== undefined) return hit;
        }
        continue;
      }
      openFind = undefined;
    }
    if (piped && commandReadsStdin(raw, lexed.bodies.length > 0))
      return opaqueRefusal(rootCommand, rawCommandName(raw) || "sh");
    piped = false;
    const envBody = optionValues(raw.slice(1), ["-S", "--split-string"])[0];
    if (commandName(raw[0]?.text ?? "") === "env" && envBody !== undefined) {
      if (envBody.dyn) return opaqueRefusal(rootCommand, commandName(raw[0]?.text ?? ""));
      const hit = walk(envBody.text, rootCommand, seen, depth + 1);
      if (hit !== undefined) return hit;
    }
    const hit = inspectWords(raw, rootCommand, seen);
    if (hit !== undefined) return hit;
    let findWords = stripPrefix(raw).words;
    if (commandName(findWords[0]?.text ?? "") === "oo") findWords = findWords.slice(1);
    if (rawCommandName(raw) === "find" && findHasOpenExec(findWords.slice(1))) {
      openFind = findWords.slice(1);
    }
    if (commandReadsStdin(raw, lexed.bodies.length > 0)) {
      readsProgram = true;
      if (interpreterFlags(rawCommandName(raw)) !== undefined) readsInterpreter = true;
    }
  }
  for (const sub of lexed.subs) {
    const hit = walk(sub, rootCommand, seen, depth + 1);
    if (hit !== undefined) return hit;
  }
  for (const sub of lexed.backtickSubs ?? []) {
    const hit = walk(sub, rootCommand, seen, depth + 1);
    if (hit !== undefined) return hit;
  }
  // A shell/interpreter reading a heredoc executes its body. A heredoc given
  // to `cat` or another data consumer is data and stays unread here.
  if (readsProgram) {
    for (const body of lexed.bodies) {
      const hit = readsInterpreter
        ? walkInterpreter(body, rootCommand, seen)
        : walk(body, rootCommand, seen, depth + 1);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

/** Strip only the single-substitution `echo $(…)` wrapper shape, without
 * re-lexing each suffix. Other nested forms keep the bounded walker below. */
function unwrapNestedEcho(command: string): string {
  let start = 0;
  let end = command.length;
  while (command.startsWith("echo $(", start) && command[end - 1] === ")") {
    start += 7;
    end--;
  }
  return command.slice(start, end);
}

/** The first ref-moving git invocation in a bash command, if any. */
export function firstReviewerRefMove(command: string): ReviewerRefMoveHit | undefined {
  return walk(unwrapNestedEcho(command), command, new Set());
}
