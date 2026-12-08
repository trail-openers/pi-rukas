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
 * The `env` split-string mutants (7–9) live in `git-config-guard-env-mutant.ts`; the
 * honesty check every mutant runs first lives in `git-config-guard-shape.ts`.
 *
 * ## The mutants of this file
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
 * 12. a work-tree override moves the target — the pre-#2889 resolver, which chose
 *    `--work-tree` / `GIT_WORK_TREE=` over the run directory when no git directory
 *    was given, so the write into the checkout was read as a write into a throwaway.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import { gitConfigWriteCall, gitCalls } from "../../src/git-config-write-classify.ts";
import type { GitCallFound } from "../../src/git-config-write-classify.ts";
import {
  GIT_TARGET_TIMEOUT_MS,
  type GitAsk,
  type GuardContext,
  checkoutSet,
  resolveTarget,
  targetAskEnv,
} from "../../src/git-config-target.ts";
import { sharedConfigWriteRefusal } from "../../src/git-config-write-guard.ts";
import { safeResolve } from "../../src/write-fence-path.ts";
import { throwIfNotShaped } from "./git-config-guard-shape.ts";

/** The env name that disarms a registration; the "not registered" mutants arm it. */
export const HATCH = "PI_ENSEMBLE_ALLOW_SHARED_GIT_CONFIG_WRITE";

/** The fence's not-judged marker, which tells an unresolved refusal from an inside one. */
export const NOT_JUDGED = "(not judged)";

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
  const d = await sharedConfigWriteRefusal(
    command,
    cwd,
    shippedExecutor(),
    process.env,
    contextOf(main),
  );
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
  const d = await sharedConfigWriteRefusal(
    command,
    cwd,
    shippedExecutor(),
    process.env,
    contextOf(main),
  );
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
 * Mutant 12 — a work-tree override moves the target (#2889, the pre-fix resolver).
 *
 * The pre-fix {@link targetDirectory} collected `--work-tree` / `GIT_WORK_TREE=`
 * alongside `--git-dir` and chose the tree when no git directory was given, so the
 * resolver asked `rev-parse --show-toplevel` with its cwd set to the tree the command
 * named. Git prints such an override verbatim — even for a path holding no repository
 * — while the write itself lands in the repository found from the run directory, so
 * the guard cleared a write into the checkout by reading the path of a throwaway. This
 * mutant restores that arm around the shipped resolver and asks what it reports for
 * the command text; the shipped resolver must report `inside` where this reports
 * `outside`.
 */
export async function targetChosenOverRunDir(
  command: string,
  cwd: string,
  main: string,
): Promise<string> {
  // The module-wide drift check runs once for the whole suite (the other mutants call
  // it first); this function's own pre-fix arm is what the row observes, so a tree
  // that restored the arm must not be turned into a thrown error before the
  // comparison that constitutes the row's evidence.
  const ask = shippedExecutor();
  for (const call of gitCalls(command)) {
    if (gitConfigWriteCall(call.args).verdict !== "write") continue;
    const tree =
      call.env["GIT_WORK_TREE"]?.text ??
      call.args.find((w) => /^--work-tree=/.test(w.text))?.text.slice("--work-tree=".length) ??
      undefined;
    if (tree === undefined || tree === "") return (await resolveTarget(call, cwd, ask, process.env, contextOf(main))).answer;
    const named = call.env["GIT_DIR"]?.text || call.args.some((w) => /^--git-dir=/.test(w.text));
    if (named) return (await resolveTarget(call, cwd, ask, process.env, contextOf(main))).answer;
    // The pre-fix arm: the tree is the directory git is asked about, overrides and
    // un-named, exactly as `treeLocation` returned it before #2889.
    const asTree = path.isAbsolute(tree) ? path.normalize(tree) : path.resolve(cwd, tree);
    const asked = await ask("git", {
      argv: ["rev-parse", "--show-toplevel"],
      cwd: asTree,
      env: targetAskEnv(asTree),
      timeout: GIT_TARGET_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const top = asked.stdout.trim();
    if (top === "") return "unresolved";
    const set = await checkoutSet(ask, main);
    if (set === undefined) return "unresolved";
    return set.all.some((w) => top === w || top.startsWith(w + path.sep)) ? "inside" : "outside";
  }
  return "none";
}
