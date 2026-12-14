/**
 * lib/lean-proof-seat-shared — the bound-ended reply the two proof-seat suites share (#2969).
 *
 * `test-lean-proof-seat-bound.ts` holds the seat flag's own rows and
 * `test-lean-proof-bound-end-salvage.ts` holds the bound-end arm's; both drive the same direct
 * review run with the same one-finding reply and the same `repeat` bound record, so the fixture
 * lives here rather than being copied. A function rather than module state, because each suite
 * takes its own `assert` and its own temp roots and neither may leak a row into the other.
 */
import { REGRESSION_CHECK, direct } from "./lean-direct-proof-fixture.ts";
import { put } from "./lean-build-fixture.ts";
import { spawnSync } from "node:child_process";
import { type DispatchSpec, gitEnv, result } from "./lean-review-fixtures.ts";
import type { DispatchResult } from "../../src/types.ts";

/** The wanderer's one message — the shape the repeat bound ends a child on. */
export const WANDER = "I will start by orienting on the repository.";
/** The record the repeat bound stamps (#2943 sets no `killCause` and leaves `ok` alone). */
export const BOUND = { bound: "repeat", turns: 212, tokens: 40_000_000, unchangedTurns: 120 } as const;
/** One grammar-valid finding, written against the shared fixture's `b.sh` check. */
export const FINDING =
  "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | add() subtracts its operands";

/** The dispatch shape the shared fixture and both suites agree on. */
export type Dispatch = Parameters<typeof direct>[0];

/**
 * git in `dir`, with the one hard rule the proof-seat rows need: the `-C` is part of the call, not
 * of the caller's shell.
 *
 * Every other git helper in the fixtures passes `dir` as the child's `cwd`. A row whose child is
 * *supposed* to move a ref somewhere other than where it was dispatched cannot use them: handed an
 * empty `cwd` (its worktree path arrives only after the fixture returns), `git add`/`commit` ran in
 * whatever process cwd the test happened to start in and committed the drift file to the developer's
 * own clone. Naming the target with `-C` makes "which repo moved" an argument the row must pass, so
 * it cannot move a repo it never named.
 */
export function gitIn(dir: string, ...args: string[]): void {
  if (dir === "") throw new Error("gitIn needs the repository it is to act on");
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: gitEnv() });
  if (r.status !== 0)
    throw new Error(`git -C ${dir} ${args.join(" ")} failed: ${(r.stderr ?? "").trim()}`);
}

/**
 * The one dispatch of a plain review row: reply `reply`, bound record `bound`, and the options
 * the step handed the seam (so a row can read the seat flag without stubbing the seam itself).
 */
export async function seat(
  reply: string,
  bound: DispatchResult["boundedPartial"],
  over: Partial<DispatchResult> = {},
): Promise<{ r: Awaited<ReturnType<typeof direct>>; o: Parameters<Dispatch>[1] | undefined }> {
  let seen: Parameters<Dispatch>[1] | undefined;
  const dispatch: Dispatch = async (spec: DispatchSpec, o) => {
    seen = o;
    put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
    return result({
      role: "developer",
      text: reply,
      ...(bound === undefined ? {} : { boundedPartial: bound }),
      ...over,
    });
  };
  return { r: await direct(dispatch), o: seen };
}

/**
 * Like `seat`, but the child's result is stamped by the spawn's OWN attribution passes rather than
 * by a hand-written `boundedPartial`/`ok` literal. The row builds the result the way a dispatch
 * ends — `ok` collapsed by the kill, the cause written by the attribution pass a real kill writes —
 * and what the supervisor's `apply` stamps is what the step then reads. A result carrying
 * `killCause` has the matching kill flag set first, because `applyRunBoundPartial` reads the cause
 * the passes wrote, exactly as the spawn calls it after `flags.setInactivityKilled` and
 * `killedBudgetMs` have run.
 */
export async function seatAttributed(
  reply: string,
  over: Partial<DispatchResult>,
  counters: { turns: number; tokens: number },
  kill: {
    cause: NonNullable<DispatchResult["killCause"]>;
    budgetMs?: number;
    tokenBudget?: { budget: number; used: number };
  },
): Promise<Awaited<ReturnType<typeof direct>>> {
  void kill;
  const { declareKillFlags } = await import("../../src/spawn-watchdog.ts");
  const { applyRunBoundPartial } = await import("../../src/spawn-repeat-bound.ts");
  const flags = declareKillFlags();
  if (kill.cause === "inactivity") flags.setInactivityKilled(true);
  else if (kill.cause === "tool-inactivity") flags.setToolInactivityKilled(true);
  // The same write `spawn.ts` does for the supervisor's kill: the flags carry the budget the bound
  // was armed with, and `applyRunBoundPartial` reads it as `killBudgetMs`.
  if (kill.budgetMs !== undefined) flags.setKilledBudgetMs(kill.budgetMs);
  const end = result({
    role: "developer",
    text: reply,
    // The kill's shape, attributed where the spawn attributes it — `ok:false` is what
    // `failedByKill` writes for any `killCause`, never a value this row invents. A row whose
    // `over` carries no `killCause` models the end a bound produced WITHOUT a kill — `ok` stays
    // true and the record is stamped from the counters alone, which is the shape of a bound that
    // ended the child while it worked.
    ok: false,
    exitCode: null,
    ...(kill.budgetMs === undefined ? {} : { killBudgetMs: kill.budgetMs }),
    ...over,
  });
  if (over.killCause !== undefined || over.ok === false) end.killCause = kill.cause;
  if (kill.tokenBudget !== undefined) end.tokenBudget = kill.tokenBudget;
  applyRunBoundPartial(end, {
    role: "developer",
    reviewerSeat: true,
    usage: () => counters,
  });
  let seen: Parameters<Dispatch>[1] | undefined;
  const dispatch: Dispatch = async (spec: DispatchSpec, o) => {
    seen = o;
    put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
    return end;
  };
  void seen;
  return await direct(dispatch);
}
