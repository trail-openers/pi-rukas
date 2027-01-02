import type { AdversarialVerdictStatus } from "./dispatch-classification.ts";
import type {
  RequiredOutputBaseline,
  RequiredOutputCheck,
  RequiredOutputItem,
} from "./required-output-types.ts";
import type { BoundedBound } from "./spawn-repeat-bound.ts";
import type { FixerBoundSource } from "./work-driver-fixer-bound.ts";
import type { WriteFence } from "./write-fence-contract.ts";
export type {
  RequiredOutputCheck,
  RequiredOutputCheckRow,
  RequiredOutputDeclaration,
  RequiredOutputItem,
  RequiredOutputReask,
  RequiredOutputReaskResult,
  RequiredOutputVerification,
} from "./required-output-types.ts";

/** The dispatch option that fences a child; the driver's dispatch seams accept it (#1655). */
export interface WriteFenceOpt {
  writeFence?: WriteFence;
}

/** One image part of an RPC prompt, as Pi takes it. `data` is base64. */
export interface DispatchImage {
  type: "image";
  data: string;
  mimeType: string;
}

export interface DispatchSpec {
  role: string;
  prompt: string;
  /** Explicit final-report declaration; absent preserves the old brief and result. */
  requiredOutputs?: readonly RequiredOutputItem[];
  /** Internal pre-child HEAD for harness-derived changed-file verification. */
  requiredOutputBase?: string | null;
  /** Pre-child fingerprints used to exclude files already dirty at dispatch start. */
  requiredOutputBaseline?: RequiredOutputBaseline | null;
  /**
   * Images sent with the kickoff prompt. Set by the /work and /plan drivers
   * for the issue's own images (work-driver-issue-images.ts); absent elsewhere.
   */
  images?: DispatchImage[];
  cwd?: string;
  /**
   * #573 — caller-supplied runId so the transcript path can be derived BEFORE
   * spawn, allowing crash-resume to locate the surviving session file.
   * spawn.ts mints a new runId when this is absent (default behaviour unchanged).
   */
  runId?: string;
  /**
   * Short tag (≤16 chars) disambiguating same-role parallel members in the
   * live dispatch deck (#136). Used by dispatch_parallel only — single
   * dispatch_specialist calls render with the bare role and ignore this.
   * When set: deck row becomes "⏳ developer[task-A] 8s bash". When
   * omitted: dispatch_parallel falls back to "developer#1", "developer#2".
   */
  label?: string;
  /**
   * Internal-only Pi model id of the form "<provider>/<model>[:thinking]"
   * or a Pi-supported glob like "*sonnet*". Reserved for future internal
   * callers. Agent-callable dispatch tools strip this field at the boundary
   * (see dispatch.ts:stripModelOverride and issue #92) — model choice for
   * subagents is user-authority-only via /ensemble-model and PI_ENSEMBLE_*
   * env vars.
   */
  model?: string;
  /**
   * The code-review lens this child runs (`SECURITY`, …), set by the lens
   * fan-out only. Selects the per-lens model tier in `resolveModel`.
   */
  lens?: string;
  /**
   * #2352 — set by the reviewer-isolation choke point (`spawn-reviewer-isolation.ts`)
   * when it could NOT relocate this child, so the child is about to run in the
   * reviewed tree instead of a throwaway one. `buildChildEnv` turns it into
   * `PI_ENSEMBLE_REVIEWER_UNISOLATED` (the name the reviewer write guard reads to
   * drop that cwd from its roots). Internal: the dispatch tools never set it, and
   * `undefined` (absent) means the child was isolated or isolation never applied.
   */
  failOpen?: boolean;
  /** The original reviewed checkout when reviewer isolation relocated the child. */
  reviewedCwd?: string;
}

export interface DispatchUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  /**
   * Whether `cost` is what the provider billed: true only when every summed part
   * carried Pi's `cost.totalFromProvider: true`. Absent when no part carried the
   * flag at all (Pi before 1.5), which is unknown, not an estimate claim.
   */
  costFromProvider?: boolean;
  turns: number;
  /**
   * Tool calls the child started, a codemode script's nested calls included,
   * each once: one per `tool_execution_start`. Absent where nobody watched the
   * child's events (a result rebuilt from disk), which is unknown, not zero.
   */
  toolCalls?: number;
  /** Tool calls that ended with `isError: true` (`tool_execution_end`). Absent as `toolCalls` is. */
  toolErrors?: number;
}

