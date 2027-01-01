/**
 * Child Pi spawn — the single seam between the orchestrator extension
 * and every specialist subagent.
 *
 * Responsibilities:
 *   1. `--mode rpc` protocol — stdin held open for RPC commands (#152).
 *   2. Extension auto-forward — re-injects installed extensions into child.
 *   3. JSONL event stream parsing — children emit `agent_end`, `message_end`, etc.
 *   4. Done detection — closes stdin on `agent_end`; saves session JSONL.
 *
 * Subagents do NOT inherit pi-rukas's permission interceptor.
 * Split (#171): types in `pi-event-shapes.ts`, helpers in `spawn-support.ts`,
 * extension forwarding in `spawn-extension-forward.ts`, event collapsing
 * in `spawn-collapse-events.ts`, the kill-flag / cap-session / wall-clock and
 * abort arms in `spawn-watchdog.ts` (#1470), a child's own bounds (run bound
 * and budget-progress steer) in `spawn-budget-arms.ts`, and the reviewer-only
 * supervisors (skill re-read cap, post-verdict stop, repeated-message bound) in
 * `spawn-review-supervisors.ts` (#2943); keeps `spawnSpecialist`.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { preflightChildGuards } from "./child-guards.ts";
import { armParentChannelExit } from "./child-parent-channel.ts";
import { ChildProgress } from "./child-progress.ts";
import { cleanupSpawn } from "./child-scratch.ts";
import { withHostSpawnSlot } from "./host-spawn-slots.ts";
import { type ResolvedModelChoice, resolveModel } from "./models.ts";
import { getPiInvocation } from "./pi-binary-resolve.ts";
import type { PiJsonEvent, SpawnOptions } from "./pi-event-shapes.ts";
import { kickPiResolutionProbe } from "./pi-version-probe.ts";
import { emptyRunningState } from "./progress.ts";
import { excludeToolsFor } from "./role-tools.ts";
import { ROLES, isRoleName } from "./roles.ts";
import { createBoundArmed } from "./spawn-bound-armed.ts";
import { armChildBounds } from "./spawn-budget-arms.ts";
import { capKillAttribution } from "./spawn-caps.ts";
import { applyChildBound } from "./spawn-child-bound.ts";
import { buildSpawnChildEnv } from "./spawn-child-env.ts";
import {
  installExitKillSeam,
  reapChildForCleanup,
  settleChildExit,
  startExitWait,
} from "./spawn-exit-await-session.ts";
import { parentEndStdin } from "./spawn-stdin-close.ts";

import { discoverPackageExtensions, extensionForwardArgs } from "./spawn-extension-forward.ts";
import { createInactivityPoll, stallLever } from "./spawn-inactivity-poll.ts";
import { InFlightTools, attachStdoutLinePump, createStdoutLineHandler } from "./spawn-inflight.ts";
import { groupSpawnOpts, leadsProcessGroup, registerChild } from "./spawn-kill.ts";
import { withOperatorConfigGuard } from "./spawn-operator-config.ts";
import { planChildPermissions } from "./spawn-permission.ts";
import { failedByKill, lastActivitySilence, recordKillBudgets } from "./spawn-review-bounds.ts";
import { wireReviewSupervisors } from "./spawn-review-supervisors.ts";
import { runWithReviewerTree } from "./spawn-reviewer-isolation.ts";
import {
  collapseDispatch,
  createDispatchSegments,
  createPromptCompletion,
} from "./spawn-segments.ts";
import { withSpawnSlot } from "./spawn-semaphore.ts";
// The two spawn-level KILLING timers owned by neither the caps session nor the run
// bound (§12 size cap). A child is ended from outside by four owners: these two,
// the inactivity poll (spawn-inflight.ts), the caps (spawn-caps.ts), the bound.
import { attachAbortKill, createWallClockBackstop, spawnWallClockMs } from "./spawn-supervision.ts";
import {
  assertLiveSpawnAllowed,
  attachStderrTail,
  buildChildArgs,
  buildCwdHint,
  childHasExited,
  createStderrAppend,
  makeRunId,
  reconcileObservedCounts,
  spawnChildProcess,
  transcriptPathFor,
  willRetryAfter,
  writeRolePromptFile,
} from "./spawn-support.ts";
import { armCapSession, declareKillFlags, traceKillCauses } from "./spawn-watchdog.ts";
import { attachStdinErrorGuard } from "./stdin-guard.ts";
import { trace, traceWarn } from "./trace.ts";
import type { DispatchResult, DispatchSpec } from "./types.ts";

export { buildChildArgs, buildCwdHint, makeRunId };

/**
 * Spawn one specialist child, bounded by the global spawn semaphore.
 *
 * The cap wraps THIS function rather than `startJob` because
 * `lens-review.ts` and `adversarial.ts` call it directly and bypass the job
 * registry entirely — they are exactly the fanout that needs bounding.
 */
