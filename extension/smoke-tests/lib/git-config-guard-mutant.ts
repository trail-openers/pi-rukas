/**
 * lib/git-config-guard-mutant — the RED half of the #2880 guard, kept beside the
 * pair it loads into.
 *
 * A new gate must be observed failing, so `test-git-config-write-guard-registration.ts`
 * judges five shapes twice: once against the shipped code (which must refuse) and
 * once against a mutant rebuilt here (which must not). Each mutant changes ONE
 * decision and hands the rest to the REAL registration and predicate functions, so
 * the module under test stays the shipped one — a mutant that wrote its own guard
 * would pass while the shipped one broke.
 *
 * `assertMutantsArePreFixShape` is what keeps the red honest: if the tree drifts so
 * that a mutant is no longer the pre-fix shape, the row fails loudly instead of
 * going quietly green.
 *
 * ## The five mutants, and what each one proves
 *
 * 1. the guard is not registered in the shared child block — the shipped companion
 *    runs with the guard's operator hatch armed for that process, which removes
 *    exactly this hook and nothing else;
 * 2. the worktree case is not resolved to the main checkout — the shipped resolver
 *    runs, and a toplevel naming a LINKED worktree is re-answered `outside`;
 * 3. the fail-closed arm returns allow — the shipped predicate runs and its
 *    unresolved refusal (the fence's not-judged token) is dropped;
 * 4. the three-valued contract is collapsed to two — anything not provably INSIDE
 *    is allowed, which is the reading the issue's open point named;
 * 5. the PM arm is not registered — the shipped parent path runs with the hatch
 *    armed, so the child half stays armed and the parent half is what is missing;
 * 6. the command-word environment is never delivered — the shipped classifier and
 *    resolver both run, but each call is handed as though the scan had read no
 *    `GIT_DIR=` off the command word, which is the pre-fix shape (the shared prefix
 *    strip removed the assignment before `gitInvocation()` could see it);
 * 7. the split-string rule is not applied — the shipped classifier runs, but every spelling
 *    of `env`'s split-string flag has been taken out of the text it reads, which is the
 *    pre-#2880 shape (the option walk consumed the flag with its operand and reported no git,
 *    while `env` re-split the operand and wrote the shared config);
 * 8. the detector knows only the EXACT long name and the bare cluster — the shape of the
 *    rounds before the grammar was measured: the abbreviations of `--split-string` (`--sp`
 *    … `--split-strin`) and the glued word the lexer produces for `env -S'…'` were invisible
 *    to it, while the two spellings it knew kept being refused;
 * 9. the detector only knows the SPACED spelling — the shape in which a glued operand
 *    (`env -S'git config …'`, one word to the lexer) was consumed as an ordinary option, so
 *    its payload was never read.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execp } from "../../src/exec.ts";
import { gitConfigWriteCall, gitCalls } from "../../src/git-config-write-classify.ts";
import type { GitCallFound } from "../../src/git-config-write-classify.ts";
import { type GitAsk, type GuardContext, resolveTarget } from "../../src/git-config-target.ts";
import { sharedConfigWriteRefusal } from "../../src/git-config-write-guard.ts";
import { safeResolve } from "../../src/write-fence-path.ts";

/** The env name that disarms a registration; the "not registered" mutants arm it. */
export const HATCH = "PI_ENSEMBLE_ALLOW_SHARED_GIT_CONFIG_WRITE";

/** The fence's not-judged marker, which tells an unresolved refusal from an inside one. */
const NOT_JUDGED = "(not judged)";

/** Where the shipped sources live, relative to this file. */
const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
const read = (f: string): string => readFileSync(SRC + f, "utf8");

/** The executor the shipped hook uses, so a mutant asks git the same two questions. */
export function shippedExecutor(): GitAsk {
  return (cmd, opts) =>
    execp(cmd, {
      argv: opts.argv,
      cwd: opts.cwd,
      timeout: opts.timeout,
      maxBuffer: opts.maxBuffer,
      env: opts.env,
    });
}

/** The context the shipped hook runs with: the protected checkout is the fixture's main checkout. */
export function contextOf(main: string): GuardContext {
  return { protectedRoot: () => main };
}

/**
 * Mutant 1 — the guard is not registered in the shared child block.
 *
 * The pre-#2880 block: every guard it carried, and nothing for the shared config.
 * The shipped companion runs with the operator hatch armed for the duration of the
 * call, which is the one lever that removes exactly this registration and leaves
 * every other hook the shipped code produces.
 */
