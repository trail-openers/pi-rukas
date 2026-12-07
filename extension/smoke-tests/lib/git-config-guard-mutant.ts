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
 * 7. the `env -S` payload is never judged — the shipped classifier runs, but the words
 *    behind `env -S` / `env --split-string` are reported as calling no git at all, which
 *    is the pre-fix shape (the option walk consumed the payload as a value and the
 *    write typed inside it ran unchecked).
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
 * Mutant 7 — an `env -S` payload that is never judged as a command.
 *
 * The pre-fix shape: the option walk consumed `-S` with its value and reached the
 * command behind it, which for `env -S 'git config …'` is nothing at all — so the
 * classifier reported no git invocation and the predicate cleared the call while env
 * re-split the payload and ran the write. Only the payload's own words are dropped
 * here; every other path through the shipped classifier still runs, so the red is the
 * payload and nothing else.
 */
export function gitCallsIgnoringSplitPayload(command: string): GitCallFound[] {
  throwIfNotShaped();
  // The pre-fix shape: the option walk consumed `-S` / `--split-string` and its value,
  // so no scan ever asked about the payload's words. Asking the shipped classifier the
  // same question means taking the payload out of the command it reads — each spelling
  // of the flag and its operand replaced by a bare `env`, which is what the walk
  // reached in the pre-fix code.
  return gitCalls(stripSplitOperands(command));
}

/** Every spelling of the flag and its operand, as `env` alone. */
function stripSplitOperands(command: string): string {
  return command
    .replace(/--split-string=(?:'[^']*'|"[^"]*"|\S+)/g, "env")
    .replace(/(?:--split-string|-\w*S\w*)(?:\s+(?:'[^']*'|"[^"]*"|\S+))?/g, (flag) =>
      // `-0S` zeroes the output separator and is no split string; leave it standing.
      flag.includes("0") ? flag : "env",
    );
}

/**
 * The shipped predicate over the pre-fix classifier's answer: every git invocation the
 * pre-fix scan found is asked as it would have been, and the payload's own words are
 * what the pre-fix scan never saw. One decision changed; the shipped predicate and the
 * shipped resolver do the rest.
 */
export async function judgeWithSplitPayloadIgnored(
  command: string,
  cwd: string,
  main: string,
): Promise<{ refused?: { reason: string; token: string } }> {
  throwIfNotShaped();
  const ask = shippedExecutor();
  for (const call of gitCallsIgnoringSplitPayload(command)) {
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

/**
 * Mutant 8 — the GLUED split-string payload is never judged.
 *
 * The pre-fix shape at the head this wave was cut from: the matcher required the WHOLE
 * word to be an option cluster (`/^-[A-Za-z]*S[A-Za-z]*$/`), so the one word the lexer
 * produces for `env -S'git config …'` — `-Sgit config …`, quotes already consumed — was
 * rejected, `splitStringCommand` returned nothing, and the scan reported no git at all
 * while env re-split the payload and ran the write. Reaching that shape without editing
 * the shipped module is one regex: the glued arm is removed, and the spaced spellings it
 * never reached keep being judged, so the red is the glued word and nothing else.
 *
 * Stripping the glued word from the text is what the pre-fix option walk did to it: the
 * matcher rejected the word, every later reader saw a bare `env` with nothing behind it,
 * and the operand was already consumed. A payload that keeps a `git` word in the
 * pre-fix text is NOT this mutant — the walk never saw those words — so the word and its
 * operand go together, `-0S` excepted because its `0` is env's own option and the
 * pre-fix code left it standing too.
 */
export function gitCallsIgnoringGluedPayload(command: string): GitCallFound[] {
  throwIfNotShaped();
  const stripped = stripGluedOperands(command);
  if (gitCalls(stripped).some((c) => c.unlexable)) {
    // The fail-closed arm is not the pre-fix shape — the code at that head had none, and
    // an unreadable call refuses whatever its source. Asking the pre-fix classifier means
    // asking it as the tree then was: a command whose glued word the scan simply did not
    // see, so the word is dropped rather than replaced (the substitution above keeps the
    // `git` of a payload the flag itself carried, which that tree never read).
    return [];
  }
  return gitCalls(stripped);
}

/** Every glued spelling of the flag and its operand, as the pre-fix walk left it: `env`. */
function stripGluedOperands(command: string): string {
  return command.replace(/(^|\s)-[A-Za-z0-9]*S\S+/g, (flag) =>
    // `-0S` zeroes the output separator and is no split string; leave it standing.
    flag.includes("0") ? flag : " env",
  );
}

/**
 * The shipped predicate over the pre-fix glued scan: what the guard cleared at the head
 * this wave was cut from, with the shipped resolver and predicate doing the rest.
 */
export async function judgeWithGluedPayloadIgnored(
  command: string,
  cwd: string,
  main: string,
): Promise<{ refused?: { reason: string; token: string } }> {
  throwIfNotShaped();
  const ask = shippedExecutor();
  for (const call of gitCallsIgnoringGluedPayload(command)) {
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
    "the split-string payload is judged as a command (so its absence is the mutant)",
    () => /splitStringCommand\(words\)/.test(read("git-config-write-classify.ts")),
  ],
  [
    // Mutant 8's drift check: the glued arm must EXIST in the shipped scan, or the
    // mutant that removes it is a copy of the shipped code and its red means nothing.
    "the glued split-string spelling is read (so its absence is the mutant)",
    () => /GLUED_PAYLOAD/.test(read("git-config-env-split.ts")),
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
