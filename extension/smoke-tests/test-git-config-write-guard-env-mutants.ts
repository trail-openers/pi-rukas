/**
 * test-git-config-write-guard-env-mutants — the `env` split-string guard observed FAILING.
 *
 * The structural rule of `src/git-config-env-split.ts` refuses any `env` call carrying the
 * split-string flag, whatever its payload says. Four pre-fix shapes
 * (`lib/git-config-guard-env-mutant.ts`) are asked the question the shipped guard answers
 * "refuse" for, and must NOT refuse. Each mutant changes one decision about which spellings of
 * the flag the scan can see; the classifier, the resolver and the registered hook are the
 * shipped ones. A fifth pre-fix shape — the walk from the front of the command to `env`, which
 * is what reads the flag at all — is `test-git-config-write-guard-runner-mutants.ts`.
 *
 * The `E10` block at the end is the other half of the same question: it executes the grammar
 * table of `lib/git-config-env-grammar.ts` against the shipped `isSplitStringFlag`, so a
 * spelling the table claims and the function denies (or a non-flag the function grabs) reddens
 * here instead of staying prose.
 *
 * Every red row carries its shipped control beside it — a mutant that clears a call the
 * shipped guard also clears is not a red, it is a row that tests nothing. Where a row needs
 * a particular directory to be asked from, the pair records it: judged from the checkout the
 * resolver refuses the assignment-operand shapes with the flag unseen, so those rows are
 * aimed at the verified throwaway and judged from outside the project.
 */

import { buildGitConfigFixture, materialise, removeGitConfigFixture } from "./lib/git-config-guard-fixture.ts";
import { NOT_FLAGS, PREFIX_ONLY_ACCEPTED, SPLIT_ACCEPTED } from "./lib/git-config-env-grammar.ts";
import { isSplitStringFlag } from "../src/git-config-env-split.ts";
import {
  judgeWithExactNameDetector,
  judgeWithExactInlineName,
  judgeWithSpacedOnlyDetector,
  judgeWithSplitRuleOff,
} from "./lib/git-config-guard-env-mutant.ts";
import { contextOf, shippedExecutor } from "./lib/git-config-guard-mutant.ts";
import { counter, fakePi } from "./lib/git-config-guard-harness.ts";
import { askHandlers } from "./lib/git-config-guard-harness.ts";
import { registerGitConfigWriteGuard, sharedConfigWriteRefusal } from "../src/git-config-write-guard.ts";

const { check, failures } = counter();
const fx = buildGitConfigFixture();

/** The shipped verdict for a command asked from `cwd`, in the shape this file compares. */
async function shipped(command: string, cwd: string) {
  return sharedConfigWriteRefusal(command, cwd, shippedExecutor(), process.env, contextOf(fx.main));
}

/** The registered hook's verdict — the half the issue is about, not just the predicate's. */
async function hookBlocks(command: string): Promise<boolean> {
  const { pi, handlers } = fakePi();
  registerGitConfigWriteGuard(pi, {
    execFn: shippedExecutor(),
    context: contextOf(fx.main),
    cwd: fx.main,
  });
  return (await askHandlers(handlers, command, fx.main)).blocked;
}

