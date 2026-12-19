/**
 * bash-api-segments — how a forge `api` call reaches its program word.
 *
 * The half of the argv grammar that answers one question: which word is the command,
 * once the things that run a command for you are gone. `bash-api-argv.ts` owns the
 * rest of the grammar (the subcommand, the method and body flags, the endpoint); this
 * file owns only the unwrap step, and it is its own module so each half stays under
 * the repository's line cap along a seam that already reads as one question.
 *
 * Nothing here decides a rule of its own. `simpleCommands` and `unwrap`
 * (`bash-destructive-write.ts`) are the repo's owner of the separator scan and the
 * runner prefixes, `commandPrefixLength`/`commandWord` (`public-hygiene-prefix.ts`)
 * the owner of `oo`/`NAME=value` and the path-stripped program, and
 * `INTERPRETERS`/`isCodeOperand` (`child-forge-read-programs.ts`) the forge read
 * guard's own tables for which programs run an operand as a command line. A third
 * hand-rolled wrapper list is how the REST door came to be invisible to
 * `sudo glab api …`.
 */

import type { Segment } from "./bash-api-argv.ts";
import { INERT, type QuotedRun, SEPARATOR, tokenise } from "./bash-argv-tokens.ts";
import { simpleCommands, unwrap } from "./bash-destructive-write.ts";
import { INTERPRETERS, isCodeOperand } from "./child-forge-read-programs.ts";
import { commandPrefixLength, commandWord } from "./public-hygiene-prefix.ts";

export { quoteWord };

/** Shell-quote one word, so the re-split sees it as the same single word. */
const quoteWord = (w: string): string => `'${w.replace(/'/g, "'\\''")}'`;

/**
 * `oo` and `NAME=value` are the two prefixes `unwrap` does not skip in every
 * position the prefix rule covers (it drops assignments only at the head and knows
 * nothing of this harness's verbose runner), so the program word comes from
 * `commandWord`, which runs that rule over the unwrapped list.
 *
 * The control words are stripped BEFORE that rule runs, because `for i in 1 2; do gh
 * api …; done` reaches here as the word list `do gh api …`: `unwrap`'s keyword pass is
 * a `while` loop that only consumes a leading word while the next word is a known
 * wrapper, and `gh` is not one, so `do` survives into the program position and the
 * forge CLI is never the program at all. A reserved word standing where the program
 * belongs is not the program — the NEXT word is.
 */
function unwrapWords(words: string[]): UnwrappedArgs {
  const { argv, split } = unwrap(stripControlWords(words));
  if (argv.length === 0) return { argv, split };
  const rest = argv.slice(commandPrefixLength(argv));
  return { argv: rest.length > 0 ? rest : argv, split };
}

/**
 * The shell reserved words that prefix a simple command.
 *
 * `fi` and `done` are deliberately NOT here: they END a compound command, so a word
 * list that opens with one has no command to judge (`done` is the residue of
 * `… ; done`), and stripping it would read whatever follows as a command. `in` is not
 * here either — it is the loop variable separator, so `for i in gh api …` would lose
 * the word `in` and read `gh` as the program of a word list bash never runs.
 */
const CONTROL_WORDS = new Set([
  "!",
  "{",
  "}",
  "if",
  "then",
  "else",
  "elif",
  "do",
  "while",
  "until",
]);

/**
 * The leading control words of one word list, plus the unspaced brace group.
 *
 * Stripping is one-way and stops at the first word that is not a control word: only
 * the PROGRAM position is what a control word occupies, and a word that merely equals
 * one later in the list (`gh issue create -m do`) is an argument.
 *
 * `{glab api …;}` is the shape a word-list strip cannot see on its own: bash requires
 * space after `{`, so `{glab` is ONE word — neither a separator nor a known program —
 * and the whole group vanishes from the door. The leading word therefore also has its
 * own group brace trimmed, which is safe precisely because bash makes a brace a
 * delimiter only when whitespace follows it: `{glab` becomes `glab`, and gh's endpoint
 * placeholder `/repos/o/r/issues/{N}` — every `gh api`/`glab api` doctrine example —
 * has a letter after its `{` and keeps its word. The trailing `}` needs no handling:
 * `simpleCommands` already cuts `…;}` into its own word, which the loop above strips.
 */
