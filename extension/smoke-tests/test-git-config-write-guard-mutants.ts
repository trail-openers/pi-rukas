/**
 * test-git-config-write-guard-mutants — the #2880 guard observed FAILING, and the
 * fail-closed arms that must never be reachable by a fault.
 *
 * A new gate must be seen red in the same change that ships it, so each of the five
 * pre-fix shapes from `lib/git-config-guard-mutant.ts` is asked the question the
 * shipped guard answers "refuse" for, and must NOT refuse. Each mutant changes one
 * decision inside the shipped functions, so the module under test stays the shipped
 * one; `assertMutantsArePreFixShape` is what stops a drifted tree from quietly turning
 * a mutant into a copy of the shipped code.
 *
 * The shipped half of every comparison sits here too, next to the mutant it belongs
 * to: a mutant that fails because nothing registered at all is not a mutant, so the
 * control rows (the shipped block refuses; the shipped resolver says `inside`; the
 * shipped predicate refuses) are what make each red row mean what it says.
 */

import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { ALLOWED, FAIL_CLOSED, REFUSED } from "./lib/git-config-guard-tables.ts";
import { buildGitConfigFixture, materialise, removeGitConfigFixture } from "./lib/git-config-guard-fixture.ts";
import {
  assertMutantsArePreFixShape,
  contextOf,
  registerChildBlockWithoutGuard,
  registerParentWithoutConfigGuard,
  refusalWithFailOpenUnresolved,
  refusalWithTwoValuedContract,
  refusalWithoutCommandEnv,
  resolveIgnoringLinkedWorktrees,
  judgeWithExactNameDetector,
  judgeWithSpacedOnlyDetector,
  judgeWithSplitRuleOff,
  shippedExecutor,
} from "./lib/git-config-guard-mutant.ts";
import { askHandlers, counter, fakePi } from "./lib/git-config-guard-harness.ts";
import { registerGitConfigWriteGuard, sharedConfigWriteRefusal } from "../src/git-config-write-guard.ts";
import { resolveTarget } from "../src/git-config-target.ts";
import { type GitCallFound, gitCalls, gitConfigWriteCall } from "../src/git-config-write-classify.ts";
import { COMMAND_ENV_ROWS } from "./lib/git-config-command-env-cases.ts";
import registerChildGuards from "../src/child-guards.ts";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const { check, failures } = counter();
const fx = buildGitConfigFixture();

// ============================================================
// M. The mutants — the gate observed failing.
// ============================================================
{
  const missing = assertMutantsArePreFixShape();
  check(missing.length === 0, `M: every mutant is still the pre-fix shape (${missing.join("; ")})`);
}

// Mutant 1: the child block without the guard must ALLOW what the shipped block refuses.
{
  const { pi, handlers } = fakePi();
  await registerChildBlockWithoutGuard(pi);
  const { blocked, reason } = await askHandlers(handlers, "git config user.name j", fx.main);
  check(
    !blocked || !reason.includes("shared config"),
    `M/mutant 1: the child block WITHOUT the guard lets the write through (observed red; blocked=${blocked} ${reason.slice(0, 60)})`,
  );
  // A child that registered nothing at all would also show `blocked === false`, so a
  // count is checked too. Comparing counts across calls is where this row went wrong
  // twice: a guard inside the block installs once per process on its OWN flag, so any
  // count taken after the first one in the process is short by however many such guards
  // had already registered, and "shipped 12, mutant 11" and "shipped 10, mutant 10" are
  // both reachable without the tree changing. What is sound is the count of THIS call
  // against the number of guards the block names in the source: the row must register
  // every guard it is supposed to, and only the one it removed.
  const declared = (readFileSync(SRC + "subagent-guard-guards.ts", "utf8").match(/^  register[A-Z]\w*\(pi\);$/gm) ?? []);
  check(declared.length >= 10, `M/mutant 1: the block's registrations are countable in the source (${declared.length})`);
  check(
    handlers.length >= declared.length - 1,
    `M/mutant 1: the mutant registered the block's other guards, not nothing (${handlers.length} hooks vs ${declared.length} registrations)`,
  );
  const shipped = fakePi();
  registerChildGuards(shipped.pi);
  const s = await askHandlers(shipped.handlers, "git config user.name j", fx.main);
  check(s.blocked, "M/mutant 1 control: the shipped companion blocks the same command");
}

