/**
 * What the project's CI says against a pushed head, for the developer who repairs it.
 *
 * CI can hold a rule the run's own gate does not, such as a ceiling on a test's time. Without these lines
 * a repair works on the review's findings alone, and the same red stands on every head until the end.
 */
import { shq } from "./forge-commands.ts";
import { failureLines } from "./work-driver-verify-failures.ts";

/** Failed workflow runs whose log is read. */
const RUNS = 2;
/** Failure lines and closing lines shown per run: a runner names its failed tests near the end. */
const FAILURE_LINES = 20;
const TAIL_LINES = 50;
const LINE_CHARS = 300;
/** Of each part, from its end, so both runs fit the brief. */
const PART_CHARS = 1_900;
/** A runner's own marker, such as `CEILING: 121s a.test.ts (ceiling 30s)`. */
const MARKER = /^[A-Z]{4,}: /;
/** `job<TAB>step<TAB>timestamp `, which gh puts before every line of a job's log. */
const GH_PREFIX = /^[^\t]*\t[^\t]*\t\uFEFF?\S+Z /;

/** The failed CI runs of `head` in the forge's words; "" when there is none or GitHub gave no answer. */
export async function ciFailure(
  gh: (cmd: string) => Promise<string>,
  head: string,
): Promise<string> {
  try {
    const runs = JSON.parse(
      await gh(
        `gh run list --commit ${shq(head)} --status failure --limit ${String(RUNS)} --json databaseId`,
      ),
    ) as { databaseId?: unknown }[];
    const said: string[] = [];
    for (const { databaseId } of runs) {
      if (!Number.isSafeInteger(databaseId)) continue;
      const log = await gh(`gh run view ${String(databaseId)} --log-failed`);
      const lines = log.split("\n").map((l) => l.replace(GH_PREFIX, "").slice(0, LINE_CHARS));
      const tail = lines.slice(-TAIL_LINES);
      const named = lines
        .slice(0, -TAIL_LINES)
        .filter((l) => MARKER.test(l) || failureLines(l).length > 0)
        .slice(-FAILURE_LINES);
      const parts = [named, tail].map((part) => part.join("\n").trim().slice(-PART_CHARS));
      said.push(parts.filter(Boolean).join("\n"));
    }
    return said.join("\n\n");
  } catch {
    // The brief goes out without it: `ci` reads the checks itself before anything lands.
    return "";
  }
}
