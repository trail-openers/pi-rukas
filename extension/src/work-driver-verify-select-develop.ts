/**
 * work-driver-verify-select-develop — #1647: the develop-round plan for the
 * selected verify.
 *
 * One call per develop verify pass decides between two commands. The selected
 * command runs the smoke tests the cycle's changed files can affect (plus the
 * always-run set) through verify-loop, with its failures attributed by
 * `withSelectedAttribution`. The full `.pi/verify-cmd` runs when selection is
 * switched off (`PI_ENSEMBLE_VERIFY_SELECT=0`) or the selector cannot be sure;
 * every fallback reason is written to the gate's notes. Selection only replaces
 * the develop round's command: the full suite still runs at the ci step.
 *
 * The fast tier (`.pi/verify-cmd-fast`) wraps OUTSIDE the attribution: it runs
 * once per gate call, ahead of whichever command was chosen, and its failure
 * never reaches the attribution (a typecheck is not a test to attribute).
 */

import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { CycleContext } from "./work-driver-context.ts";
import { type VerifyChannel, createVerifyChannel } from "./work-driver-integrate-verify-flake.ts";
import { developTierTimeouts } from "./work-driver-verify-budget.ts";
import { verifyCmdFor } from "./work-driver-verify-cmd.ts";
import { fastVerifyCmdFor, withFastTier } from "./work-driver-verify-fast.ts";
import { removeVerifyReportDir } from "./work-driver-verify-report-path.ts";
import {
  type SelectedVerifyRecord,
  withSelectedAttribution,
} from "./work-driver-verify-select-exec.ts";
import { type VerifyTree, groupPathsByTree } from "./work-driver-verify-select-tree.ts";
import { selectVerifyTests, selectedVerifyCommand } from "./work-driver-verify-select.ts";
import { isOfflineTest } from "./work-driver-verify-shared.ts";
import type { VerifySelectArgs } from "./workflow-state-events-verify-select.ts";
import type { ExecFn } from "./worktree.ts";

export interface SelectedVerifyPlan {
  /** The develop command: the selected one, or the full one when selection fell back. Undefined when the project has none. */
  cmd: string | undefined;
  /** Wraps the executor the gate runs `cmd` through: fast tier, then the command with attribution. */
  wrap: (execFn: ExecFn) => ExecFn;
  /** Hands the gate's record to the caller and removes the report directory, once the gate has read its verdicts. */
  finish: (onRecord?: (record: SelectedVerifyRecord) => void) => void;
  /**
   * #2450 — what the selector decided, so the gate can record it. Present on the
   * selected run and on every fallback that produced a reason; absent only where
   * selection was never attempted (the escape hatch is off-path, and a project
   * with no `.pi/verify-select` gets the pre-#1647 round with no verdict).
   */
  verdict?: VerifySelectArgs;
}

/** `PI_ENSEMBLE_VERIFY_SELECT=0` restores the full develop command exactly. */
export function verifySelectEnabled(): boolean {
  return process.env.PI_ENSEMBLE_VERIFY_SELECT !== "0";
}

/**
 * #1647 — selection is a capability a project opts into by having `.pi/verify-select`
 * as a regular file. Its content is not read, so the file can be empty. The ci
 * tier's attribution follows the same switch, and the escape hatch above does
 * not touch it.
 */
export function selectOptedIn(repoRoot: string): Promise<boolean> {
  return isRegularFile(path.join(repoRoot, ".pi", "verify-select"));
}