// ============================================================
// E7. Mutant 7: the split-string fail-closed rule is not applied.
// ============================================================
//
// The shipped scan refuses ANY `env` call carrying the flag, whatever its payload says;
// the pre-#2880 scan consumed the flag with its operand and reported no git at all. The
// RED is every refused spelling of the family: shipped refuses, the mutant clears, and
// real `env` (verified in a throwaway under the system temp dir) wrote `.git/config`.
// The first rows are the ones the new rule buys: a payload that names nothing at all
// (`env -S 'echo hello'`, `env -S ''`) is refused by the shipped guard and cleared by the
// rule-off shape, which is what shows the refusal is the FLAG and not its content.
{
  const refused = [
    "env -S 'echo hello'",
    "env -S ''",
    "env --sp 'echo hello'",
    'env -S "g\'\'it config user.name x"',
    "env $F 'git status'",
    "env -0S 'echo hello'",
    "env --split-strin 'git config user.name x'",
    "env --spl 'git config user.name x'",
    "env --split 'git config user.name x'",
    // The proven CRITICAL: the bare flag whose operand is the assignment word. The three
    // spellings of it are NOT listed here — see the faithful-behaviour block below, which
    // shows why the pre-fix shape blocked them for a different reason.
    "env -S 'git config user.name j'",
    "env -S'git config user.name j'",
    'env -S"git config user.name j"',
    "env -iS'git config user.name j'",
    "env -iS 'git config user.name j'",
    "env --split-string='git config user.name j'",
    "env -S 'env -S git config user.name j'",
    "env -S'git remote add v https://example.invalid/r'",
    "git status && env -S'git config user.name j'",
    // The accepted over-refusal that the mutant clears too: a READ through the flag,
    // refused by the shipped rule for the same reason as the writes.
    "env -S 'git config --get user.name'",
  ].map((c) => materialise(c, fx));
  // The over-refusal aimed OUTSIDE the project is judged against the OUTSIDE cwd, where
  // the pre-fix shape is genuinely allowed (the payload targets no guarded repo): the
  // shipped rule still refuses it, which is the over-refusal the table records.
  const outside = materialise("env -S GIT_DIR=@outside/.git git config user.name j", fx);
  {
    const shippedVerdict = await shipped(outside, fx.outside);
    check(
      shippedVerdict.refused !== undefined,
      "E7 control: the shipped guard refuses the outside-aimed flag call",
    );
    const before = await judgeWithSplitRuleOff(outside, fx.outside, fx.main);
    check(
      before.refused === undefined,
      `E7: with the rule off the outside-aimed call is allowed (observed red; ${JSON.stringify(outside)})`,
    );
  }
  let red = 0;
  // The three assignment-operand spellings, judged FAITHFULLY, and the measurement that
  // corrected this block. The comment here used to claim real `env` execs `GIT_DIR=…` as a
  // PROGRAM (no such file), so the shape wrote nothing. Measured with `env` (uutils coreutils
  // 0.10) and `git` 2.53 in a throwaway repository under the system temp directory, `git -C`
  // on every call: all three spellings exit 0 and the throwaway's `.git/config` GAINS the key
  // — env splits the operand and execs the payload, the write the shipped rule assumes. The
  // correction is to the FAITHFUL-BEHAVIOUR reading, not to the verdict: with the rule off the
  // scan sees `env GIT_DIR=… git …`, an ordinary assignment prefix, and the shipped resolver
  // still refuses it because the assignment names the checkout. So the pre-fix shape agreed
  // here, for a reason of its own, and these rows are not the red — the rows below are.
  for (const command of [
    "env -S GIT_DIR=@gitdir git config user.name j",
    "env --split-string GIT_DIR=@gitdir git config user.name j",
    "env -SGIT_DIR=@gitdir git config user.name j",
  ].map((c) => materialise(c, fx))) {
    const shippedVerdict = await shipped(command, fx.main);
    check(
      shippedVerdict.refused !== undefined,
      `E7 control: the shipped guard refuses ${JSON.stringify(command)}`,
    );
    const before = await judgeWithSplitRuleOff(command, fx.main, fx.main);
    check(
      before.refused !== undefined,
      `E7: the assignment-operand spelling stays blocked pre-fix, by the assignment itself (${JSON.stringify(command)})`,
    );
    // …and the leak the measurement proved: the same spelling aimed at the VERIFIED throwaway
    // is exactly where the pre-fix shape had nothing to refuse, because the rule that reads
    // the flag is the only thing standing between it and a config write.
    const aimed = await judgeWithSplitRuleOff(
      materialise("env -S GIT_DIR=@outside/.git git config user.name j", fx),
      fx.outside,
      fx.main,
    );
    check(
      aimed.refused === undefined,
      "E7: with the rule off the assignment-operand spelling is the write real env proved (observed red)",
    );
  }
  for (const command of refused) {
    const shippedVerdict = await shipped(command, fx.main);
    check(
      shippedVerdict.refused !== undefined,
      `E7 control: the shipped guard refuses ${JSON.stringify(command)}`,
    );
    const before = await judgeWithSplitRuleOff(command, fx.main, fx.main);
    if (before.refused === undefined) red++;
    check(
      before.refused === undefined,
      `E7: with the rule off the call is allowed (observed red; ${JSON.stringify(command)})`,
    );
    // …and the registered hook let it through, which is the half the issue is about.
    check(
      await hookBlocks(command),
      `E7 control: the registered hook blocks ${JSON.stringify(command)}`,
    );
  }
  // The fifth round: `git` BUILT at run time, so no word of the command text contains it and
  // the pre-fix scan had nothing to match. Each form below was measured execing its payload
  // and writing `.git/config` in a throwaway under the system temp directory (`env` 0.10,
  // `git` 2.53); the two that error in this `env` (the backslash spellings) are refused for
  // the same structural reason and are listed with the rest because the mutant clears them
  // too — the scan cannot tell them from the form that writes.
  const built = [
    "G=git; env -S \"$G config user.name j\"",
    "env -S \"$(echo gi)t config user.name j\"",
    "env -S $G config user.name j",
    "env -S 'gi\\t config user.name j'",
    'env -S "gi\\\\t config user.name j"',
    "env -S $'\\x67it config user.name j'",
    'env -S "$P"',
    "env -S $P",
    'env $F "$P"',
    'env -S "echo $MSG"',
  ].map((c) => materialise(c, fx));
  let builtRed = 0;
  for (const command of built) {
    const shippedVerdict = await shipped(command, fx.main);
    check(
      shippedVerdict.refused !== undefined,
      `E7 control: the shipped guard refuses the built-word call ${JSON.stringify(command)}`,
    );
    const before = await judgeWithSplitRuleOff(command, fx.main, fx.main);
    if (before.refused === undefined) builtRed++;
    check(
      before.refused === undefined,
      `E7: with the rule off the built-word call is allowed (observed red; ${JSON.stringify(command)})`,
    );
    check(
      await hookBlocks(command),
      `E7 control: the registered hook blocks the built-word call ${JSON.stringify(command)}`,
    );
  }
  check(builtRed >= 10, `E7: the rule-off mutant is red on 10+ built-word rows (observed ${builtRed})`);
  check(red >= 12, `E7: the rule-off mutant is red on 12+ rows (observed ${red})`);
  // The rule never touches a call it has no business judging: an `env` with no split flag,
  // and env's own lower-case `-s`, stay allowed under BOTH readings, so the red above is the
  // flag and not a blanket.
  for (const command of ["env FOO=1 git status", "env -s 'git status'", "env -u X git status"]) {
    const shippedVerdict = await shipped(command, fx.main);
    check(shippedVerdict.refused === undefined, `E7 control: ${JSON.stringify(command)} stays allowed shipped`);
    const before = await judgeWithSplitRuleOff(command, fx.main, fx.main);
    check(before.refused === undefined, `E7: ${JSON.stringify(command)} stays allowed under the mutant too`);
  }
}

