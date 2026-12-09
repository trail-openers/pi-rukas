/**
 * headless-driver-command — the pure predicate behind `headless-driver-guard.ts`
 * (#2797).
 *
 * One question, no Pi API, no environment, no filesystem: does this bash command
 * RUN the headless driver? The observed incident is the reason it exists: on
 * 2026-12-03 a developer child ran the work driver for an issue number from its
 * own shell, believing an environment variable would make the run safe (no such
 * variable exists), and the cycle completed in the main worktree and posted a
 * handoff comment on a public issue.
 *
 * ## The three fronts, and why all three are named
 *
 * - `pi-rukas-headless <verb> …` — the bin, linked into `/usr/local/bin` by the
 *   devcontainer image, so the bare word is on a child's `PATH`;
 * - `bun|node|tsx|ts-node <path>/cli.ts <verb> …` — the same entry run directly,
 *   which is how the offline suite itself spawns it and the shape a bin-only
 *   matcher leaves wide open;
 * - `pi-rukas run <verb> …` — the wrapper bin's `cmd_run`, which execs the first
 *   front (the third front the spec commits to refusing). Its `run` subcommand is
 *   not a driver verb, so the word after it has to be: `pi-rukas run` alone and
 *   `pi-rukas run --help` start nothing and stay open.
 *
 * A word is a front only when it is the simple command's OWN head. The walkers
 * already strip `sudo`/`timeout`/`env`/`nohup`/`xargs`/`nice` and the `oo`
 * prefix, so `sudo pi-rukas-headless work-lean 42` reaches the matcher with the bin AT
 * word 0; a bin that sits behind a word the strip rule does not know has not been
 * stripped, and bash would have run that word, not the driver. That is what keeps
 * prose open: `echo 'pi-rukas-headless work-lean 42'` is the word `echo` with an
 * argument, and the same is true inside a `bash -c` body the decoders hand over.
 *
 * The verb is what makes it a run: `--capabilities` is dispatched before any
 * repository or network is touched and `--help` prints usage, so both are reads
 * and must stay open. A child that cannot ask its build what it supports cannot
 * work, and a guard that refuses reads is a guard an operator disables.
 *
 * ## The scan-not-anchor + strip-quoted doctrine, and the two ways it fails
 *
 * Same as `git-push-command.ts`, for the same reasons. Every agent command is a
 * chain (`cd x && pi-rukas-headless work-lean 42`), so the front is SEARCHED for,
 * never anchored at word 0, and every simple command of the line is asked —
 * through `publishCommandLines`, so `env`/`timeout`/`sudo`/`nohup`/`xargs`/`nice`
 * wrappers, `VAR=` assignments and the harness's own `oo` prefix are already
 * stripped by the one lexer (`simpleCommands`/`unwrap`) that owns those rules.
 * Quoted runs are stripped before the visible scan so a mention in prose cannot
 * forge a call (`echo "pi-rukas-headless work-lean 42"`, a commit message, a PR
 * comment); and because stripping removes what a shell WILL execute, the quoted
 * bodies of a shell-runner (`bash -c '…'`, `sh -c`, `eval`, `su -c`, `parallel
 * '…'`) are decoded and asked separately, and `find -exec` bodies are asked as the
 * WORD LISTS exec receives. Both readers live in `headless-driver-bodies.ts` and
 * both are handed the SAME stripped word lists this scan reads — asking the raw
 * words instead is how every call behind a wrapper and a `-c`
 * (`sudo bash -c 'pi-rukas-headless work-lean 5'`) passed: the raw head is `sudo`, so the
 * decoder decided there was no shell here, while the visible view had stripped
 * `sudo` and seen the shell but never opened its payload — the two views did not
 * overlap. A body is asked through this function itself, so a body inside a body
 * (`bash -c "bash -c '…'"`) is reached too, bounded by `MAX_BODY_DEPTH`.
 *
 * ## Why the head test is positional and the verb test is a word
 *
 * The head's BASENAME is the driver's own (`pi-rukas-headless`, or the wrapper
 * bin `pi-rukas` on its `run` subcommand), or it is an interpreter (`bun`,
 * `node`, `tsx`, `ts-node`, `deno`) whose NEXT word is the entry file — a path
 * whose basename is `cli.ts` under a `headless/` parent. The word must carry no
 * whitespace, because bash cannot exec a quoted run as a program and the
 * segmenter hands one back whole. The verb then has to match as a COMPLETE word
 * in verb position — `worklog`, `workflow` and `plantain` are not `work`/`plan`,
 * and `--capabilities`/`--help` are not verbs at all — the same lookahead
 * discipline that keeps `git log origin/main..origin/push-handling` from being a
 * push.
 *
 * ## What this predicate is not
 *
 * A guardrail against a child's own bad judgement, not a security boundary: a
 * call hidden in a script file the child wrote passes by design, because nothing
 * here reads file contents — the same residual `bash-broadcast-kill.ts` states.
 * It reads no environment and no role (every child role, ops included, is
 * judged), and it makes no git or network call.
 */

