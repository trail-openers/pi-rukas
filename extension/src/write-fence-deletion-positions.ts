/**
 * write-fence-deletion-positions — where a bash command deletes, for the child
 * deletion rule (#2200).
 *
 * The hook (write-fence-deletion.ts) decides WHETHER a path may be removed; this
 * module decides WHERE the command claims to remove from. It reads one line
 * through the readers below and applies the same rule to all of them: a word counts
 * as a deleted path only when a command this rule owns named it, and anything a
 * delete position holds that cannot be resolved is a refusal rather than a pass.
 *
 *   - the lexer and splitter give each simple command's words and the directory it
 *     runs in, tracked through `cd`/`pushd`, subshells and pipes by the bash walk
 *     (whose own `opaque` verdicts are reused here, so a glob or a `$VAR` at a
 *     delete position is refused on evidence the write fence already computes);
 *   - the operand table (write-fence-bash-writers.ts) says which words of a
 *     command the child NAMED are paths — it has no entry for `unlink` or `shred`,
 *     which is why those two carry their own read here;
 *   - the interpreter reader covers `bun -e`, `node -e`/`--eval`/`--print`,
 *     `python -c`, `python3 -c`, `perl -e` and `ruby -e` (#2200 D7), whose path
 *     lives inside the script body and is invisible to the operand table;
 *   - the Git readers cover forcing `git clean` and `git worktree remove`, including
 *     directory/work-tree selectors and persistent shell assignments.
 *
 * The interpreter reader lives on the deletion side and not in the writers table
 * deliberately: putting `bun`/`node`/`python` into the general write list would
 * change what the WRITE fence refuses for every dispatch, which is not what this
 * issue asks.
 */

import path from "node:path";
import { commandEnvAssignments, leadingAssignments } from "./git-config-command-env.ts";
import { envSplitStringCall } from "./git-config-env-split.ts";
import { type Tok, type Word, lex } from "./write-fence-bash-lex.ts";
import {
  commandName,
  isRemover,
  isWrapper,
  operands,
  removalOperands,
  simpleCommands,
  stripPrefix,
  withoutPlaceholder,
} from "./write-fence-bash-split.ts";
import { writtenOperands } from "./write-fence-bash-writers.ts";
import { type BashTarget, bashWriteTargets } from "./write-fence-bash.ts";
import { findRemovals, removesMatches } from "./write-fence-deletion-find.ts";
import { gitCleanTrees } from "./write-fence-deletion-git-clean.ts";
import { GIT_ENV_NAMES } from "./write-fence-deletion-git-config.ts";
import { gitWorktreeRemovals } from "./write-fence-deletion-git.ts";
import { interpreterDeletions, isInterpreter } from "./write-fence-deletion-interpreter.ts";
import {
  DELETION_LOG_TOKEN,
  DYNAMIC_TARGET_REASON,
  GIT_CLEAN_LOG_TOKEN,
  GLOB_TARGET_REASON,
  NOT_JUDGED_LOG_TOKEN,
  UNREADABLE_REASON,
} from "./write-fence-deletion-tokens.ts";
import { expandHome, safeResolve } from "./write-fence-path.ts";

/** One delete position, ready to judge: `path` set means judge it, `reason` means refuse it. */
export interface RawHit {
  token: string;
  reason: string;
  path?: string;
  /** False for a command-level parse refusal beside literal targets; those targets are audited separately. */
  audit?: boolean;
}

/**
 * One simple command as the reader split it. `find.ts` asks the same question of the
 * producer side (`removesMatches`), so the fields it reads — `name` and `args` — are
 * declared there; the rest are the reader's own.
 */