async function isRegularFile(file: string): Promise<boolean> {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/** Repo-relative → extension-relative. A path outside `extension/` stays as is: the selector treats it as outside the graph. */
function extensionRelativeOf(repoRelative: string): string {
  return repoRelative.startsWith("extension/")
    ? repoRelative.slice("extension/".length)
    : repoRelative;
}

/**
 * One develop round's worth of selections, merged into the answer the plan acts on.
 *
 * A cycle's changed files live in more than one tree — a workstream's new test is in its
 * worktree, a shared module is in the checkout — so the round is the UNION of what each tree
 * selects, exactly as the round is the union of the trees' changes. The merge is over names,
 * never over verdicts: one tree's fallback is the round's fallback, because a tree that cannot
 * account for its own file says nothing about the rest of the diff and the sound answer is the
 * whole suite.
 *
 * `alwaysRun` is the FIRST tree's: every candidate of a cycle is a checkout of the same
 * repository, so the computed reader set is the same list whichever tree it was read from —
 * and the tree it is read from is the one holding the change, which is the tree the selected
 * command has to name tests from.
 */
function mergeSelections(
  selections: readonly ReturnType<typeof selectVerifyTests>[],
): ReturnType<typeof selectVerifyTests> {
  const full = selections.find((s) => s.mode === "full");
  if (full !== undefined) {
    return {
      mode: "full",
      tests: [],
      alwaysRun: full.alwaysRun,
      fallbackReason: full.fallbackReason,
    };
  }
  const tests = [...new Set(selections.flatMap((s) => s.tests))].sort();
  return { mode: "selected", tests, alwaysRun: selections[0]?.alwaysRun ?? [] };
}

/**
 * Plan the develop verify for one pass. `touchedPaths` are repo-relative and
 * cover every worktree; `worktrees` names the trees a selected run may execute
 * in; `rawExec` is the executor without the fast tier, for the base probe. The
 * selection or the fallback reason is pushed onto `notes`.
 */
export async function planDevelopVerify(
  ctx: CycleContext,
  touchedPaths: readonly string[],
  worktrees: Record<string, string>,
  baseSha: string | undefined,
  rawExec: ExecFn,
  notes: string[],
): Promise<SelectedVerifyPlan> {
  const { repoRoot } = ctx;
  const fullCmd = await verifyCmdFor(repoRoot);
  if (fullCmd === undefined) {
    return { cmd: undefined, wrap: (execFn) => execFn, finish: () => {} };
  }
  const fastCmd = await fastVerifyCmdFor(repoRoot);
  const fastTimeoutMs = (await developTierTimeouts(repoRoot)).fast;
  // A project that has not opted in gets the pre-#1647 develop round exactly: the
  // full command, with no selection note and no verdict — selection was never
  // attempted here, and R1 keeps that path byte-identical.
  const fullPlan = (note?: string, verdict?: VerifySelectArgs): SelectedVerifyPlan => {
    if (note !== undefined) notes.push(note);
    return {
      cmd: fullCmd,
      wrap: (execFn) => withFastTier(execFn, fullCmd, fastCmd, { fast: fastTimeoutMs }),
      finish: () => {},
      ...(verdict !== undefined ? { verdict } : {}),
    };
  };
  if (!(await selectOptedIn(repoRoot))) return fullPlan();
  if (!verifySelectEnabled()) {
    return fullPlan(
      "verify selection disabled (PI_ENSEMBLE_VERIFY_SELECT=0) — the full verify command ran",
      // The escape hatch is an opt-out, not a selector verdict: recording it as
      // one would put a `fallbackReason` on the event whose own contract says the
      // reason names why the SELECTOR fell back. The note above is the operator's
      // record of the hatch, unchanged from today.
    );
  }
  // Selection replaces `.pi/verify-cmd` only. A command derived from package.json
  // or Cargo.toml is not one the selected command could stand in for.
  if (!(await fileExists(path.join(repoRoot, ".pi", "verify-cmd")))) {
    return fullPlan("verify selection fell back to the full suite (no-pi-verify-cmd)", {
      mode: "full",
      fallbackReason: "no-pi-verify-cmd",
      selected: 0,
      alwaysRun: 0,
    });
  }
  if (!fastCmd) {
    return fullPlan("verify selection fell back to the full suite (no-fast-tier)", {
      mode: "full",
      fallbackReason: "no-fast-tier",
      selected: 0,
      alwaysRun: 0,
    });
  }
  let selection: ReturnType<typeof selectVerifyTests>;
  try {
    // Each changed path is read from the tree that HOLDS it — a worktree ahead of the
    // checkout, since a worktree's copy is the one this round judges — and the round is the
    // union of those per-tree selections. A path no tree holds goes to the checkout, whose
    // node check is what refuses it by name: that is a deleted test, and a selection must
    // never name a file the tree it read does not have (see `work-driver-verify-select-tree`).
    const candidates: VerifyTree[] = [
      ...[...new Set(Object.values(worktrees))].map((root) => ({
        root,
        extensionDir: path.join(root, "extension"),
      })),
      { root: repoRoot, extensionDir: path.join(repoRoot, "extension") },
    ];
    const byTree = groupPathsByTree(candidates, touchedPaths, repoRoot, (file) => existsSync(file));
    // Existence is the READ tree's own verdict: a path no candidate holds goes to the
    // checkout, where the selector's `graph.nodes.has` check refuses it by name and the whole
    // round falls back. That refusal is what keeps a deleted test out of the command, and it is
    // the walk's own filter (`isOfflineTest(n) && graph.nodes.has(n)`) that enforces it — a
    // second existence test here would only disagree with the walk rather than add a guarantee.
    const selections = candidates
      .filter((tree) => byTree.has(tree.root))
      .map((tree) => selectVerifyTests(tree.extensionDir, byTree.get(tree.root) ?? []));
    selection = mergeSelections(selections);
  } catch (err) {
    const reason = `uncomputable-graph: ${(err as Error).message?.slice(0, 120)}`;
    return fullPlan(`verify selection fell back to the full suite (${reason})`, {
      mode: "full",
      fallbackReason: reason,
      selected: 0,
      alwaysRun: 0,
    });
  }
  if (selection.mode === "full") {
    return fullPlan(
      `verify selection fell back to the full suite (${selection.fallbackReason ?? "unknown"})`,
      {
        mode: "full",
        fallbackReason: selection.fallbackReason ?? "unknown",
        selected: 0,
        alwaysRun: selection.alwaysRun.length,
      },
    );
  }
  // Both halves come from the tree the gate runs in: the graph selection and the
  // computed always-run set. Merging here (and not inside `selectedVerifyCommand`)
  // is what keeps a worktree's command naming only tests that worktree has.
  const cmd = selectedVerifyCommand([...selection.tests, ...selection.alwaysRun]);
  const record: SelectedVerifyRecord = { flaky: [], baselineRed: [] };
  const changedTests = touchedPaths.map(extensionRelativeOf).filter(isOfflineTest);
  const timeoutMs = (await developTierTimeouts(repoRoot)).suite;
  notes.push(
    `verify selection ran ${selection.tests.length} test(s) plus ${selection.alwaysRun.length} always-run, not the full suite (PI_ENSEMBLE_VERIFY_SELECT=0 restores it)`,
  );
  // The report channel is made when the gate is about to run the command, not
  // here: a cycle whose gate is skipped must not leave a directory behind.
  let channel: VerifyChannel | undefined;
  let channelMade = false;
  // One channel per plan, however many times the gate asks to wrap: a second
  // channel would orphan the first one's report directory.
  const channelOnce = (): VerifyChannel | undefined => {
    if (!channelMade) {
      channelMade = true;
      channel = createVerifyChannel();
    }
    return channel;
  };
  return {
    cmd,
    wrap: (execFn) => {
      const ch = channelOnce();
      const attributed =
        ch === undefined
          ? execFn
          : withSelectedAttribution(execFn, rawExec, {
              cmd,
              channel: ch,
              repoRoot,
              baseSha,
              changeRoots: [...Object.values(worktrees), repoRoot],
              changedTests,
              probeLabel: `develop-${ctx.issue}`,
              timeoutMs,
              record,
            });
      return withFastTier(attributed, cmd, fastCmd, { fast: fastTimeoutMs });
    },
    finish: (onRecord) => {
      onRecord?.(record);
      if (channel !== undefined) removeVerifyReportDir(channel.reportDir);
    },
    verdict: {
      mode: "selected",
      selected: selection.tests.length,
      alwaysRun: selection.alwaysRun.length,
    },
  };
}
