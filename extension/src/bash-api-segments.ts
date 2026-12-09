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
 */
function unwrapWords(words: string[]): UnwrappedArgs {
  const { argv, split } = unwrap(words);
  if (argv.length === 0) return { argv, split };
  const rest = argv.slice(commandPrefixLength(argv));
  return { argv: rest.length > 0 ? rest : argv, split };
}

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
export function tokenisedSegments(raw: string, unquote: QuotedRun): Segment[] {
  const { tokens, unresolved } = tokenise(raw, unquote);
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
    if (current.length === 0) start = i;
    current.push(t);
  }
  flush();
  return out;
}