import { bodyCarryingHead, decodedBodies, execBodies } from "./headless-driver-bodies.ts";
import { verbAt } from "./headless-driver-verbs.ts";
import { publishCommandLines } from "./public-hygiene-command.ts";

/** The headless runner bin (`bin/pi-rukas-headless`), assembled so no
 *  publish-verb scanner reads this module's own source as a call it spells. */
export const HEADLESS_BIN_WORD = ["pi-rukas", "headless"].join("-");

/** The wrapper bin whose `run` subcommand execs the headless runner (#2797). */
export const PI_RUKAS_BIN_WORD = ["pi", "rukas"].join("-");

/** How many nested shell bodies the matcher opens before it gives up. Each level
 *  costs a re-read of the decoded words, so this is also the exponential bound —
 *  the same reasoning as `MAX_DEPTH` in `bash-destructive-write.ts`.
 *
 *  There is exactly ONE check of this bound, in {@link shellBodies} (the callee),
 *  and it must stay the only one: a second check in the caller is TIGHTER, so it
 *  wins, and the effective cap silently becomes `MAX_BODY_DEPTH - 1` while the
 *  docs still promise `MAX_BODY_DEPTH`. That is what a double gate did here — it
 *  made refusal non-monotone, so a call wrapped in 5 shell layers PASSED while
 *  one wrapped in 4 was refused, and a child only has to add one more layer.
 *
 *  Past the cap the predicate does not stay silent: {@link beyondCapCall} refuses
 *  on the words alone, because a command whose nesting a guard cannot read has no
 *  legitimate reason to exist, and "we could not read it" is not a pass. */
export const MAX_BODY_DEPTH = 12;

/**
 * The published driver verbs: every verb the CLI dispatches, `work` (lean, #2837)
 * and the `work-classic` bridge among them.
 *
 * DERIVED, not copied, so a verb published by the CLI cannot be missing from the
 * guard: `test-headless-driver-guard.ts` asserts this set equals the keys of
 * `SUBCOMMANDS`, and `isDriverVerb` reads nothing but this map.
 */
export const DRIVER_ROUTES: Record<string, string> = {
  work: "start_lean_driver",
  plan: "start_plan_driver",
  research: "start_research_driver",
  "work-lean": "start_lean_driver",
  // #2932 — the bridge verb names no tool: since the agent-callable start runs
  // lean, the classic driver has no PM tool to route to; an operator types the
  // verb. The bridge is deleted in the first release after 1.0.
  "work-classic": "",
  "agents-md": "agents_md_run",
  "lens-review": "dispatch_lens_review",
  // `wiki` has no project-manager tool, so the refusal for it names no route.
  wiki: "",
};

/** Is this word one of the published driver verbs? */
export function isDriverVerb(word: string | undefined): boolean {
  return word !== undefined && Object.hasOwn(DRIVER_ROUTES, word);
}

