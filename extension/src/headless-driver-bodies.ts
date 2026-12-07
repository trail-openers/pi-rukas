/**
 * headless-driver-bodies — the nested-command readers the headless-driver
 * predicate asks for (#2797).
 *
 * The predicate in `headless-driver-command.ts` answers its question on word
 * lists. This module answers the one question those word lists cannot answer on
 * their own: *which of these lists is not a command at all, but a command line
 * some other program will run?* It is split out along the seam AGENTS.md §12 asks
 * for — the predicate owns what a driver call IS (the fronts, the verbs, the
 * span), this owns how a payload reaches a shell — and both are Pi-free so the
 * table test drives them directly.
 *
 * ## Why the heads must come from the wrapper-stripped view
 *
 * {@link decodedBodies} is handed the SAME word lists the visible scan reads.
 * Asking the raw words instead was the original defect: `sudo bash -c '…'` has
 * `sudo` as its raw head, so a decoder that asks the raw words reports "no shell
 * here" and hands nothing over, while the stripped view has `bash` — what bash
 * will exec — at the head and never opens its payload. Neither view alone sees
 * the call; one list, read by both, does.
 *
 * ## Two shapes, two return types, and why they are not interchangeable
 *
 * - {@link decodedBodies} returns the SCRIPT TEXT a shell runs, paired with the
 *   head that hands it over. Text is right here because the caller must re-parse
 *   it: a `bash -c` payload is a command line, and a `for i in …; do …; done`
 *   inside one is more than one simple command.
 * - {@link execBodies} returns a WORD LIST — a `find -exec` body. The walker has
 *   already removed the quotes, so a body word carrying spaces IS one argument
 *   bash receives. Re-joining the list into a string and re-parsing it would turn
 *   `bash -c '<call>'` into separate argv words, which is a different command and
 *   one no shell would run — a false pass on the shape that matters.
 *
 * ## The shape this is not
 *
 * Not `executedBodies` from `git-push-command.ts`, which superficially looks like
 * the same helper: that one answers "does ANY quoted run of the WHOLE command
 * hold the verb" and attaches every quoted run to any segment that names a shell.
 * This module answers "what does THIS argv hand to a shell", per simple command,
 * which is the question a refusal that quotes a span has to be able to answer.
 */

import { unwrap } from "./bash-destructive-write.ts";

/** The basename of a word, path prefixes allowed, matching the siblings' rule. */
const base = (word: string): string => word.slice(word.lastIndexOf("/") + 1);

/**
 * The programs that hand a word list to another shell to execute: the shells
 * themselves, `eval`, `script -c`, `su -c` (which runs its operand through the
 * target user's shell; `runuser` is `su` without the login shell), and `parallel`,
 * which runs its template once per input row.
 *
 * None of these is in the sibling `WRAPPERS` set, so the walker leaves each in the
 * HEAD position and its payload survives segmentation as words no reader of the
 * outer command would otherwise look inside.
 */
const BODY_HEADS = new Set([
  "eval",
  "script",
  "su",
  "runuser",
  "parallel",
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
]);

/** Whether this simple command hands its words to another shell. */
export function bodyCarryingHead(head: string): boolean {
  return BODY_HEADS.has(base(head));
}

/** One script body a shell-runner head will execute, with the head that hands it over. */
export interface DecodedBody {
  /** The head word, as the stripped view carries it (`bash`, `eval`, `su`, …). */
  head: string;
  /** The script text, quotes already removed by the walker. */
  body: string;
}

/**
 * The script bodies these word lists' shell heads WILL execute.
 *
 * The heads come from the caller's stripped view — see the module header for why
 * the raw words will not do. The head is returned with each body because the
 * answer is "which bodies", not "which head": a body must not ALSO be judged as a
 * command of its own, since the words after `eval`/`exec` belong to the script,
 * not to a program. An unpaired quote yields a body and no head, and the body is
 * still asked — the fail-closed side of the same split the push guard documents.
 */
export function decodedBodies(argvs: readonly (readonly string[])[]): DecodedBody[] {
  const pairs: DecodedBody[] = [];
  for (const words of argvs) {
    const head = words[0] ?? "";
    if (head === "" || !bodyCarryingHead(head)) continue;
    const program = base(head);
    // One reader per program kind: each returns the script texts that program will
    // execute, and this loop only pairs them with the head that handed them over.
    // Order is the verdict's order — the caller takes the first hit.
    const bodies =
      program === "eval"
        ? evalBody(words)
        : program === "parallel"
          ? parallelBody(words)
          : shellBodies(words);
    for (const body of bodies) pairs.push({ head, body });
  }
  return pairs;
}

/**
 * The script `eval` runs: its whole argument list rejoined.
 *
 * `eval` accepts no option, so every word after the head is script text, quoted
 * or not — the reading `nestedVerdict` gives the same head in
 * `bash-destructive-write.ts`, where the sibling guard decodes it. No script at
 * all (empty, or blank words only) returns no body.
 */