// Mutant 2: a resolver that ignores linked worktrees must allow the linked-worktree write.
{
  const before = await resolveIgnoringLinkedWorktrees("git config user.name j", fx.worktree, fx.main);
  check(before !== "inside", `M/mutant 2: a linked-worktree write is NOT inside a main-only set (got ${before})`);
  const real = await resolveTarget(
    gitCalls("git config user.name j")[0] as GitCallFound,
    fx.worktree,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(real.answer === "inside", `M/mutant 2 control: the shipped resolver says inside (got ${real.answer})`);
}

// Mutant 3: the fail-open unresolved arm.
{
  const mutant = await refusalWithFailOpenUnresolved("git config user.name j", fx.nonrepo, fx.main);
  check(mutant.refused === undefined, "M/mutant 3: an unresolved target is ALLOWED when the arm fails open (observed red)");
  const shipped = await sharedConfigWriteRefusal(
    "git config user.name j",
    fx.nonrepo,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(shipped.refused !== undefined, "M/mutant 3 control: the shipped predicate refuses the same command");
}

// Mutant 4: the two-valued contract, where anything not provably inside is outside.
{
  const mutant = await refusalWithTwoValuedContract("git config user.name j", fx.nonrepo, fx.main);
  check(mutant.refused === undefined, "M/mutant 4: the two-valued contract lets the incident through (observed red)");
  const two = await refusalWithTwoValuedContract("git config user.name j", fx.main, fx.main);
  check(two.refused !== undefined, "M/mutant 4: the two-valued contract still refuses a provable inside write");
}

// Mutant 5: the parent path without the guard, the child half still armed.
{
  const { pi, handlers } = fakePi();
  await registerParentWithoutConfigGuard(pi);
  const { blocked } = await askHandlers(handlers, "git config user.name j", fx.main);
  check(!blocked, "M/mutant 5: the parent path WITHOUT the guard lets the write through (observed red)");
  const childStill = fakePi();
  registerChildGuards(childStill.pi);
  const c = await askHandlers(childStill.handlers, "git config user.name j", fx.main);
  check(c.blocked, "M/mutant 5 control: the child half stays armed while the parent half is missing");
}

// Mutant 6: a classifier that never delivers the command-word assignments.
//
// The shipped guard and this mutant differ ONLY in whether the `GIT_DIR=` typed on
// the command word reached the resolver, so the row must ask an arm the fallback
// cannot reach. Refusals are useless here — the fallback refuses the same commands
// for its own reasons — so the RED is the arm the assignment OPENS: a command-word
// `GIT_DIR=` naming a verified repository outside the checkout, which the shipped
// guard allows and the mutant judges by the scratch directory.
{
  const shipped = await sharedConfigWriteRefusal(
    `GIT_DIR=${fx.outsideGitDir} git config user.name j`,
    fx.nonrepo,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(
    shipped.refused === undefined,
    `M/mutant 6 control: the shipped guard allows an assignment aimed at a verified outside repository (got ${shipped.refused ? "refused" : "allowed"})`,
  );
  const mutant = await refusalWithoutCommandEnv(
    `GIT_DIR=${fx.outsideGitDir} git config user.name j`,
    fx.nonrepo,
    fx.main,
  );
  check(
    mutant.refused !== undefined,
    "M/mutant 6: with the assignment never delivered the allowed arm is lost (observed red)",
  );
  // And the shape the defect hid behind: the classifier's own answer, table-driven,
  // so an empty `env` for a spelled assignment is red even where a verdict agrees.
  let missedEnv = 0;
  for (const row of COMMAND_ENV_ROWS) {
    const calls = gitCalls(row.command);
    const call = [...calls].reverse().find((c) => Object.keys(c.env).length > 0) ?? calls[0];
    const got = row.name === undefined ? undefined : call?.env[row.name];
    if (row.name === undefined ? got !== undefined : got?.text !== row.value || got?.dyn !== row.dyn) {
      if (missedEnv < 3) console.log(`  M/mutant 6 env miss: ${row.label}`);
      missedEnv++;
    }
  }
  check(missedEnv === 0, `M/mutant 6: every command-word assignment is delivered (${missedEnv} missed)`);
}

// Mutant 7: the split-string fail-closed rule is not applied.
//
// The shipped scan refuses ANY `env` call carrying the flag, whatever its payload says;
// the pre-#2880 scan consumed the flag with its operand and reported no git at all. The
// RED is every refused spelling of the family: shipped refuses, the mutant clears, and
// real `env` (verified in a throwaway under the system temp dir) wrote `.git/config`.
// The first two rows are the ones the new rule buys: a payload that names nothing at all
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
    const shipped = await sharedConfigWriteRefusal(
      outside,
      fx.outside,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(shipped.refused !== undefined, "M/mutant 7 control: the shipped guard refuses the outside-aimed flag call");
    const before = await judgeWithSplitRuleOff(outside, fx.outside, fx.main);
    check(
      before.refused === undefined,
      `M/mutant 7: with the rule off the outside-aimed call is allowed (observed red; ${JSON.stringify(outside)})`,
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
    const shipped = await sharedConfigWriteRefusal(
      command,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(shipped.refused !== undefined, `M/mutant 7 control: the shipped guard refuses ${JSON.stringify(command)}`);
    const before = await judgeWithSplitRuleOff(command, fx.main, fx.main);
    check(
      before.refused !== undefined,
      `M/mutant 7: the assignment-operand spelling stays blocked pre-fix, by the assignment itself (${JSON.stringify(command)})`,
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
      "M/mutant 7: with the rule off the assignment-operand spelling is the write real env proved (observed red)",
    );
  }
  for (const command of refused) {
    const shipped = await sharedConfigWriteRefusal(
      command,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(
      shipped.refused !== undefined,
      `M/mutant 7 control: the shipped guard refuses ${JSON.stringify(command)}`,
    );
    const before = await judgeWithSplitRuleOff(command, fx.main, fx.main);
    if (before.refused === undefined) red++;
    check(
      before.refused === undefined,
      `M/mutant 7: with the rule off the call is allowed (observed red; ${JSON.stringify(command)})`,
    );
    // …and the registered hook let it through, which is the half the issue is about.
    const { pi, handlers } = fakePi();
    registerGitConfigWriteGuard(pi, {
      execFn: shippedExecutor(),
      context: contextOf(fx.main),
      cwd: fx.main,
    });
    const hook = await askHandlers(handlers, command, fx.main);
    check(hook.blocked, `M/mutant 7 control: the registered hook blocks ${JSON.stringify(command)}`);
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
    const shipped = await sharedConfigWriteRefusal(
      command,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(
      shipped.refused !== undefined,
      `M/mutant 7 control: the shipped guard refuses the built-word call ${JSON.stringify(command)}`,
    );
    const before = await judgeWithSplitRuleOff(command, fx.main, fx.main);
    if (before.refused === undefined) builtRed++;
    check(
      before.refused === undefined,
      `M/mutant 7: with the rule off the built-word call is allowed (observed red; ${JSON.stringify(command)})`,
    );
    const { pi, handlers } = fakePi();
    registerGitConfigWriteGuard(pi, {
      execFn: shippedExecutor(),
      context: contextOf(fx.main),
      cwd: fx.main,
    });
    const hook = await askHandlers(handlers, command, fx.main);
    check(hook.blocked, `M/mutant 7 control: the registered hook blocks the built-word call ${JSON.stringify(command)}`);
  }
  check(builtRed >= 10, `M/mutant 7: the rule-off mutant is red on 10+ built-word rows (observed ${builtRed})`);
  check(red >= 12, `M/mutant 7: the rule-off mutant is red on 12+ rows (observed ${red})`);
  // The rule never touches a call it has no business judging: an `env` with no split flag,
  // and env's own lower-case `-s`, stay allowed under BOTH readings, so the red above is the
  // flag and not a blanket.
  for (const command of ["env FOO=1 git status", "env -s 'git status'", "env -u X git status"]) {
    const shipped = await sharedConfigWriteRefusal(
      command,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(shipped.refused === undefined, `M/mutant 7 control: ${JSON.stringify(command)} stays allowed shipped`);
    const before = await judgeWithSplitRuleOff(command, fx.main, fx.main);
    check(before.refused === undefined, `M/mutant 7: ${JSON.stringify(command)} stays allowed under the mutant too`);
  }
}

// Mutant 8: a detector that knows only the EXACT long name and the bare cluster — the
// shape before the flag grammar was measured with real `env`.
//
// `env -S 'git config …'` and `env --split-string '…'` were judged then; every abbreviation of
// the long name (`--s` … `--split-strin`, each of which real `env` accepts with a spaced
// operand) and the one word the lexer produces for a glued payload were invisible to it.
// The rows come from PREFIX_ONLY_ACCEPTED of lib/git-config-env-grammar.ts, so the red has
// nowhere to come from but the abbreviations themselves; the aim is the NON-REPOSITORY role
// so no independent arm (an assignment naming the checkout) can refuse them for its own
// reason, which is what let a previous mutant of this kind survive.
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
  ].map(([c, role]) => [materialise(c, fx), role] as [string, string]);
  let red = 0;
  for (const [command, role] of narrowed) {
    const cwd = role === "main" ? fx.main : fx.outside;
    const shipped = await sharedConfigWriteRefusal(
      command,
      cwd,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(
      shipped.refused !== undefined,
      `M/mutant 8 control: the shipped guard refuses ${JSON.stringify(command)}`,
    );
    const before = await judgeWithExactNameDetector(command, cwd, fx.main);
    if (before.refused === undefined) red++;
    check(
      before.refused === undefined,
      `M/mutant 8: the exact-name detector clears it (observed red; ${JSON.stringify(command)})`,
    );
  }
  check(red >= 10, `M/mutant 8: the exact-name detector is red on 10+ rows (observed ${red})`);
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
    "M/mutant 8: the exact long name stays refused (by the assignment the narrowed scan now sees)",
  );
}

// Mutant 9: a detector that only knows the SPACED spelling — the shape in which a glued
// operand was consumed as an ordinary option and its payload never reached the reader.
//
// The spaced `-S …` / `--split-string …` it knew stayed refused, so the red is the glued
// family alone: the one word the lexer produces for `env -S'git config …'`, its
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
  ].map(([c, role]) => [materialise(c, fx), role] as [string, string]);
  let red = 0;
  for (const [command, role] of glued) {
    const cwd = role === "main" ? fx.main : fx.outside;
    const shipped = await sharedConfigWriteRefusal(
      command,
      cwd,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(
      shipped.refused !== undefined,
      `M/mutant 9 control: the shipped guard refuses ${JSON.stringify(command)}`,
    );
    const before = await judgeWithSpacedOnlyDetector(command, cwd, fx.main);
    if (before.refused === undefined) red++;
    check(
      before.refused === undefined,
      `M/mutant 9: a spaced-only detector clears the glued form (observed red; ${JSON.stringify(command)})`,
    );
  }
  check(red >= 5, `M/mutant 9: the spaced-only detector is red on 5+ rows (observed ${red})`);
  // The spaced spelling the narrowed detector DID know stays refused under it too: a mutant
  // that cleared everything would be no guard, not the pre-fix shape.
  const spaced = await judgeWithSpacedOnlyDetector(
    "env -S 'git config user.name j'",
    fx.main,
    fx.main,
  );
  check(
    spaced.refused !== undefined,
    "M/mutant 9: the spaced spelling the narrowed detector knew is still refused",
  );
}
// ============================================================
// F. Fail-closed: a guard that cannot answer is a refusal, not a pass.
// ============================================================
{
  const { pi, handlers } = fakePi();
  registerGitConfigWriteGuard(pi, {
    execFn: async () => {
      throw new Error("git is not here");
    },
    context: { protectedRoot: () => fx.main },
    cwd: fx.main,
  });
  const { blocked, reason } = await askHandlers(handlers, "git config user.name j", fx.main);
  check(blocked, "F: an executor that throws does not let the write through");
  check(reason.length > 0, `F: the fault names a reason (${reason.slice(0, 60)})`);

  // The unlexable command: no parse, so no judgement, so a refusal.
  const un = await askHandlers(handlers, "git config user.name 'j", fx.main);
  check(un.blocked, "F: a command that will not lex is refused");
  check(
    un.reason.includes("could not be read") || un.reason.includes("not judged"),
    `F: the unlexable refusal says it was not judged (${un.reason.slice(0, 70)})`,
  );
}

// ============================================================
// T. The table's own shape: a hand-typed list hides a missing shape.
// ============================================================
{
  const labels = new Set(REFUSED.map((r) => r.label));
  check(labels.size === REFUSED.length, "T: no two refused rows share a label (a duplicate hides a shape)");
  // The aims are named from the row's own `behind <aim> (cwd …)` span. A `[^ ]+`
  // capture silently dropped the aims whose name contains a space, so the row counted
  // seven of eight and passed on an accident of parsing.
  const aims = new Set<string>();
  for (const r of REFUSED) {
    const m = /behind (.+?) \(cwd/.exec(r.label);
    if (m?.[1] !== undefined) aims.add(m[1]);
  }
  check(aims.size === 8, `T: every aim appears in the refused table (${aims.size}: ${[...aims].join(", ")})`);
  const roles = new Set(
    REFUSED.map((r) => r.label.match(/-> (\w+) behind/)?.[1]).filter((x): x is string => x !== undefined),
  );
  check(roles.size >= 4, `T: every checkout role is refused into (${[...roles].sort().join(", ")})`);
  check(REFUSED.length > 400, `T: the refused table is generated (${REFUSED.length} rows)`);
  check(ALLOWED.length > 250, `T: the allowed table is generated (${ALLOWED.length} rows)`);
  check(FAIL_CLOSED.length >= 15, `T: the fail-closed arms are enumerated (${FAIL_CLOSED.length})`);
  // The command-word environment rows are their own contract: an assignment that
  // never reaches the resolver is invisible to a verdict that agrees by accident.
  check(COMMAND_ENV_ROWS.length >= 10, `T: the command-word env rows are enumerated (${COMMAND_ENV_ROWS.length})`);
  const envNames = new Set(COMMAND_ENV_ROWS.map((r) => r.name ?? "(none)"));
  check(
    envNames.has("GIT_DIR") && envNames.has("GIT_WORK_TREE") && envNames.has("(none)"),
    `T: the command-word env rows cover an assignment, the work-tree form and no assignment (${[...envNames].join(", ")})`,
  );
}

removeGitConfigFixture(fx);
const n = failures();
console.log(n === 0 ? "✓ test-git-config-write-guard-mutants: all rows pass" : `${n} failure(s)`);
if (n > 0) process.exit(1);
