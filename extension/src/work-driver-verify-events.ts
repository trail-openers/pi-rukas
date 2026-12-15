/**
 * work-driver-verify-events — the develop gate's event-log entries: the
 * #1240 consolidated-verify skip and the #1415 verify-run bracket.
 *
 * Lives on the VERIFY side, not in `workflow-state-events-verify-flake.ts`.
 * That module is a pure type fragment — every sibling `workflow-state-events-*`
 * file imports types only, and `workflow-state-events.ts` composes the closed
 * `WorkEvent` union from them. A VALUE import of `appendEvent` from
 * `workflow-state.ts` inside that fragment closes a real require cycle
 * (`workflow-state.ts → workflow-state-events.ts → the fragment →
 * workflow-state.ts`), and a cycle through a module that runs top-level code
 * is exactly the shape that produced the TDZ crash in 9 CI tests on PR #1412.
 * The factory and the event type stay where the union can reach them; the
 * mutation lives here, where importing `workflow-state.ts` is ordinary.
 */
import { execp } from "./exec.ts";
import { trace } from "./trace.ts";
import type { FenceLift } from "./work-develop-scope-fence-seam.ts";
import type { CycleContext, DriverExecFn } from "./work-driver-context.ts";
import { synthesizeDriverCompletion } from "./work-driver-events.ts";
import {
  type BaseHealthConsulted,
  baseHealthConsultedNote,
} from "./work-driver-verify-base-health-channels.ts";
import { verifyCmdFor } from "./work-driver-verify-cmd.ts";
import type { ProvenanceDisclosure } from "./work-driver-verify-develop-provenance.ts";
import { type DevelopGateRecord, gatePassKey } from "./work-driver-verify-gate-reuse.ts";
import type { SelectedVerifyRecord } from "./work-driver-verify-select-exec.ts";
import type { VerifyAttributionRecord } from "./work-driver-verify-shared.ts";
import type { AlreadyVerifiedTree } from "./work-driver-verify-tree.ts";
import { makeConsolidatedVerifySkippedEvent } from "./workflow-state-events-verify-flake.ts";
// #2450 — the selector's verdict, recorded beside the gate's other develop records.
import { makeVerifySelectEvent } from "./workflow-state-events-verify-select.ts";
import type { VerifySelectArgs } from "./workflow-state-events-verify-select.ts";
import type { VerifyRunEventFragment, VerifyStartedEvent } from "./workflow-state-events-verify.ts";
import type { WorkStep } from "./workflow-state-events.ts";
import type { BaseHealthVerdict } from "./workflow-state-schema-base-health.ts";
import type { WorkState } from "./workflow-state.ts";
import { appendEvent, persistCycle } from "./workflow-state.ts";

/**
 * #1415 — record that the gate's verify is starting, and PERSIST it
 * before the command runs: the persist is what puts the event on the host's
 * stream (work-state-emit.ts), so an operator sees the gate start rather than
 * a silent gap the length of the project's suite. The caller's state is not
 * replaced — the gate's caller appends the same event object later (see
 * `recordDevelopGateEvents`), at the same log index, so the emit sink sees a
 * matching prefix and does not emit it twice.
 *
 * A failed persist costs only the live line, never the gate: it is traced and
 * the verify runs. A crash mid-gate leaves `currentStep` at develop either
 * way, so re-entry re-runs the step exactly as it would without this write.
 *
 * `step` is the CALLER's step, not a fixed `develop`: the commit-pr gate runs
 * the project's command too and its silence is as long as develop's.
 *
 * The returned `at` is the instant the caller hands to the heartbeat as the
 * run's origin, so a beat's elapsed and the bracket it sits inside are stamped
 * from the same moment. Only the DEVELOP arm is beaten for: `verifyStepOutcome`
 * arms the heartbeat in its develop path alone, so the commit-pr bracket this
 * function can also write has no beats — it stays a start with no line until the
 * gate returns.
 */
/** git's object-id shape — anything else is not a hash (same bar as the tree-identity reads). */
const GIT_ID_RE = /^[0-9a-f]{40}$/;

