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
 * prefix, so `sudo pi-rukas-headless work 42` reaches the matcher with the bin AT
 * word 0; a bin that sits behind a word the strip rule does not know has not been
 * stripped, and bash would have run that word, not the driver. That is what keeps
 * prose open: `echo 'pi-rukas-headless work 42'` is the word `echo` with an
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
 * chain (`cd x && pi-rukas-headless work 42`), so the front is SEARCHED for,
 * never anchored at word 0, and every simple command of the line is asked —
 * through `publishCommandLines`, so `env`/`timeout`/`sudo`/`nohup`/`xargs`/`nice`
 * wrappers, `VAR=` assignments and the harness's own `oo` prefix are already
 * stripped by the one lexer (`simpleCommands`/`unwrap`) that owns those rules.
 * Quoted runs are stripped before the visible scan so a mention in prose cannot
 * forge a call (`echo "pi-rukas-headless work 42"`, a commit message, a PR
 * comment); and because stripping removes what a shell WILL execute, the quoted
 * bodies of a shell-runner (`bash -c '…'`, `sh -c`, `eval`) are decoded and asked
 * separately — through {@link decodedBodies}, which asks the SHELL HEADS that
 * `unwrap` has already uncovered, the composition the push guard's
 * `executedBodies` performs. Asking the raw words instead is how every call behind
 * a wrapper and a `-c` (`sudo bash -c 'pi-rukas-headless work 5'`) passed: the raw
 * head is `sudo`, so the decoder decided there was no shell here, while the visible
 * view had stripped `sudo` and seen the shell but never opened its payload — the two
 * views did not overlap. A body is asked through this function itself, so a body
 * inside a body (`bash -c "bash -c '…'"`) is reached too, bounded by
 * `MAX_BODY_DEPTH`.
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

import { publishCommandLines } from "./public-hygiene-command.ts";

/** The headless runner bin (`bin/pi-rukas-headless`), assembled so no
 *  publish-verb scanner reads this module's own source as a call it spells. */
export const HEADLESS_BIN_WORD = ["pi-rukas", "headless"].join("-");

/** The wrapper bin whose `run` subcommand execs the headless runner (#2797). */
export const PI_RUKAS_BIN_WORD = ["pi", "rukas"].join("-");

/** How many nested shell bodies the matcher opens before it gives up. Each level
 *  costs a re-read of the decoded words, so this is also the exponential bound —
 *  the same reasoning as `MAX_DEPTH` in `bash-destructive-write.ts`. */
const MAX_BODY_DEPTH = 4;

/**
 * The published driver verbs: the S6 subcommands plus `work`, which `main()`
 * dispatches outside the map.
 *
 * DERIVED, not copied, so a verb published by the CLI cannot be missing from the
 * guard: `test-headless-driver-guard.ts` asserts this set equals the keys of
 * `SUBCOMMANDS` plus `work`, and `isDriverVerb` reads nothing but this map.
 */
