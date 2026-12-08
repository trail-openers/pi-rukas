/**
 * lib/git-config-guard-env-mutant — the `env` split-string mutants of the #2880 guard.
 *
 * The structural rule (`git-config-env-split.ts`) refuses any `env` call carrying the
 * split-string flag, whatever its payload says. Three mutants of that rule are the red the
 * fix has to be measured against, because the rule was reached through five rounds of
 * content-judging and each round had a shape that cleared a call the shipped guard refuses.
 *
 * All four narrow the flag by rewriting the WORDS the shipped scan reads — the only way to
 * reach the pre-fix shape without editing the shipped module — and each leaves standing the
 * spellings the pre-fix matcher did know. A mutant that cleared everything would be no guard
 * rather than the pre-fix shape, so the rows that must stay refused are as much the check as
 * the rows that must clear.
 *
 * Three of the four take the long flag away in one of its forms (mutant 7 removes the rule,
 * 8 the abbreviations, 10 the `=` form of an abbreviation); the fourth (9) takes away the
 * glued operand. Their bodies share the shipped classifier, resolver and predicate and differ
 * only in which spellings their `narrowTo*` rewrite hides, so a shared driver would be a
 * single shape checked four times — four pre-fix shapes, four red sets, four controls.
 *
 * Each narrowing's regexes are matched against the command text the fixture materialised, so
 * a doubled escape in one of them would make it match nothing and the SHIPPED detector would
 * keep running underneath — a green the mutant had not earned. The drift check of
 * `git-config-guard-shape.ts` is what catches the other direction: a shipped detector that
 * had already forgotten the grammar would make the mutant a copy of the shipped code.
 */

import { gitConfigWriteCall, gitCalls } from "../../src/git-config-write-classify.ts";
import type { GitCallFound } from "../../src/git-config-write-classify.ts";
import { resolveTarget } from "../../src/git-config-target.ts";
import { throwIfNotShaped } from "./git-config-guard-shape.ts";
import { NOT_JUDGED, contextOf, shippedExecutor } from "./git-config-guard-mutant.ts";

/**
 * Mutant 7 — the split-string rule is not applied.
 *
 * The pre-#2880 shape of this arm: the option walk consumed the flag and its operand,
 * reached no command word behind them, and reported no git invocation at all. The shipped
 * classifier and the shipped resolver both run; the ONLY difference is that the flag is not
 * there to be seen.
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
      .replace(new RegExp(`(^|\\s)--split-string(?=\\s)${ONE}`, "g"), " ")
      // The abbreviations and the spaced words after them — env read them as its own
      // options too, so the pre-fix walk saw a flag and an option value, nothing else.
      .replace(new RegExp(`(^|\\s)--(?:split|sp)(?:=(?:'[^']*'|"[^"]"|\\S*))?${ONE}`, "g"), " ")
      // The short cluster carrying its operand glued, and the cluster with its operand as
      // the next word.
      .replace(/(^|\s)-[A-Za-z0-9]*S(?:'[^']*'|"[^"]*"|\S*)/g, " ")
      .replace(new RegExp(`(^|\\s)-[A-Za-z0-9]*S(?=\\s)${ONE}`, "g"), " ")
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
 * plus the glued word.
 */
export function gitCallsWithExactNameDetector(command: string): GitCallFound[] {
  throwIfNotShaped();
  return gitCalls(narrowToExactName(command));
}

/**
 * The spellings the exact-name matcher never saw, written the way it read them: an ordinary
 * option word with no operand, so the payload behind the flag was never read and an `NAME=`
 * word glued behind it never reached the assignment scan. The spaced exact long name and the
 * spaced `-S` are left standing — those are the spellings this matcher still refuses.
 */