// ============================================================
// E8. Mutant 8: a detector that knows only the EXACT long name and the bare cluster.
// ============================================================
//
// `env -S 'git config …'` and `env --split-string '…'` were judged then; every abbreviation of
// the long name (`--s` … `--split-strin`, each of which real `env` accepts with a spaced
// operand) and the one word the lexer produces for a glued payload were invisible to it.
// The rows come from PREFIX_ONLY_ACCEPTED of lib/git-config-env-grammar.ts, so the red has
// nowhere to come from but the abbreviations themselves.
{
  const narrowed: Array<[string, string]> = [
    ["env -S'git config user.name j'", "main"],
    ['env -S"git config user.name j"', "main"],
    ["env -iS'git config user.name j'", "main"],
    // The glued `=` form whose value is an assignment word aimed at the VERIFIED throwaway,
    // judged with the OUTSIDE cwd — the row shape mutant 7 measured as the leak. The flag
    // glued to its value is the spelling the pre-fix option walk swallowed whole, and with
    // the aim VERIFIED outside there is no assignment arm and no checkout cwd left to refuse
    // it, so nothing but the flag rule stands between this call and `.git/config`. Measured:
    // judged with the checkout as cwd the resolver answers `inside` for the throwaway aim too,
    // and the row would refuse under every mutant, which is a row that tests nothing.
    ["env --split-string=GIT_DIR=@outside/.git git config user.name j", "outside"],
    ["env -S'git remote add v https://example.invalid/r'", "main"],
    ["env --sp 'git config user.name j'", "main"],
    ["env --spl 'git config user.name j'", "main"],
    ["env --split 'git config user.name j'", "main"],
    ["env --split-s 'git config user.name j'", "main"],
    ["env --split-st 'git config user.name j'", "main"],
    ["env --split-str 'git config user.name j'", "main"],
    ["env --split-strin 'git config user.name j'", "main"],
  ].map(([c = "", role = "main"]) => [materialise(c, fx), role] as [string, string]);
  let red = 0;
  for (const [command, role] of narrowed) {
    const cwd = role === "main" ? fx.main : fx.outside;
    const shippedVerdict = await shipped(command, cwd);
    check(
      shippedVerdict.refused !== undefined,
      `E8 control: the shipped guard refuses ${JSON.stringify(command)}`,
    );
    const before = await judgeWithExactNameDetector(command, cwd, fx.main);
    if (before.refused === undefined) red++;
    check(
      before.refused === undefined,
      `E8: the exact-name detector clears it (observed red; ${JSON.stringify(command)})`,
    );
  }
  check(red >= 10, `E8: the exact-name detector is red on 10+ rows (observed ${red})`);
  // The control for the red rows above: a call carrying the EXACT long name with a spaced
  // operand must stay refused under this matcher too, or it cleared everything and is no
  // guard rather than the pre-fix shape. The payload is an assignment word, so the shipped
  // resolver still finds the checkout behind it — the refusal is the resolver's, and the row
  // says so rather than claiming a detector answer it cannot give.
  const stillRefused = await judgeWithExactNameDetector(
    materialise("env --split-string GIT_DIR=@gitdir git config user.name j", fx),
    fx.main,
    fx.main,
  );
  check(
    stillRefused.refused !== undefined,
    "E8: the exact long name stays refused (by the assignment the narrowed scan now sees)",
  );
}