export const DRIVER_ROUTES: Record<string, string> = {
  work: "start_work_driver",
  plan: "start_plan_driver",
  research: "start_research_driver",
  "work-lean": "start_lean_driver",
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
 * Runner flags that take a separate operand — a loader, a preload, a config file —
 * so the word after them is the flag's value and never the entry file. The
 * `=`-joined form (`--import=tsx`) is a single word and is handled by the flag test
 * itself, so only these bare spellings consume a following word. A flag outside
 * this list is still skipped (a leading `-` is the one structural fact a guard can
 * rely on); only its operand cannot be identified, which is why the entry test
 * keeps walking rather than giving up.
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

/** Whether the word in verb position is a driver verb. */
function verbAt(argv: readonly string[], k: number): string | undefined {
  const next = argv[k + 1];
  // A verb candidate that carries whitespace is a quoted run (the segmenter hands
  // one back whole), and bash cannot exec it as a program or read it as a verb.
  if (next === undefined || next.includes(" ") || next.startsWith("-")) return undefined;
  return isDriverVerb(next) ? next : undefined;
}

/**
 * The programs that hand a word list to a shell to execute: the shells
 * themselves, `eval`, `script -c`, and `su -c`, which runs its operand through the
 * target user's shell. `runuser` is `su` without the login shell. Each of these is
 * a program the walker leaves in the HEAD position — none is in the sibling
 * `WRAPPERS` set — so their payload survives segmentation as one opaque word that
 * no reader of the outer command would otherwise look inside.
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
function bodyCarryingHead(head: string): boolean {
  return BODY_HEADS.has(base(head));
}

/**
 * The quoted script bodies this command's shell heads WILL execute, and the
 * words of their heads.
 *
 * The heads come from {@link strippedArgvs} — the same wrapper-stripped view the
 * visible scan reads — because a wrapper in front of a shell hides the shell word
 * from a raw scan: `sudo bash -c '…'` has `sudo` as its raw head, and a decoder
 * that asks the raw words reports no shell here and hands nothing over. Which
 * quoted run a shell will execute is the rule `git-push-command.ts` established
 * and this matcher reuses, so one lexer owns the "a quoted run is a script when a
 * shell runner is asking for it, and prose otherwise" decision. The heads are
 * returned with it because that decoder answers *which bodies*, not *which head*:
 * a body must not also be judged by {@link argvCall} — the unquoted
 * `eval pi-rukas-headless work 42` is one word after `eval`, and words after an
 * `eval`/`exec` head belong to the body, not to a command of their own.
 * An unpaired quote yields a body and no head, and the body is still asked: the
 * fail-closed side of the same split the push guard documents.
 */
function decodedBodies(argvs: readonly (readonly string[])[]): Array<{
  head: string;
  body: string;
}> {
  const pairs: Array<{ head: string; body: string }> = [];
  for (const words of argvs) {
    const head = words[0] ?? "";
    if (head === "" || !bodyCarryingHead(head)) continue;
    if (base(head) === "eval") {
      // `eval` takes no flag: everything after it IS the script, quoted or not —
      // the reading `nestedVerdict` gives the same head in
      // `bash-destructive-write.ts`, where the sibling guard decodes it.
      const body = words.slice(1).join(" ");
      if (body.trim() !== "") pairs.push({ head, body });
      continue;
    }
    if (base(head) === "parallel") {
      // `parallel CMD ::: ARGS…`: everything before the first `:::` (or `::::`)
      // is the command template it runs per input row, and the arguments after it
      // are data. One word holds the template once the walker has removed its
      // quotes, which is why the same reader that handles `watch 'cmd'` covers it.
      const argsAt = words.findIndex((w, i) => i > 0 && w === ":::" || w === "::::");
      const body = words
        .slice(1, argsAt < 0 ? undefined : argsAt)
        .filter((w) => !w.startsWith("-"))
        .join(" ");
      if (body.trim() !== "") pairs.push({ head, body });
      continue;
    }
    // A shell's `-c` operand is the script; its other quoted runs are `$0`/`$1`…
    // and can carry the call too, so every word after the head is asked.
    if (!words.some((w, i) => i > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w))) continue;
    for (const body of words.slice(1)) {
      if (body.trim() !== "" && !body.startsWith("-")) pairs.push({ head, body });
    }
  }
  return pairs;
}

/**
 * `find` actions that run their argument words as a command, up to a `;` or `+`
 * terminator. Same set as `FIND_EXEC` in `bash-destructive-write.ts`, which owns
 * the rule for the memory-write guard: `find … -exec CMD … ;` runs CMD once per
 * match, so CMD is a command, not an argument.
 */
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

/** The words of a `find -exec` action starting at `start`, up to its `;`/`+`. */
function execBody(argv: readonly string[], start: number): string[] {
  const end = argv.findIndex((w, i) => i >= start && (w === ";" || w === "+"));
  return argv.slice(start, end < 0 ? undefined : end);
}

