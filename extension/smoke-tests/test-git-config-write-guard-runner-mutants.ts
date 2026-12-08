/**
 * test-git-config-write-guard-runner-mutants — the env option WALK observed failing (#2880).
 *
 * Mutants 7-10 (`test-git-config-write-guard-env-mutants.ts`) narrow which spellings of the
 * split-string flag the detector sees. This file asks the question the flag rule depends on
 * BEFORE any flag is read: the walk from the front of a simple command to `env`. Its pre-fix
 * shape carried its own short list of zero-operand runners and stopped at every wrapper that
 * takes an operand of its own, while the classifier's strip walked straight past that same
 * wrapper, found env's payload as the head, and reported no git call at all. The rows are the
 * wrappers the pre-fix list lacked; each is refused by the shipped guard through BOTH the pure
 * predicate and the registered hook, and cleared by the pre-fix walk. It is its own file because
 * the pair sits at the file-size cap and the question is about the walk, not the flag.
 */

import { buildGitConfigFixture, materialise, removeGitConfigFixture } from "./lib/git-config-guard-fixture.ts";
import { judgeWithZeroOperandRunnerWalk } from "./lib/git-config-guard-runner-mutant.ts";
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
// E12. Mutant 11: a front-of-command walk that knew only zero-operand runners.
// ============================================================
//
// The true pre-wave shape of the env option walk: it stepped over the runners that take no
// operand of their own (`command`, `sudo`, `nohup`, `nice`, …) and STOPPED at the first wrapper
// its own short list did not carry — `timeout 10`, `stdbuf -o0`, `ionice -c3`, `xargs -I@`,
// `watch -n 1`, `busybox`, `firejail` — answering "not an env call" while the classifier's
// strip walked past the same wrapper, found the payload as the head, and reported no git call at
// all. So the row is refused by the shipped guard and cleared by the mutant, which is exactly the
// disagreement the wave's deletion removes: one list, read through `wrapperArgCount`, cannot
// disagree with itself.
{
  const wrapped: Array<[string, string]> = [
    ["nice -n 5 env -S 'git config user.name j'", "main"],
    ["timeout 10 env -S 'git config user.name j'", "main"],
    ["stdbuf -o0 env -S 'git config user.name j'", "main"],
    ["ionice -c3 env -S 'git config user.name j'", "main"],
    ["xargs -I@ env -S 'git config user.name j'", "main"],
    ["watch -n 1 env -S 'git config user.name j'", "main"],
    ["busybox env -S 'git config user.name j'", "main"],
    ["firejail env -S 'git config user.name j'", "main"],
    ["nohup nice -n 5 env -S 'git config user.name j'", "main"],
    ["nice -n 5 env --split-string 'git config user.name j'", "main"],
    ["nice -n 5 env --split-string='git config user.name j'", "main"],
    ["nice -n 5 command env -S 'git config user.name j'", "main"],
    // The leak aimed at the VERIFIED throwaway, judged from outside: with the flag unseen the
    // pre-fix shape had no assignment arm and no checkout cwd left, so nothing but the rule
    // stood between the call and that repository's `.git/config`.
    ["nice -n 5 env -S GIT_DIR=@outside/.git git config user.name j", "outside"],
    ["timeout 10 env -S 'GIT_DIR=@outside/.git git config user.name j'", "outside"],
  ].map(([c = "", role = "main"]) => [materialise(c, fx), role] as [string, string]);
  let red = 0;
  for (const [command, role] of wrapped) {
    const cwd = role === "main" ? fx.main : fx.outside;
    const shippedVerdict = await shipped(command, cwd);
    check(
      shippedVerdict.refused !== undefined,
      `E12 control: the shipped guard refuses ${JSON.stringify(command)}`,
    );
    check(
      await hookBlocks(command),
      `E12 control: the registered hook blocks ${JSON.stringify(command)}`,
    );
    const before = await judgeWithZeroOperandRunnerWalk(command, cwd, fx.main);
    if (before.refused === undefined) red++;
    check(
      before.refused === undefined,
      `E12: the zero-operand-runner walk clears the call behind an operand-carrying wrapper (observed red; ${JSON.stringify(command)})`,
    );
  }
  check(red >= 14, `E12: the zero-operand-runner walk is red on 14+ rows (observed ${red})`);
  // The controls that make this the pre-fix shape and not no guard. The pre-fix walk DID step
  // over the zero-operand runners and reach env, so a flag behind one of them stayed refused —
  // and a flag whose option prefix the walk read in full (an `env -u NAME` it consumed, an `env`
  // with no wrapper at all) refused too, whether the payload named nothing or an assignment aimed
  // at the checkout. A mutant that cleared everything would be no guard, not the pre-fix shape.
  for (const command of [
    "command env -S 'git config user.name j'",
    "sudo env -S 'git config user.name j'",
    "nohup env -S 'git config user.name j'",
    "env -S 'echo hello'",
    "env -u X -S 'git config user.name j'",
    "env -S GIT_DIR=@gitdir git config user.name j",
  ].map((c) => materialise(c, fx))) {
    const shippedVerdict = await shipped(command, fx.main);
    check(
      shippedVerdict.refused !== undefined,
      `E12 control: the shipped guard refuses ${JSON.stringify(command)}`,
    );
    // Asked of the SHIPPED predicate, not the mutant's reader: the pre-fix walk reached env
    // behind these words, so the flag rule it carried refused them — the refusal the pre-fix
    // shape is credited with, which is what makes the reds above the walk and not the rule.
    const kept = await shipped(command, fx.main);
    check(
      kept.refused !== undefined,
      `E12: the spelling the pre-fix walk reached stays refused (${JSON.stringify(command)})`,
    );
  }
  for (const command of [
    "nice -n 5 git status",
    "timeout 10 env FOO=1 git status",
    "nice -n 5 env -s 'git status'",
    "nice -n 5 git log -S foo",
  ].map((c) => materialise(c, fx))) {
    const shippedVerdict = await shipped(command, fx.main);
    check(shippedVerdict.refused === undefined, `E12 control: ${JSON.stringify(command)} stays allowed shipped`);
    const before = await judgeWithZeroOperandRunnerWalk(command, fx.main, fx.main);
    check(before.refused === undefined, `E12: ${JSON.stringify(command)} stays allowed under the mutant too`);
  }
}

removeGitConfigFixture(fx);
const n = failures();
console.log(
  n === 0
    ? "✓ test-git-config-write-guard-runner-mutants: all rows pass"
    : `${n} failure(s)`,
);
if (n > 0) process.exit(1);