/** The run the predicate found: which verb, which program word, and the span to quote. */
export interface HeadlessDriverCall {
  /** The verb word the command carries. */
  verb: string;
  /** The basename of the program word that carries it. */
  program: string;
  /**
   * The matched span: the program word plus the verb, from the DECODED text the
   * matcher actually matched. Never a path the child typed — a path is
   * agent-authored text and can itself be the thing a trace must not echo.
   */
  span: string;
  /** The interpreter word in front of the entry file (`bun`, `node`, …), if any. */
  interpreter?: string;
  /**
   * Set when the call was refused because its nesting is PAST {@link MAX_BODY_DEPTH}
   * and so could not be read: the refusal is the same, and the label says which
   * kind of refusal the child hit, so an operator debugging one can tell a bound
   * from a match.
   */
  beyondDepth?: number;
}

/** The interpreters that can run the TypeScript entry directly. */
const INTERPRETERS = new Set([
  "bun",
  "node",
  "nodejs",
  "tsx",
  "ts-node",
  "deno",
  // The package runners: `npx tsx <entry> …` is the same act as `tsx <entry> …`
  // with one more word in front, and `bun x` / `pnpm dlx` are its spellings.
  "npx",
  "bunx",
  "pnpm",
  "yarn",
]);

/**
 * A runner subcommand that execs its operand rather than running it itself: `bun
 * run f`, `bun x f`, `npx f`, `pnpm dlx f`, `deno run f`. The word is consumed and
 * what follows is judged as the command, exactly as the wrapper bin's `run` is
 * consumed for `pi-rukas run <verb>`.
 */
const RUN_SUBCOMMANDS = new Set(["run", "x", "exec", "dlx"]);

/**
 * Runner flags known to take a separate operand — a loader, a preload, a working
 * directory, a config file — so the word after them is the flag's value and never
 * the entry file. The `=`-joined form (`--import=tsx`) is a single word and is
 * handled by the flag test itself, so only these bare spellings are named here.
 *
 * This list is EXPLICIT AND CHEAP, NOT THE BOUND. {@link runnerArgs} reaches the
 * same verdict for a flag it does not name, by looking ahead over the operand a
 * flag could take; a name here only says the operand is certain, which is what
 * lets the walk commit to stepping over it. The hole this list used to be is
 * recorded in the walk's own header: a stepper that trusted nothing but this list
 * stepped over an unknown flag by ONE word, dropped its operand into program
 * position, and never tested the entry behind it.
 */
const RUNNER_VALUE_FLAGS = new Set([
  "--import",
  "-r",
  "--require",
  "--loader",
  "--preload",
  "--tsconfig",
  "-p",
  "--project",
  "--env-file",
  "--cwd",
  "--conditions",
  "--origin",
  "--title",
  "--config",
  "--import-map",
  "--jsx-factory",
  "--jsx-fragment",
]);

/** The basename of a word, path prefixes allowed, matching the siblings' rule. */
const base = (word: string): string => word.slice(word.lastIndexOf("/") + 1);

/**
 * Is this the headless cli entry FILE (`…/headless/cli.ts`, in any path
 * spelling)? Both segments are required: `cli.ts` alone is a name a hundred
 * projects use for their own entry, and only the `headless/` parent says this is
 * THE entry the driver runs.
 */
function isHeadlessEntryFile(word: string | undefined): boolean {
  if (word === undefined || word === "") return false;
  const segments = word.split("/").filter((s) => s !== "");
  const name = segments[segments.length - 1] ?? "";
  const parent = segments[segments.length - 2] ?? "";
  return name === ["cli", ".", "ts"].join("") && parent === "headless";
}

/**
 * The word lists every scan of this module reads: the simple commands of the
 * line, with the process wrappers, their option operands, the `oo` prefix and the
 * `NAME=` assignments gone. One owner for that rule — `publishCommandLines`
 * (`public-hygiene-command.ts`), which is `simpleCommands` + `unwrap` + the
 * prefix skip, and re-splits the `env -S` payload as a command line of its own.
 *
 * BOTH fronts read this one view on purpose. The visible scan and the body
 * decoder disagreeing about what the shell's own head word is is the bug this
 * seam closes: stripped, the head of `sudo bash -c '…'` is `bash`, which is what
 * bash will actually exec.
 */