/**
 * One git object-id read at the gate's tree: trimmed 40-hex, or `undefined`
 * when the read fails or answers anything else. An identity that cannot be
 * read stays ABSENT from the event rather than guessed — silence must stay
 * distinguishable from a value.
 */
async function readGitId(
  execFn: DriverExecFn,
  cwd: string,
  cmd: string,
): Promise<string | undefined> {
  try {
    const { stdout } = await execFn(cmd, { cwd, maxBuffer: 64 * 1024 });
    const out = stdout.trim();
    return GIT_ID_RE.test(out) ? out : undefined;
  } catch {
    return undefined;
  }
}

export async function beginVerifyRun(
  ctx: CycleContext,
  state: WorkState,
  step: WorkStep,
): Promise<VerifyStartedEvent | undefined> {
  const command = await verifyCmdFor(ctx.repoRoot);
  if (command === undefined) return undefined;
  // NO commit/tree here: at this instant the tree the consolidated command
  // runs against does not exist yet — the probe builds it at repoRoot
  // (checkout of the cycle base, `cherry-pick --no-commit` of the
  // workstreams' commits). A HEAD read of the root's checkout would name the
  // mainline the gate never ran on, the same claim-about-content
  // `work-driver-verify-tree.ts` refuses to make. The identity therefore
  // binds at the finish, from the value the probe itself proved — see
  // `provenVerifyIdentity` — and stays ABSENT where nothing was proven.
  const started: VerifyStartedEvent = {
    kind: "verify-started",
    at: Date.now(),
    step,
    command,
    target: { kind: "consolidated" },
  };
  try {
    await persistCycle(ctx, appendEvent(state, started));
  } catch (err) {
    trace(`work-driver: verify-started not persisted — ${(err as Error).message?.slice(0, 160)}`);
  }
  return started;
}

/**
 * The identity the develop gate may NAME for the run it just finished.
 *
 * The consolidated command judges the probe's tree, which only the probe
 * itself can identify: `skipped` is the value `consolidatedVerifySkip`
 * compared and proved equal to the tree the per-worktree verify passed on
 * (`#1240`), carried to the caller as `consolidatedVerifySkipped`. Its
 * `treeHash` is the honest `tree`; the `commit` is read from that verified
 * worktree and kept ONLY while its HEAD is exactly that tree, so every named
 * commit is one whose content the run judged. `undefined` — no proven skip,
 * because the probe ran the command itself against the uncommitted
 * cherry-pick index (there is no commit to name) or because the identity
 * could not be read — means the event names NOTHING, never the root's
 * checkout HEAD. The raw executor reads it, never the fast-tier wrapper (the
 * same rule the tree-identity reads follow).
 */
export async function provenVerifyIdentity(
  ctx: CycleContext,
  skipped: AlreadyVerifiedTree | undefined,
): Promise<{ commit?: string; tree: string } | undefined> {
  if (skipped === undefined) return undefined;
  const gitRead: DriverExecFn = ctx.verifyExecFn ?? execp;
  const headTree = await readGitId(gitRead, skipped.worktree, "git rev-parse HEAD^{tree}");
  const commit =
    headTree === skipped.treeHash
      ? await readGitId(gitRead, skipped.worktree, "git rev-parse HEAD")
      : undefined;
  return { tree: skipped.treeHash, ...(commit !== undefined ? { commit } : {}) };
}

/** #1415 — the bracket for one gate run: its start and how it ended. */
export function finishVerifyRun(
  started: VerifyStartedEvent | undefined,
  ok: boolean,
  proven?: { commit?: string; tree: string },
): VerifyRunEventFragment[] {
  if (started === undefined) return [];
  const at = Date.now();
  // The identity binds HERE, from the value the probe proved, not at the
  // start: it cannot be known until the probe has built and compared its
  // tree. Both halves of the pair get the same proven values (the started
  // object is the one the caller appends at the early-persisted log index,
  // so setting the fields here keeps the halves agreeing). A commit made
  // during or after the run cannot move the identity of the tree judged; an
  // unproven run names nothing.
  if (proven?.tree !== undefined) started.tree = proven.tree;
  if (proven?.commit !== undefined) started.commit = proven.commit;
  return [
    started,
    {
      kind: "verify-completed",
      at,
      step: started.step,
      command: started.command,
      target: started.target,
      ...(started.commit !== undefined ? { commit: started.commit } : {}),
      ...(started.tree !== undefined ? { tree: started.tree } : {}),
      status: ok ? "success" : "failure",
      ok,
      ms: at - started.at,
    },
  ];
}