function evalBody(words: readonly string[]): string[] {
  const body = words.slice(1).join(" ");
  return body.trim() === "" ? [] : [body];
}

/**
 * The template `parallel` runs once per input row.
 *
 * In `parallel CMD ::: ARGS…` everything before the first `:::` (or `::::`) is the
 * command and everything after it is data, so the reader stops at that divider and
 * drops option words. The walker leaves the template as one word, which is the same
 * shape the sibling memory-write guard records for a single-word `watch` body. No
 * template (only options, or only arguments) returns no body.
 */
function parallelBody(words: readonly string[]): string[] {
  const argsAt = words.findIndex((w, i) => (i > 0 && w === ":::") || w === "::::");
  const body = words
    .slice(1, argsAt < 0 ? undefined : argsAt)
    .filter((w) => !w.startsWith("-"))
    .join(" ");
  return body.trim() === "" ? [] : [body];
}

/** A shell option that takes the following word as its command string (`-c`, `-lc`, `-xuc`). */
const SHELL_C_FLAG = /^-[a-zA-Z]*c[a-zA-Z]*$/;

/**
 * The scripts a shell head runs, in the order the verdict asks them.
 *
 * No `-c`-style option means the shell reads a file or standard input, so these
 * words carry no script and none is returned. With the option, the same words are
 * read twice — per word first, which is what a quoted operand already is:
 *
 * 1. each following word that is neither blank nor an option counts as a script, on
 *    its own. The operand is the one the shell execs; the quoted runs after it
 *    become its positional parameters, and `bash -c '…' "$call"` puts a call there
 *    as readily as in the operand;
 * 2. the words after the option rejoined into a single script — the reading held for
 *    safety rather than for faithfulness, because with an UNQUOTED operand the shell
 *    execs only the first of them and the rest are parameters. So a call cannot
 *    reach the driver through that route: such a run names no verb, prints usage,
 *    and is refused for that reason alone. Asking the joined script anyway buys a
 *    little coverage for nothing, the worst it can do is refuse a call-free shape.
 */
function shellBodies(words: readonly string[]): string[] {
  const flagAt = words.findIndex((w, i) => i > 0 && SHELL_C_FLAG.test(w));
  if (flagAt < 0) return [];
  const script = (word: string): boolean => word.trim() !== "" && !word.startsWith("-");
  const bodies = words.slice(1).filter(script);
  const rest = words.slice(flagAt + 1).filter((w) => w.trim() !== "");
  if (rest.length > 1) bodies.push(rest.join(" "));
  return bodies;
}

/**
 * `find` actions that run their argument words as a command, up to a `;` or `+`
 * terminator. Same set as `FIND_EXEC` in `bash-destructive-write.ts`, which owns
 * the rule for the memory-write guard: `find … -exec CMD … ;` runs CMD once per
 * match, so CMD is a command and not an argument.
 */
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

/** The words of a `find -exec` action starting at `start`, up to its `;`/`+`. */
function execAction(argv: readonly string[], start: number): string[] {
  const end = argv.findIndex((w, i) => i >= start && (w === ";" || w === "+"));
  return argv.slice(start, end < 0 ? undefined : end);
}

/**
 * The command lines a `find` expression's `-exec` actions run, as WORD LISTS.
 *
 * The walker leaves `find` as the head, so the visible scan reads a `find` command
 * and the shell decoder sees no shell head — and `find . -exec pi-rukas-headless
 * work 5 \;` runs the driver once per match. Each body is returned whole and never
 * re-joined: its words are exactly what exec receives (see the module header).
 *
 * The body's words ARE a command, so they get the same wrapper strip the top-level
 * scan gives its own: `unwrap` runs on the body before it is handed back, which is
 * what makes `find . -exec sudo pi-rukas-headless work-lean 5 \;` the same act as the
 * call without the `sudo`. `unwrap` only strips the LEADING wrappers, which is the
 * right scope here — an unstripped wrapper keeps its word in the list, and
 * `argvCall` reads a head that bash would have execed, not one the walker invented.
 */
export function execBodies(argvs: readonly (readonly string[])[]): string[][] {
  const bodies: string[][] = [];
  for (const words of argvs) {
    if (words.length === 0 || base(words[0] ?? "") !== "find") continue;
    for (let i = 0; i < words.length; i++) {
      if (!FIND_EXEC.has(words[i] ?? "")) continue;
      const body = execAction(words, i + 1);
      if (body.length === 0) continue;
      const { argv, split } = unwrap(body);
      // `env -S 'pi-rukas-headless work-lean 5'` inside an exec: the payload is a
      // command line of its own, so its words are the body (the same reading the
      // walker gives at the top level).
      bodies.push(split ?? argv);
    }
  }
  return bodies;
}
