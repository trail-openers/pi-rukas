/**
 * The reads a verify run makes OUTSIDE its own verdict, extracted from `verify.ts` so the
 * gate's control flow stays the biggest thing in its file.
 *
 * Three things live here and none of them decides a colour:
 *
 * - `verifyCmdAtHead` reads the committed `.pi/verify-cmd` at the requested commit, distinguishing
 *   an absent file from a git/read failure.
 * - `specCriteriaFor` reads the issue's `pi-spec` block for the `command` criteria, where a spec
 *   the gate cannot read is infrastructure and a block with no `command` criterion is an
 *   ordinary run that asked for nothing.
 * - `commandsFailedAsExecuted` re-expresses a command criterion's outcome as the same `Executed`
 *   shape the tiers produce, so one `firstFailure` judges tests, tiers and criteria together.
 *
 * `VerifyInfraError` is thrown by the code here and by the caller in the same breath, so it is
 * imported rather than re-declared: two error classes that both mean "this machine could not
 * answer" is how a run starts treating one as a verdict.
 */
import { trace } from "../trace.ts";
import { specFor } from "./spec-for.ts";
import { NO_BLOCK_RULE, readiness } from "./spec.ts";
import type { Criterion } from "./spec.ts";
import { NO_HOOKS } from "./specify-reset.ts";
import type { ContractSource } from "./state-derived-spec.ts";
import { oneLine } from "./text-fence.ts";
import type { CommandCriteriaOutcome } from "./verify-commands.ts";
import type { Executed } from "./verify-steps.ts";
import { type VerifyExec, VerifyInfraError } from "./verify-types.ts";

/** Git's answer for a path that is not in the requested commit. */
const ABSENT_IN_COMMIT = /does not exist|exists on disk, but not in/i;

function absentVerifyCmd(err: unknown): boolean {
  const e = err as { code?: unknown; stderr?: string; message?: string };
  return e?.code === 128 && ABSENT_IN_COMMIT.test(`${e?.stderr ?? ""}\n${e?.message ?? ""}`);
}

/** Wrap a failed committed-command read as an infrastructure fault. */
export function toVerifyCmdInfra(err: unknown): VerifyInfraError {
  if (err instanceof VerifyInfraError) return err;
  return new VerifyInfraError(
    `could not read .pi/verify-cmd: ${(err as Error)?.message ?? String(err)}`,
  );
}

/** The first non-comment, non-blank line of a committed command file. */
export function firstLine(content: string): string | undefined {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("#"));
}

/**
 * Read the first non-comment line of `.pi/verify-cmd` at `head`.
 *
 * Absence is an ordinary answer; a git failure that is not absence is infrastructure. Both the
 * direct gate and `ci` use this reader, at their respective verified commits.
 */
export async function verifyCmdAtHead(
  exec: VerifyExec,
  wt: string,
  head: string,
): Promise<string | undefined> {
  const ref = `${head}:.pi/verify-cmd`;
  const type = await exec("git", {
    argv: [...NO_HOOKS, "cat-file", "-t", ref],
    cwd: wt,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  }).catch((err: unknown) => {
    if (absentVerifyCmd(err)) return undefined;
    throw toVerifyCmdInfra(err);
  });
  // A tree or gitlink has a successful `git show` too; only a blob is a command file.
  if (type === undefined || (type.stdout ?? "").trim() !== "blob") return undefined;
  const ran = await exec("git", {
    argv: [...NO_HOOKS, "show", ref],
    cwd: wt,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  }).catch((err: unknown) => {
    if (absentVerifyCmd(err)) return undefined;
    throw toVerifyCmdInfra(err);
  });
  if (ran === undefined) return undefined;
  return firstLine(ran.stdout ?? "");
}

/**
 * The `command` criteria the run must preserve, read from the issue's spec block.
 *
 * A spec the gate cannot read is infrastructure and THROWS: silently running no criteria would
 * let a broken forge read produce a ready PR over unchecked criteria. Only a body that parsed
 * and holds no `command` criterion is "none". A body with NO `pi-spec` block at all is the same
 * ordinary case: `publish` is the step that refuses a contractless issue.
 */
export async function specCriteriaFor(
  deps: { fetchIssueBody: (repoRoot: string, issue: number) => Promise<string> },
  repoRoot: string,
  issue: number,
  run: ContractSource = {},
): Promise<Criterion[]> {
  const body = await deps.fetchIssueBody(repoRoot, issue).catch((err: unknown) => {
    throw new VerifyInfraError(
      `could not read the issue's spec for the command criteria: ${(err as Error)?.message ?? String(err)}`,
    );
  });
  // The accessor, so a derived run is graded against its own criteria. The one
  // reason this reader treats as "nothing to run" stays the missing-block reason,
  // and its trace line is today's.
  const read = specFor(body, run);
  if (!read.ok) {
    if (read.reason !== NO_BLOCK_RULE)
      throw new VerifyInfraError(
        `the issue's spec could not be read for the command criteria: ${read.reason}`,
      );
    trace("lean/verify: no command criteria — the issue carries no pi-spec block");
    return [];
  }
  // A spec that parses but is not runnable is a spec the gate cannot act on: two criteria
  // sharing one id, for example, mean the record keys two verdicts on one slot and one reason
  // silently stands for both. `specify` gates the run on this same judgement, so re-reading it
  // here is the rule applied where its violation would otherwise be invisible.
  const unready = readiness(read.spec);
  if (unready.length > 0)
    throw new VerifyInfraError(
      `the issue's spec is not ready for the command criteria: ${oneLine(unready.join("; "), 300)}`,
    );
  return read.spec.criteria;
}

/**
 * A failed `command` criterion as an `Executed` so it routes through the same `firstFailure` as
 * the frozen tests and the tiers: `fail` is a verdict, and an infra result never reaches here
 * because `commandCriteriaOutcome` throws it.
 */
export function commandsFailedAsExecuted(outcome: CommandCriteriaOutcome): Executed {
  return outcome.failed === undefined ? { kind: "pass" } : { kind: "fail", reason: outcome.failed };
}