/**
 * Record the develop gate's events on the state: the single place that turns
 * a gate result into log entries, so EVERY path that re-runs the develop gate
 * records them. The gate runs at four seams (the topological develop pass, the
 * #1005 fence merge-and-retry, the #1323 sibling-symbol merge, and the #741
 * converge corrective re-run) and each one owns its own append; a skip
 * recorded only at the first would make the gate look like it ran on the three
 * re-run paths, which is the opposite of what #1240's "never silent" promise
 * means. `workstreamCount` is read from the state here for the same reason —
 * one rule for the count cannot drift per caller.
 *
 * Callers append this FIRST after the gate: `verify-started` was already
 * persisted at the next index, and appending anything before it would read to
 * the emit sink as a rewritten log.
 */
export function recordDevelopGateEvents(
  state: WorkState,
  gate: {
    consolidatedVerifySkipped?: AlreadyVerifiedTree;
    verifyEvents?: VerifyRunEventFragment[];
    gateRecord?: DevelopGateRecord;
    /**
     * The verdict the develop gate collected from the BACKGROUND base probe.
     * Recorded here — in the seam that owns the state write — because the branch
     * step starts that probe without awaiting it, and a background task that wrote
     * this state itself would race the develop step's own writes.
     */
    baseHealthProbe?: BaseHealthVerdict;
    /**
     * The record of the consultation the gate performed, appended as a
     * driver-completed event naming the verdict's colour and the probe's measured
     * ms. This is where the probe's operator-visible record lives now that the
     * branch step registers it instead of awaiting it.
     *
     * The event's `ms` is derived from the consultation's OWN measured probe time
     * (`baseHealthConsulted.ms`) — #1809 fix round. It used to come from a
     * `baseHealthStartedAt` the develop gate was asked to supply, which no
     * production caller did, so every consultation logged as though it had cost
     * nothing. There is no wall clock of our own to keep here: the probe's duration
     * is the only duration this event has ever had anything to be.
     */
    baseHealthConsulted?: BaseHealthConsulted;
    selectedVerify?: SelectedVerifyRecord;
    /**
     * #2450 — what the test selector decided for this develop round: the selected
     * run, or the reason it fell back to the whole suite. Recorded here because
     * this is the seam that owns the develop gate's state write; a verdict
     * collected by the plan and dropped by the caller is exactly how the selector
     * stayed invisible while it was inert.
     */
    verifySelect?: VerifySelectArgs;
    fenceLifts?: FenceLift[];
    /**
     * #2283 — the data-provenance disclosures of THIS develop pass, recorded onto the state
     * the caller owns so `work-driver-commit.ts` can render them into the PR body. Recorded
     * only when the pass produced some: a run that did not execute the gate leaves the field
     * as it found it rather than clearing an earlier pass's rows.
     */
    provenanceDisclosures?: ProvenanceDisclosure[];
  },
): WorkState {
  const [started, completed] = gate.verifyEvents ?? [];
  const events = [
    ...(started ? [started] : []),
    // #1405 — one event per admitted issue-fenced path, so a lifted fence is
    // explainable from the state file (no `step`, like fence-recovery-started).
    ...(gate.fenceLifts ?? []).map((l) => ({
      kind: "fence-lifted" as const,
      at: Date.now(),
      source: "precheck" as const,
      ...l,
    })),
    ...(gate.consolidatedVerifySkipped !== undefined
      ? [
          makeConsolidatedVerifySkippedEvent(
            "develop",
            gate.consolidatedVerifySkipped,
            // The degenerate N=1 shape carries no `worktrees` map (the one
            // workstream's worktree IS repoRoot), so count that as one.
            Object.keys(state.pipelineState.worktrees ?? {}).length || 1,
          ),
        ]
      : []),
    ...(gate.baseHealthConsulted === undefined
      ? []
      : [
          synthesizeDriverCompletion({
            step: "develop",
            label: "driver:base-health",
            summary: baseHealthConsultedNote(
              state.pipelineState.baseSha ?? "",
              gate.baseHealthConsulted,
            ),
            // The consultation's own measured probe time, not a wall clock the
            // caller was supposed to hand us: `synthesizeDriverCompletion` renders
            // `now - startedAt`, so a consultation whose probe measured N ms lands as
            // `ms: N`. A consultation that ran no suite of its own (a cache answer)
            // has no duration and honestly reports 0.
            startedAt: Date.now() - (gate.baseHealthConsulted.ms ?? 0),
            now: Date.now(),
          }),
        ]),
    ...(gate.verifySelect === undefined ? [] : [makeVerifySelectEvent(gate.verifySelect)]),
    ...(completed ? [completed] : []),
  ];
  const recorded = foldVerifyAttribution(
    withProvenanceDisclosures(
      withBaseHealthProbe(withGateRecord(state, gate.gateRecord), gate.baseHealthProbe),
      gate.provenanceDisclosures,
    ),
    gate.selectedVerify,
  );
  return events.length === 0 ? recorded : appendEvent(recorded, ...events);
}

