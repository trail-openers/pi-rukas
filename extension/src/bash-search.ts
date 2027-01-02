/**
 * bash-search — the Pi-free reader for searches a child bash command starts.
 *
 * The hook in search-guard.ts owns the roots and the refusal. This module owns
 * only the shell reading: it finds grep/rg-like searches, recursive directory
 * walkers, and the commands run by find -exec and xargs, with the directory in
 * effect at each simple command. It is deliberately a guardrail, not a shell:
 * a script run by path or a search assembled by another interpreter is outside
 * its vocabulary. No Pi or trace import belongs here.
 */

import path from "node:path";
import { type ParsedArgs, execAction, findArgs, grepArgs, pathArgs } from "./bash-search-args.ts";
import { commandPrefix, envSplit, envSplitPrefix, shellBody } from "./bash-search-bodies.ts";
import {
  changesDirectoryEnvironment,
  directoryOf,
  substitutionStep,
} from "./bash-search-directory.ts";
import {
  type PipelineInput,
  type PipelineStep,
  emptyPipeline,
  updatePipeline,
} from "./bash-search-pipeline.ts";
import { ownedSearchWords } from "./bash-search-wrappers.ts";
import { type Word, lex } from "./write-fence-bash-lex.ts";
import {
  commandName,
  operands,
  simpleCommands,
  withoutPlaceholder,
} from "./write-fence-bash-split.ts";
import { homeDir } from "./write-fence-path.ts";

/** The command family owned by the search rule, including its recursive grep forms. */
export const SEARCH_COMMANDS = [
  "grep -r",
  "grep -R",
  "grep --recursive",
  "rg",
  "ag",
  "ack",
  "sift",
  "find",
  "tree",
  "du",
  "ls -R",
] as const;

