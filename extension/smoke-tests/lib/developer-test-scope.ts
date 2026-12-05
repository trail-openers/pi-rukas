/**
 * #1156 — the developer test-scope + suite-bound assertions, shared by the
 * two tests that check the same rule on its two surfaces.
 *
 * `inlineDevelopPrompt` builds the `/work` develop prompt; the assembled
 * `@developer` role prompt carries the same rule from
 * `agents-base/developer.md`; `inlineLensFixPrompt` carries the same rule so a
 * reviewer-fix dispatch does not re-run the whole suite to check a two-line
 * fix. The rule lives in `work-driver-verify-fast.ts`
 * (prompt) and the markdown (role prompt), and both drift independently, so
 * both files assert it. The assertions themselves are one thing, though, so
 * they live here — `test-develop-prompt-scope.ts` was pushed past the 500-line
 * cap (AGENTS.md §12) by carrying them, which is the split the size gate
 * exists to force.
 *
 * `assert` is injected rather than imported so each caller keeps its own
 * pass/fail tally and exit code.
 */

import { DEVELOP_COMMIT_INSTRUCTION } from "../../src/work-driver-prompts-develop-commit.ts";
import { developTestScopeLine, suiteTimeoutSeconds } from "../../src/work-driver-verify-fast.ts";
import { withEnv } from "./env-scope.ts";

type Assert = (cond: boolean, msg: string) => void;

const KNOB = "PI_ENSEMBLE_TOOL_INACTIVITY_TIMEOUT_MS";

/**
 * Run `body` with `PI_ENSEMBLE_TOOL_INACTIVITY_TIMEOUT_MS` set to `ms`, and
 * with it DELETED when `ms` is undefined. Delegation to the shared `withEnv`
 * rather than a local copy of the save/restore dance: this helper and that one
 * had byte-identical semantics, and a forked copy is where the two drift — a
 * version that restores an absent variable to `""` instead of deleting it
 * leaves every later "default watchdog" block in the file deriving its bound
 * from an empty value, which is the 0-is-not-a-bound bug this file exists to
 * catch.
 *
 * The env is restored in a `finally` so a failing assertion cannot leak the
 * knob into the next block — a leaked small watchdog would make every later
 * "timeout 1200" assertion in the file fail for a reason that has nothing to
 * do with the code under test.
 *
 * The knob is pinned on EVERY block, including the "default" one: an ambient
 * `PI_ENSEMBLE_TOOL_INACTIVITY_TIMEOUT_MS` in the developer's shell is
 * otherwise a value the assertions silently compare against 1200, so both
 * files here fail for a reason no contributor can reproduce.
 */
function withWatchdog(ms: string | undefined, body: () => void): void {
  // `withEnv` is async only because its body may be; a synchronous body runs
  // to completion before the first microtask, so the env is already restored
  // by the time this returns and callers stay synchronous.
  void withEnv({ [KNOB]: ms }, async () => {
    body();
  });
}

/**
 * The suite-bound derivation. Asserted against the exported function rather
 * than a literal: a frozen 1200 told a developer to wrap a suite in a bound
 * LONGER than the watchdog that would then take it down, which is the
 * opposite of a bound.
 *
 * The floor cases are the mirror image of the ceiling cases. `timeout 0` is
 * coreutils for NO timeout, so a derivation that yields 0 does not tighten
 * the bound — it deletes it, and tells the child to run unbounded in the
 * exact words that are supposed to bound it. Three inputs produce 0 before the
 * clamp: a watchdog under 3 s (integer division) and a watchdog of 0 (the knob
 * accepts it). An empty value is unset since #2759, so it takes the default.
 */