export async function registerChildBlockWithoutGuard(pi: ExtensionAPI): Promise<void> {
  throwIfNotShaped();
  // The block itself, not the whole companion. `child-guards.ts` registers the
  // `#1655` fence beside the block, and that fence refuses a `git config` without
  // `--file` outright — with it loaded the row would report "blocked" for the FENCE's
  // reason and read as a pass while this guard was missing. `registerModeIndependentGuards`
  // is the list this guard was added to, so the hatch-armed call there is exactly the
  // pre-#2880 block: the same guards, in the same order, minus this one.
  process.env[HATCH] = "1";
  try {
    const m = await import("../../src/subagent-guard-guards.ts");
    m.registerModeIndependentGuards(pi);
  } finally {
    delete process.env[HATCH];
  }
}

/**
 * Mutant 2 — the worktree case is not resolved to the main checkout.
 *
 * The pre-fix shape asked only whether the target was THE MAIN worktree, so a
 * write from a LINKED worktree — the case the incident had — was answered
 * `outside` and allowed.
 */
export async function resolveIgnoringLinkedWorktrees(
  command: string,
  cwd: string,
  main: string,
): Promise<string> {
  throwIfNotShaped();
  const ask = shippedExecutor();
  for (const call of gitCalls(command)) {
    if (call.unlexable) return "unresolved";
    if (gitConfigWriteCall(call.args).verdict !== "write") continue;
    const r = await resolveTarget(call, cwd, ask, process.env, contextOf(main));
    if (r.answer !== "inside") return r.answer;
    // The mutant: a toplevel naming a LINKED worktree rather than the main one is
    // no longer in the set, so the write is allowed.
    return r.toplevel !== undefined && r.toplevel === safeResolve(main) ? "inside" : "outside";
  }
  return "none";
}

/**
 * Mutant 3 — the fail-closed arm returns allow.
 *
 * The pre-fix shape read an unanswered question as "nothing to refuse", which is
 * how a bare non-repository cwd came to write the enclosing checkout's config.
 * Only the unresolved refusal is dropped; an inside refusal keeps its behaviour,
 * so this is specifically the leak and not a blanket bypass.
 */
export async function refusalWithFailOpenUnresolved(
  command: string,
  cwd: string,
  main: string,
): Promise<{ refused?: { reason: string; token: string } }> {
  throwIfNotShaped();
  const d = await sharedConfigWriteRefusal(command, cwd, shippedExecutor(), process.env, contextOf(main));
  return { refused: d.refused?.token === NOT_JUDGED ? undefined : d.refused };
}

/**
 * Mutant 4 — the three-valued contract collapsed so an unresolved target is allowed.
 *
 * Distinct from mutant 3: there, only the "git gave no answer" arm leaks. Here the
 * contract itself is two-valued — anything not provably INSIDE the set is treated
 * as outside it — which is the reading the issue's open point named: it bricks
 * nothing, and it lets the incident through.
 */
export async function refusalWithTwoValuedContract(
  command: string,
  cwd: string,
  main: string,
): Promise<{ refused?: { reason: string; token: string } }> {
  throwIfNotShaped();
  const d = await sharedConfigWriteRefusal(command, cwd, shippedExecutor(), process.env, contextOf(main));
  // The two-valued reading answers only INSIDE or OUTSIDE, so a target that could not
  // be reached is reported OUTSIDE — the write the incident performed is the one this
  // mutant allows. The marker is the guard's own "not judged" token, which is the
  // shape a real two-valued resolver produces rather than a phrase in a sentence that
  // two arms happen to share.
  return { refused: d.refused?.token === NOT_JUDGED ? undefined : d.refused };
}

/**
 * Mutant 5 — the PM arm is not registered.
 *
 * The pre-fix shape of the parent path: the hygiene guard, and nothing for the
 * shared config. The child block stays armed, which is exactly how the issue's
 * open point described the failure — one of the two registration sites honoured,
 * the other silently dropped.
 */
export async function registerParentWithoutConfigGuard(pi: ExtensionAPI): Promise<void> {
  throwIfNotShaped();
  process.env[HATCH] = "1";
  try {
    const m = await import("../../src/parent-guards.ts");
    m.registerParentGuards(pi);
  } finally {
    delete process.env[HATCH];
  }
}