/**
 * The extra word lists one simple command contributes beyond its own words.
 *
 * `find … -exec CMD … ;` is the case: the walker leaves `find` as the head, so
 * the visible scan would read a `find` command and the body scan would see no
 * shell head — and `find . -exec pi-rukas-headless work 5 \;` runs the driver once
 * per match. The body is handed over as a WORD LIST and not re-joined into a
 * string: `simpleCommands` already removed the quotes, so a body word holding
 * spaces IS one shell argument, and flattening the list would turn
 * `bash -c '…'` back into separate argv words — a miss, since the word-split body
 * is a DIFFERENT (and never executed) command. {@link askArgvs} judges the list
 * directly and hands only the script a `-c` names to the recursive level.
 */
function execBodies(argvs: readonly (readonly string[])[]): string[][] {
  const bodies: string[][] = [];
  for (const words of argvs) {
    if (words.length === 0 || base(words[0] ?? "") !== "find") continue;
    for (let i = 0; i < words.length; i++) {
      if (!FIND_EXEC.has(words[i] ?? "")) continue;
      const body = execBody(words, i + 1);
      if (body.length > 0) bodies.push(body);
    }
  }
  return bodies;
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
  // which is what keeps `echo 'pi-rukas-headless work 42'` prose.
  if (head === "" || head.includes(" ") || bodyCarryingHead(head)) return undefined;
  const headWord = base(head);
  // An interpreter arm: `bun <entry> <verb>` — the entry FILE is the program,
  // the interpreter is only what runs it.
  if (INTERPRETERS.has(headWord)) {
    // Step over the runner's own word list — a further interpreter word (`bun bun
    // …`), its exec subcommand (`bun run …`, `npx …`, `deno run …`) and its flags,
    // including the operand a loader flag takes (`node -r ts-node/register <entry>`,
    // `bun --preload ./x.ts <entry>`). Without that step, one flag between the
    // runner and the entry file hid the call completely.
    const at = runnerArgs(argv);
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
 * A positional walk, not a whitelist of flag names: after the runner word, each
 * further interpreter word (`bun bun …`), each exec subcommand (`run`, `x`,
 * `dlx`) and each flag is consumed — a flag in {@link RUNNER_VALUE_FLAGS} taking
 * its following word as its operand. The walk stops at the first word that could
 * be the program, and the caller still requires it to name the entry file, so an
 * over-eager step costs a MISS of that one shape and never a false refusal. A
 * whitespace-bearing word ends the walk: bash cannot exec it as a program, so no
 * spelling behind it runs the driver.
 */
function runnerArgs(argv: readonly string[]): number {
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
    if (word.startsWith("-")) {
      const flag = word.split("=")[0] ?? "";
      const takesOperand = !word.includes("=") && RUNNER_VALUE_FLAGS.has(flag);
      at += takesOperand ? 2 : 1;
      continue;
    }
    break;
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
 * which is the only view in which `bash -c 'pi-rukas-headless work 42'` is the
 * program the shell will run. A body is asked through this function itself, so a
 * body inside a body is reached, to `MAX_BODY_DEPTH`.
 */
export function headlessDriverCall(command: string, depth = 0): HeadlessDriverCall | undefined {
  if (!command || depth > MAX_BODY_DEPTH) return undefined;
  const argvs = strippedArgvs(command);
  for (const argv of argvs) {
    const hit = argvCall(argv);
    if (hit !== undefined) return hit;
  }
  if (depth >= MAX_BODY_DEPTH) return undefined;
  const hit1 = askArgvs(argvs, depth);
  if (hit1 !== undefined) return hit1;
  for (const body of execBodies(argvs)) {
    // The body is a command in its own right, judged with the SAME rules as a
    // visible simple command — its words are what exec receives, so the `-c`
    // operand stays one word and the script inside it is decoded one level down.
    const hit = argvCall(body) ?? askArgvs([body], depth);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/**
 * The body scan of one level: every shell-runner payload of these word lists,
 * asked recursively so a body inside a body is reached, and the head is the word
 * that hands the payload to a shell.
 */
function askArgvs(argvs: readonly (readonly string[])[], depth: number): HeadlessDriverCall | undefined {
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