export function assertSuiteBoundDerivation(assert: Assert): void {
  withWatchdog(undefined, () => {
    assert(suiteTimeoutSeconds() === 1200, "derived bound: the 60-min default gives 1200s");
  });
  withWatchdog("60000", () => {
    assert(
      suiteTimeoutSeconds() === 20,
      "derived bound: a 60s watchdog shrinks the suite bound to 20s — the prompt cannot outlive the watchdog it sits under",
    );
  });
  withWatchdog("12000000", () => {
    assert(
      suiteTimeoutSeconds() === 1200,
      "derived bound: an enlarged watchdog does not stretch the prompt past the 1200s ceiling",
    );
  });
  withWatchdog("0", () => {
    assert(
      suiteTimeoutSeconds() === 1,
      "derived bound: a watchdog of 0 yields 1s, NOT 0 — `timeout 0` means no timeout at all, so a 0 here is the opposite of a bound",
    );
  });
  withWatchdog("1000", () => {
    assert(
      suiteTimeoutSeconds() === 1,
      "derived bound: a sub-3s watchdog (1000ms → 0.33s) floors at 1s rather than rounding to a no-timeout 0",
    );
  });
  // #2759 — an empty value is now UNSET (the default watch), not 0: it used to turn the watch off.
  withWatchdog("", () => {
    assert(
      suiteTimeoutSeconds() === 1200,
      "derived bound: an empty env value is unset — the 60-min default's 1200s, never a disabled watch",
    );
  });
  // A value the parser REJECTS — including the string `"NaN"` (`Number("NaN")`
  // is NaN) and a negative — is replaced by the 60-min default inside
  // `toolInactivityTimeoutMs`, so both derive the default's 1200 rather than
  // reaching the non-finite branch. The expectation is 1200 because that is
  // what the code does, and it is the right behaviour: a knob nobody can read
  // falls back to the same bound as no knob at all, never to a missing bound.
  // The non-finite branch the `Number.isFinite` guard exists for is exercised
  // by the overflow case below, which IS a value the parser accepts.
  withWatchdog("NaN", () => {
    assert(
      suiteTimeoutSeconds() === 1200,
      "derived bound: a knob spelled `NaN` yields the 1200s ceiling, NOT NaN — `timeout NaN` is not a bound and would render literally in the prompt",
    );
  });
  withWatchdog("-1", () => {
    assert(
      suiteTimeoutSeconds() === 1200,
      "derived bound: a negative watchdog is rejected by the parser and falls back to the default's 1200s, not to a negative or a no-bound 0",
    );
  });
  // The branch the clamp's `Number.isFinite` guard actually exists for: a
  // value the parser ACCEPTS (`Number.isFinite` passes `1e400` → Infinity)
  // that then derives non-finite. `Math.max(1, Math.min(1200, Infinity))` is
  // Infinity, which would put `timeout Infinity` in front of the child — so it
  // falls to the ceiling too.
  withWatchdog("1e400", () => {
    assert(
      suiteTimeoutSeconds() === 1200,
      "derived bound: an unparseably large watchdog (Infinity) yields 1200, not Infinity — Math.max/min propagate it and `timeout Infinity` is no bound",
    );
  });
  // The derivation reads the environment, so a block that set the knob and
  // then read a stale value would assert one number while the prompt rendered
  // another. Assert the pin itself is in force inside the body — this is what
  // makes every `suiteTimeoutSeconds()` comparison above mean what it claims.
  withWatchdog("60000", () => {
    assert(
      process.env[KNOB] === "60000",
      "derived bound: the watchdog helper really pins the knob for the duration of the body — the assertions above compare against a bound the environment actually holds",
    );
    assert(
      suiteTimeoutSeconds() === 20,
      "derived bound: inside the pinned block the derived bound and the pinned knob agree (60000ms → 20s)",
    );
  });
  withWatchdog(undefined, () => {
    assert(
      process.env[KNOB] === undefined,
      "derived bound: the `undefined` form really DELETES the knob for the duration of the body, so a 'default' block is not silently reading an ambient value",
    );
    assert(
      suiteTimeoutSeconds() === 1200,
      "derived bound: with the knob deleted the derivation reads the 60-min default (1200s)",
    );
  });
}