/**
 * #2283 — record this develop pass's provenance disclosures. Absent leaves the state
 * untouched: an empty array here would render an empty PR-body section, and a pass that
 * executed nothing has no disclosures to speak of.
 */
function withProvenanceDisclosures(
  state: WorkState,
  disclosures: ProvenanceDisclosure[] | undefined,
): WorkState {
  if (disclosures === undefined) return state;
  return {
    ...state,
    pipelineState: { ...state.pipelineState, provenanceDisclosures: disclosures },
  };
}

/**
 * Record the base probe's verdict the develop gate read. A verdict that arrived
 * is never dropped: it is what a later develop round reuses instead of paying for
 * a third suite run, and what the handoff names when the base turned out red.
 */
function withBaseHealthProbe(state: WorkState, verdict: BaseHealthVerdict | undefined): WorkState {
  if (verdict === undefined) return state;
  return { ...state, pipelineState: { ...state.pipelineState, baseHealthProbe: verdict } };
}

/**
 * #1415 — fold one gate pass's reuse records into `pipelineState.gateReuse`:
 * the verdict it established (keyed by its triple), the greens it established,
 * and the removal of every green it refuted. Without this the gate computed its
 * records and nothing kept them, so no develop pass could ever reuse one.
 */
function withGateRecord(state: WorkState, record: DevelopGateRecord | undefined): WorkState {
  if (record === undefined) return state;
  const prev = state.pipelineState.gateReuse ?? { passes: {}, workstreamGreens: {} };
  const passes = { ...prev.passes };
  if (record.pass !== undefined) {
    const p = record.pass;
    passes[gatePassKey(p.treeHash, p.cmd, p.timeoutMs)] = p;
  }
  const workstreamGreens = { ...prev.workstreamGreens, ...Object.fromEntries(record.greens) };
  for (const id of record.refuted) delete workstreamGreens[id];
  return {
    ...state,
    pipelineState: { ...state.pipelineState, gateReuse: { passes, workstreamGreens } },
  };
}

/**
 * #1647 — fold one selected run's flaky and baseline-red tests into
 * `pipelineState.verifyAttribution`, keeping each name once across rounds. The
 * commit-pr PR body and the handoff both render what this records.
 */
export function foldVerifyAttribution(
  state: WorkState,
  record: SelectedVerifyRecord | undefined,
): WorkState {
  if (record === undefined) return state;
  if (record.flaky.length === 0 && record.baselineRed.length === 0) return state;
  const prev = state.pipelineState.verifyAttribution ?? { flaky: [], baselineRed: [] };
  return {
    ...state,
    pipelineState: {
      ...state.pipelineState,
      verifyAttribution: {
        ...prev,
        flaky: [...new Set([...prev.flaky, ...record.flaky])],
        baselineRed: [...new Set([...prev.baselineRed, ...record.baselineRed])],
      },
    },
  };
}