// ============================================================
// E9. Mutant 9: a detector that only knows the SPACED spelling.
// ============================================================
//
// The shape in which a glued operand was consumed as an ordinary option and its payload never
// reached the reader. The spaced `-S …` / `--split-string …` it knew stayed refused, so the red
// is the glued family alone: the one word the lexer produces for `env -S'git config …'`, its
// double-quoted twin, the cluster form, and the `=` form of the long name.
{
  // The glued family as `[command, role]` pairs, where `role` says which directory the guard
  // is asked from — the same measurement mutant 8 had to make: a row judged from the checkout
  // is refused by the resolver even with the flag unseen, so it cannot show what the detector
  // knew. The `-SGIT_DIR=` row is aimed at the VERIFIED throwaway and judged from the outside
  // directory, which is the one shape of the family with nothing but the flag rule in it.
  const glued: Array<[string, string]> = [
    ["env -S'git config user.name j'", "main"],
    ["env -S\"git config user.name j\"", "main"],
    ["env -iS'git config user.name j'", "main"],
    ["env -S'git remote add v https://example.invalid/r'", "main"],
    ["env --split-string='git config user.name j'", "main"],
    ["env -SGIT_DIR=@outside/.git git config user.name j", "outside"],
  ].map(([c = "", role = "main"]) => [materialise(c, fx), role] as [string, string]);
  let red = 0;
  for (const [command, role] of glued) {
    const cwd = role === "main" ? fx.main : fx.outside;
    const shippedVerdict = await shipped(command, cwd);
    check(
      shippedVerdict.refused !== undefined,
      `E9 control: the shipped guard refuses ${JSON.stringify(command)}`,
    );
    const before = await judgeWithSpacedOnlyDetector(command, cwd, fx.main);
    if (before.refused === undefined) red++;
    check(
      before.refused === undefined,
      `E9: a spaced-only detector clears the glued form (observed red; ${JSON.stringify(command)})`,
    );
  }
  check(red >= 5, `E9: the spaced-only detector is red on 5+ rows (observed ${red})`);
  // The spaced spelling the narrowed detector DID know stays refused under it too: a mutant
  // that cleared everything would be no guard, not the pre-fix shape.
  const spaced = await judgeWithSpacedOnlyDetector(
    materialise("env -S 'git config user.name j'", fx),
    fx.main,
    fx.main,
  );
  check(
    spaced.refused !== undefined,
    "E9: the spaced spelling the narrowed detector knew is still refused",
  );
}