/**
 * The prompt-side rule, asserted against the rendered develop prompt and
 * against the exported builder directly.
 *
 * `rendered` builds a develop prompt for issue #1156 with the given verify
 * command (and fast tier) — passed in so this module does not depend on the
 * caller's workstream fixture.
 */
export function assertDevelopPromptTestScope(
  assert: Assert,
  rendered: (opts?: { verifyCmd?: string; fastCmd?: string }) => string,
): void {
  // Renderings the assertions below compare against the DEFAULT-derived number
  // (1200) are built inside the guard. `rendered` reads the knob per call, so
  // an ambient value moves the expected number out from under them exactly the
  // way it did in the doc test.
  withWatchdog(undefined, () => {
    const prompt = rendered({ verifyCmd: "bun run check" });
    const noCmd = rendered();
    const withFast = rendered({
      verifyCmd: "bash smoke-tests/lib/verify-loop.sh test-*.ts",
      fastCmd: "bunx tsc --noEmit -p .",
    });

    assert(
      /smoke tests for the files you changed/i.test(prompt),
      "#1156: the developer is told to run only the smoke tests for files it changed",
    );
    assert(
      /typecheck and lint/i.test(prompt),
      "#1156: typecheck and lint stay in the developer's own scope",
    );
    assert(
      /Do NOT run the full test suite/i.test(prompt),
      "#1156: the full suite is explicitly the developer's to skip",
    );
    assert(
      /driver runs the full suite once/i.test(prompt),
      "#1156: the prompt says who does run the full suite (the driver, once)",
    );
    assert(
      prompt.includes(`timeout ${suiteTimeoutSeconds()}`),
      `#1156: every suite command carries \`timeout ${suiteTimeoutSeconds()}\` (derived from the watchdog, not a literal in the test only)`,
    );
    assert(
      /timeout 1200/.test(prompt),
      "#1156: the literal 'timeout 1200' the issue names is in the rendered prompt",
    );
    assert(
      /stuck test|stuck suite/i.test(prompt),
      "#1156: the timeout rule states the harm it prevents (a stuck test consuming the dispatch)",
    );

    // `timeout` is GNU coreutils and macOS ships none by default — but the rule
    // must not rest on that as a platform claim: it makes the child PROBE, so a
    // child on a machine that HAS a binary (coreutils via Homebrew, a Linux
    // container, a CI image) does not run its suites unbounded for no reason.
    // The probe must be the POSIX-specified single-argument form: `command -v a
    // b` is a bashism whose exit status is undefined by the spec, so a child in
    // a strict POSIX shell could take the "probe printed nothing" branch while a
    // binary was sitting right there.
    assert(
      /probe for a timeout binary/i.test(developTestScopeLine()) &&
        /command -v timeout \|\| command -v gtimeout/.test(developTestScopeLine()),
      "#1156 fallback: the rule tells the child to PROBE with the POSIX `command -v X || command -v Y` form, not a multi-argument bashism",
    );
    assert(
      /gtimeout/i.test(developTestScopeLine()),
      "#1156 fallback: gtimeout (Homebrew coreutils) is named as the same tool, not a different rule",
    );
    assert(
      /only where the probe prints nothing/i.test(developTestScopeLine()),
      "#1156 fallback: the bare run is gated on the probe finding neither binary, not a platform guess",
    );
    assert(
      /run the command bare|bare.{0,60}watchdog|watchdog.{0,60}bare/i.test(
        developTestScopeLine(),
      ),
      "#1156 fallback: with no `timeout` the command runs bare and stays under the tool watchdog",
    );
    assert(
      /PI_ENSEMBLE_TOOL_INACTIVITY_TIMEOUT_MS/.test(developTestScopeLine()),
      "#1156 fallback: the bare-run bound names the watchdog knob, so the two timeout rules resolve to one",
    );
    assert(
      /command -v timeout \|\| command -v gtimeout|run the command bare/i.test(prompt),
      "#1156 fallback: the fallback clause reaches the rendered develop prompt, not just the builder",
    );
    // The N>1 sibling-injection header is gated on real siblings, and the
    // caller's "N=1 default path has NO sibling block" assertion matches that
    // header's exact text. The rule must not accidentally print it.
    assert(
      !prompt.includes("Parallel workstreams"),
      "#1156: the rule does not emit the sibling-injection header (the N=1 byte-identical assertion matches that token)",
    );

    // The rule is not verifyCmd-dependent: #751's three branches all still
    // carry it, including the no-discoverable-command branch where there is no
    // project verify command at all but the child could still run the suite.
    assert(
      /no discoverable verify command/i.test(noCmd) &&
        /Do NOT run the full test suite/i.test(noCmd) &&
        /timeout 1200/.test(noCmd),
      "#1156: the rule holds on the no-verify-command branch too",
    );

    // It also holds with the #1324 fast tier present — the two rules stack
    // rather than contradict (fast tier for the project command, own smoke
    // tests for everything else).
    assert(
      /FAST verify tier/i.test(withFast) &&
        /Do NOT run the full test suite/i.test(withFast) &&
        /command -v timeout \|\| command -v gtimeout/i.test(withFast),
      "#1156: stacks on the #1324 fast tier without contradicting it",
    );
    // Under the fast tier the verify line already forbids the project verify
    // command outright, so the test-scope rule must not read as licensing it.
    // `Wrap every suite or test command in timeout ...` is the shape that does
    // — "every" includes the one command the tier just ruled out. The ad-hoc
    // wording scopes the binding to the child's own commands and says plainly
    // that it is not permission to run the full verify.
    assert(
      /ad-hoc test commands/i.test(withFast) &&
        /not to the project verify command/i.test(withFast) &&
        !/Wrap every suite or test command/i.test(withFast),
      "#1156: with the fast tier the binding is scoped to ad-hoc test commands and does not license the full verify",
    );
    // And the two modes really do differ — otherwise the flag above is decoration.
    assert(
      /Wrap every suite or test command/i.test(noCmd) && !/ad-hoc test commands/i.test(noCmd),
      "#1156: without the fast tier the binding is the general one (no ad-hoc-only carve-out)",
    );

    // The derived bound reaches the rendered prompt, not just the builder.
    assert(
      rendered().includes("timeout 1200"),
      "#1156: the default watchdog renders `timeout 1200` in the prompt",
    );
  });

  withWatchdog("60000", () => {
    const small = rendered();
    assert(
      small.includes("timeout 20") && !small.includes("timeout 1200"),
      "#1156: a small PI_ENSEMBLE_TOOL_INACTIVITY_TIMEOUT_MS shrinks the prompt's bound — no frozen 1200 outliving the watchdog",
    );
  });

  // Mutation canary: the exported builder is what puts the text in the
  // prompt. If it ever returns an empty string the assertions above fail
  // loudly rather than passing on stale text. Each block pins the knob so the
  // `timeout ${suiteTimeoutSeconds()}` it compares against is the value the
  // builder rendered with, not an ambient one.
  withWatchdog(undefined, () => {
    assert(
      developTestScopeLine().includes(`timeout ${suiteTimeoutSeconds()}`) &&
        /Do NOT run the full test suite/i.test(developTestScopeLine()) &&
        /probe for a timeout binary/i.test(developTestScopeLine()) &&
        /only where the probe prints nothing/i.test(developTestScopeLine()) &&
        /run the command bare/i.test(developTestScopeLine()),
      "#1156: developTestScopeLine is the single source of the rule's text INCLUDING the probe-and-bare fallback (removing the clause from the source fails here)",
    );
    // The ad-hoc-only mode is the other branch of the same builder — the canary
    // above only exercises the default, so a mutation that deletes the
    // `adHocOnly` branch entirely would still pass it.
    assert(
      /ad-hoc test commands/i.test(developTestScopeLine(true)) &&
        !/Wrap every suite or test command/i.test(developTestScopeLine(true)) &&
        /probe for a timeout binary/i.test(developTestScopeLine(true)) &&
        !/ad-hoc test commands/i.test(developTestScopeLine(false)),
      "#1156: the adHocOnly argument is what switches the binding, and both branches carry the probe fallback",
    );
  });
}