interface Command {
  name: string;
  args: Word[];
  dir: string;
  /** Whether this command's output is handed to a remover whose victims are its matches. */
  pipedIntoRemover: boolean;
  /** The words of the simple command before the wrappers were stripped, which is what
   * names the `xargs` in front of a remover (`xargs -I{} rm -rf {}` → `rm -rf {}`). */
  xargs: Word[];
  /** Git selectors carried by the shell environment rather than git's argv. */
  env: Record<string, Word>;
  /** An unreadable command shape that must be refused rather than judged by its visible words. */
  refusal?: string;
}

/** Read Git environment assignments without losing ones hidden behind a wrapper. */
function commandEnvironment(words: Word[]): Record<string, Word> {
  const env = commandEnvAssignments(words);
  const gitAt = words.findIndex((word) => commandName(word.text) === "git");
  for (let i = 0; i < gitAt; i++) {
    const match =
      /^(GIT_DIR|GIT_WORK_TREE|GIT_CONFIG_COUNT|GIT_CONFIG_PARAMETERS|GIT_CONFIG_GLOBAL|GIT_CONFIG_SYSTEM|HOME|XDG_CONFIG_HOME)=/.exec(
        words[i]?.text ?? "",
      );
    const name = match?.[1];
    if (name !== undefined && env[name] === undefined)
      env[name] = { text: "", dyn: true, glob: false };
  }
  return env;
}

const UNKNOWN_GIT_ENV = { text: "", dyn: true, glob: false };

/** Carry persistent Git selectors forward, refusing only values that cannot be resolved. */
function updateShellGitEnv(env: Record<string, Word>, words: Word[]): boolean {
  const first = words[0];
  if (first === undefined) return false;
  const name = commandName(first.text);
  const unreadable = (variable: string, word: Word): boolean =>
    variable === "GIT_CONFIG_COUNT" ||
    variable === "GIT_CONFIG_PARAMETERS" ||
    word.dyn ||
    word.glob ||
    word.text === "";
  let ambiguous = false;
  if (name === "export") {
    for (const word of words.slice(1)) {
      const equals = word.text.indexOf("=");
      const variable = equals < 0 ? word.text : word.text.slice(0, equals);
      if (!GIT_ENV_NAMES.has(variable)) continue;
      const value =
        equals < 0
          ? UNKNOWN_GIT_ENV
          : { text: word.text.slice(equals + 1), dyn: word.dyn, glob: word.glob };
      env[variable] = value;
      ambiguous ||= unreadable(variable, value);
    }
    return ambiguous;
  }
  if (name === "unset") {
    for (const word of words.slice(1))
      if (GIT_ENV_NAMES.has(word.text)) {
        env[word.text] = UNKNOWN_GIT_ENV;
        ambiguous = true;
      }
    return ambiguous;
  }
  // A bare assignment persists in the shell; an assignment before a command is local.
  if (stripPrefix(words).words.length !== 0) return false;
  for (const assignment of leadingAssignments(words))
    if (GIT_ENV_NAMES.has(assignment.name)) {
      env[assignment.name] = assignment.word;
      ambiguous ||= unreadable(assignment.name, assignment.word);
    }
  return ambiguous;
}

/** Resolve a deletion word the way the child's shell would, from `dir`. */
function absolutise(text: string, dir: string): string {
  const expanded = expandHome(text);
  return path.isAbsolute(expanded) ? expanded : path.resolve(dir, expanded);
}

/**
 * The simple commands of the line, each with the directory it runs in. The walk
 * owns that tracking (`cd`, `pushd`, subshells, `xargs`, `env -C`), so the
 * directories are read back out of its targets rather than re-derived here; the
 * words come from the lexer, which is the only thing that keeps each word's text.
 * A command the walk named no target for keeps the child's cwd, which is what the
 * walk reports for a `git -C` or an interpreter call anyway.
 */
