/** Running the lean CI full tier, separate from grading the forge's answer. */
import { projectCommandEnv } from "../lean-project-env.ts";
import type { CiDeps } from "./ci-deps.ts";
import { neverStarted, wasKilled } from "./specify-proof.ts";
import { oneLine } from "./text-fence.ts";
import { verifyProcessTimeoutMs } from "./tier-minutes.ts";
import { clipReason } from "./verify-deps.ts";
import { withShellTier } from "./verify-roster-command.ts";
import { TIER_TAIL_LINES, tailLines } from "./verify-steps.ts";
import { VerifyInfraError } from "./verify-types.ts";

/**
 * Run the full tier in the worktree.
 *
 * `undefined` is a pass. A kill, a timeout or a command that never started is an infrastructure fault —
 * the tier never got to answer, so the run hands back rather than taking a build round. Anything else
 * non-zero is a real red, with the reason a red step records, the stream the base excuse compares, and the
 * result object `ciTierObserved` decides admissibility from.
 */
export async function tierFailure(
  deps: CiDeps,
  cmd: string,
  wt: string,
  timeoutMs?: number,
): Promise<{ reason: string; stream: string; ran: unknown } | undefined> {
  const processTimeoutMs = verifyProcessTimeoutMs(timeoutMs);
  let rendered = cmd;
  const ran = await withShellTier(cmd, wt, (command) => {
    rendered = command;
    return deps.exec(command, {
      cwd: wt,
      timeout: processTimeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      killGroup: true,
      env: projectCommandEnv(process.env, wt),
    });
  })
    .then((r) => ({ err: undefined as unknown, out: r }))
    .catch((err: unknown) => ({ err, out: undefined as unknown }));
  if (ran.err === undefined) return undefined;
  const e = ran.err as { code?: unknown; stdout?: string; stderr?: string; message?: string };
  // Keep the executor's echoed command comparable with the configured tier at base.
  const out = [e.stdout, e.stderr, e.message]
    .filter(Boolean)
    .join("\n")
    .replaceAll(`Command failed: ${rendered}`, () => `Command failed: ${cmd}`);
  if (wasKilled(ran.err))
    throw new VerifyInfraError(
      `the ci full tier was killed or timed out at ${processTimeoutMs}ms: ${cmd}`,
    );
  if (neverStarted(ran.err))
    throw new VerifyInfraError(
      `the ci full tier could not be started: ${cmd}: ${oneLine(out, 300)}`,
    );
  // The tail and bound are `verify`'s own: the step log is one JSON document and `build`'s re-entry pastes
  // a red reason into a prompt, so one long line must not carry a whole log into the record.
  const tail = tailLines(out, TIER_TAIL_LINES);
  return {
    reason: clipReason(`the full verify tier exited ${String(e.code)}: ${cmd}\n${tail}`),
    stream: out,
    ran: ran.err,
  };
}