/**
 * The same rule reaches the LENS-FIX dispatch, not only the developer that
 * wrote the code. `inlineLensFixPrompt` is the prompt a developer gets when it
 * is sent back to fix review findings in the same worktree — and it re-runs
 * the local gates, which is exactly the whole-suite re-run the rule exists to
 * stop. `rendered` builds the lens-fix prompt (the caller's findings fixture)
 * and is CALLED inside the watchdog guard, so the bound the prompt carries and
 * the bound asserted against come from the same pinned env.
 */
export function assertLensFixPromptTestScope(
  assert: Assert,
  rendered: () => string,
): void {
  withWatchdog(undefined, () => {
    const lensFix = rendered();
    assert(
      lensFix.includes(`timeout ${suiteTimeoutSeconds()}`) &&
        /Do NOT run the full test suite/i.test(lensFix),
      "#1156: the lens-fix developer carries the same test-scope + suite-bound rule as the develop prompt (it re-runs the gates in the same worktree)",
    );
    // The rule must be the exported builder's text verbatim, not a paraphrase
    // that drifts: paraphrasing is how the two prompts came to disagree about
    // the bound in the first place.
    assert(
      lensFix.includes(developTestScopeLine()),
      "#1156: the lens-fix prompt embeds developTestScopeLine() verbatim — no paraphrase that can drift from the develop prompt",
    );
    // #1798 — the commit seam must be EARLY, not gated on a suite.
    assertLensFixCommitEarly(assert, lensFix);
  });
}

