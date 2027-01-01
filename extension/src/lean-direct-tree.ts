/**
 * lean-direct-tree — the direct gate's leg ledger and its answer cleanup (#3033).
 *
 * A tier leg that was killed never ran its own cleanup: whatever it left in the tree is bytes no
 * commit holds, and `publish` would refuse the delivered head as a dirty worktree — a killed gate
 * reported as a dirty-tree handback instead of a gate timeout. So the direct gate resets and cleans
 * its worktree before it answers, for any killed tier leg, not only for a wall-cut one. The ledger
 * carries the two flags the answer reads — `cut` (the wall stopped the gate) and `cleanup` (a
 * killed leg left a tree the answer must reset before `publish` sees it) — beside the per-leg
 * seconds, since the same legs that open and close set both.
 *
 * The reset and clean remove ONLY what the gate's legs could have written: they act on the run's
 * own worktree at the run's head, never a prefix glob over the shared fixtures directory, and the
 * fold has already committed the child's bytes — dirt the gate did not create reaches the cleanup
 * never, because the gate's entry clean-tree refusal judged it first.
 */
import { NO_HOOKS } from "./lean/submodule-reads.ts";
import type { VerifyExec } from "./lean/verify-types.ts";
import { recordWorktreeDeletion } from "./worktree-deletion-audit.ts";

/** Put the run's worktree back to the commit the gate judged, as it was before the legs ran. A
 *  cleanup that cannot be done is no reason to lose the gate's answer, so a failed git is swallowed. */
export async function resetGateTree(exec: VerifyExec, wt: string, head: string): Promise<void> {
  await exec("git", {
    argv: [...NO_HOOKS, "reset", "-q", "--hard", head],
    cwd: wt,
    timeout: 60_000,
  }).catch(() => undefined);
  recordWorktreeDeletion({
    role: "driver",
    command: "lean-direct-tree.ts",
    target: wt,
    verdict: "allowed",
  });
  await exec("git", { argv: [...NO_HOOKS, "clean", "-fdq"], cwd: wt, timeout: 60_000 }).catch(
    () => undefined,
  );
}

/** The gate's per-leg ledger: a figure for each leg that started (opening a leg closes the one
 *  before it), plus the two flags the answer reads. The figures are seconds read on the caller's
 *  clock — the run's clock the gate threads — so what a reader asks of the map is IDENTITY (which
 *  legs ran), not a duration the host's scheduler happened to allow. The roster's three figures
 *  are said by the roster itself as each of its runs ends, on the same clock. */
export function legLedger(now: () => number = Date.now): {
  legSeconds: Record<string, number>;
  cut: boolean;
  cleanup: boolean;
  mark: (name?: string) => void;
  rosterLeg: (seconds: { head?: number; base?: number; edited?: number }) => void;
} {
  const legSeconds: Record<string, number> = {};
  // The combined `roster` figure stays what it was — the whole leg, as every reader before the
  // split wrote it — and the three figures beside it say which part of it cost what.
  const rosterLeg = (seconds: { head?: number; base?: number; edited?: number }): void => {
    for (const [which, value] of Object.entries(seconds)) {
      if (value !== undefined)
        legSeconds[`roster${which[0]?.toUpperCase() ?? ""}${which.slice(1)}`] = value;
    }
  };
  let open: { name: string; at: number } | undefined;
  const mark = (name?: string): void => {
    if (open !== undefined)
      legSeconds[open.name] = Math.max(0, Math.round((now() - open.at) / 10) / 100);
    open = name === undefined ? undefined : { name, at: now() };
  };
  return { legSeconds, cut: false, cleanup: false, mark, rosterLeg };
}
