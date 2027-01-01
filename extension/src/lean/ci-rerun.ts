/**
 * A red check has to repeat before it is a verdict, as a red of the run's own gate has to.
 *
 * The failed jobs of the head's workflow runs are run again, once: only a run at `attempt` 1 is, so a step
 * that starts over asks for no third attempt.
 */
import { shq } from "../forge-commands.ts";
import { ghAnswered } from "../gh-failure.ts";

/** A failed run beyond one page is not seen, so its red stands. */
const RUNS_PAGE = 100;

interface WorkflowRun {
  databaseId?: unknown;
  attempt?: unknown;
  status?: unknown;
  conclusion?: unknown;
}

/**
 * Is another poll worth its wait for a head with a red check? Yes while a workflow run of that head is going,
 * after a failed one was run again, and when GitHub could not be reached. No, so the red stands, when every
 * failure is a repeat, when no workflow run owns it, and when GitHub refuses.
 *
 * `asked` holds the runs this step ran again: the list may show a first attempt for a while after that.
 */
export async function redMayChange(
  gh: (cmd: string) => Promise<string>,
  head: string,
  asked: Set<unknown>,
): Promise<boolean> {
  try {
    const runs = JSON.parse(
      await gh(
        `gh run list --commit ${shq(head)} --limit ${String(RUNS_PAGE)} --json databaseId,attempt,status,conclusion`,
      ),
    ) as WorkflowRun[];
    const once = runs.filter(
      (run) =>
        run.status === "completed" &&
        run.attempt === 1 &&
        Number.isSafeInteger(run.databaseId) &&
        (run.conclusion === "failure" || run.conclusion === "timed_out"),
    );
    for (const { databaseId } of once) {
      if (asked.has(databaseId)) continue;
      await gh(`gh run rerun ${String(databaseId)} --failed`);
      asked.add(databaseId);
    }
    return once.length > 0 || runs.some((run) => run.status !== "completed");
  } catch (err) {
    const cause = (err as { cause?: { stderr?: unknown } }).cause;
    // `gh run rerun` words a refusal without its HTTP status.
    const refused = ghAnswered(cause) || / cannot be rerun/.test(String(cause?.stderr));
    return cause !== undefined && !refused;
  }
}