const SEARCH_NAMES = new Set(["grep", "rg", "ag", "ack", "sift", "find", "tree", "du", "ls"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const OWNED_COMMANDS = new Set([
  ...SEARCH_NAMES,
  "cd",
  "pushd",
  "popd",
  ...SHELLS,
  "eval",
  "script",
]);
const FIND_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const MAX_DEPTH = 4;

/** One search invocation, ready for the hook's root and secret-name judgement. */
export interface SearchCall {
  name: string;
  /** All words of the simple command, including wrappers, for the secret-name rule. */
  words: Word[];
  /** The command's arguments after wrappers were stripped. */
  args: Word[];
  /** Explicit search roots; an empty list means the command's own directory. */
  roots: Word[];
  /** The directory the simple command runs in, or undefined after an unknown cd. */
  dir: string | undefined;
  /** Whether the command recursively walks its roots. */
  recursive: boolean;
  /** Whether traversal follows nested symbolic links. */
  followsSymlinks: boolean;
  /** Whether this command produces paths for a following pipe. */
  producer: boolean;
}

/** The result of reading one command string. */
export interface SearchRead {
  parsed: boolean;
  calls: SearchCall[];
}

type Dir = string | undefined;

interface ParseContext {
  inheritedRoots?: Word[];
  previous?: SearchCall;
  previousWords?: Word[];
  piped?: boolean;
  pipeline?: PipelineInput;
  /** Here-string input words, retained for the secret-name rule but not argv parsing. */
  extraWords?: Word[];
}

/** Preserve wrapper words when a nested body becomes the command being judged. */
function withCommandWords(read: SearchRead, words: Word[]): SearchRead {
  return {
    parsed: read.parsed,
    calls: read.calls.map((call) => ({ ...call, words: [...words, ...call.words] })),
  };
}

/** Whether an unresolved wrapper could be hiding one of the owned commands. */
function hasPotentialSearch(words: Word[]): boolean {
  return words.some((word) => word.dyn || OWNED_COMMANDS.has(commandName(word.text)));
}

/** Read a command string, following shell bodies and command substitutions. */
export function readSearchCommands(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  depth = 0,
): SearchRead {
  if (depth > MAX_DEPTH) return { parsed: false, calls: [] };
  const lexed = lex(command, homeDir(env));
  if (!lexed) return { parsed: false, calls: [] };
  const calls: SearchCall[] = [];
  let parsed = true;
  let here: Dir = cwd;
  let base: Dir = cwd;
  let piped = false;
  let directoryUncertain = false;
  let orBranch = false;
  let previous: SearchCall | undefined;
  let producer: SearchCall | undefined;
  let previousWords: Word[] = [];
  let openFind: SearchCall | undefined;
  let lastStep: PipelineStep | undefined;
  const pipeline = emptyPipeline();
  const shellDirs = new Set<string>();
  const scopes: Array<{ here: Dir; base: Dir; piped: boolean; directoryUncertain: boolean }> = [];

  const add = (read: SearchRead): void => {
    parsed &&= read.parsed;
    calls.push(...read.calls);
  };

  for (const [stepIndex, step] of simpleCommands(lexed.toks).entries()) {
    if (step.kind === "sep") {
      if (step.text !== "|" && step.text !== "|&") {
        previousWords = [];
        producer = undefined;
        lastStep = undefined;
        Object.assign(pipeline, emptyPipeline());
      }
      if (step.text !== ";") openFind = undefined;
      if (step.text === "(") {
        scopes.push({ here, base, piped, directoryUncertain });
        base = here;
        piped = false;
        orBranch = false;
        previous = undefined;
      } else if (step.text === ")") {
        const saved = scopes.pop();
        if (saved) ({ here, base, piped, directoryUncertain } = saved);
        orBranch = false;
        previous = undefined;
      } else if (step.text === "|" || step.text === "|&") {
        here = directoryUncertain ? undefined : base;
        orBranch = false;
        piped = true;
      } else {
        if (piped || step.text === "&") here = directoryUncertain ? undefined : base;
        if (step.text === "||") {
          if (here !== base) directoryUncertain = true;
          orBranch = true;
        } else orBranch = false;
        if (directoryUncertain) here = undefined;
        base = here;
        piped = false;
        previous = undefined;
      }
      continue;
    }

    const rawWords = step.simple.words;
    const extraWords = step.simple.hereStrings ?? [];
    if (changesDirectoryEnvironment(rawWords)) parsed = false;
    const priorWords = previousWords;
    previousWords = piped
      ? [...previousWords, ...rawWords, ...extraWords]
      : [...rawWords, ...extraWords];
    const owned = ownedSearchWords(rawWords);
    const words = owned.words;
    if (owned.unresolved && hasPotentialSearch(rawWords)) parsed = false;
    let cmdDir = here;
    for (const chdir of owned.chdir) cmdDir = directoryOf(chdir, cmdDir, env);
    if (piped && lastStep !== undefined) updatePipeline(pipeline, lastStep);
    lastStep = {
      name: commandName(words[0]?.text ?? ""),
      args: words.slice(1),
      dir: cmdDir,
    };
    for (let i = 0; i < lexed.subs.length; i++) {
      const token = lexed.subTokens?.[i];
      if (token === undefined || substitutionStep(lexed.toks, token) !== stepIndex) continue;
      const sub = lexed.subs[i] ?? "";
      if (here === undefined) parsed = false;
      else add(readSearchCommands(sub, here, env, depth + 1));
    }
    if (openFind !== undefined && rawWords[0]?.dyn !== true && continuesFindExpression(rawWords)) {
      openFind.args.push(...rawWords);
      openFind.words.push(...rawWords, ...extraWords);
      previousWords = openFind.words;
      const extra = parseFindActions(openFind, rawWords, env, depth);
      parsed &&= extra.parsed;
      calls.push(...extra.calls);
      previous = openFind;
      producer = openFind;
      continue;
    }
    openFind = undefined;
    const first = words[0];
    if (first?.dyn === true) {
      parsed = false;
      continue;
    }
    if (first === undefined) {
      const split = envSplit(rawWords);
      if (split === null) parsed = false;
      else if (split !== undefined) {
        add(
          withCommandWords(
            readSearchCommands(split, cmdDir ?? cwd, env, depth + 1),
            envSplitPrefix(rawWords),
          ),
        );
      }
      continue;
    }
    const name = commandName(first.text);
    if (name === "cd" || name === "pushd") {
      const destination =
        operands(words.slice(1))[0] ??
        (name === "cd" ? { text: homeDir(env), dyn: false } : undefined);
      const absoluteDestination =
        destination !== undefined && !destination.dyn && path.isAbsolute(destination.text)
          ? destination
          : undefined;
      if (orBranch || (directoryUncertain && (piped || absoluteDestination === undefined))) {
        directoryUncertain = true;
        here = undefined;
      } else if (directoryUncertain && absoluteDestination !== undefined) {
        here = directoryOf(absoluteDestination, cmdDir, env);
        directoryUncertain = here === undefined;
      } else if (
        destination === undefined ||
        /^[+-]\d/.test(destination.text) ||
        destination.text === "-" ||
        (env.CDPATH !== undefined && env.CDPATH !== "" && !path.isAbsolute(destination.text))
      ) {
        directoryUncertain = true;
        here = undefined;
      } else here = directoryOf(destination, cmdDir, env);
      previous = undefined;
      continue;
    }
    if (name === "popd") {
      directoryUncertain = true;
      here = undefined;
      previous = undefined;
      continue;
    }
    if (SHELLS.has(name) || name === "eval" || name === "script") {
      if (cmdDir === undefined) parsed = false;
      else shellDirs.add(cmdDir);
      const body = shellBody(name, words.slice(1));
      if (body === null) parsed = false;
      else if (body !== undefined) {
        add(
          withCommandWords(
            readSearchCommands(body, cmdDir ?? cwd, env, depth + 1),
            commandPrefix(rawWords, words),
          ),
        );
      } else if (name === "eval" || body === "") parsed = false;
      previous = undefined;
      continue;
    }

    if (words.length === 1 && /\s/.test(words[0]?.text ?? "")) {
      add(
        withCommandWords(
          readSearchCommands(words[0]?.text ?? "", cmdDir ?? cwd, env, depth + 1),
          commandPrefix(rawWords, words),
        ),
      );
      previous = undefined;
      continue;
    }
    const read = parseCommand(words, rawWords, cmdDir, env, depth, {
      previous: piped && producer !== undefined ? producer : previous,
      previousWords: priorWords,
      piped,
      pipeline: { ...pipeline, roots: [...pipeline.roots] },
      extraWords,
    });
    parsed &&= read.parsed;
    calls.push(...read.calls);
    const firstRead = read.calls[0];
    if (lastStep !== undefined) lastStep.read = read;
    previous = firstRead;
    if (firstRead?.name === "find") producer = firstRead;
    else if (
      piped &&
      (firstRead !== undefined || commandName(words[0]?.text ?? "") !== "cat" || words.length > 1)
    ) {
      producer = undefined;
    }
    openFind = firstRead?.name === "find" ? firstRead : undefined;
  }

  for (const dir of shellDirs) {
    for (const body of lexed.bodies) add(readSearchCommands(body, dir, env, depth + 1));
  }
  return { parsed, calls };
}

/** Whether a segment continues a find expression after an unquoted semicolon. */
function continuesFindExpression(words: Word[]): boolean {
  const first = words[0];
  // A leading `!` starts a negated shell command after `;`, not a find expression.
  return first?.text.startsWith("-") === true;
}

/** Parse every find action in one segment, including placeholder-supplied roots. */
function parseFindActions(
  find: SearchCall,
  segment: Word[],
  env: NodeJS.ProcessEnv,
  depth: number,
): SearchRead {
  const calls: SearchCall[] = [];
  let parsed = true;
  for (let i = 0; i < segment.length; i++) {
    if (!FIND_ACTIONS.has(segment[i]?.text ?? "")) continue;
    const actionWords = execAction(segment, i + 1);
    const hasPlaceholder =
      actionWords.some((word) => word.text === "{}") ||
      (actionWords.some((word) => commandName(word.text) === "xargs") &&
        withoutPlaceholder(actionWords, actionWords).length !== actionWords.length);
    const action = actionWords.filter((word) => word.text !== "{}");
    const inheritedRoots = hasPlaceholder
      ? find.roots.length > 0
        ? find.roots
        : [{ text: ".", dyn: false }]
      : undefined;
    const read = parseCommand(
      action,
      actionWords,
      find.dir,
      env,
      depth + 1,
      { inheritedRoots },
      false,
    );
    parsed &&= read.parsed;
    // Do not turn find's start roots into implicit roots for a no-path action.
    // Only xargs pipes inherit producer roots; an -exec command uses its own
    // directory, and its own words carry the secret-name judgement.
    calls.push(...read.calls);
  }
  return { parsed, calls };
}

/** Parse one already-stripped simple command and any find actions it runs. */
function parseCommand(
  words: Word[],
  rawWords: Word[],
  dir: Dir,
  env: NodeJS.ProcessEnv,
  depth: number,
  context: ParseContext,
  chdirApplied = true,
): SearchRead {
  const owned = ownedSearchWords(words);
  let commandDir = dir;
  if (!chdirApplied) {
    for (const chdir of owned.chdir) commandDir = directoryOf(chdir, commandDir, env);
  }
  if (owned.unresolved && hasPotentialSearch(words)) return { parsed: false, calls: [] };
  const stripped = owned.words;
  const first = stripped[0];
  if (first === undefined) {
    const split = envSplit(rawWords);
    if (split === undefined) return { parsed: true, calls: [] };
    if (split === null || commandDir === undefined) return { parsed: false, calls: [] };
    return withCommandWords(
      readSearchCommands(split, commandDir, env, depth + 1),
      envSplitPrefix(rawWords),
    );
  }
  if (first.dyn) return { parsed: false, calls: [] };
  if (stripped.length === 1 && /\s/.test(first.text)) {
    return commandDir === undefined
      ? { parsed: false, calls: [] }
      : withCommandWords(
          readSearchCommands(first.text, commandDir, env, depth + 1),
          commandPrefix(rawWords, stripped),
        );
  }
  const name = commandName(first.text);
  if (SHELLS.has(name) || name === "eval" || name === "script") {
    const body = shellBody(name, stripped.slice(1));
    if (body === null) return { parsed: false, calls: [] };
    if (body === undefined || body === "") {
      return { parsed: name === "eval" || body === "", calls: [] };
    }
    return commandDir === undefined
      ? { parsed: false, calls: [] }
      : withCommandWords(
          readSearchCommands(body, commandDir, env, depth + 1),
          commandPrefix(rawWords, stripped),
        );
  }
  if (!SEARCH_NAMES.has(name)) return { parsed: true, calls: [] };
  const fromXargs = rawWords.some((word) => commandName(word.text) === "xargs");
  const args = fromXargs ? withoutPlaceholder(stripped.slice(1), rawWords) : stripped.slice(1);
  let parsedArgs: ParsedArgs;
  if (name === "find") parsedArgs = findArgs(args);
  else if (name === "tree" || name === "du" || name === "ls") parsedArgs = pathArgs(name, args);
  else parsedArgs = grepArgs(name, args);
  if (!parsedArgs.parsed) return { parsed: false, calls: [] };
  if (name === "ls" && !parsedArgs.recursive) return { parsed: true, calls: [] };
  let roots = parsedArgs.roots;
  const recursive = parsedArgs.recursive;

  const inherited =
    context.inheritedRoots ??
    (fromXargs && context.piped && context.previous?.producer ? context.previous.roots : undefined);
  if (roots.length === 0 && inherited !== undefined) roots = inherited;
  if (fromXargs && context.piped) {
    // A plain grep reads the files it is handed, like `cat`; only a walk of an unknown path is refused.
    if (context.pipeline?.unknown && recursive) return { parsed: false, calls: [] };
    // It stays a path nobody could resolve, so a search for a secret's name is still refused.
    if (context.pipeline?.unknown) roots = [...roots, { text: "", dyn: true }];
    if (context.pipeline !== undefined) roots = [...roots, ...context.pipeline.roots];
  }
  if (recursive && roots.length === 0 && context.piped && inherited === undefined && fromXargs) {
    return { parsed: false, calls: [] };
  }
  // xargs may supply paths on stdin; a no-path search still uses the simple
  // command's own directory, or a known producer's roots.
  const call: SearchCall = {
    name,
    words: [...(context.previousWords ?? []), ...rawWords],
    args,
    roots,
    dir: commandDir,
    recursive,
    followsSymlinks: parsedArgs.followsSymlinks,
    producer: name === "find",
  };
  const calls = [call];
  let parsed = true;
  if (name === "find") {
    const extra = parseFindActions(call, args, env, depth);
    parsed &&= extra.parsed;
    calls.push(...extra.calls);
  }
  return withCommandWords({ parsed, calls }, context.extraWords ?? []);
}

/** True when a word names a secret-like variable by its case-insensitive suffix. */
export function isSecretLikeWord(word: Word | string): boolean {
  const text = typeof word === "string" ? word : word.text;
  const candidates = [text, ...text.matchAll(/[A-Za-z_][A-Za-z0-9_-]*/g)].map((match) =>
    typeof match === "string" ? match : match[0],
  );
  return candidates.some((candidate) => /(?:key|token|secret|password)$/i.test(candidate));
}