export async function spawnSpecialist(
  spec: DispatchSpec,
  opts: SpawnOptions = {},
): Promise<DispatchResult> {
  // #1528 — the per-process cap first, then the host-wide one (host-spawn-slots.ts).
  // #1975 — the reviewer isolation choke point: `runWithReviewerTree` relocates
  // a reviewer child's cwd and releases the tree in its own finally. #2019 — the
  // operator-config guard is innermost, inside BOTH holds: a snapshot taken
  // before a queue wait would blame this child for the other's write.
  return runWithReviewerTree(spec, (s) =>
    withSpawnSlot(() =>
      withHostSpawnSlot(
        () => withOperatorConfigGuard(s.role, () => spawnSpecialistInner(s, opts)),
        opts.signal,
      ),
    ),
  );
}

async function spawnSpecialistInner(
  spec: DispatchSpec,
  opts: SpawnOptions = {},
): Promise<DispatchResult> {
  if (!isRoleName(spec.role)) throw new Error(`Unknown role: ${spec.role}`);

  assertLiveSpawnAllowed(spec.role);

  const role = ROLES[spec.role];
  // First spawn in this process: kick the version probe (fire-and-forget).
  kickPiResolutionProbe();
  const systemPrompt = await fs.readFile(role.promptFile, "utf8");
  const cwd = spec.cwd ?? process.cwd();

  const { tmpDir, tmpPromptFile } = await writeRolePromptFile(spec.role, systemPrompt);
  let permissions: ReturnType<typeof planChildPermissions> | undefined;
  let spawnCleanupOwned = false;
  let cleanupChild: (() => Promise<void>) | undefined;
  try {
    // Per-child transcript path. Pi will write its native session JSON here.
    // #573 — accept a caller-supplied runId (derived by the driver BEFORE spawn
    // so crash-resume can locate the surviving session file).
    const runId = opts.runId ?? makeRunId();
    const transcriptPath = transcriptPathFor(spec.role, runId, opts.seq, opts.tag);
    await fs.mkdir(path.dirname(transcriptPath), { recursive: true });

    // Resolve which model this child should run on (spec > lens env > role > global env > Pi default).
    const modelChoice = resolveModel(spec.role, spec.model, spec.lens);

    // Subagent-permission wiring (spawn-permission.ts, #1666): strict children get
    // a broker, trust children (interactive parent, or a headless /work cycle via
    // opts.workCycleTrust) get the trust marker and no socket.
    permissions = planChildPermissions({ ...opts, runId, role: spec.role, cwd });
    const { subagentGuardEnabled, broker } = permissions;
    // #2160 — wait for the forge-read bind before the env is built. A bind
    // failure resolves the same way a success does (with no socket), so this
    // cannot fail the dispatch; what it prevents is publishing a socket path the
    // parent never bound, which the child would read as a working forge surface.
    await permissions.ready;

    // #926 — the argv names CHILD_GUARDS_PATH, so verify it BEFORE building the
    // args: a missing companion must be a named dispatch failure, never a child
    // without the mode-independent guards.
    preflightChildGuards();
    // Package extensions resolve through Pi's async package manager, so they
    // reach the sync argv builder as extra args.
    const packageExtensions = await discoverPackageExtensions(spec.role);
    const childArgs = buildChildArgs(
      spec.role,
      tmpPromptFile,
      transcriptPath,
      modelChoice,
      subagentGuardEnabled,
      [...extensionForwardArgs(packageExtensions), ...(opts.extraArgs ?? [])],
    );
    // No positional prompt — sent over stdin RPC channel below.
    const invocation = getPiInvocation(childArgs);

    // #2160 — the ONE child-env construction for this spawn site. Its rules and their
    // order are documented by the builder itself (spawn-child-env.ts), which names the
    // child's temp root LAST (#2241), so nothing between here and `spawn()` may write
    // the env. A second build would hand `spawn()` a different env than the one every
    // other step adjusted, and would silently undo the forge strip —
    // test-child-forge-credentials.ts pins the builder to exactly one occurrence.
    const childEnv = buildSpawnChildEnv(spec, permissions, opts, tmpDir, cwd);
    const leadsGroup = leadsProcessGroup(opts.processGroup);
    const child = await spawnChildProcess(invocation.command, invocation.args, tmpDir, spec.role, {
      cwd,
      shell: false,
      // stdin "pipe" (not "ignore") so we can send the initial prompt and
      // any subsequent RPC commands (steer, abort, …). Closing stdin signals
      // "no more commands" — Pi exits cleanly once the current prompt's
      // agent_end has fired.
      stdio: ["pipe", "pipe", "pipe"],
      env: childEnv,
      // #1024/#1260 — own process group when headless, when stdin is no TTY, or
      // when the caller asks (spawn-kill.ts); normal exit still closes stdin.
      ...groupSpawnOpts(leadsGroup),
      onThrow: () => {
        permissions?.stopForgeBroker();
        broker?.stop();
        spawnCleanupOwned = true;
      },
    });
    registerChild(child, leadsGroup);
    // #1863 — the kill SEAM goes in HERE, before any supervisor is armed below.
    const exitKillSeam = installExitKillSeam(child);
    cleanupChild = () => reapChildForCleanup(child, startExitWait(child, exitKillSeam));

    // #932 — universal EPIPE backstop (stdin-guard.ts): EPIPE fires async as `error`,
    // so without this listener the kickoff write, end(), or any later steer becomes
    // an uncaughtException. Must precede onStdin.
    attachStdinErrorGuard(child.stdin, spec.role);
    // A child whose parent pipe closed has no driver left to answer: EOF on the RPC
    // stdin ends it, on a bound (child-parent-channel.ts), and only for a group
    // leader — the shape no other kill path can reach (its jsdoc is the rule).
    if (leadsGroup) armParentChannelExit(child);
    const start = Date.now();
    // Bounded per-spawn buffers: unbounded `events[]` / `stderr +=` accumulators
    // caused parent OOM at ~3.7GB during long /work cycles (V8 SlowFlatten on the
    // ConsString tree, blown up by the next regex match). So this holds ONE event: the
    // last agent_end that is not a retry boundary — Pi emits one per retry boundary, so
    // the segment in hand is not the dispatch: the text, stop reason and usage are read
    // off it. The calls of the whole dispatch are `segments` below, folded as they
    // arrive; the counts are runningState's, restored by reconcileObservedCounts. The
    // ring behind `appendStderr` is spawn-support.ts's `createStderrAppend` (§12 cap).
    let lastAgentEnd: PiJsonEvent | null = null;
    let lastAssistantMessageEnd: PiJsonEvent | null = null;
    const appendStderr = createStderrAppend();
    // Running state shared with the parent's onProgress callback. Each child
    // gets its own state; lens-review aggregates over 6 of them in parallel.
    const runningState = emptyRunningState(spec.role, opts.tag);
    if (!child.stdout || !child.stderr || !child.stdin) {
      throw new Error("Failed to attach to child stdio");
    }

    // Hand the stdin handle to the caller (#153) BEFORE writing the kickoff
    // prompt — this lets the dispatch_steer registry observe a stdin for the
    // child's entire lifetime, not just after the initial prompt. The child
    // handle rides along so the same registry can KILL the process it launched
    // rather than a pid the caller recorded for itself (spawn-kill.ts `liveByKey`).
    opts.onStdin?.(child.stdin, child);

    // Send the kickoff prompt via the RPC channel (Pi's first user turn). With
    // `spec.cwd`, a runtime note names the concrete working directory from line
    // 1: weak local models skim past generic "do not cd" doctrine, and a runtime
    // absolute path is a much harder cue to ignore (PR #192).
    const cwdHint = buildCwdHint(spec.cwd, childEnv);
    try {
      child.stdin.write(
        `${JSON.stringify({ type: "prompt", message: cwdHint + spec.prompt, images: spec.images })}\n`,
      );
    } catch (err) {
      trace(`spawn[${spec.role}]: initial stdin.write failed: ${(err as Error).message}`);
    }

    // Done-detection: in --mode rpc the child stays alive after the prompt's
    // agent_end (waiting for more commands). For our fire-and-forget contract
    // we close stdin on agent_end — Pi exits cleanly. The flag, its one writer and
    // its two read seams are `createPromptCompletion`'s (spawn-segments.ts, §12 cap):
    // a double `agent_end` completes once, and the bound's reap arms off the same flag.
    const prompt = createPromptCompletion({
      endStdin: parentEndStdin(child),
      onReported: () => childBound.onReported(), // #1521: reap it if it does not exit
    });
    // #1827 — one-way flag: a KILLING bound has armed, so the four advisory steer
    // seams (slow notice, turn nudge, child-bound wrap-up, caps steer) stand down.
    // `armBound` also notifies the caller, whose slow watch lives outside spawn.
    const boundArmedState = createBoundArmed(() => opts.onBoundArmed?.());
    const armBound = boundArmedState.arm;

    // #543 F1/F6 — dispatch caps (loop detector + token budget), and the kill
    // flags the session reads by closure, now live in spawn-watchdog.ts (#1470).
    // Ordering is load-bearing: `declareKillFlags` runs first (the session
    // closes over the flags), `armCapSession` BEFORE the stdout pump below
    // because the line handler references `caps` on the first stdout line — a
    // `const caps` initialized after the attach would be in the TDZ for any
    // early line (ReferenceError).
    const flags = declareKillFlags();
    // #1847 — THE liveness predicate, shared by all three supervisors.
    const childExited = () => childHasExited(flags, child);
    // #1560 / #1991 — the child's bounds, armed as one thing so the schedule the
    // child reads and the clock that ends it cannot drift (spawn-budget-arms.ts).
    // Armed here, before `armCapSession`: the caps' turn nudge and this pacing
    // steer share one seam and must not both speak, so the caps learn about the
    // bound at construction rather than through a getter into a later `const`.
    const { childBound, budgetProgress } = armChildBounds({
      spec,
      opts,
      child,
      flags,
      cwd,
      stdin: child.stdin,
      start,
      // #3043 — the SAME tally the caller's `armBudget` ceiling is compared against, so the
      // number the progress steer warns with is the one that kills the child.
      tokens: () => runningState.totalTokens,
      boundArmed: boundArmedState.armed,
      reported: prompt.reported,
      onSteer: opts.onSteer,
    });
    const caps = armCapSession(child, flags, {
      role: spec.role,
      onSteer: opts.onSteer,
      runningState,
      boundArmed: boundArmedState.armed,
      // #1991 — a child whose bound this spawn armed is paced by the progress
      // steer, so the #546 nudge stands down; a child with no bound keeps it.
      budgetProgressActive: () => budgetProgress.armed(),
    });
    // #1827 — the count, the last-activity clock and the shape of the silence all
    // live in the pump (`attachStdoutLinePump`), which is the only place a line is
    // counted. Read here for the kill attribution's `linesSeen`, `agoMs` and
    // `kind`.
    // #951 — the in-flight tool-call state (spawn-inflight.ts): the watchdog's
    // silence is a SILENCE, and an in-flight tool is work, not silence. A
    // toolCall block inside an assistant message_end opens a span; the matching
    // toolResult closes it (error or not). While the set is non-empty the
    // tool-inactivity bound applies to the silence; when it is empty the
    // model-silence bound applies — exactly one budget is armed at any poll.
    const inFlightTools = new InFlightTools();
    const segments = createDispatchSegments();
    // #1567 — what counts as progress, per spawn (child-progress.ts).
    const childProgress = new ChildProgress();
    // #1827 / #2943 — the reviewers' supervisors (skill re-read cap, post-verdict stop,
    // repeated-message bound) on the seams this spawn owns; their `apply` lands below.
    const reviewSupervisors = wireReviewSupervisors({
      child,
      role: spec.role,
      opts,
      completePrompt: prompt.complete,
      armBound,
      boundArmed: boundArmedState.armed,
      reported: prompt.reported,
      // A stop that closes stdin while Pi is mid-retry discards the reply about to be
      // REPLAYED — the same gate `onAgentEnd` below applies.
      willRetry: () => willRetryAfter(lastAgentEnd),
      // The child's own tally, and the wall clock `armChildBounds` armed it with.
      usage: () => ({ turns: runningState.turns, tokens: runningState.totalTokens }),
      boundMs: childBound.boundMs,
      // #1847 — the ONE liveness seam, shared with the caps stack and child bound.
      exited: childExited,
    });
    const stdoutPump = attachStdoutLinePump({
      child,
      handler: createStdoutLineHandler({
        start,
        inFlightTools,
        childProgress,
        observeSegment: segments.observe,
        appendStderr,
        runningState,
        caps,
        budgetProgress,
        onProgress: opts.onProgress,
        // #2644 — `stallLever` adds this stream's own two facts to the armed window.
        ...(stallLever(opts, childProgress, inFlightTools) ?? {}),
        onRawEvent: opts.onRawEvent,
        onAgentEnd: (parsed) => {
          lastAgentEnd = parsed;
          if (!willRetryAfter(parsed)) prompt.complete();
        },
        onAgentSettled: (parsed) => childBound.onSettled(parsed),
        // #1827 — counts reads of the child's own skill file, from the same calls.
        ...(reviewSupervisors.reviewBounds.skillRead
          ? { skillRead: reviewSupervisors.reviewBounds.skillRead }
          : {}),
      }),
      onLine: (res) => {
        if (res.assistantMessageEnd) lastAssistantMessageEnd = res.assistantMessageEnd;
        // #1827 / #2943 — the reviewers' supervisors see every non-echo line, driven
        // from this ONE hook because it is the only place a parsed event is seen exactly
        // once. The guard is inside the pump, which is the only caller of the handler; a
        // bound that throws never costs the child its event stream.
        reviewSupervisors.supervisors.observe(res.parsed);
      },
    });
    attachStderrTail(child.stderr, appendStderr);
    // #1593/#2759 — the caller's or operator's wall, never past the cycle's deadline.
    const bound = spawnWallClockMs(opts.timeoutMs, Date.now());
    const timeoutMs = bound.timeoutMs;
    const stopWallClockBackstop = createWallClockBackstop({
      child,
      timeoutMs,
      // `timedOut` first, so `killCause()` reports "timeout" even if the signal
      // cannot land; the guarded kill lives in the factory (#1510). #1521: a
      // child that committed or reported is ended as done instead.
      onTimeout: () => childBound.atBackstop(() => flags.setTimedOut(true)),
    });

    // Inactivity watchdog (#296): kill only on total stdout silence, on a coarse
    // poll. #951 — ONE poll, two budgets (createInactivityPoll): the tool-inactivity
    // bound while a tool is in flight, the model-silence bound when none is, so
    // exactly one is armed at any poll and there is no both-expired race.
    const inactivityPoll = createInactivityPoll({
      child,
      inFlightTools,
      lastActivityAt: stdoutPump.lastActivityAt,
      childProgress,
      onKill: (cause, budgetMs, toolNames) => {
        if (cause === "tool-inactivity") flags.setToolInactivityKilled(true);
        else if (cause === "no-progress") flags.setNoProgressKilled(true);
        else if (cause === "stall") flags.setStalled(true);
        else flags.setInactivityKilled(true);
        // #951 — name the tool(s) that went silent, so the report shows
        // WHAT is in flight instead of a bare cause. Inactivity kills
        // keep today's parsed.type behaviour (the pump's `lastActivityKind()`).
        stdoutPump.setActivityKind(`toolCall in flight: ${toolNames.join(", ")}`);
        flags.setKilledBudgetMs(budgetMs);
      },
    });

    // Propagate Pi's user-cancel (Esc) signal: kill the child so the tool
    // execute promise resolves and Pi un-stuck immediately (guarded in the
    // helper, #1510).
    // #1863 — nothing supervising this child keeps the event loop alive (bound,
    // caps and inactivity timers are all `unref()`d), so the exit await needs a
    // ref'd handle of its own. That handle: `awaitExitWithin`.
    const detachAbortKill = attachAbortKill(child, opts.signal, () => {
      flags.setAborted(true);
    });
    // #1863 hotfix (v0.14.30) — the grace clock starts AT THE KILL; the observer /
    // seam / wait wiring lives in `spawn-exit-await-session.ts` rather than inline:
    // `spawn.ts` sits at the AGENTS.md §12 size cap, and the point of the fix is
    // that no kill owner is listed by hand, which is what the call site can no
    // longer show. The seam itself went in at `registerChild`, above every arm.
    const exitWait = startExitWait(child, exitKillSeam);
    let exitCode: number | null = null;
    try {
      // #3074 — the settle REAPS the child's process group (SIGTERM then SIGKILL,
      // awaited) whenever it leads one — the orphan incident was a review that
      // deleted its scratch dir while the tree it started ran on (settleChildExit).
      [exitCode] = await settleChildExit(child, exitWait);
      cleanupChild = undefined;
    } finally {
      stopWallClockBackstop();
      childBound.stop();
      budgetProgress.stop();
      inactivityPoll.stop();
      caps.cleanup();
      detachAbortKill();
      stdoutPump.close(); // #1827 — why, at `attachStdoutLinePump`
    }

    // The five kill-cause stderr lines come from the module that owns the flags
    // they report (`traceKillCauses`, spawn-watchdog.ts).
    traceKillCauses(flags, timeoutMs, appendStderr);

    const stderr = appendStderr.toString();
    const ms = Date.now() - start;
    const result = collapseDispatch(
      segments,
      lastAssistantMessageEnd,
      spec.role,
      ms,
      exitCode,
      stderr,
    );
    // #543 F1/F6 — the cap-kill stderr lines + killCause + structured trigger
    // evidence (loopEvidence / tokenBudget) follow #296's structured-kill
    // contract, resolved by priority in spawn-caps.ts's capKillAttribution.
    capKillAttribution(caps, spec, runningState.totalTokens, appendStderr, result);
    applyChildBound(childBound, result);
    // #1827 / #2943 — the reviewers' supervisors land HERE, after both attribution
    // passes (the ordering is load-bearing: spawn-review-supervisors.ts).
    reviewSupervisors.supervisors.apply(result, appendStderr, traceWarn);
    result.transcriptPath = transcriptPath;
    result.modelSource = modelChoice.source;
    // #1847 — the wall-clock budget behind each kill, written onto the result by the
    // kill-attribution module (spawn-review-bounds.ts).
    recordKillBudgets(result, {
      timeoutMs,
      clamped: bound.clamped,
      killedBudgetMs: () => flags.killedBudgetMs(),
    });
    // A killed child never completed its assignment, whatever its exit code. A
    // post-verdict stop carries no `killCause`, so it falls out of `failedByKill` by
    // construction and keeps its verdict. The pump is read HERE — the only place a line is
    // counted — and the shape of the silence lands on the kill alongside its budget.
    if (failedByKill(result)) {
      result.ok = false;
      result.lastActivity = lastActivitySilence(stdoutPump, stdoutPump.lines());
    }
    if (modelChoice.model && !result.model) {
      // collapseEvents only sets `model` from assistant message metadata, which
      // is present when the child actually got a reply. If the child failed
      // before any assistant turn (rare), surface the requested model anyway.
      result.model = modelChoice.model;
    }

    reconcileObservedCounts(result, runningState);
    // Final onProgress emit — flips the child from running to done so the
    // aggregator's last render shows the resolved icon (✓ / ✗) instead of the
    // running spinner.
    runningState.done = true;
    runningState.ok = result.ok;
    runningState.elapsedMs = ms;
    if (result.model && !runningState.model) runningState.model = result.model;
    opts.onProgress?.({ ...runningState, usage: { ...runningState.usage } });
    return result;
  } finally {
    // The spawn owns its per-spawn tree for the whole setup and child lifetime,
    // including failures before a ChildProcess exists. A synchronous spawn
    // throw has already run the wrapper's teardown; do not clean it twice.
    if (!spawnCleanupOwned) await cleanupSpawn(tmpDir, spec.role, permissions, cleanupChild);
  }
}