function stripControlWords(words: string[]): string[] {
  let start = 0;
  while (start < words.length && CONTROL_WORDS.has(words[start] ?? "")) start++;
  if (start === words.length) return words;
  const head = words[start] ?? "";
  const tail = words[words.length - 1] ?? "";
  // The `{glab api …;}` group: bash requires space after `{`, so `{glab` is ONE word
  // and the whole group is invisible to every program-position rule. A word that OPENS
  // with a brace and does not close one cannot be a path placeholder — `/issues/{N}`
  // closes — so its brace is the group's and comes off.
  const headTrimmed =
    head.length > 1 && head[0] === "{" && !head.includes("}") ? head.slice(1) : head;
  // The trailing brace needs the delimiter test instead: `…;}` is already its own word
  // and `title=x}` is a field value whose brace is not a delimiter at all. Only a brace
  // that bash itself could have read as one — whitespace or a separator on its inner
  // side, and no `{` anywhere in the word — comes off.
  const tailTrimmed =
    tail.length > 1 &&
    tail[tail.length - 1] === "}" &&
    !tail.includes("{") &&
    BRACE_BOUNDARY.test(tail[tail.length - 2] ?? "")
      ? tail.slice(0, -1)
      : tail;
  if (headTrimmed === head && tailTrimmed === tail) return words.slice(start);
  const out = words.slice(start);
  out[0] = headTrimmed;
  out[out.length - 1] = tailTrimmed;
  return out;
}

/** What bash requires on the inner side of a group brace: whitespace or a separator. */
const BRACE_BOUNDARY = /[\s;&|()<>]/;

/** The unwrapped words of one segment, or the `env -S` payload split. */
interface UnwrappedArgs {
  argv: string[];
  split?: string[];
}

/** One segment's words, unwrapped and re-read through the interpreter carriers. */
export function pushSegment(
  out: Segment[],
  words: string[],
  unquote: QuotedRun,
  unresolved: number,
): void {
  if (words.length === 0) return;
  // A leading `oo` is this harness's verbose runner, not a process wrapper bash
  // resolves: `unwrap`'s table does not name it and does not need to, because its
  // own callers hand it their own prefix rule. Stripping it here once, before that
  // rule runs, is what lets `oo sudo glab api …` reach the same program word as
  // `sudo glab api …`.
  const head = words[0] === "oo" ? words.slice(1) : words;
  const { argv, split } = unwrapWords(head);
  if (split !== undefined) {
    // `env -S STRING`: the payload is a command line of its own, so it is judged as
    // one. Words after it are quoted operands of that line.
    const [payload = "", ...tail] = split;
    for (const inner of commandSegments([payload, ...tail.map(quoteWord)].join(" "), unquote)) {
      out.push(inner);
    }
    return;
  }
  if (argv.length === 0) return;
  const program = commandWord(argv);
  const args = argv.slice(1);
  out.push({ program, args, unresolved });
  const carrier = interpreterCarrier(program, args);
  if (carrier !== undefined) {
    // `bash -c 'glab api …'`, `sh -c "…"`, `python -c …`: the operand IS a command
    // line, so it is split as one and every segment of it is judged on its own.
    for (const inner of simpleCommands(carrier)) {
      pushSegment(out, inner, unquote, -1);
    }
  }
  // A forge CLI that takes fields by name — `xargs -I@ glab api … -f title=@`,
  // `watch -n 5 gh api …` — still runs that CLI: every later word is a candidate
  // program, exactly as it is for the wrappers `unwrap` knows.
  if (program === "xargs" || program === "watch") {
    for (let k = 0; k < args.length; k++) {
      const word = commandWord([args[k] ?? ""]);
      if (word.toLowerCase() !== "gh" && word.toLowerCase() !== "glab") continue;
      out.push({ program: word, args: args.slice(k + 1), unresolved });
      break;
    }
  }
}

/**
 * The operand an interpreter carrier runs as a command line, or undefined.
 *
 * `INTERPRETERS` / `isCodeOperand` are the forge read guard's own tables — which
 * programs run a word as code (`sh -c`, `bash -ic`, `perl -e`, `deno eval`) — so the
 * REST door re-enters an interpreter's payload through the same rule the read guard
 * already trusts, rather than keeping a list of its own.
 */
function interpreterCarrier(program: string, args: string[]): string | undefined {
  if (!INTERPRETERS.has(program.toLowerCase())) return undefined;
  for (let i = 0; i < args.length - 1; i++) {
    if (isCodeOperand(args[i] ?? "")) return args[i + 1];
  }
  return undefined;
}

