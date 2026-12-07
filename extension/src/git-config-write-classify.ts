/**
 * git-config-write-classify — what a `git` command WRITES of a repository's
 * configuration (#2880).
 *
 * The pure half of the shared-config guard: words in, verdict out. No filesystem,
 * no environment, no git call — the caller resolves the target and decides what a
 * write into the checkout means.
 *
 * ## The two subcommands, and why only these two
 *
 * `git config` writes any key it is handed, and `git remote add|set-url|remove|
 * rename|set-head|set-branches` write `remote.<name>.*`. Both write `.git/config`
 * — which, for a worktree, is the ONE file every sibling worktree of that checkout
 * reads. Everything else is left alone, because a command that writes no
 * configuration cannot pollute it: `git remote -v`, `git remote show`, `git remote
 * get-url` and every `config` read form are reads.
 *
 * ## The three answers, and the direction each one goes
 *
 * - `write` — a config or remote mutation this guard exists to refuse.
 * - `read` — a form that writes no configuration. The command runs.
 * - `unreadable` — an invocation this module cannot classify: an unknown leading
 *   global option, an alias DEFINED on the command line (`-c alias.x=config`), a
 *   command that does not lex, or a `git` whose subcommand never appears. The
 *   caller refuses.
 *
 * `unreadable` is load-bearing, and is why classification is three-valued rather
 * than a boolean. Git resolves an `alias.` defined on argv AFTER the verb lookup,
 * so `git -c alias.x=config x user.name y` really does run a config write while the
 * verb visible here is `x`. Resolving that would mean becoming a second git, and a
 * second git can disagree with the real one — so an argv carrying its own alias
 * definition is refused rather than reasoned about. An unknown leading global costs
 * the same refusal: a new flag may cost a blocked call, never an ungated write into
 * the shared config.
 *
 * ## Why `--file` is the only redirect
 *
 * A LOCAL (the default) or `--worktree` scoped write has no environment override:
 * nothing in the command's own environment moves it off the repository git found.
 * `--file <path>` / `-f <path>` name a destination, so they redirect, and the
 * caller allows a redirected write wherever it lands.
 *
 * `--blob` does not. It names a source OBJECT, not a destination, and the sibling
 * classifier in `write-fence-bash-git.ts` already reads it as read-only
 * (`CONFIG_NOT_SHARED`); it is a read here too, for the same reason, rather than a
 * second table that can disagree.
 *
 * `--global` and `--system` are OUT of this guard's scope — they write the user's
 * own config, which the operator chose — so they answer `read`, which is what keeps
 * them open. `-e`/`--edit` stays a write for symmetry with the sibling classifier;
 * the child's no-op editor (`GIT_EDITOR=true`) is not the reason for the refusal
 * and is not a reason to allow it.
 *
 * ## What this module cannot see
 *
 * The command's own text, only. An alias defined in a repository's own config files
 * (rather than on argv) resolves after the verb lookup and is out of reach; so is a
 * write issued inside a codemode script or a test process, which is not a bash tool
 * call at all. Both are stated as residuals in `git-config-write-guard.ts` and in
 * the troubleshooting entry, not silently omitted here.
 */

import { commandEnvAssignments } from "./git-config-command-env.ts";
import { splitFlagCarryingGit, splitStringCommand } from "./git-config-env-split.ts";
import { decodedBodies, execBodies } from "./headless-driver-bodies.ts";
import type { Word } from "./write-fence-bash-lex.ts";
import { lex } from "./write-fence-bash-lex.ts";
import { stripPrefix } from "./write-fence-bash-split.ts";
import { operandsWith, optionValues, simpleCommands } from "./write-fence-bash-split.ts";

/** How this module reads one `git` invocation. */
export type GitConfigWriteVerdict = "write" | "read" | "unreadable";

/** What the guard needs from one `git` invocation: the verdict, and how dynamic it is. */
export interface GitConfigCall {
  verdict: GitConfigWriteVerdict;
  /** The subcommand, when one was reached (`config`, `remote`, …). */
  sub?: string;
  /** True when a word the verdict rests on came from a run-time expansion. */
  dyn: boolean;
}

