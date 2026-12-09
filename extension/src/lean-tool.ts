/**
 * lean-tool — the agent-callable start of the lean /work engine.
 *
 * `/work` and `/work-lean` are the operator's two ways in; an orchestrating
 * agent reaches the same engine through `start_work_driver` (work-tool.ts). Both
 * tools run the ONE start below — the argument rule, the lock and finished-run
 * answers, the background job and its `[ensemble:async]` steer — because two
 * copies of a start is how the entries came to mean different things. Each tool
 * owns only its own parameter shape and the sentence it answers a classic
 * argument with.
 *
 * It adds no policy. The trust mode is the session's (`headless: !ctx.hasUI`), so
 * a tool-launched run is gated exactly as `/work-lean` from the same session.
 * There is no merge parameter: the project's own permission at the run's base
 * decides (`lean-land-grant.ts`), and nothing an LLM writes reaches it.
 * `specIntake` travels as a value into this run's resolver and never touches
 * `process.env`, which would arm every later run in the host.
 *
 * Three answers come back without a launch: a lock this tool's own run holds, a
 * lock some other run holds (the slash command, another session, another
 * process), and a state file that already records a finished run. The lock check
 * is a courtesy read; `acquireLock` inside the engine stays the authority, so a
 * run that starts in between is refused there and reported as a crash.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import type { DispatchHost } from "./async-jobs-lifecycle.ts";
import { setJobIssues } from "./async-jobs-registry.ts";
import { jobIsRunning, startJob } from "./async-jobs.ts";
import { refusalIsStale } from "./lean-refusal.ts";
import { runWorkLean } from "./lean/command.ts";
import { MINUTE_MS } from "./lean/deadline.ts";
import { engineFacts } from "./lean/engine-facts.ts";
import { fetchIssueBody } from "./lean/io.ts";
import { clearStaleLock, judgeLock } from "./lean/lock.ts";
import { verifiedPosition } from "./lean/resume.ts";
import { SPEC_INTAKE_VALUES, type SpecIntake } from "./lean/spec-intake-switch.ts";
import { leanLockFile, leanStateFile, loadRun } from "./lean/state.ts";
import { oneLine } from "./lean/text-fence.ts";
import { formatIdentity, parseIdentity } from "./process-liveness.ts";
import { trace } from "./trace.ts";
import { resolveRepoRoot } from "./work-entry.ts";

/** The run seam: `runWorkLean`'s signature, so a test drives the tool without spawning children. */
export type RunLean = typeof runWorkLean;

export interface LeanToolParams {
  issue: number;
  specIntake?: SpecIntake;
  timeoutMinutes?: number;
}

/** What the start decided, so each tool renders the answer in its own words. */
export interface LeanStart {
  /** The job's id, when a run was launched. */
  jobId?: string;
  /** Why nothing launched, or `launched`; the tool's refusal prefix is its own. */
  notice: "launched" | "bad-arguments" | "in-progress" | "finished" | "jobs-saturated";
  /** The reason text (a lock holder, a finished run's record, the saturation error). */
  detail?: string;
}

/** The argument rules of the headless verb, stated once for the tool's three inputs. */
function argumentProblem(p: LeanToolParams): string | undefined {
  if (!Number.isInteger(p.issue) || p.issue <= 0) return "issue must be a positive integer";
  if (p.specIntake !== undefined && !SPEC_INTAKE_VALUES.includes(p.specIntake))
    return `specIntake must be one of ${SPEC_INTAKE_VALUES.join(", ")}`;
  if (
    p.timeoutMinutes !== undefined &&
    (!Number.isFinite(p.timeoutMinutes) || p.timeoutMinutes <= 0)
  )
    return "timeoutMinutes needs minutes > 0";
  return undefined;
}

/** Issues whose run a start in this process launched and that has not settled yet → jobId.
 * Hoisted above `startLeanRun` (a `const` this module's own function reads at call time). */
const running = new Map<number, string>();

/**
 * The start's answer about a lock it does not hold: refuse, or clear a corpse and say whose.
 *
 * Only a lock whose owner this process can PROVE alive refuses. A dead-owner lock is what a killed
 * run leaves behind when its kill was aimed at a pid that no longer existed, and replacing it is
 * the one way the issue ever starts again — the answer names the pid that was found, so a reader
 * can tell a swept corpse from a sweep that was wrong. An unreadable body is nobody's clearance to
 * delete, and `acquireLock` inside the engine stays the authority over the same bytes.
 */