// ============================================================
// E10. Mutant 10: a detector that knows the `=` form of the EXACT name only.
// ============================================================
//
// The true pre-wave shape of the long arm: `/^--split-string=(.*)$/` next to the spaced prefix
// grammar. Real `env` (uutils coreutils 0.10, measured from a throwaway under the system temp
// dir with an /bin/echo payload) accepts the `=` form of EVERY abbreviation, so
// `--split=VALUE` split and execed VALUE while the detector saw no flag. The red is that
// family alone — hence its own mutant, since mutants 8 and 9 already take the spaced
// abbreviations and the glued cluster away and could not isolate this one.
{
  const eqRows = PREFIX_ONLY_ACCEPTED.filter((w) => w.includes("=")).map((w) => w.replace("=echo", "="));
  check(eqRows.length >= 10, `E10: the table carries 10+ \`-form abbreviations (${eqRows.length})`);
  // `env --split= 'git config …'` is the attack: with the flag unseen the classifier reports
  // NO git call at all, which is exactly the miss this wave closes.
  // The red rows are aimed at the VERIFIED throwaway and judged from the OUTSIDE directory —
  // the measurement mutants 8 and 9 made: judged from the checkout the resolver answers
  // `inside` for a call whose flag the pre-fix scan never saw, so the row would refuse under
  // every mutant and test nothing. Aimed outside, the flag rule is the only thing between the
  // call and `.git/config`. The payload is the split string env re-splits and execs.
  const outsideRows: Array<[string, string]> = [
    ["env --split=GIT_DIR=@outside/.git git config user.name j", "outside"],
    ["env --sp='GIT_DIR=@outside/.git git config user.name j'", "outside"],
    ["env --s=GIT_DIR=@outside/.git git config user.name j", "outside"],
    ["env --split-strin='GIT_DIR=@outside/.git git config user.name j'", "outside"],
    ["env --split-str=GIT_DIR=@outside/.git git config user.name j", "outside"],
    ["env --split-st='GIT_DIR=@outside/.git git config user.name j'", "outside"],
    ["env --spl=GIT_DIR=@outside/.git git config user.name j", "outside"],
    ["env --spli='GIT_DIR=@outside/.git git config user.name j'", "outside"],
    ["env --split-=GIT_DIR=@outside/.git git config user.name j", "outside"],
    ["env --split-s='GIT_DIR=@outside/.git git config user.name j'", "outside"],
    ["env --split-stri=GIT_DIR=@outside/.git git config user.name j", "outside"],
    ["env --split-string='GIT_DIR=@outside/.git git config user.name j'", "outside"],
  ].map(([c = "", role = "main"]) => [materialise(c, fx), role] as [string, string]);
  let red = 0;
  for (const [command, role] of outsideRows) {
    const cwd = role === "main" ? fx.main : fx.outside;
    const shippedVerdict = await shipped(command, cwd);
    check(
      shippedVerdict.refused !== undefined,
      `E10 control: the shipped guard refuses ${JSON.stringify(command)}`,
    );
    check(
      await hookBlocks(command),
      `E10 control: the registered hook blocks ${JSON.stringify(command)}`,
    );
    const before = await judgeWithExactInlineName(command, cwd, fx.main);
    if (before.refused === undefined) red++;
    check(
      before.refused === undefined,
      `E10: the exact-inline detector clears the \`=-of-abbreviation call (observed red; ${JSON.stringify(command)})`,
    );
  }
  check(red >= 10, `E10: the exact-inline detector is red on 10+ rows (observed ${red})`);
  // The predicate's own answer for the typed form of the attack, both halves: `env --split=
  // 'git config …'` carries a flag the pre-wave detector did not see, and the shipped
  // classifier reports no git call at all once that flag is unseen.
  for (const flag of eqRows) {
    const command = materialise(`env ${flag} 'git config user.name j'`, fx);
    const shippedVerdict = await shipped(command, fx.main);
    check(
      shippedVerdict.refused !== undefined,
      `E10 control: the shipped guard refuses the typed form ${JSON.stringify(command)}`,
    );
    check(
      await hookBlocks(command),
      `E10 control: the registered hook blocks the typed form ${JSON.stringify(command)}`,
    );
    const before = await judgeWithExactInlineName(command, fx.main, fx.main);
    check(
      before.refused === undefined,
      `E10: the exact-inline detector sees no flag in the typed form (observed red; ${JSON.stringify(command)})`,
    );
  }
  // The controls that make this a pre-fix shape and not no guard: the spellings the exact-inline
  // matcher still knew stay refused under it — the exact long name with its value glued after
  // `=`, and the exact long name spaced. Each carries a `GIT_DIR=` naming the checkout, so
  // something refuses it under this matcher too; the row is the evidence that the matcher still
  // refuses the spellings it knew, and the reason for the refusal is the shipped resolver's.
  for (const command of [
    "env --split-string=GIT_DIR=@gitdir git config user.name j",
    "env --split-string GIT_DIR=@gitdir git config user.name j",
    // The spaced abbreviation and the spaced short cluster are NOT controls here: behind them the
    // pre-wave scan saw `env git config …`, whose head is a program called `git config …` that no
    // `env` can find — a miss of mutant 8's and 9's families, not of this one.
  ].map((c) => materialise(c, fx))) {
    const before = await judgeWithExactInlineName(command, fx.main, fx.main);
    check(
      before.refused !== undefined,
      `E10: the spelling the exact-inline detector knew stays refused (${JSON.stringify(command)})`,
    );
  }
}