/**
 * #1798 — the fixer commits per finding, once the typecheck passes, and never
 * waits for a suite before its FIRST commit.
 *
 * Three field cycles (v0.14.27) ended `step-failed:lens-fix` with the fixer
 * killed at its own bound and NOTHING committed: in each one it re-ran the
 * project's whole gate inside one tool call before its first commit, and the
 * old instruction named "a clean build, a passing test suite" as the seam. A
 * bound kill that committed is landed by the partial-fix path; one that
 * committed nothing is a lost round.
 *
 * Takes the RENDERED text rather than the constant so each caller asserts on
 * what its own prompt really contains — the two lens-fix prompts are separate
 * literals and the #1156 rule was once present in only one of them.
 */
export function assertLensFixCommitEarly(assert: Assert, prompt: string): void {
  assert(
    /commit your work in the worktree as you go/i.test(prompt),
    "#1798: the lens-fix commit instruction makes committing progressive ('as you go'), not a single end-of-run seam",
  );
  assert(
    /after each finding[^\n]*typecheck/i.test(prompt) &&
      /moment it passes commit/i.test(prompt),
    "#1798: the commit seam is one finding (or one small group) plus a passing typecheck — the cheap gate, not the expensive one",
  );
  assert(
    /NEVER wait for a full test suite before your first commit/i.test(prompt),
    "#1798: the prompt forbids waiting for the full suite before the first commit in as many words",
  );
  assert(
    /full suite run is optional and comes last/i.test(prompt),
    "#1798: a full suite run is optional and last, so it can never be what blocks the first commit",
  );
  assert(
    !/natural seams \(a clean build, a passing test suite\)/i.test(prompt),
    "#1798 canary: the old 'natural seams (a clean build, a passing test suite)' wording is GONE — it read as 'wait for the suite', which is how the field fixers died uncommitted",
  );
}