function lockAnswerFor(repoRoot: string, issue: number, lock: string): LeanStart | undefined {
  const verdict = judgeLock(repoRoot, issue);
  if (verdict.state === "free") return undefined;
  if (verdict.state === "stale") {
    // Replace it rather than route around it: a corpse left in place would have `acquireLock` sweep
    // the same lock moments later, and a start that quietly worked around a lock nobody could see
    // is a start whose refusal could not be reproduced.
    clearStaleLock(repoRoot, issue);
    return {
      notice: "launched",
      // The identity as `formatIdentity` writes it, not the raw bytes: what the
      // operator reads is the owner the sweep judged, and a raw body carries
      // whatever the file held (a legacy pid-only shape reads as one bare
      // number, which says nothing about whose run it was).
      detail: `replaced the stale lock ${lock} — its owner ${formatIdentityOf(verdict.owner)} is not alive`,
    };
  }
  if (verdict.state === "unreadable")
    return {
      notice: "in-progress",
      detail: `#${issue} is already running — ${lock} ${verdict.detail}, so it cannot be judged`,
    };
  return {
    notice: "in-progress",
    detail: `#${issue} is already running — ${lock} is held by a run this tool did not start (the /work-lean command, another session or another process; owner ${formatIdentityOf(verdict.owner)})`,
  };
}

/** The lock body rendered as an identity, so an operator reads host/pid/ns/start. */
function formatIdentityOf(body: string): string {
  const parsed = parseIdentity(body);
  return parsed === undefined ? body : formatIdentity(parsed);
}

/** The two tools' shared start: judge, refuse, or launch the run in a background job.
 * `run` is the engine seam, so a test drives the start without spawning children. */
export async function startLeanRun(
  pi: DispatchHost,
  repoRoot: string,
  p: LeanToolParams,
  headless: boolean,
  run: RunLean = runWorkLean,
): Promise<LeanStart> {
  // An absent seam is the real engine, whichever entry passed one or none: a
  // default on the caller's signature would leave the entry that omits it
  // running whatever the other entry injected.
  const engine = run ?? runWorkLean;
  const problem = argumentProblem(p);
  if (problem !== undefined) return { notice: "bad-arguments", detail: problem };
  const { issue } = p;
  const lock = leanLockFile(repoRoot, issue);
  const ours = running.get(issue);
  if (ours !== undefined) {
    // Two questions, and the registry row answers only the first.
    //
    // `jobIsRunning` says whether the job this tool launched still owes a
    // settle. When it does, the row names a live run and the start refuses.
    // When it does not, the row is the corpse of a run — but a corpse is not
    // proof the ISSUE is free: the engine may still hold the lock under a
    // different owner (a resumed run, the slash command, another session). So
    // the row is dropped only when the lock also says free or names a dead
    // owner; while the lock reports a live holder the row stays, because a
    // start that deleted it would be deleting the record of a run that is
    // running, and the lock refusal below is the honest answer either way.
    if (jobIsRunning(ours))
      return {
        notice: "in-progress",
        detail: `#${issue} is already running — a run this tool started in this session (job ${ours}) holds ${lock}`,
      };
    const verdict = judgeLock(repoRoot, issue);
    if (verdict.state === "held")
      return {
        notice: "in-progress",
        detail: `#${issue} is already running — ${lock} is held by a live owner (${formatIdentityOf(verdict.owner)}) although job ${ours} has settled`,
      };
    // A row whose job has settled AND whose lock is free or stale answers
    // nothing. Dropping it is what lets the start below reach the lock, which
    // is the only real answer to "is this issue being worked on".
    running.delete(issue);
  }
  const lockAnswer = lockAnswerFor(repoRoot, issue, lock);
  // A "launched" answer here is the stale-lock sweep: nothing launched and the start goes on.
  if (lockAnswer !== undefined && lockAnswer.notice !== "launched") return lockAnswer;
  // A finished run is answered from its record, judged as the engine judges it: the stamped
  // result is a cache, so it counts only when the step log replays to it. Anything else
  // (unreadable, inconsistent, unearned) is launched, and the engine's refusal is the steer. So is a
  // refusal whose ticket changed since: the engine judges it again.
  const file = leanStateFile(repoRoot, issue);
  let finished: { state: string; result: { code: number; reason: string } } | undefined;
  try {
    const run = loadRun(repoRoot, issue);
    const state = run?.result && verifiedPosition(file, run).state;
    if (
      run?.result &&
      state &&
      !engineFacts.stampedResultRefusal(file, state, run) &&
      !(await refusalIsStale(run, () => fetchIssueBody(repoRoot, issue)))
    )
      finished = { state, result: run.result };
  } catch {
    finished = undefined;
  }
  if (finished !== undefined) {
    return {
      notice: "finished",
      detail: `lean run #${issue} already finished: ${finished.state} (exit ${finished.result.code}) — ${oneLine(finished.result.reason, 300)}. Recorded in ${file}; nothing was started.`,
    };
  }
  const opts = {
    headless,
    ...(p.specIntake === undefined ? {} : { specIntake: p.specIntake }),
    ...(p.timeoutMinutes === undefined ? {} : { timeoutMs: p.timeoutMinutes * MINUTE_MS }),
  };
  const report = (ok: boolean, text: string, killed = false) => ({
    role: "lean-driver",
    ok: ok && !killed,
    text,
    toolUses: [],
    ms: 0,
    exitCode: killed ? 143 : ok ? 0 : 1,
    ...(killed ? { killCause: "abort" as const } : {}),
  });
  let jobId: string;
  try {
    jobId = startJob(pi, {
      label: "lean-driver",
      role: "lean-driver",
      subject: `#${issue}`,
      reportKind: "driver",
      reportWhere: `the lean state file ${leanStateFile(repoRoot, issue)}`,
      // The job's kill reaches the engine's step boundaries; the run still settles, so its
      // handed-back record is what the steer reports, and the job reads as killed unless the
      // run landed before the kill reached it.
      work: async (signal) => {
        try {
          const { summary, result } = await engine(repoRoot, issue, { ...opts, signal });
          return report(
            true,
            `lean run #${issue}: ${result.state} — ${summary}`,
            signal.aborted && result.state !== "landed",
          );
        } catch (err) {
          const why = oneLine(err instanceof Error ? err.message : String(err), 300);
          return report(false, `lean run #${issue}: crashed — ${why}`);
        } finally {
          running.delete(issue);
        }
      },
    }).jobId;
  } catch (err) {
    return { notice: "jobs-saturated", detail: err instanceof Error ? err.message : String(err) };
  }
  running.set(issue, jobId);
  setJobIssues(jobId, [issue]);
  trace(`lean start → job ${jobId} for #${issue}`);
  return { jobId, notice: "launched" };
}