/** A deterministic gate-integrity event, separate from a review verdict. */
export interface GateIntegrityEvent {
  kind: "reviewer-ref-mutation";
  /** The complete bash command, retained for the orchestrator rather than the child. */
  command: string;
  subcommand: string;
  reason: string;
  at: number;
}

export interface DispatchResult {
  role: string;
  ok: boolean;
  text: string;
  /** True when `text` is the process stderr fallback, not an assistant report. */
  textFromStderr?: boolean;
  /** Present only when this dispatch declared required outputs. */
  requiredOutputCheck?: RequiredOutputCheck;
  /** Compatibility alias for report readers; never present without a declaration. */
  requiredOutputs?: RequiredOutputCheck;
  /** The one same-session continuation, billed separately from the first child. */
  requiredOutputContinuation?: import("./required-output-types.ts").RequiredOutputReaskResult;
  /** Internal pre-child verification state retained through job finalization. */
  requiredOutputBase?: string | null;
  requiredOutputBaseline?: RequiredOutputBaseline | null;
  toolUses: unknown[];
  /**
   * #1652 — the tool RESULTS the child's session recorded, keyed by
   * `toolCallId`. `toolUses` is what the model asked for; this is what Pi
   * accepted. A schema-refused or thrown call is an `isError` result, and a
   * reader that counts calls without this counts refusals too. Absent when
   * the replay carried no tool-result messages.
   */
  toolResults?: Array<{
    toolCallId: string;
    toolName: string;
    isError: boolean;
    text: string;
    /**
     * #1756 round 2 — the tool's own structured payload, carried through from
     * the child's `toolResult` message for the ONE tool that needs it
     * (`report_workstream`, spawn-collapse-events.ts). Typed `unknown`
     * deliberately: Pi declares no schema for `details`, so the only consumer
     * (the plan reader) narrows it and treats a shape it cannot read as no
     * payload at all.
     */
    details?: unknown;
  }>;
  /**
   * Tool calls counted live from the event stream, when the replay carried
   * none. A child killed mid-flight reports `toolUses: []` because
   * `agent_end.messages` holds only the last retry segment — but it may well
   * have made dozens. Set only when it did, so "no tool calls" stays distinct
   * from "we could not tell".
   */
  observedToolCalls?: number;
  /**
   * #2782 — the cross-segment call fold kept everything its retention budget
   * allowed and stopped there, so `toolUses` may not list every call the child
   * made. Absent means the fold never reached its budget, which is the normal
   * case and the answer "nothing was lost"; a reader that treats a truncated
   * list as a complete one would report an unrun call as a run one.
   */
  toolUsesTruncated?: boolean;
  /**
   * #1541 review (HIGH) — where the run put its result OUTSIDE the report text,
   * for the delivery-failure stand-in to name. Only a `reportKind: "driver"`
   * work function has one to give: a research run writes an artifact under
   * `outputs/`, a plan run may have filed an issue, and both are known only once
   * the pipeline returns. When the report itself never lands, this is what the
   * operator reads instead of re-running a run that already produced its output.
   * A display string, never parsed.
   */
  reportWhere?: string;
  ms: number;
  exitCode: number | null;
  usage?: DispatchUsage;
  /** Model id as reported by Pi (e.g. "zai-glm-4.7", "claude-sonnet-4"). */
  model?: string;
  /** Provider as reported by Pi (e.g. "cerebras", "anthropic"). */
  provider?: string;
  /** API surface as reported by Pi (e.g. "openai-completions", "anthropic-messages"). */
  api?: string;
  /**
   * Path to the child's session file (Pi native session JSON). Open with
   * `pi --session <path>` to resume/replay, or just read the file directly.
   */
  transcriptPath?: string;
  /** Where the spawn picked its model from. */
  modelSource?:
    | "spec"
    | "lens-env"
    | "config"
    | "config-default"
    | "role-env"
    | "subagent-env"
    | "default";
  /**
   * Set when the child exited with `stopReason: "error"` on its final
   * assistant message (provider HTTP timeout, transport failure, etc).
   * Pi turns these into a synthetic empty-content assistant message that
   * looks like a normal completion at the process level (exit 0). Without
   * this signal, the dispatch report mistakes the child's last successful
   * thinking block for the actual reply. When present, the report renders
   * as FAILED-PROVIDER-ERROR (see async-jobs.ts) and the scrollback shows
   * a distinct "terminated mid-stream" warning (see lifecycle-events.ts).
   */
  errorStop?: {
    /** stopReason from the synthetic final assistant message. */
    reason: string;
    /** errorMessage from the synthetic final assistant message, if any. */
    message?: string;
  };
  /**
   * The LAST assistant turn's `stopReason`, recorded for every stop rather than
   * only the `"error"` arm `errorStop` covers.
   *
   * The field exists because a child cut off at its output/reasoning-token cap
   * is otherwise indistinguishable from one that finished: Pi ends the turn with
   * `stopReason: "length"`, the process still exits 0, and `ok` stays true — so
   * a reader that judges a child by its exit code reads a truncated child as a
   * completed one. `"length"` is the value that matters today; the union is
   * Pi's, so a new reason reaches a reader as a string it does not recognise
   * rather than as `"end_turn"`.
   *
   * **Absent is not `"end_turn"`.** A result rebuilt from disk, or one a caller
   * synthesised, carries no replay to read the reason out of, and a reader must
   * be able to tell "nobody recorded one" from "the turn ended cleanly" — so
   * this field is optional and its absence is its own answer. The reason is
   * read from the child's own replayed messages, never from its prose.
   */
  stopReason?: "stop" | "length" | "tool_use" | "error" | "aborted" | (string & {});
  /**
   * #79 — set only on the synthesized adversarial-loop infra result: how many
   * reviewer children in a row died on this same provider error before the
   * loop stopped re-spawning. ≥2 tells every outer retry layer that the
   * provider is still failing the same way, so none of them re-dispatch it.
   */
  providerRepeats?: number;
  /**
   * Set when pi-rukas itself ended the child (#296): "timeout" = per-role
   * wall-clock cap, "inactivity" = no child stdout for the inactivity window,
   * "abort" = user cancel / driver abort propagated. Downstream classification
   * MUST branch on this before errorStop/exitCode — a self-kill is never a
   * provider failure and must never be reported as one.
   */
  /**
   * #543 — "loop" = the F1 loop detector killed a repeating (tool, args) call;
   * "token-budget" = the F6 cumulative token budget was crossed. Both are
   * self-inflicted caps, never a provider fault — a looped/budgeted child is
   * retried exactly zero times (unlike "inactivity", which is a genuine hang).
   */
  // #754 — "plan-timeout" = the plan step's own wall-clock bound
  // (planDispatchTimeoutMs, default 30 min) expired on the PRIMARY plan
  // dispatch. Set at the plan call site from the expired per-call timeoutMs —
  // resolveKillCause stays a function of the child-process cap facts only.
  //
  // #951 — "tool-inactivity" = a tool call was in flight (a toolCall block
  // seen, its toolResult not yet arrived) when the child's silence exceeded
  // the tool-inactivity bound. A sibling of "inactivity": same poll, one
  // budget active at a time (the tool bound while the in-flight set is
  // non-empty, the model-silence bound when it is empty).
  //
  // #1567 child-supervision policy — "child-bound" = the per-child time
  // limit expired (wrap-up steer, then kill at bound + 10 min);
  // "no-progress" = the inactivity poll's opt-in PI_ENSEMBLE_PROGRESS_SILENCE_MS
  // arm ended a child that kept emitting without progress;
  // "stuck-tool" = a second call-kill on the same command (reserved).
  killCause?:
    | "timeout"
    | "inactivity"
    | "abort"
    | "loop"
    | "refusal-loop"
    | "token-budget"
    | "plan-timeout"
    | "tool-inactivity"
    | "child-bound"
    | "no-progress"
    | "stuck-tool"
    /** #2644 - the caller's hung-request lever ended a child whose stream went quiet past its
     *  armed window with no tool in flight. A failure kill, and NEVER retried: re-spawning it
     *  replays the same hung request (lens-review-child.ts, adversarial-classify.ts). */
    | "stall"
    /** #1827 — a reviewer re-read its own skill file past
     * PI_ENSEMBLE_REVIEW_SKILL_READS (steer at N+1, this kill at N+2). A
     * failure kill: a lens ended by it keeps its evidence and is not retried. */
    | "review-skill-reread";
  /**
   * #1827 — the adversarial reviewer's live reply carried a parseable VERDICT
   * and the child was ended as DONE at that point. **Deliberately NOT a
   * `killCause`**: that union is the failure-or-cap vocabulary — `describeOutcome`,
   * the step router, the cap-kill recorders and the handoff renderers all read
   * it, and every one of them treats a member of it as something that went
   * wrong. A completed review recorded there gets marked failed by whichever
   * consumer forgets an exemption, so a clean end has its OWN field, which no
   * failure path reads. Not retried; `ok` stays true and the reply is the
   * verdict. Set by `spawn-review-bounds.ts`; read only for reporting.
   */
  reviewStopReason?: "review-post-verdict";
  /**
   * #2943 — a REVIEWER that was ended while it was working (at a bound, or by
   * the repeated-message detector) had already reported findings, and the result
   * keeps them. **Deliberately NOT a `killCause`**, for the #1827 reason above:
   * every consumer of that union treats a member as something that went wrong,
   * and a bound-ended reviewer with a partial review in hand is not a failed
   * dispatch — its findings belong in the round, and the round's own rules
   * (blocked lanes, `isReviewIncomplete`) still decide whether it reviewed.
   *
   * Carries the facts the report must show rather than a bare cause: WHICH bound
   * fired, how many turns and tokens the child spent, the bound's own budget, and
   * the last message the child emitted. Absent means the child ended on its own
   * terms, which is the normal case and the answer "no bound cut this review".
   *
   * `bound` names what ended the child: `"repeat"` (the repeated-message
   * detector, whose windows are `PI_ENSEMBLE_REVIEW_REPEAT_*_TURNS`), or one of
   * the run-bound knobs (`"child-bound"` — the per-child wall clock; the
   * operator's own knob differs by role). `lastMessage` is bounded to a few
   * hundred characters: it is a display string for the operator, never parsed.
   */
  boundedPartial?: {
    bound: BoundedBound;
    /** Assistant turns the child ran before it was ended. */
    turns: number;
    /** Cumulative tokens it had spent (input + output + cache, as `RunningState` counts them). */
    tokens: number;
    /** The bound that fired, in ms, when the bound is a wall clock. */
    budgetMs?: number;
    /** The cumulative token ceiling the child crossed, when a token budget ended it. */
    budgetTokens?: number;
    /** The child's last assistant message, clipped for display. */
    lastMessage?: string;
    /** The repeated-message detector's own count for a `"repeat"` end. */
    unchangedTurns?: number;
  };
  /**
   * #298 — set only on the SYNTHESIZED adversarial-loop result (role
   * "adversarial-loop"): "rejected" is a COMPLETED reviewer verdict (must be
   * recorded as a completion + adversarial-rejected, never as a dispatch
   * failure), "infra-failure" means a round's dispatch errored twice and no
   * verdict exists (must route through the dispatch-failure/retry machinery,
   * never be read as findings).
   */
  loopOutcome?: "approved" | "rejected" | "infra-failure" | "invalid-input";
  /**
   * #485 — the reviews the loop actually ran, with each round's parsed
   * verdict (or its parse failure), plus the total rounds executed when the
   * loop exited without a verdict (infra-failure / incomplete). Threaded
   * from the loop as DATA instead of being recovered from the reply prose —
   * `parseAdversarialRounds` guessing 3 from an infra-failure string was
   * issue #478's "3 rounds, all rejected" handoff. The driver records
   * these verbatim per workstream (`adversarial-round` events) so the gate
   * is auditable from the state file without a transcript.
   */
  adversarialRounds?: Array<{
    round: number;
    status: AdversarialVerdictStatus;
    verdictParsed: boolean;
    /**
     * The round's reviewer signed no readable verdict and this status came from
     * the re-ask (a second child on the reviewer's own session). `status` and
     * `verdictParsed` are read as before, so every existing reader works
     * unchanged. #2745: `false` (with `reaskFailure` naming why) when the re-ask
     * ran and failed; both absent when no child was asked.
     */
    verdictFromReask?: boolean;
    reaskFailure?: import("./adversarial-verdict-reask-child.ts").ReaskRoundFailure;
  }>;
  /** Total review rounds executed; present when the loop exited with no verdict. */
  roundsExecuted?: number;
  /**
   * The budget (ms) that expired for killCause "timeout"/"inactivity"/
   * "tool-inactivity" — the ACTIVE bound, since exactly one budget is
   * checked per poll (#951: the tool bound while a tool is in flight, the
   * model-silence bound otherwise).
   */
  killBudgetMs?: number;
  /**
   * #1593 — the "timeout" kill came from the caller's cycle deadline
   * (`PI_ENSEMBLE_CYCLE_DEADLINE`), which tightened the child's own bound.
   */
  killedAtCycleDeadline?: boolean;
  /**
   * #1798 — WHICH clock armed the bound that killed this child, recorded by
   * the step that armed it (`reviewFixDispatchBound`) rather than guessed from
   * the duration after the fact. A fixer killed at its own 45-minute ceiling
   * and one killed by the 90-minute review clock looked identical downstream,
   * so the cause table answered "environment" for both and told the operator
   * to clear a provider that was not failing. Absent for every child that ran
   * under a bound the driver did not resolve (the role backstop, a per-child
   * run bound, a PM dispatch).
   */
  fixerBoundSource?: FixerBoundSource;
  /**
   * #1789 — the id of the DRIVER dispatch that produced this result, when a
   * driver ran the child (`runSingleDispatch` threads the id `beginDispatch`
   * minted; a PM `dispatch_specialist` leaves it absent). Carried on the result
   * rather than reconstructed from `transcriptPath`: the transcript file's
   * basename is `spawn`'s own runId, a different identity from the driver's
   * jobId, and the two never match. Without this, a step that must prove a
   * `dispatch-failed` tail is ITS OWN dispatch (the lens-fix bound-kill
   * conversion) has nothing to compare against.
   */
  dispatchJobId?: string;
  /**
   * #1560 — the child reached its per-child run bound + grace after it had
   * committed ("committed") or its prompt's agent_end arrived ("reported"):
   * it was ended as done, with no kill cause (spawn-child-bound.ts).
   */
  endedAsDone?: "committed" | "reported";
  /**
   * #543 — set when killCause is "loop". The structured trigger evidence the
   * F1 detector had at kill time: the tool name and the streak count.
   * `buildCompletionEvent` uses this so the state-file errorTail names WHAT
   * looped, not just the cause. Absent for every other killCause.
   *
   * #772 — `kind` names WHICH counter fired: "streak" is the #543
   * strict-adjacent streak counter, "success" is the #772 success-keyed
   * repetition counter (identical already-successful command re-issued with
   * identical output). The dispatch report uses it to label the kill as
   * "repeated an already-successful command" rather than the generic
   * "repeated the same tool call" — the ticket's AC: "the kill cause is
   * typed and distinguishable in the dispatch report".
   */
  loopEvidence?: {
    tool: string;
    count: number;
    kind?: "streak" | "success" | "refusal";
    fingerprint?: string;
    command?: string;
  };
  /**
   * #543 — set when killCause is "token-budget". The F6 budget + the
   * cumulative tokens observed at the kill. Absent for every other killCause.
   */
  tokenBudget?: { budget: number; used: number };
  /**
   * What the child last emitted before we killed it. Present only on a kill.
   *
   * A bare cause cannot distinguish a child that went quiet after forty tool
   * calls — a genuine hang mid-work — from one that never said anything at all,
   * which is a provider stall, an auth failure or a bad model id. Those need
   * opposite responses. `linesSeen: 0` is the tell.
   */
  lastActivity?: { kind: string; agoMs: number; linesSeen: number };
  /**
   * Set when the model emitted thinking blocks but no text blocks (issue #5).
   * Some thinking-heavy models (e.g. cerebras/gpt-oss-120b on trivial prompts)
   * produce only thinking content without text output. This is informational —
   * the resolved text field contains a clear "(thinking content only - no text output)"
   * message to distinguish this from actual "no output".
   */
  thinkingOnly?: boolean;
  /**
   * Set when the child changed one of the operator's global git/gh config
   * files. Each line names the path and the role and says whether the snapshot
   * was put back (`spawn-operator-config.ts`).
   *
   * DISCLOSURE ONLY — the restore already happened, so this field never
   * changes `ok` and never feeds the adversarial or lens verdicts. It is not a
   * kill-classification field like `loopEvidence`/`tokenBudget`/`killCause`
   * and must not be treated as one. Both report shapes render it as
   * `VIOLATION:` lines — a batch member's violation has to surface as plainly
   * as a single dispatch's, or `dispatch_parallel` becomes the undisclosed path.
   */
  operatorConfig?: string[];
  /**
   * Reviewer gate-integrity events observed by the child-side fence. This is
   * evidence about the gate, not a review verdict or an infra-failure cause.
   */
  gateIntegrityEvents?: GateIntegrityEvent[];
}

/**
 * The dispatch outcome's classification vocabulary lives in
 * `dispatch-classification.ts` (§12 size cap) and is re-exported here so the one
 * import site for the dispatch contracts stays `./types.ts`.
 */
export {
  ADVERSARIAL_TRANSIENT_MAX_RETRIES,
  RATE_LIMIT_429_PATTERN,
  isRateLimit429Msg,
  isSpendCapMsg,
  parseRetryDelaySeconds,
} from "./dispatch-classification.ts";
export type {
  AdversarialVerdict,
  AdversarialVerdictStatus,
  DispatchFailureCause,
} from "./dispatch-classification.ts";