/**
 * #1989 — the DEVELOP-side twin of `assertLensFixCommitEarly`, so the sibling
 * prompt carries the same early seam the lens-fix arms carry.
 *
 * Three field cycles ended with a developer killed at its bound and NOTHING
 * committed, and two hand-managed developers each said "done" some 200 turns
 * before their first commit. The develop prompt — not the lens-fix prompt —
 * carried the old "natural seams (a clean build, a passing test suite)" seam,
 * which reads as "wait for the suite": the first commit sat behind the most
 * expensive gate in the dispatch. Takes the RENDERED prompt so the assertion is
 * about what the child actually reads, and asserts the exported constant is
 * that same text verbatim (the #1156 lesson: two literals, one rule, drift).
 */
export function assertDevelopCommitEarly(assert: Assert, prompt: string): void {
  assert(
    /commit your work in the worktree as soon as the change exists/i.test(prompt),
    "#1989: the develop commit instruction makes the first commit conditional on the CHANGE existing, not on a gate passing",
  );
  assert(
    /git commit -m[\s\S]{0,200}git commit -m/.test(prompt),
    "#1989: every commit is a NEW commit with the MESSAGE on the command line — a `git commit` with no message opens an editor this environment has no TTY for",
  );
  assert(
    !/--amend/.test(prompt) &&
      /never amend or rebase a commit/i.test(prompt) &&
      /squash-merged/i.test(prompt),
    "#1989: amend is dropped outright — 'amend only your own unpushed commits, never the starting HEAD' cannot be checked on a resumed or merged tree, and an amend can rewrite a commit a reviewer already approved. The prompt says never amend or rebase, and names why (PRs are squash-merged)",
  );
  assert(
    /NEVER wait for a full test suite before your first commit/i.test(prompt),
    "#1989: the prompt forbids waiting for the full suite before the first commit in as many words",
  );
  assert(
    !/natural seams \(a clean build, a passing test suite\)/i.test(prompt),
    "#1989 canary: the old 'natural seams (a clean build, a passing test suite)' wording is GONE from the develop prompt — it read as 'wait for the suite', which is how the field developers died uncommitted",
  );
  assert(
    prompt.includes(DEVELOP_COMMIT_INSTRUCTION),
    "#1989: the develop prompt embeds DEVELOP_COMMIT_INSTRUCTION verbatim — the constant is the single source of the seam, not a paraphrase that can drift",
  );
}

/**
 * The RE-DISPATCH branch. `runLensFix` builds a second prompt inline — the one
 * a fixer gets when the previous dispatch produced no committed fix — and that
 * array is a separate literal from `inlineLensFixPrompt`, so the first pass of
 * #1156 put the rule in one and not the other. The re-dispatch is the same
 * developer, the same worktree, and the same gates re-run for a THIRD time,
 * which is the shape the rule exists to bound most of all.
 *
 * `rendered` builds that branch's prompt (the caller drives `runLensFix` to
 * the resend shape and captures the prompt), and is CALLED inside the watchdog
 * guard for the same reason as above.
 */
export function assertLensFixResendPromptTestScope(
  assert: Assert,
  rendered: () => string | Promise<string>,
): void {
  withWatchdog(undefined, async () => {
    const resend = await rendered();
    assert(
      /RE-DISPATCH/.test(resend),
      "#1156: the re-dispatch fixture is really the resend branch (not the ordinary prompt, which would make the assertions below pass vacuously)",
    );
    assert(
      resend.includes(`timeout ${suiteTimeoutSeconds()}`) &&
        /Do NOT run the full test suite/i.test(resend),
      "#1156: the lens-fix RE-DISPATCH prompt carries the same test-scope + suite-bound rule — the second attempt re-runs the same gates and was the one that carried none",
    );
    assert(
      resend.includes(developTestScopeLine()),
      "#1156: the re-dispatch prompt embeds developTestScopeLine() verbatim, so the two lens-fix prompts cannot drift apart",
    );
    // #1798 — the re-dispatch is the branch that runs AFTER a fixer was lost
    // with nothing committed, so it is the one that most needs the rule.
    assertLensFixCommitEarly(assert, resend);
  });
}