/** `git config` modes that write — the sibling classifier's `CONFIG_WRITE_MODES`. */
const CONFIG_WRITE_MODES = [
  "--add",
  "--unset",
  "--unset-all",
  "--replace-all",
  "--remove-section",
  "--rename-section",
  "--edit",
  "-e",
];

/** `git config` modes that only read: the sibling's `CONFIG_READ_MODES`, plus the two scope-display flags. */
const CONFIG_READ_MODES = [
  "--get",
  "--get-all",
  "--get-regexp",
  "--get-urlmatch",
  "--get-color",
  "--get-colorbool",
  "--list",
  "-l",
  "--show-origin",
  "--show-scope",
];

/**
 * Scopes and sources that are not the repository's shared config.
 *
 * `--global` / `--system` write outside the checkout (out of this guard's scope, so
 * they read); `--file` / `-f` redirect the write to a named file; `--blob` names a
 * source object and writes nothing.
 */
const CONFIG_NOT_SHARED = ["--global", "--system", "--file", "-f", "--blob"];

/** `git config` options that take a separate value, so the value is not a key or a value operand. */
const CONFIG_VALUED = ["--type", "--default", "--comment", "--file", "-f", "--blob"];

/** The `git remote` subcommands that write the configuration. `rm` is `remove`'s alias. */
const REMOTE_WRITE_SUBS = ["add", "set-url", "remove", "rm", "rename", "set-head", "set-branches"];

/** The `git remote` forms that only read (`-v`/`-vv` are `show`'s short spellings). */
const REMOTE_READ_SUBS = ["-v", "-vv", "--verbose", "show", "get-url"];

/** The `git remote` options that take a separate value, so the value is not the subcommand. */
const REMOTE_VALUED = ["-f", "--fetch", "-t", "--tags", "-m", "--mirror", "--no-fetch", "--track"];

/** Globals that take no value, so the word after them can be the subcommand. */
const VALUELESS_GLOBAL = [
  "--no-pager",
  "--paginate",
  "-p",
  "-P",
  "--no-replace-objects",
  "--bare",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
  "--no-lazy-fetch",
  "--no-advice",
];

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
const VALUE_TAKING_GLOBAL = [
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
];

/** The globals whose value is a config key, and can therefore define an alias. */
const CONFIG_ALIAS_DEFINERS = ["-c", "--config-env"];

/** Whether this config assignment sets a key in git's `alias.` section (ASCII-case-insensitive there). */
function definesAlias(assignment: string): boolean {
  // The glued short form (`-calias.x=c`) arrives with its own `-c` still attached,
  // because that spelling puts the value in the same token as the letter.
  return assignment.replace(/^-c/, "").toLowerCase().startsWith("alias.");
}

/** Git's own leading global options, and how many argument words each consumes. */
export interface GlobalSpan {
  /** How many leading words are global options; the word at this index is the subcommand. */
  span: number;
  /** False when a word this classifier cannot reason about was met: the caller must refuse. */
  ok: boolean;
}

/**
 * How many leading words of a `git` argument list are git's GLOBAL options, and
 * whether all of them were classifiable.
 *
 * Git parses global options BEFORE the verb, so `git -c k=v config user.name x` IS
 * a config write and `git -C dir remote set-url …` IS a remote write: a classifier
 * that read the first word alone calls both reads and waves the write through. A
 * value-taking global is consumed with its value in both `--opt=value` and
 * `--opt value` form, and a short option may glue its value to its letters
 * (`-Cdir`, `-ca=b`), so its NAME is the first two characters however the rest of
 * the token is spelled.
 *
 * `ok: false` — the fail-closed answer — for an unknown leading option, and for a
 * `-c` / `--config-env` that DEFINES an alias in either spelling, glued or spaced.
 * Neither can be stepped past: the glued form never reaches the long-option arm, so
 * it is asked of its own slice first.
 */
