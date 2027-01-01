/**
 * A red check has to repeat before it is a verdict, as a red of the run's own gate has to.
 *
 * The failed jobs of the head's workflow runs are run again, once: only a run at `attempt` 1 is, so a step
 * that starts over asks for no third attempt.
 */
import { shq } from "../forge-commands.ts";

/** Runs beyond one page are not seen, and a red among them stands. */
const RUNS_PAGE = 100;

interface WorkflowRun {
  databaseId?: unknown;
  attempt?: unknown;
  status?: unknown;
  conclusion?: unknown;
}

/**
 * Is another poll worth its wait for a head with a red check? Yes while a workflow run of that head is still
 * going, and after this call ran a failed one again. No, so the red stands, when every failure is a repeat,
 * when no workflow run owns it, and when `gh` refuses.
 */
export async function redMayChange(
  gh: (cmd: string) => Promise<string>,
  head: string,
): Promise<boolean> {
  try {
    const runs = JSON.parse(
      await gh(
        `gh run list --commit ${shq(head)} --limit ${String(RUNS_PAGE)} --json databaseId,attempt,status,conclusion`,
      ),
    ) as WorkflowRun[];
    // GitHub runs failed jobs again only after the whole run has ended.
    if (runs.some((run) => run.status !== "completed")) return true;
    const once = runs.filter(
      (run) =>
        run.attempt === 1 &&
        Number.isSafeInteger(run.databaseId) &&
        (run.conclusion === "failure" || run.conclusion === "timed_out"),
    );
    for (const run of once) await gh(`gh run rerun ${String(run.databaseId)} --failed`);
    return once.length > 0;
  } catch {
    return false;
  }
}