function commands(
  command: string,
  cwd: string,
  inheritedGitEnv: Record<string, Word> = {},
  inheritedGitAmbiguous = false,
): { parsed: boolean; list: Command[] } {
  const lexed = lex(command);
  if (!lexed) return { parsed: false, list: [] };
  const dirs = walkDirs(command, cwd, chdirOperands(lexed.toks));
  const list: Command[] = [];
  let cur: Word[] = [];
  let index = 0;
  const shellGitEnv: Record<string, Word> = { ...inheritedGitEnv };
  let shellGitAmbiguous = inheritedGitAmbiguous;
  // Whether the pending separator is a pipe. Whether the segment that follows a pipe
  // is a remover with no operands is answered when that segment ends, and written back
  // onto both sides of the pipe: the producer's start paths name the victims, and the
  // remover's own empty operand list is then judged by them (#2200's sweep).
  let piped = false;
  // The `find` whose expression an unquoted `;` cut short. GNU `find` ends an action only at a
  // `;` or `+` that reaches it as a WORD, so an unescaped terminator is one bash consumes to end
  // the command — and what follows it is still the rest of that `find`'s expression, run by the
  // same process (`find <wt> -exec rm {} ; -exec rm -rf <shared> ;` deletes from both trees).
  // Without this, the tail segment reads as a command named `-exec` that nothing owns.
  let openFind: Command | undefined;
  const flush = (): void => {
    // A segment that starts inside a `find` expression is that `find`'s own continuation, so it
    // carries the same name and arguments — which is what lets the reader judge the chained
    // clause instead of losing it. A real separator (`&&`, `|`) ends the `find`.
    if (openFind !== undefined && continuesFindExpression(cur)) {
      openFind.args.push(...cur);
      index++;
      cur = [];
      return;
    }
    openFind = undefined;
    if (envSplitStringCall(cur)) {
      list.push({
        name: "env",
        args: [],
        dir: dirs[index] ?? cwd,
        pipedIntoRemover: false,
        xargs: cur,
        env: {},
        refusal: "env split-string or dynamic options make the command unreadable; run it directly",
      });
      index++;
      cur = [];
      return;
    }
    shellGitAmbiguous ||= updateShellGitEnv(shellGitEnv, cur);
    const env = { ...shellGitEnv, ...commandEnvironment(cur) };
    const words = judgedWords(cur);
    const first = words[0];
    if (first !== undefined) {
      const name = commandName(first.text);
      // Only a producer this rule can name hands over victims: a `find` is judged by its
      // start paths, and so is the remover it feeds. Fed by anything else (`ls | xargs rm`,
      // `echo path | xargs rm`) the remover's targets stay unknown, which `unnamedRemoval`
      // refuses rather than judging on the cwd. The whole segment goes to `removesMatches`
      // — the `xargs` wrapper still on it is what makes a `{}` operand a substituted match
      // rather than a path the child typed — along with the producer, whose `-exec` of a
      // remover prints nothing and therefore hands over nothing.
      const producer = list[list.length - 1];
      const feeds = piped && producer?.name === "find" && removesMatches(cur, producer);
      if (feeds) producer.pipedIntoRemover = true;
      list.push({
        name,
        args: words.slice(1),
        dir: dirs[index] ?? cwd,
        pipedIntoRemover: feeds,
        xargs: cur,
        env,
        ...(name === "git" && shellGitAmbiguous
          ? { refusal: "persistent Git environment selectors make the deletion target unreadable" }
          : {}),
      });
      if (name === "find") openFind = list[list.length - 1];
    }
    index++;
    cur = [];
  };
  for (const tok of lexed.toks) {
    if (tok.kind === "word") {
      cur.push(tok.word);
      continue;
    }
    flush();
    piped = tok.text === "|" || tok.text === "|&";
  }
  flush();
  for (const sub of lexed.subs) {
    const inner = commands(sub, cwd, shellGitEnv, shellGitAmbiguous);
    list.push(...inner.list);
  }
  return { parsed: true, list };
}

/**
 * Whether a segment continues the `find` an unquoted `;` ended: its first word is a `find` test
 * or action (an option — `-exec`, `-delete`, `-name` — or an open paren). A segment whose head is
 * anything else is a new command (`; rm -rf <shared>`, `; echo done`), so this never folds an
 * ordinary second command into the `find` before it.
 */