export function gitGlobalOptionSpan(argv: readonly string[]): GlobalSpan {
  let i = 0;
  while (i < argv.length) {
    const token = argv[i] ?? "";
    if (!token.startsWith("-")) return { span: i, ok: true };
    // `--` ends git's global options: every word after it is the subcommand and
    // its own arguments, so a verb-shaped or option-shaped operand there must not
    // be read as a global (`git -- -x config user.name y` writes).
    if (token === "--") return { span: i + 1, ok: true };
    const eq = token.indexOf("=");
    const name = eq === -1 ? token : token.slice(0, eq);
    if (!token.startsWith("--") && token.length > 2) {
      // `-pP` is two valueless flags; `-ca=b` is one flag carrying its own value.
      const letter = token.slice(0, 2);
      if (letter === "-c" && definesAlias(token.slice(2))) return { span: i, ok: false };
      if (!VALUE_TAKING_GLOBAL.includes(letter) && !VALUELESS_GLOBAL.includes(letter)) {
        return { span: i, ok: false };
      }
      i++;
      continue;
    }
    if (VALUELESS_GLOBAL.includes(name)) {
      i++;
      continue;
    }
    if (VALUE_TAKING_GLOBAL.includes(name)) {
      // An alias defined on the command line renames the verb git will run, so it is
      // refused BEFORE the span advances: both the glued (`-calias.x=c`) and the
      // spaced (`-c alias.x=c`) spellings, and neither steppable past the other.
      if (CONFIG_ALIAS_DEFINERS.includes(name)) {
        const value = eq === -1 ? (argv[i + 1] ?? "") : token.slice(eq + 1);
        if (definesAlias(value)) return { span: i, ok: false };
      }
      i += token.includes("=") ? 1 : 2;
      continue;
    }
    if (name === "--exec-path") {
      i++;
      continue;
    }
    return { span: i, ok: false };
  }
  return { span: i, ok: true };
}

/**
 * Whether `args` carries `name`, as `--name`, `--name=value`, or a short option with
 * its value attached (`-fout.cfg`).
 *
 * The attached short spelling matters: a two-character short option carries its
 * value on its own letters, so `-f out.cfg` and `-fout.cfg` are the same redirect,
 * and a name-only comparison reads the second as absent — calling a redirected write
 * a shared-config write.
 */
function hasOption(args: Word[], name: string): boolean {
  if (name.length === 2 && name[0] === "-" && name[1] !== "-") {
    return args.some((a) => a.text === name || (a.text.startsWith(name) && a.text.length > 2));
  }
  return args.some(
    (a) => a.text === name || (name.startsWith("--") && a.text.startsWith(`${name}=`)),
  );
}

/** Whether a `git remote` argument list runs a subcommand that writes the configuration. */
function remoteWrites(rest: Word[]): boolean {
  const ops = operandsWith(rest, REMOTE_VALUED);
  const head = ops[0]?.text;
  if (head === undefined) return false; // `git remote` alone lists remotes: a read.
  if (REMOTE_READ_SUBS.includes(head) || ops.some((w) => REMOTE_READ_SUBS.includes(w.text))) {
    return false;
  }
  return REMOTE_WRITE_SUBS.includes(head);
}

/**
 * Whether a `git config` argument list writes the repository's own configuration.
 *
 * A redirect or an out-of-scope source settles the answer before anything else
 * (`--file`, `-f`, `--blob`, `--global`, `--system`); then a write mode; then a read
 * mode; then the positional shape — a key AND a value with no mode at all is git's
 * set form.
 */
function configWrites(rest: Word[]): boolean {
  if (CONFIG_NOT_SHARED.some((f) => hasOption(rest, f))) return false;
  if (CONFIG_WRITE_MODES.some((f) => hasOption(rest, f))) return true;
  if (CONFIG_READ_MODES.some((f) => hasOption(rest, f))) return false;
  return operandsWith(rest, CONFIG_VALUED).length >= 2;
}