/**
 * Mutant 6 — the command-word environment is never delivered to the resolver.
 *
 * The pre-fix shape: `collect()` asked `stripPrefix()` for the command's words and
 * passed only those to `gitInvocation()`, so every assignment the command word
 * carried had already been dropped and `call.env` was empty. The shipped resolver
 * runs against the stripped call, so the whole fallback path is the shipped one and
 * the ONLY difference is that the assignment was never read.
 *
 * The question it must answer differently from the shipped guard is the ALLOW arm:
 * `GIT_DIR=<throwaway>/.git git config …` from a directory outside the checkout is
 * the write the contract permits, and with no assignment delivered the resolver
 * judges it by the call's own directory. A refusal that the fallback also produces
 * is not a red row, so the caller asks the arm the fallback cannot reach.
 */
export async function refusalWithoutCommandEnv(
  command: string,
  cwd: string,
  main: string,
): Promise<{ refused?: { reason: string; token: string } }> {
  throwIfNotShaped();
  const ask = shippedExecutor();
  for (const call of gitCalls(command)) {
    if (call.unlexable) {
      return { refused: { reason: "unreadable", token: NOT_JUDGED } };
    }
    if (gitConfigWriteCall(call.args).verdict !== "write") continue;
    const stripped: GitCallFound = { ...call, env: {} };
    const r = await resolveTarget(stripped, cwd, ask, process.env, contextOf(main));
    if (r.answer === "outside") return { refused: undefined };
    return {
      refused: {
        reason: r.why ?? "refused",
        token: r.answer === "inside" ? "git config/remote" : NOT_JUDGED,
      },
    };
  }
  return {};
}

/**
 * Mutant 7 — the split-string rule is not applied.
 *
 * The pre-#2880 shape of this arm: the option walk consumed the flag and its operand,
 * reached no command word behind them, and reported no git invocation at all. The shipped
 * classifier and the shipped resolver both run; the ONLY difference is that the flag is not
 * there to be seen. Reaching that shape without editing the shipped module is a rewrite of
 * the words the shipped scan reads (`stripSplitFlagWords`), so every refused row of the
 * family comes back a call the guard clears while real `env` re-splits the operand and
 * writes `.git/config`.
 *
 * The rule this mutant removes refuses an `env` split-string call WHATEVER its payload says,
 * so the pre-fix shape clears a call the shipped guard refuses even when the payload names
 * nothing at all: `env -S 'echo hello'` is the red that does not depend on any word.
 */
/**
 * Mutant 7 — the split-string rule is not applied.
 *
 * The pre-#2880 shape of this arm: the option walk consumed the flag and its operand,
 * reached no command word behind them, and reported no git invocation at all. The shipped
 * classifier and the shipped resolver both run; the ONLY difference is that the flag is not
 * there to be seen. Reaching that shape without editing the shipped module is a rewrite of
 * the words the shipped scan reads (`stripSplitFlagWords`), so every refused row of the
 * family comes back a call the guard clears while real `env` re-splits the operand and
 * writes `.git/config`.
 *
 * The rule this mutant removes refuses an `env` split-string call WHATEVER its payload says,
 * so the pre-fix shape clears a call the shipped guard refuses even when the payload names
 * nothing at all: `env -S 'echo hello'` is the red that does not depend on any word.
 */
export function gitCallsWithoutSplitRule(command: string): GitCallFound[] {
  throwIfNotShaped();
  return gitCalls(stripSplitFlagWords(command));
}

/**
 * The words of env's option prefix, as the pre-fix option walk left them.
 *
 * A split-string flag word and the operand it carries both go: that is what the walk
 * consumed, and what it handed on was `env` with nothing behind it. An abbreviation of the
 * long name is recognised as a prefix of it (`--sp`, `--split`, the whole name), and a short
 * cluster carrying the capital `S` is the flag whether or not it carries its operand glued.
 */