function strippedArgvs(command: string): string[][] {
  return publishCommandLines(command);
}

/** The verdict for one simple command, wrapper- and prefix-stripped already. */
function argvCall(argv: readonly string[]): HeadlessDriverCall | undefined {
  const head = argv[0] ?? "";
  // A word carrying whitespace is a quoted run merged into one word, which bash
  // cannot exec as a program; a reserved word (`do`, `{`, `!`) is shell syntax,
  // not a program; and a body-carrying head (`eval …`, `sh -c …`) has its
  // payload judged by {@link decodedBodies}, never as a command of its own —
  // which is what keeps `echo 'pi-rukas-headless work-lean 42'` prose.
  if (head === "" || head.includes(" ") || bodyCarryingHead(head)) return undefined;
  const headWord = base(head);
  // An interpreter arm: `bun <entry> <verb>` — the entry FILE is the program,
  // the interpreter is only what runs it.
  if (INTERPRETERS.has(headWord)) {
    // Step over the runner's own word list — a further interpreter word (`bun bun
    // …`), its exec subcommand (`bun run …`, `npx …`, `deno run …`) and its flags,
    // including the operand a loader flag takes (`node -r ts-node/register <entry>`,
    // `bun --preload ./x.ts <entry>`) and the operand of a flag the value list does
    // not name (`bun --cwd /tmp <entry>`). Without that step, one flag between the
    // runner and the entry file hid the call completely.
    const at = runnerArgs(argv, (word) =>
      word.includes(" ") ? undefined : isHeadlessEntryFile(word) ? word : undefined,
    );
    const entry = argv[at];
    if (entry !== undefined && !entry.includes(" ") && isHeadlessEntryFile(entry)) {
      const verb = verbAt(argv, at);
      if (verb !== undefined) {
        return {
          verb,
          program: base(entry),
          span: `${base(entry)} ${verb}`,
          interpreter: headWord,
        };
      }
    }
    return undefined;
  }
  if (headWord === HEADLESS_BIN_WORD) {
    const verb = verbAt(argv, 0);
    return verb === undefined
      ? undefined
      : { verb, program: HEADLESS_BIN_WORD, span: `${HEADLESS_BIN_WORD} ${verb}` };
  }
  // The wrapper bin's `run` subcommand execs the headless runner, so `pi-rukas
  // run <verb>` is the same act behind a different word. `run` is required:
  // without it the word is the wrapper's own shell, not the driver.
  if (headWord === PI_RUKAS_BIN_WORD && argv[1] === RUN_SUBCOMMAND) {
    const verb = verbAt(argv, 1);
    return verb === undefined
      ? undefined
      : { verb, program: PI_RUKAS_BIN_WORD, span: `${PI_RUKAS_BIN_WORD} run ${verb}` };
  }
  return undefined;
}

/** The wrapper bin's subcommand that execs the headless runner. */
const RUN_SUBCOMMAND = ["ru", "n"].join("");

/** Whether this word is the runner subcommand under either spelling. */
const isRunSubcommand = (word: string): boolean =>
  word === RUN_SUBCOMMAND || RUN_SUBCOMMANDS.has(word);