function continuesFindExpression(words: Word[]): boolean {
  const first = words[0];
  return first !== undefined && /^[-(]/.test(first.text) && first.text !== "-";
}

/**
 * The words of a segment as the deletion reader reads them.
 *
 * A segment whose first word is one of the splitter's wrappers (`WRAPPERS`, reached through
 * `isWrapper`) is judged from the FIRST word after that wrapper which names a command this rule owns
 * (`owned` names the set), whatever options precede it — and the words from there on are that
 * command's arguments. `watch -q rm -rf <outside>`, `env -S rm -rf <outside>`, `strace -p 1 rm -rf
 * <outside>`, `sudo -u nobody strace -p 1 rm -rf <outside>` and `sudo -u rm rm -rf <outside>` are each
 * read as the `rm` they exec. No option arity is reasoned about and no value table is replayed: the
 * strip's skip counts are what made a remover behind `watch -q`, `env -S` or `strace -p` invisible,
 * so this side asks the raw words instead of trusting them. Any other segment — one that runs no
 * wrapper — keeps the head the splitter found, which is what the write fence reads too.
 *
 * Three consequences, all intended. A wrapper segment with no owned name in it is not a deletion:
 * `nice -n 5 make`, `nohup make`, `timeout 60 make`, `ionice -c 3 make`, `strace -p 1 ls`, `sudo -n
 * true`, `nohup ./scripts/build.sh`, `watch -q git status`, `watch -q node x` and `watch -q bun run
 * check` are each judged as the line they are — the `git`, `node` and `bun` of the `watch` rows are
 * owned names, but `status`, `x` and `run` are what those lines exec, so none of them names a path.
 * `timeout 10 rm other` is judged as an `rm` of a relative path, which lands inside the child's cwd
 * and runs. And the accepted false positive: `env VAR=1 echo rm <outside>` is refused as the `rm` of
 * that path, because `env -S` splits its value into words, so no single word there stands for the
 * program the shell ends up running. That over-refusal is the price of a rule with no option
 * arithmetic in it.
 */
function judgedWords(words: Word[]): Word[] {
  const first = words[0];
  if (first === undefined || !isWrapper(commandName(first.text))) return stripPrefix(words).words;
  for (let k = 1; k < words.length; k++) {
    const word = words[k];
    if (word !== undefined && owned(commandName(word.text))) return words.slice(k);
  }
  // A wrapper with nothing of this rule's behind it runs `make`, `ls`, `echo` or a project script, and
  // deletes nothing. `[]` rather than the strip's head: the wrapper's own options are not operands of
  // any command, and an owned name below the program the line execs is an argument, not a command.
  return [];
}

/**
 * The directory each simple command of the line runs in, indexed by SEGMENT as the
 * walk's own splitter cuts them (so it has a slot per separator, empty or not).
 * Read back out of the walk's targets, which each carry the directory they were
 * written from. A `cd`/`pushd` operand is itself one of those targets, so it
 * advances the directory for every segment after it. A segment with no target of
 * its own (a `git clean`, an interpreter call, an `xargs` whose paths come from
 * stdin) keeps the last directory the line had reached — which is the point: `cd
 * <shared temp root> && git clean -fdx` is the incident's shape, and the command
 * that does the deleting names no path for the walk to carry a directory on.
 */
function walkDirs(command: string, cwd: string, chdir: ReadonlySet<string>): string[] {
  let reached = cwd;
  const out: string[] = [];
  for (const t of bashWriteTargets(command, cwd)) {
    out.push(reached);
    const moved = movedInto(t, chdir);
    if (moved !== undefined) reached = moved;
  }
  out.push(reached);
  return out;
}

/**
 * The directory a `cd`/`pushd` operand moves the line into, or undefined for any
 * other word. Only the operands the splitter attributed to a `cd`/`pushd` count,
 * so a `find` start path or an `rm` operand never drags the rest of the line to
 * where it points.
 */
function movedInto(t: BashTarget, chdir: ReadonlySet<string>): string | undefined {
  if (t.opaque !== undefined || !chdir.has(t.path)) return undefined;
  const abs = path.isAbsolute(t.path) ? path.resolve(t.path) : path.resolve(t.cwd, t.path);
  return safeResolve(abs) ?? abs;
}

/** The operand words of every `cd`/`pushd` on the line, from the same split the walk used. */
function chdirOperands(toks: Tok[]): Set<string> {
  const out = new Set<string>();
  for (const step of simpleCommands(toks)) {
    if (step.kind !== "command") continue;
    const words = stripPrefix(step.simple.words).words;
    const name = words[0] === undefined ? "" : commandName(words[0].text);
    if (name !== "cd" && name !== "pushd") continue;
    for (const operand of operands(words.slice(1))) out.add(operand.text);
  }
  return out;
}

/**
 * A remover that names no path — `xargs … rm -rf`, whose targets arrive on
 * standard input as the matched names, or a bare `rm` — cannot be judged, so it is
 * refused. The splitter strips the `xargs` wrapper, so by the time this rule sees
 * the command the wrapper is gone and only the empty operand list distinguishes it
 * from a remover that simply had nothing to remove; `xargs`' own options (`-0`,
 * `-r`, `-I`) are options too, so the read is the non-option operands, not the
 * argument count. This is the incident's shape: thirty name prefixes swept out of
 * the shared temp root through exactly this pipe. The one pipe the rule can judge is
 * the one whose producer names the trees — `find <paths> … | xargs rm`, judged by
 * those paths — so `unnamedRemoval` stands down only when the line is of that shape
 * and the `find` reader has produced real start paths for it.
 */
const REMOVED_UNKNOWN_REASON =
  "it removes paths the command does not name (they arrive on standard input, or from a match), so the target cannot be judged. Name each path literally";

function unnamedRemoval(cmd: Command): RawHit[] {
  if (!isRemover(cmd.name)) return [];
  const named = withoutPlaceholder(removalOperands(cmd.args), cmd.xargs);
  if (named.length > 0) return [];
  // The remover at the mouth of a `find` pipe has its targets judged from that `find`'s
  // start paths, which `deletedWords` returns for it (see below), so the empty operand
  // list here is not the unknown case.
  if (cmd.pipedIntoRemover) return [];
  return [{ token: DELETION_LOG_TOKEN, reason: REMOVED_UNKNOWN_REASON, path: cmd.dir }];
}

/**
 * The words one command deletes, as it named them; empty when it deletes nothing.
 * A remover that named only xargs' placeholders or nothing at all has no path of its
 * own, so it inherits the targets of the `find` whose output it is fed: judging the same
 * paths twice is what keeps the sweep refused by its shared root and an in-tree cleanup
 * allowed by the same paths. A remover that named a literal path AND was fed by a `find`
 * is judged on both — the pipe still carries every match, so the literal cannot hide the
 * tree the `find` walks.
 */
function deletedWords(cmd: Command): Word[] {
  if (isRemover(cmd.name)) {
    const tabled = withoutPlaceholder(writtenOperands(cmd.name, cmd.args), cmd.xargs);
    // The table has no entry for `unlink` or `shred`; their operands are their targets.
    const named =
      tabled.length > 0 ? tabled : withoutPlaceholder(removalOperands(cmd.args), cmd.xargs);
    // Only the `find` pipe is the case this rule can judge: the remover's victims are
    // then the `find`'s matches and the start paths it named are the evidence. Any other
    // remover that names nothing (`ls | xargs rm`, a bare `rm`) names no tree at all and
    // is left to `unnamedRemoval`, which refuses it rather than judging it on the cwd.
    const fromFind = cmd.pipedIntoRemover ? findRemovals(cmd.args, true, cmd.dir, cmd.env) : [];
    return [...named, ...fromFind];
  }
  if (cmd.name === "find") return findRemovals(cmd.args, cmd.pipedIntoRemover, cmd.dir, cmd.env);
  if (cmd.name === "git") {
    const removals = gitWorktreeRemovals(cmd.args, cmd.env, cmd.dir);
    if (removals.length > 0 && cmd.xargs.some((word) => commandName(word.text) === "xargs"))
      return [
        {
          text: "",
          dyn: false,
          glob: false,
          refusal: "xargs can supply git worktree remove targets; name each path literally",
        },
      ];
    return [...(gitCleanTrees(cmd.args, cmd.env, cmd.dir) ?? []), ...removals];
  }
  return [];
}

/** Is this command one whose words this rule reads at all? */
function owned(name: string): boolean {
  return isRemover(name) || name === "find" || name === "git" || isInterpreter(name);
}

/** A word the rule refuses outright, or a path it can judge, resolved from `dir`. */
function hitFor(w: Word, dir: string, token: string): RawHit {
  const absolute = absolutise(w.text, dir);
  if (w.refusal !== undefined)
    return { token, reason: w.refusal, ...(w.text.startsWith(":") ? {} : { path: absolute }) };
  if (w.dyn) return { token, reason: DYNAMIC_TARGET_REASON, path: absolute };
  if (w.glob || /\{[^{}]*(,|\.\.)[^{}]*\}/.test(w.text)) {
    return { token, reason: GLOB_TARGET_REASON, path: absolute };
  }
  return { token, reason: "", path: absolute };
}

/**
 * Every delete position in the command: each word a command this rule owns names,
 * judged from the directory that command ran in, plus every verdict the walk
 * itself refused at a write position inside a removal command — which is how a
 * glob, a `$VAR` or a run-time body is refused without this module re-implementing
 * the pipe, the subshell or the `xargs` wrapper.
 */
export function deletePositions(
  command: string,
  cwd: string,
  initialGitEnv: Record<string, Word> = {},
): RawHit[] {
  const parsed = commands(command, cwd, initialGitEnv);
  if (!parsed.parsed) return [{ token: NOT_JUDGED_LOG_TOKEN, reason: UNREADABLE_REASON }];
  const hits: RawHit[] = [];
  const ownedCommands = parsed.list.filter((c) => c.refusal !== undefined || owned(c.name));
  for (const cmd of ownedCommands) {
    const words = deletedWords(cmd);
    if (cmd.refusal !== undefined)
      hits.push({
        token: DELETION_LOG_TOKEN,
        reason: cmd.refusal,
        path: cmd.dir,
        audit: words.length === 0,
      });
    hits.push(...unnamedRemoval(cmd));
    for (const w of words) hits.push(hitFor(w, cmd.dir, tokenFor(cmd)));
    const interp = interpreterDeletions(cmd.name, cmd.args, cmd.dir);
    if ("reason" in interp)
      hits.push({ token: DELETION_LOG_TOKEN, reason: interp.reason, path: cmd.dir });
    else for (const d of interp) hits.push({ token: DELETION_LOG_TOKEN, reason: "", path: d.path });
  }
  for (const t of bashWriteTargets(command, cwd)) {
    if (t.opaque === undefined) continue;
    if (!ownedCommands.some((c) => c.dir === t.cwd)) continue;
    hits.push({ token: DELETION_LOG_TOKEN, reason: t.opaque });
  }
  return hits;
}

/** The log token a command's own deletion carries. */
function tokenFor(cmd: Command): string {
  if (cmd.name === "git" && gitWorktreeRemovals(cmd.args, cmd.env, cmd.dir).length > 0)
    return DELETION_LOG_TOKEN;
  return cmd.name === "git" ? GIT_CLEAN_LOG_TOKEN : DELETION_LOG_TOKEN;
}