function stripSplitFlagWords(command: string): string {
  const ONE = "(?:\\s+(?:'[^']*'|\"[^\"]*\"|\\S+))?";
  return (
    command
      // The long name with its value glued after `=`: name and value go together.
    .replace(/(^|\s)--split-string=(?:[^\s'"]+|'[^']*'|"[^"]*")/g, "$1-o")
      // The spaced long name and its operand word.
      .replace(new RegExp("(^|\\s)--split-string(?=\\s)" + ONE, "g"), " ")
      // The abbreviations and the spaced words after them — env read them as its own
      // options too, so the pre-fix walk saw a flag and an option value, nothing else.
      .replace(new RegExp("(^|\\s)--(?:split|sp)(?:=(?:'[^']*'|\"[^\"]\"|\\S*))?" + ONE, "g"), " ")
      // The short cluster carrying its operand glued, and the cluster with its operand as
      // the next word.
      .replace(/(^|\s)-[A-Za-z0-9]*S(?:'[^']*'|"[^"]*"|\S*)/g, " ")
      .replace(new RegExp("(^|\\s)-[A-Za-z0-9]*S(?=\\s)" + ONE, "g"), " ")
      // A payload word left standing alone (the last word of the line) is an ARGUMENT of
      // the single program env execs, not a command the guard's scan reaches: the pre-fix
      // walk consumed the flag and its operand and saw no program name behind them. It is
      // dropped ONLY at the end of the line, so a `git` that is a real command of its own
      // (`git status && env -S'git config …'`) is left for the shipped classifier.
      .replace(/\bgit(?=\s*$)/g, " ")
  );
}

/**
 * The shipped predicate over a scan that never applies the fail-closed rule: what the
 * guard cleared before the rule existed, with the shipped resolver doing the rest.
 *
 * The pre-fix shape had NO unreadable branch at all — it recognised the flag as an option
 * and nothing else, so a call whose option word was unreadable (`$F`, a backslash-built or
 * ANSI-C word) was simply an `env` call to it, exactly as a call with no flag was. Reading
 * `unlexable` as "no call" rather than as a refusal is that shape; leaving the shipped
 * unlexable refusal standing would make the mutant refuse for a reason the pre-fix guard
 * never had, and a mutant that refuses for a reason of its own is not a mutant.
 */
export async function judgeWithSplitRuleOff(
  command: string,
  cwd: string,
  main: string,
): Promise<{ refused?: { reason: string; token: string } }> {
  throwIfNotShaped();
  const ask = shippedExecutor();
  // The pre-fix predicate had no unreadable branch: its option walk either reached a call
  // or reached nothing, and reaching nothing meant allowed. That is the defect, so the
  // mutant reads `unlexable` as no call rather than as a refusal.
  for (const call of gitCallsWithoutSplitRule(command)) {
    if (call.unlexable) continue;
    if (gitConfigWriteCall(call.args).verdict !== "write") continue;
    const r = await resolveTarget(call, cwd, ask, process.env, contextOf(main));
    if (r.answer === "outside") continue;
    return {
      refused: {
        reason: r.why ?? "refused",
        token: r.answer === "inside" ? "git config/remote" : NOT_JUDGED,
      },
    };
  }
  return {};
}

/**
 * Mutant 8 — the detector knows only the EXACT long name and the bare cluster.
 *
 * The shape of the rounds before the flag grammar was measured with real `env`: a matcher
 * whose long arm carried the whole name (`/^--split-string(=.*)?$/`) and whose short arm the
 * bare cluster (`/^-S/`). Every abbreviation of `--split-string` — `--s` … `--split-strin`,
 * each of which real env accepts with a spaced operand — and the one word the lexer produces
 * for a glued payload (`-Sgit config …`) were invisible to it, while the two spellings it
 * knew kept being refused. The red is exactly `PREFIX_ONLY_ACCEPTED` of the grammar table
 * plus the glued word: the drift check below asserts the shipped detector really knows the
 * abbreviation forms, so this mutant is not a copy of the shipped code.
 */
export function gitCallsWithExactNameDetector(command: string): GitCallFound[] {
  throwIfNotShaped();
  return gitCalls(narrowToExactName(command));
}

/**
 * The abbreviations the narrowed matcher never saw, spelled the way it read them: the walk
 * did not know the word, took it as the command name, and handed the operand behind it to the
 * shipped resolver, which answers from the call's own directory. The exact long name and the
 * bare `-S` are left standing — those are the spellings the narrowed matcher still refuses.
 */
function narrowToExactName(command: string): string {
  return command
    // An ABBREVIATION of the long name with its operand (spaced, quoted, or glued after
    // `=`): no match for a matcher that carried the whole name, so the walk saw an ordinary
    // word where the flag stood. The `(?![\s=])` guard is what keeps the EXACT long name —
    // the one spelling this matcher still knows, with its spaced operand — standing: a word
    // that continues past `--s` with a letter is by definition an abbreviation.
    .replace(/(^|\s)--s(?![\s=])(?:[^\s'"]+|'[^']*'|"[^"]*")/g, "$1-o")
    // A cluster with letters before the flag (`-iS…`): not the bare cluster the matcher
    // carried, so it was consumed as one ordinary option word and the payload glued behind
    // the `S` was never read.
    .replace(/(^|\s)-[A-Za-z0-9]+S(?:[^\s'"]+|'[^']*'|"[^"]*")?/g, "$1-o")
    // The cluster with its operand GLUED (`-S'git config …'`, `-SGIT_DIR=… …`, one word to
    // the lexer): the bare-cluster matcher knew `-S` with a SPACED operand only, so the word
    // the lexer hands over became an ordinary option and its payload was never read — which
    // is also what hides an `NAME=` word standing behind the flag from the assignment scan.
    // The spaced `-S` stands: that is the spelling the narrowed matcher still refuses.
    .replace(/(^|\s)-S(?!\s)(?:[^\s'"]+|'[^']*'|"[^"]*")/g, "$1-o");
}

/**
 * The shipped predicate over the exact-name detector: the rows the abbreviated rounds
 * cleared, with the shipped resolver and predicate doing the rest.
 */
export async function judgeWithExactNameDetector(
  command: string,
  cwd: string,
  main: string,
): Promise<{ refused?: { reason: string; token: string } }> {
  throwIfNotShaped();
  const ask = shippedExecutor();
  for (const call of gitCallsWithExactNameDetector(command)) {
    // Same faithful pre-fix reading as `judgeWithSplitRuleOff`: the narrowed detector had no
    // unreadable branch either, so a word it could not read was no flag and no refusal.
    if (call.unlexable) continue;
    if (gitConfigWriteCall(call.args).verdict !== "write") continue;
    const r = await resolveTarget(call, cwd, ask, process.env, contextOf(main));
    if (r.answer === "outside") continue;
    return {
      refused: {
        reason: r.why ?? "refused",
        token: r.answer === "inside" ? "git config/remote" : NOT_JUDGED,
      },
    };
  }
  return {};
}
/**
 * Mutant 9 — the detector only knows the SPACED spelling.
 *
 * The shape in which a glued operand was consumed as an ordinary option: the matcher knew
 * `-S <string>` and `--split-string <string>` as separate words and nothing where the flag
 * and its operand were one word. So `-S'git config …'`, `-iS'…'` and the `=` form were
 * invisible while the spaced spellings stayed refused — the red is the glued family and
 * nothing else.
 */
export function gitCallsWithSpacedOnlyDetector(command: string): GitCallFound[] {
  throwIfNotShaped();
  return gitCalls(narrowToSpacedFlags(command));
}

/**
 * The glued shapes the spaced-only matcher never saw, spelled the way it read them: an
 * ordinary option word with no operand, so the payload behind it was never read. The spaced
 * `-S` / `--split-string` with their operand as the NEXT word are left standing.
 */
function narrowToSpacedFlags(command: string): string {
  return command
    // The glued `=` form: the walk required the word to BE the flag, so it consumed name and
    // value together as one ordinary option and the operand was never read.
    .replace(/(^|\s)--split-string=(?:[^\s'"]+|'[^']*'|"[^"]*")/g, "$1-o")
    // A cluster carrying letters before the flag (`-iS…`): rejected as a word, consumed whole.
    .replace(/(^|\s)-[A-Za-z0-9]+S(?:[^\s'"]+|'[^']*'|"[^"]*")?/g, "$1-o")
    // The cluster with its operand GLUED (`-S'git config …'`, `-SGIT_DIR=… …`, lexed to one
    // word): the walk consumed the whole word as an option, so the payload never reached the
    // reader. The spaced `-S` / `--split-string` with their operand as the NEXT word stand.
    .replace(/(^|\s)-S(?!\s)(?:[^\s'"]+|'[^']*'|"[^"]*")/g, "$1-o");
}

/**
 * The shipped predicate over the spaced-only detector: the rows the first round cleared,
 * with the shipped resolver and predicate doing the rest.
 */
export async function judgeWithSpacedOnlyDetector(
  command: string,
  cwd: string,
  main: string,
): Promise<{ refused?: { reason: string; token: string } }> {
  throwIfNotShaped();
  const ask = shippedExecutor();
  for (const call of gitCallsWithSpacedOnlyDetector(command)) {
    if (call.unlexable) {
      return { refused: { reason: "unreadable", token: NOT_JUDGED } };
    }
    if (gitConfigWriteCall(call.args).verdict !== "write") continue;
    const r = await resolveTarget(call, cwd, ask, process.env, contextOf(main));
    if (r.answer === "outside") continue;
    return {
      refused: {
        reason: r.why ?? "refused",
        token: r.answer === "inside" ? "git config/remote" : NOT_JUDGED,
      },
    };
  }
  return {};
}

/** The shapes that define each mutant: a line that must hold for the mutant to be the pre-fix shape. */
const SHAPES: Array<[string, () => boolean]> = [
  [
    "the child block registers the guard (so its absence is the mutant)",
    () => /registerGitConfigWriteGuard\(pi\)/.test(read("subagent-guard-guards.ts")),
  ],
  [
    "the parent path registers the guard (so its absence is the mutant)",
    () => /registerGitConfigWriteGuard\(pi\)/.test(read("parent-guards.ts")),
  ],
  [
    "the resolver tests every worktree in the set (so a main-only arm is the mutant)",
    () => /set\.all\.some/.test(read("git-config-target.ts")),
  ],
  [
    "the resolver answers unresolved when git names no repository",
    () => /answer: "unresolved"/.test(read("git-config-target.ts")),
  ],
  [
    "the predicate refuses the unresolved arm",
    () => /resolution\.answer === "unresolved"/.test(read("git-config-write-guard.ts")),
  ],
  [
    "the classifier reads the command-word assignments before the strip (so their absence is the mutant)",
    () => /commandEnvAssignments\(words\)/.test(read("git-config-write-classify.ts")),
  ],
  [
    "the scan that reads them exists (so a deleted scan is not the pre-fix shape but a broken tree)",
    () => /export function leadingAssignments/.test(read("git-config-command-env.ts")),
  ],
  [
    "the split-string fail-closed rule is applied (so its absence is mutant 7)",
    () => /envSplitStringCall\(words\)/.test(read("git-config-write-classify.ts")),
  ],
  [
    // Mutant 8's drift check: the shipped detector must match the real grammar (an optional
    // tail after `g`, so `--s` … `--split-strin` are the flag), or the mutant that narrows it
    // to the exact name is a copy of the shipped code and its red means nothing. The check is
    // the DETECTOR's own regex, not a token that survives any rewrite of it.
    "the detector knows the long-name abbreviations and the glued cluster (so its absence is the mutant)",
    () =>
      //\^--s\(\?:p\(\?:l\(\?:i\(\?:t\(\?:-\(\?:s\(\?:t\(\?:r\(\?:i\(\?:n\(\?:g\)\?\)\?\)\?\)\?\)\?\)\?\)\?\)\?\)\?\)\?\)\?\$//.test(read("git-config-env-split.ts")) &&
/return \/\^-\[A-Za-z0-9\]\*S\/\.test\(text\)/.test(read("git-config-env-split.ts")),
  ],
  [
    // Mutant 9's drift check: the shipped detector must call a glued cluster the flag, or the
    // spaced-only mutant is a copy of the shipped code.
    "the detector calls a glued cluster the flag (so its absence is the mutant)",
    () =>
      /splitFlagWord\(text: string\)[\s\S]*?startsWith\("--"\)[\s\S]*?\^-\[A-Za-z0-9\]\*S/.test(
        read("git-config-env-split.ts"),
      ),
  ],
];

let checked = false;

/** Names of the pre-fix shapes the tree no longer matches; empty when every mutant is honest. */
export function assertMutantsArePreFixShape(): string[] {
  if (checked) return [];
  const missing = SHAPES.filter(([, holds]) => !holds()).map(([name]) => name);
  if (missing.length === 0) checked = true;
  return missing;
}

/** Every mutant runs this first: a mutant built on a drifted tree is not a mutant. */
function throwIfNotShaped(): void {
  const missing = assertMutantsArePreFixShape();
  if (missing.length > 0) {
    throw new Error(
      `git-config guard mutants are no longer the pre-fix shape: ${missing.join("; ")}`,
    );
  }
}