export function registerLeanTool(pi: ExtensionAPI, run: RunLean = runWorkLean): void {
  pi.registerTool({
    name: "start_lean_driver",
    label: "Start /work-lean Run",
    description:
      "Start the lean /work engine for ONE issue — the same engine the /work-lean slash command runs (ready → direct → review, driven by the issue's pi-spec v1 contract). Returns a launch notice at once; the run continues in the background and its outcome (landed, handed-back, not-ready, or crashed) arrives as one [ensemble:async] steer naming the issue. Do not poll .pi/lean-state/ and do not re-call to check progress. Refuses an issue whose lean run is already in progress. Merge authority is not a parameter: the land step asks three sources at the run's base — the word the headless caller stored on the run record, then .pi/work.json autoMerge, then the project's own prose in root AGENTS.md / CLAUDE.md through the judge.",
    parameters: Type.Object({
      issue: Type.Integer({ minimum: 1, description: "The issue number. One issue per run." }),
      specIntake: Type.Optional(
        Type.Union([Type.Literal("require"), Type.Literal("derive")], {
          description:
            "require (the issue must carry a pi-spec v1 block) or derive (a ticket with no block gets one derived inside the run). For this run only; absent resolves from PI_ENSEMBLE_LEAN_SPEC_INTAKE, then .pi/work.json, then require.",
        }),
      ),
      timeoutMinutes: Type.Optional(
        Type.Number({
          exclusiveMinimum: 0,
          description:
            "Whole-run deadline in minutes, as the headless --timeout: no new step starts once it is inside the handoff allowance. A resumed run keeps the deadline it already recorded.",
        }),
      ),
    }),
    async execute(_id, raw, _signal, _onUpdate, ctx: ExtensionContext) {
      const p = raw as LeanToolParams;
      const repoRoot = await resolveRepoRoot(ctx.cwd);
      const started = await startLeanRun(pi, repoRoot, p, !ctx.hasUI, run);
      if (started.jobId === undefined)
        return {
          content: [
            { type: "text" as const, text: `start_lean_driver refused: ${started.detail ?? ""}` },
          ],
          details: { started: false, reason: started.notice },
        };
      return {
        content: [
          {
            type: "text",
            text: `pi-rukas: lean run started for #${p.issue} (jobId: ${started.jobId}). Its outcome — landed, handed-back, not-ready, or crashed — arrives as one [ensemble:async] steer naming this job. Until then there is no outcome to quote; end your turn, and do not poll .pi/lean-state/ or re-call to check progress.`,
          },
        ],
        // #1295 — the async-result contract every report-delivering tool keeps.
        details: { started: true, async: true, jobId: started.jobId, issue: p.issue },
      };
    },
  });
}