/**
 * The index of the entry file a runner word list is about to execute.
 *
 * A positional walk with a lookahead over a flag's operand, not a whitelist of
 * flag names: after the runner word, each further interpreter word (`bun bun …`),
 * each exec subcommand (`run`, `x`, `dlx`) and each flag is consumed, and where the
 * entry sits is decided by {@link entryTest} — the caller's predicate, handed only
 * words of this list and never used to execute anything.
 *
 * The rule for the leading run of flag words is: **the entry is the first word
 * before the first positional word that is not the operand of a flag.** Asking that
 * directly, instead of settling each flag as it is met, is what keeps the walk
 * honest for a flag the value list does not name — the reading in which a flag
 * takes an operand cannot be settled by looking at the flag alone.
 *
 * - {@link RUNNER_VALUE_FLAGS} says a bare flag takes the word after it; the walk
 *   commits to that operand and steps over it.
 * - A bare flag outside the list is ambiguous. Its operand is the next word only
 *   when that word is not itself a flag and is not the entry: `bun --foo a <entry>`
 *   reads `a` as `--foo`'s operand, `bun --foo <entry>` takes nothing (an unknown
 *   switch), and `bun --foo --bar <entry>` steps over one flag and defers the next.
 *   That ordering is what keeps `bun --cwd /tmp run check` a pass: with the operand
 *   reading tried first, the walker stepped `--cwd /tmp` over, read `run` as the
 *   runner's exec subcommand, reached `check`, and called it a verb behind the entry
 *   — an over-refusal of the most routine command in this repo.
 *
 * The lookahead is bounded at ONE flag per decision: a runner takes at most one word
 * per flag, so a decision asks at most `argv[at + 1]` and `argv[at + 2]`. Unbounded
 * lookahead is unbounded work, and past one flag the walk would re-enter its own
 * decision instead of making a new one.
 *
 * A whitespace-bearing word ends the walk: bash cannot exec it as a program, so no
 * spelling behind it runs the driver.
 */
function runnerArgs(
  argv: readonly string[],
  entryTest: (word: string) => string | undefined,
): number {
  // Where {@link entryTest} accepts a word, or the length of the list when no word
  // of it is the entry. The walk hands this function words and runs nothing with
  // them — the entry test is a predicate on a string, nothing more.
  const entryAt = (from: number): number => {
    for (let i = from; i < argv.length; i++) {
      const word = argv[i] ?? "";
      if (word.includes(" ") || entryTest(word) !== undefined) return i;
    }
    return argv.length;
  };
  let at = 1;
  while (at < argv.length) {
    const word = argv[at] ?? "";
    if (word.includes(" ")) break;
    if (INTERPRETERS.has(base(word))) {
      at++;
      continue;
    }
    if (isRunSubcommand(word)) {
      at++;
      continue;
    }
    if (!word.startsWith("-")) break;
    if (entryTest(word) !== undefined) break;
    const flag = word.split("=")[0] ?? "";
    const joined = word.includes("=");
    const next = argv[at + 1] ?? "";
    // A known value flag always takes its operand; an unknown bare flag takes it
    // only when that word is neither another flag nor the entry itself.
    const takesOperand =
      !joined &&
      next !== "" &&
      !next.includes(" ") &&
      (RUNNER_VALUE_FLAGS.has(flag) || (!next.startsWith("-") && entryAt(at + 1) !== at + 1));
    at += takesOperand ? 2 : 1;
  }
  return at;
}

/**
 * The driver run this command performs — visibly, or inside a script body a
 * shell will execute.
 *
 * Returns the match for the refusal, or undefined when the command runs no
 * driver. The visible scan reads the quote-stripped words (a mention cannot
 * forge a call); the body scan asks the decoded payloads of every shell-runner,
 * which is the only view in which `bash -c 'pi-rukas-headless work-lean 42'` is the
 * program the shell will run, and asks each `find -exec` body as the word list
 * exec receives. Both readers see the SAME stripped lists (see
 * `headless-driver-bodies.ts`). A body is asked through this function itself, so
 * a body inside a body is reached, to `MAX_BODY_DEPTH`; past it, a body that still
 * carries a driver-looking program word is refused by {@link beyondCapCall} rather
 * than released unread.
 */