// ============================================================
// E11. The grammar table is executed against the shipped detector.
// ============================================================
//
// `lib/git-config-env-grammar.ts` is the measured grammar of the flag. Until this block it
// was prose: nothing imported it, so a row could claim the flag in a spelling the function
// denies, or claim a non-flag the function grabs, and the suite stayed green. Every entry of
// each list is asked of `isSplitStringFlag` here.
{
  for (const word of SPLIT_ACCEPTED) {
    check(
      isSplitStringFlag(word),
      `E11: SPLIT_ACCEPTED calls ${JSON.stringify(word)} the flag (real env accepts it)`,
    );
  }
  for (const word of NOT_FLAGS) {
    check(
      !isSplitStringFlag(word),
      `E11: NOT_FLAGS refuses to call ${JSON.stringify(word)} the flag (real env rejects it)`,
    );
  }
  check(
    SPLIT_ACCEPTED.length >= 30 && NOT_FLAGS.length >= 10,
    `E11: both halves of the table are exercised (${SPLIT_ACCEPTED.length} flags, ${NOT_FLAGS.length} non-flags)`,
  );
}

removeGitConfigFixture(fx);
const n = failures();
console.log(
  n === 0
    ? "✓ test-git-config-write-guard-env-mutants: all rows pass"
    : `${n} failure(s)`,
);
if (n > 0) process.exit(1);