/**
 * The verdict on one `git` invocation, given its argument words (the `git` word
 * itself excluded).
 *
 * Fails closed twice: a leading option this module cannot classify, and a `git` with
 * no subcommand behind its options, both answer `unreadable` rather than `read`.
 */
export function gitConfigWriteCall(args: readonly Word[]): GitConfigCall {
  const dyn = args.some((a) => a.dyn);
  const span = gitGlobalOptionSpan(args.map((a) => a.text));
  if (!span.ok) return { verdict: "unreadable", dyn: true };
  if (span.span >= args.length) return { verdict: "unreadable", dyn: true };
  const sub = args[span.span]?.text ?? "";
  const rest = args.slice(span.span + 1);
  // A word that still looks like an option where the subcommand belongs is a verb
  // this module cannot name — `git -- -x config user.name y` reaches here with
  // `-x` as its `sub` because `--` ended the globals and everything after it is
  // literal. Git would reject the invocation, but a classifier that called an
  // unrecognised verb a read is a classifier that lets a renamed write through, so
  // the unknown verb is `unreadable` and the caller refuses.
  if (sub.startsWith("-")) return { verdict: "unreadable", dyn: true };
  if (sub === "config") return { verdict: configWrites(rest) ? "write" : "read", sub, dyn };
  if (sub === "remote") return { verdict: remoteWrites(rest) ? "write" : "read", sub, dyn };
  return { verdict: "read", sub, dyn };
}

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
  /** Each `-C <dir>` the command applied, in order — the last one wins, as it does in git. */
  chdir: Word[];
  /**
   * Environment variables the command word itself assigned (`GIT_DIR=… git …`,
   * and the `env GIT_DIR=… git …` spelling), read off the RAW words before the
   * shared prefix strip took them — see `git-config-command-env.ts`. A repeated
   * assignment keeps its last value, as the shell's does. Without these the
   * resolver reads nothing, falls back to the call's own directory, and reports a
   * write aimed at the checkout from a scratch directory as a scratch write.
   */
  env: Record<string, Word>;
  /** True when any word involved is a run-time expansion the caller cannot resolve. */
  dyn: boolean;
  /** True when the command did not lex at all: the caller refuses it without inspecting it. */
  unlexable: boolean;
}

/**
 * Every `git` invocation a command runs, in the order the command runs them.
 *
 * Chains (`&&`, `;`, `|`), subshells and command substitutions are split into simple
 * commands by the fence's own splitter and each is stripped to its command word;
 * shell bodies (`bash -c '…'`, `eval`, `parallel '…'`, `su -c`) and `find -exec`
 * actions are decoded and asked as commands of their own, which is the shape a
 * word-stripping scan alone misses. An `env -S <string>` / `env --split-string
 * <string>` payload is a command line of its own — env re-splits its operand and execs
 * the words it gets, so `env -S 'GIT_DIR=… git config user.name x'` really does write
 * — and it is asked the same way, its own assignments included. A command that does not
 * lex (an unterminated quote, substitution or ANSI-C string) yields one `unlexable`
 * call: the caller refuses rather than guessing its shape, because a command that will
 * not parse is not a command the guard can clear.
 */
export function gitCalls(command: string): GitCallFound[] {
  const lexed = lex(command);
  if (lexed === undefined) {
    return [{ args: [], chdir: [], env: {}, dyn: true, unlexable: true }];
  }
  const found: GitCallFound[] = [];
  for (const step of simpleCommands(lexed.toks)) {
    if (step.kind !== "command") continue;
    collect(step.simple.words, found);
  }
  // A substitution body is a command the shell runs; the lexer hands it over rather
  // than dropping the words that follow it.
  for (const body of lexed.subs) found.push(...gitCalls(body));
  for (const body of lexed.bodies) found.push(...gitCalls(body));
  return found;
}