function narrowToExactName(command: string): string {
  return command
    // Any long word that begins with the EXACT name but is not exactly it: the `=` form
    // (`--split-string=VALUE`) and the merged word the lexer produces for a quoted operand
    // (`--split-string'git config …'` → `--split-stringgit config …`). Real env accepts both; a
    // matcher that carried `--split-string` and `--split-string=` as whole words saw neither, so
    // its walk met an ordinary option where the flag stood.
    .replace(/(^|\s)--split-string(?=[^\s=])(?:[^\s'"]+|'[^']*'|"[^"]*")/g, "$1-o")
    // An ABBREVIATION of the long name with its operand (spaced, quoted, or glued after
    // `=`): no match for a matcher that carried the whole name, so the walk saw an ordinary
    // word where the flag stood. The `(?![\s=])` guard is what keeps the EXACT long name —
    // the one spelling this matcher still knows — standing: a word that continues past `--s`
    // with a letter is by definition an abbreviation.
    .replace(/(^|\s)--s(?![\s=])(?:[^\s'"]+|'[^']*'|"[^"]*")/g, "$1-o")
    // A cluster with letters before the flag (`-iS…`): not the bare cluster the matcher
    // carried, so it was consumed as one ordinary option word and the payload glued behind
    // the `S` was never read.
    .replace(/(^|\s)-[A-Za-z0-9]+S(?:[^\s'"]+|'[^']*'|"[^"]*")?/g, "$1-o")
    // The cluster with its operand GLUED (`-S'git config …'`, `-SGIT_DIR=… …`, one word to
    // the lexer): the bare-cluster matcher knew `-S` with a SPACED operand only, so the word
    // the lexer hands over became an ordinary option. The spaced `-S` stands.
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
 * Mutant 10 — the detector knows the `=` form of the EXACT name only.
 *
 * The shape immediately before this wave: the long arm carried the whole name with its
 * operand glued (`/^--split-string=(.*)$/`) alongside the spaced prefix grammar, so real `env`
 * — whose clap abbreviation matching takes the `=` form of EVERY abbreviation — execed
 * `--split=VALUE`, `--sp=VALUE` and `--s=VALUE` while the detector saw no flag at all. The red
 * is the `=`-of-abbreviation family alone: the spaced abbreviations, the exact `=` form and the
 * bare cluster all stay refused under this matcher, which is what separates it from mutants 8
 * and 9.
 */
export function gitCallsWithExactInlineName(command: string): GitCallFound[] {
  throwIfNotShaped();
  return gitCalls(narrowToExactInlineName(command));
}

/**
 * The `=`-of-abbreviation spellings the exact-inline matcher never saw, written the way it
 * read them: an ordinary option word with no operand, so the glued payload was never read.
 * The spaced words (`--sp …`), the exact `--split-string=` and the clusters are left standing —
 * those are the spellings this matcher still refuses.
 */
function narrowToExactInlineName(command: string): string {
  return command
    // The merged word: the exact name with its operand glued straight after it and no `=`.
    // Real env splits and execs it; a matcher that knew only the bare and the `=` spellings of
    // the name read it as one ordinary option and reported no git call at all.
    .replace(/(^|\s)--split-string(?=[^\s=])(?:[^\s'"]+|'[^']*'|"[^"]*")/g, "$1-o")
    .replace(/(^|\s)--s(?![\s=])(?:[^\s'"]+|'[^']*'|"[^"]*")/g, "$1-o");
}

/**
 * The shipped predicate over the exact-inline detector: the rows the pre-wave shape cleared,
 * with the shipped resolver and predicate doing the rest.
 */
export async function judgeWithExactInlineName(
  command: string,
  cwd: string,
  main: string,
): Promise<{ refused?: { reason: string; token: string } }> {
  throwIfNotShaped();
  const ask = shippedExecutor();
  for (const call of gitCallsWithExactInlineName(command)) {
    // Same faithful pre-fix reading as the other two: this matcher had no unreadable branch.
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
    // The merged word of the FULL name (`--split-stringgit config …`, one word to the lexer):
    // the walk required the word to BE the flag, so it consumed flag and operand together as
    // one ordinary option and the payload was never read.
    .replace(/(^|\s)--split-string(?!\s)(?:[^\s'"]+|'[^']*'|"[^"]*")/g, "$1-o")
    // The glued `=` form: the walk required the word to BE the flag, so it consumed name and
    // value together as one ordinary option and the operand was never read.
    .replace(/(^|\s)--split-string=(?:[^\s'"]+|'[^']*'|"[^"]*")/g, "$1-o")
    // A cluster carrying letters before the flag (`-iS…`): rejected as a word, consumed whole.
    .replace(/(^|\s)-[A-Za-z0-9]+S(?:[^\s'"]+|'[^']*'|"[^"]*")?/g, "$1-o")
    // The cluster with its operand GLUED (`-S'git config …'`, `-SGIT_DIR=… …`, lexed to one
    // word): the walk consumed the whole word as an option, so the payload never reached the
    // reader.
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