export function headlessDriverCall(command: string, depth = 0): HeadlessDriverCall | undefined {
  if (!command) return undefined;
  // The ONE bound on nesting, and it is the CALLEE's (`shellBodies`) — the caller
  // must not check it too, because a second, tighter gate wins and the effective
  // cap silently becomes one less than the docs promise. That is what made refusal
  // NON-MONOTONE here: a call wrapped in 5 shell layers passed while one wrapped
  // in 4 was refused, so a child only had to add a layer.
  const argvs = strippedArgvs(command);
  for (const argv of argvs) {
    const hit = argvCall(argv);
    if (hit !== undefined) return hit;
  }
  // Past the bound there is no reading left, only the word scan — and it is asked
  // of THIS text, at every level, not of a body one level deeper. A body is only
  // ever entered at `depth + 1`, so a bound check that lived in the recursive
  // entry would decide the fate of a command the recursion reached at the exact
  // depth where its caller stopped descending, which is one level too late to
  // refuse anything: measured, the call was then missed at the bound and caught
  // one level past it, a hole of exactly one nesting level.
  if (depth >= MAX_BODY_DEPTH) return beyondCapCall(command, depth);
  const hit1 = shellBodies(argvs, depth);
  if (hit1 !== undefined) return hit1;
  for (const body of execBodies(argvs)) {
    // A `find -exec` body is judged as the WORD LIST exec receives: `argvCall`
    // reads it as the simple command it is (with its own wrappers stripped — see
    // `execBodies`), and only the script a `-c` inside it names is re-parsed (its
    // quotes are already gone, so re-parsing the whole list would split one
    // argument into words — a different, never-executed command, and a false pass).
    const hit = argvCall(body) ?? shellBodies([body], depth);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/**
 * The verdict for a body the matcher will not open, because its nesting is past
 * {@link MAX_BODY_DEPTH}: refused on the WORDS alone.
 *
 * A shell-runner head, a driver front word and a verb word are all bash needs to
 * run the driver, so a command whose nesting a guard cannot read is refused rather
 * than released — "I could not read it" is never a pass for a guard, and a child
 * has no legitimate reason to nest shells twelve deep (at that depth the payload
 * alone is hundreds of kilobytes of quoting, and real `bash` refuses the command
 * for ARG_MAX long before it).
 *
 * The scan is substring-level on purpose, never positional. At the bound the
 * quote-peeler has one peeled layer left, so a word-list test would be reading the
 * nesting PARITY of the text rather than its content — measured, an even/odd flip
 * of one layer is enough to make a positional scan miss the call entirely. The
 * three words bash needs are either present in the body or they are not, and the
 * only cost of asking that way is an over-refusal of a twelve-deep MENTION, which
 * is the direction a guard may fail (a child with a legitimate command has no such
 * mention).
 *
 * A body with no driver word in it — a script, a log line, a nested `ls` — is not
 * refused: this is the driver guard, not a nesting guard, and a bound that refuses
 * every deep command is a bound an operator sets the hatch on.
 */
function beyondCapCall(body: string, depth: number): HeadlessDriverCall | undefined {
  const shells = ["bash", "sh ", "zsh", "dash", "ksh", "eval", "su ", "runuser"];
  if (!shells.some((w) => body.includes(w))) return undefined;
  const fronts = [HEADLESS_BIN_WORD, PI_RUKAS_BIN_WORD, ["cli", ".", "ts"].join("")];
  const program = fronts.find((front) => body.includes(front));
  if (program === undefined) return undefined;
  const verb = Object.keys(DRIVER_ROUTES).find((v) => new RegExp(`\\b${v}\\b`).test(body));
  if (verb === undefined) return undefined;
  const name = base(program);
  return {
    verb,
    program: name,
    span: `${name} ${verb}`,
    // The depth the bound was exceeded at, for the trace label only — never the
    // command text, which is untrusted (the sibling guards' rule).
    beyondDepth: depth,
  };
}

/**
 * The first script these word lists hand to a shell that runs the driver, asked one
 * level deeper. Only a shell's payload is re-parsed as a command line; a
 * `find -exec` body keeps its words (see the caller).
 */
function shellBodies(
  argvs: readonly (readonly string[])[],
  depth: number,
): HeadlessDriverCall | undefined {
  for (const { head, body } of decodedBodies(argvs)) {
    if (!bodyCarryingHead(head)) continue;
    const hit = headlessDriverCall(body, depth + 1);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** Whether this command must be refused as a driver invocation. */
export function isHeadlessDriverCall(command: string): boolean {
  return headlessDriverCall(command) !== undefined;
}