/** The git invocations of one simple command's words, and of the shell bodies its head runs. */
function collect(words: Word[], out: GitCallFound[]): void {
  // `env -S <string>` — in every spelling of the flag (`--split-string STRING`,
  // `--split-string=STRING`, `-SSTRING`, and a cluster like `-iS '…'`) — re-splits its
  // operand and execs the words it gets, so the payload is a command line and not an
  // argument. A scan that walked past the flag saw no git at all and every write typed
  // inside it ran unchecked. The payload's assignments are the command's own (env
  // applies them to the program it execs), so asking about the payload AS a command
  // reports a `-S 'GIT_DIR=… git config …'` through the same command-word path the bare
  // `GIT_DIR=… git …` spelling uses. Words after the payload become operands of the
  // payload's own command: env execs one program, so nothing behind it is a command.
  const split = splitStringCommand(words);
  if (split !== undefined) {
    out.push(...gitCalls([split.payload, ...split.tail.map(quoteWord)].join(" ")));
    return;
  }
  // A split-string flag this scan could NOT read into a payload is not a flag that ran
  // nothing — env re-splits its operand and execs the words it gets, so the payload is a
  // command line the scanner failed on. When that flag's own text names `git` the call
  // is reported the way an unlexable one is: one `unlexable` call, which the caller
  // refuses without inspecting it. An unforeseen spelling of this flag therefore costs a
  // blocked call rather than a write into the shared config.
  if (isEnvCall(words) && splitFlagCarryingGit(words)) {
    out.push({ args: [], chdir: [], env: {}, dyn: true, unlexable: true });
    return;
  }
  // The assignments are read from the words BEFORE the strip. `stripPrefix` drops
  // them (correctly, for every other guard of this family), and an assignment the
  // resolver never sees is a target the resolver never asked about.
  const assigned = commandEnvAssignments(words);
  const argv = stripPrefix(words).words;
  const head = argv[0]?.text;
  if (head !== undefined && base(head) === "git") {
    out.push(gitInvocation(argv.slice(1), assigned));
    return;
  }
  if (argv.length === 0) return;
  const texts = argv.map((w) => w.text);
  for (const body of decodedBodies([texts])) out.push(...gitCalls(body.body));
  for (const body of execBodies([texts])) {
    out.push(...gitCalls(body.map((t) => `'${t.replace(/'/g, "'\\''")}'`).join(" ")));
  }
}

/** Shell-quote one word, so the re-split payload sees it as the same single word. */
const quoteWord = (w: Word): string => `'${w.text.replace(/'/g, "'\\''")}'`;

/**
 * Whether the command word of these (unstripped) words is `env`.
 *
 * The split-string flag means what it means only on an `env` call; the same letters in
 * another command's arguments are that command's own business, and a guard that refused
 * them would refuse commands it has no rule about. `env` itself carries no options and
 * no assignments, so a `stripPrefix` that stopped at a first word still naming `env`
 * would be reading an argument position, not a command position.
 */
function isEnvCall(words: readonly Word[]): boolean {
  return words.some((w) => w !== undefined) && base(words[0]?.text ?? "") === "env";
}

/**
 * Whether a git global option consumes the word after it.
 *
 * `VALUE_TAKING_GLOBAL` is the classifier's list; the split of the words reads the
 * same list, so the two cannot disagree about where a value ends. A glued spelling
 * (`--git-dir=X`) carries its own value and waits for none.
 */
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
    expectingValue = globalTakesValue(a.text);
    if (a.text === "-C") {
      const dir = args[k + 1];
      if (dir !== undefined) dirs.push(dir);
      k++;
      continue;
    }
    if (a.text.startsWith("-C") && a.text.length > 2 && !a.text.startsWith("--")) {
      dirs.push({ text: a.text.slice(2), dyn: a.dyn });
      continue;
    }
    seenOptionOrOperand = true;
    rest.push(a);
  }
  return { args: rest, chdir: dirs, env, dyn: args.some((w) => w.dyn), unlexable: false };
}

/** The value(s) of `--file` / `-f` in a `git config` argument list, as words. */
export function configFileTargets(args: readonly Word[]): Word[] {
  return optionValues([...args], ["--file", "-f"]);
}