/**
 * The simple commands of one shell string, each reduced to its program and arguments.
 *
 * `simpleCommands` owns the separator scan (including the fact that a command
 * substitution opens a new command) and `unwrap` owns the runner prefixes; the two
 * together are why `sudo`, `env`, `command`, `time`, `nohup`, `watch`, `nice`, an
 * assignment prefix, an absolute path, a `( … )` group and an `xargs` operand all
 * arrive here with the forge CLI in the program position.
 */
export function commandSegments(raw: string, unquote: QuotedRun): Segment[] {
  const out: Segment[] = [];
  for (const words of simpleCommands(raw)) {
    pushSegment(out, words, unquote, -1);
  }
  return out;
}

/**
 * The raw view's segments, marked at every word whose bytes came out of a quoted run.
 *
 * `commandSegments` reads the command the way `simpleCommands` does: it drops the QUOTES
 * around a run and keeps its text. That is what lets an interpreter payload survive, and
 * it is also what lets a quoted run leave `$GET` where the verb belongs — bytes nobody
 * typed, which no read of the command may vouch for. Each such word is marked with the
 * index of the first one, so the policy half can refuse a call whose decisive word came
 * out of a run it cannot read, while a run it reads as a literal word or a path (see the
 * caller's `QuotedRun`) contributes nothing to mark.
 */
export function quotedRawSegments(raw: string, unquote: QuotedRun): Segment[] {
  const marks = new Set<string>();
  for (const t of tokenise(raw, unquote).tokens) {
    if (INERT.has(t)) marks.add(t);
  }
  return commandSegments(raw, unquote).map((segment) => {
    const quoted = segment.args.findIndex((t) => marks.has(t));
    return quoted === -1
      ? segment
      : { ...segment, unresolved: Math.min(quoted, segment.unresolved) };
  });
}

/**
 * The tokenised segments of a raw command line: the tokenizer's words, cut at the
 * separators it carries, each unwrapped to its program and arguments.
 *
 * The `unresolved` index comes from the tokenizer, so a word whose bytes bash would
 * rewrite (`$VAR`, `$(…)`, a backtick) survives as a refusal rather than as text.
 */
/**
 * The segments of a word list the executor will hand `execFile`, cut at the separator
 * WORDS the list itself carries (`;`, `&&`, `||`, `|`).
 *
 * The argv arm cannot join its list and read it back through the shell reader: joining
 * destroys the argument boundaries, and an interpreter operand such as
 * `sh -c "glab api …"` then re-splits so that the carrier reads the wrong word as the
 * code it runs, and the forge call is lost. The boundaries are already facts in the
 * list, so they are read here rather than guessed at again.
 */
export function argvSegments(tokens: string[], unquote: QuotedRun): Segment[] {
  const out: Segment[] = [];
  let current: string[] = [];
  const flush = (): void => {
    if (current.length === 0) return;
    // The mark is the INDEX of the first unreadable word, never the word itself: the
    // policy half matches words by identity across the two views, so substituting a
    // placeholder here would mark every other word that carries the same placeholder
    // (a quoted `--jq` program in the doctrine's own read) as unreadable too.
    const mark = current.findIndex((t) => INERT.has(t));
    pushSegment(out, current, unquote, mark);
    current = [];
  };
  for (const t of tokens) {
    if (t === ";" || t === "&&" || t === "||" || t === "|" || t === "&") flush();
    else current.push(t);
  }
  flush();
  return out;
}

export function tokenisedSegments(raw: string, unquote: QuotedRun): Segment[] {
  const { tokens, unresolved: expansionAt } = tokenise(raw, unquote);
  // A control word the segment builder is about to strip must not take the
  // tokenizer's unreadable mark with it: `do $PROGRAM api …` names no readable
  // program, and the door refuses that rather than reading the segment as clean.
  // So a mark that lands on a control word moves to the word the shell would have
  // put in that slot — the next one — which is the word `pushSegment` now reads as
  // the program.
  const shift = (i: number): number => {
    let k = i;
    while (CONTROL_WORDS.has(tokens[k] ?? "")) k++;
    return k;
  };
  const unresolved = expansionAt === -1 ? -1 : shift(expansionAt);
  const out: Segment[] = [];
  let current: string[] = [];
  let start = 0;
  const flush = (): void => {
    if (current.length === 0) return;
    pushSegment(out, current, unquote, unresolved >= start ? unresolved - start - 1 : -1);
    current = [];
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? "";
    if (t === SEPARATOR) {
      flush();
      start = i + 1;
      continue;
    }
    if (CONTROL_WORDS.has(t)) continue;
    if (current.length === 0) start = i;
    current.push(t);
  }
  flush();
  return out;
}
