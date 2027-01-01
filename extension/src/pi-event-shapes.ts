/**
 * Type-only shapes for the child-Pi spawn contract: `spawnSpecialist`'s
 * options object and the `--mode rpc` JSONL event/message shapes it parses.
 *
 * Zero runtime logic lives here — pure `interface` declarations, erased at
 * compile time. Split out of spawn.ts (#171) so the load-bearing spawn +
 * parsing logic isn't buried under type definitions. The Pi event shape
 * itself (Pi 0.75.3) is pinned and verified by `test-pi-shape-live.ts` (#7);
 * see spawn.ts's module header for the full contract description.
 */

import type { RunningState } from "./progress.ts";
import type { WriteFenceOpt } from "./types.ts";

import type { SteerDelivery } from "./dispatch-steer.ts";
import type { StallFired } from "./request-stall-policy.ts";

export interface SpawnOptions extends WriteFenceOpt {
  /**
   * Hard cap on child wall-clock. Defaults to an operator's
   * `PI_ENSEMBLE_SPAWN_TIMEOUT_MS`, else none (#2759): liveness
   * (`inactivityTimeoutMs`, `toolInactivityTimeoutMs`) is what ends a stalled
   * model API call, so the parent's `await once(child, "exit")` still resolves.
   *
   * NOT a PM-callable knob. No agent-facing dispatch tool schema exposes
   * `timeoutMs` — verified across dispatch_specialist, dispatch_parallel,
   * dispatch_lens_review, adversarial_loop. This field exists for internal
   * callers (currently unused in production) and for smoke tests that
   * deliberately use short timeouts to exercise cancel/timeout paths
   * (e.g. test-cancel.ts uses 2s to assert SIGTERM behaviour).
   *
   * Operator/CI override: `PI_ENSEMBLE_SPAWN_TIMEOUT_MS` env var. Not
   * settable by the agent (PM cannot set env vars at runtime).
   */
  timeoutMs?: number;
  /**
   * #1560 — the per-child run bound (spawn-child-bound.ts): a wrap-up steer
   * at this many ms, the kill (or done-ending) a grace period later. Set by
   * the /work driver per step; absent means no bound beyond `timeoutMs`.
   */
  childBoundMs?: number;
  /** Optional per-child tool-call ceiling. At the cap the child is told to
   * report; after a bounded number of further assistant turns it is ended. */
  toolCallCap?: number;
  /** Alias accepted by internal callers that use the dispatch parameter name. */
  maxToolCalls?: number;
  /** Further assistant turns allowed after the tool-call cap before ending. */
  toolCallCapGraceTurns?: number;
  /**
   * #1991 — the child's own turn bound, in assistant turns. It does NOT stop
   * the child (the caller's `signal`/`AbortController` does that, as `lean`'s
   * `armBudget` already does); it is the denominator the budget-progress steer
   * reports against, so the child can see "turn 20 of 40" and close out before
   * something else ends it. Absent or `<= 0` = no turns lever.
   */
  budgetTurns?: number;
  /**
   * #3043 — the child's own cumulative-token bound — the same number `armBudget`'s
   * tokens lever aborts at, handed here by the dispatching step (`BudgetOpts.budgetTokens`).
   * Like `budgetTurns` it does NOT stop the child (the caller's `signal` does); it is the
   * denominator the budget-progress steer reports against, so a seat that burns ~150k a
   * turn sees "90M of 60M tokens"-style position and closes out before the abort lands.
   * Absent or `<= 0` = no tokens lever.
   */
  budgetTokens?: number;
  /**
   * #1991 — false stands the budget-progress steer off for one child that the
   * caller already paces some other way (a deck-steered driver child). Absent
   * means ON: a child with a bound armed is paced by default, which is the
   * point of #1991, and the flag is therefore never what arms the steer.
   */
  budgetProgress?: boolean;
  /**
   * #1991 — the registry id to deliver the progress steer through when the
   * caller has no `onSteer` of its own but DID register a child handle under
   * this id (a lens child's deck key). Goes through `steerChild`, so the
   * lifecycle line still carries the source tag.
   */
  budgetSteerDeckKey?: string;
  /**
   * #1827 — the driver-supplied path to THIS child's own skill (`SKILL.md`
   * inside it), so the reviewer skill re-read cap counts only reads of that
   * file. Set by `runLensChild` (its `skillPath`) and by the adversarial
   * reviewer's phase. Absent = no re-read cap: a child with no skill of its own
   * cannot be counted against one, and a path guessed here would stop a child
   * for reads the review never asked for.
   */
  reviewSkillPath?: string;
  /**
   * #1827 ordering — a getter the CALLER supplies for the slow-run watch, which
   * lives outside the spawn (in `watchSlowDispatch`) and therefore cannot read
   * the spawn's own `boundArmed` flag. `spawnSpecialistInner` reads the same
   * closure both ways, so the two views cannot disagree. Absent = the watch
   * always steers, which is today's behaviour for every non-bounded caller.
   */
  boundArmed?: () => boolean;
  /**
   * #1827 ordering — the matching WRITER of `boundArmed`: `spawnSpecialistInner`
   * calls it the first time one of its killing bounds arms (the reviewer skill
   * re-read kill, the post-verdict stop), so a caller whose slow-run watch sits
   * outside the spawn can stand its advisory steer down for the same child.
   */
  onBoundArmed?: () => void;
  /**
   * #1827 round 4 — OPT IN to the post-verdict stop (review-bounds.ts
   * `createVerdictStop`). The stop ends the child the moment its reply closes on
   * a `VERDICT:` marker, and freezes the accumulated reply as the result.
   *
   * Role alone cannot decide this. `adversarial-developer` is spawned by two
   * callers with two DIFFERENT verdict protocols: the adversarial review loop
   * (`adversarial-phase.ts`, values from `VERDICT_STATUSES`) and the plan gap
   * gate (`plan-gaps.ts` / `plan-gate-prompt.ts`, whose line is
   * `VERDICT: READY | NEEDS_ITERATION`). A stop keyed on the role alone would
   * read the gate's `VERDICT:` line with the review enum's reader — and a child
   * ended at a marker from a protocol it never agreed to is a review that was
   * silently cut short. So the caller that wants the stop says so here, and
   * `createReviewBounds` builds it only for `adversarial-developer` AND only
   * when this flag is set. The re-read cap stays role-keyed: it counts reads of
   * the skill the dispatch named, which is the same fact for either protocol.
   */
  verdictStop?: true;
  /**
   * #2969 — this child is a REVIEWER although its `spec.role` is not one of the
   * reviewer roles. Set by the one caller that dispatches a reviewer under a worker
   * role: the lean direct proof reviewer, which must run as `developer` to write its
   * proof checks in the scratch tree.
   *
   * It arms the ONE bound a seat needs and its role does not give it — the
   * repeated-message bound (#2943), whose wanderer shape is on record against this
   * seat. It is deliberately NOT a role alias: a registered role would be a new
   * `agents.json` gate-file entry, and widening the reviewer role list would bound every
   * developer child, which shares the role legitimately. Nor does it make the
   * child a reviewer to the role-keyed seams — the skill re-read cap, the post-verdict
   * stop, the operator-config guard and the reviewer tree isolation all keep asking
   * `isReviewerRole(spec.role)`, so the seat keeps writing its checks and never has a
   * `VERDICT:` protocol imposed on it. One predicate reads it: `isBoundedReviewerSeat`.
   */
  reviewerSeat?: true;
  /**
   * #2660 — the grace between the child's wrap-up steer and its kill, ms. Absent means
   * the configured `childBoundGraceMs()`. A step whose bound was derived from the run's
   * deadline passes what the deadline still owns, so the kill lands inside deadline plus
   * the handoff allowance instead of a full grace past it. Callers that bound through the
   * cycle clock leave this unset: that clamp already shortens `bound + grace` together.
   */
  childBoundGraceMs?: number;
  /**
   * Pi's tool-execute AbortSignal — fires when the user hits Esc to cancel
   * the running tool. We listen on this and kill the child with SIGTERM so
   * cancellation actually propagates instead of leaving Pi stuck.
   */
  signal?: AbortSignal;
  /**
   * Headless S4 (#1024): give the child its own process group, so an abort
   * reaches its grandchildren (spawn-kill.ts). Interactive spawns leave this
   * unset: the child stays in the terminal's group and Ctrl-C reaches it.
   */
  processGroup?: boolean;
  /**
   * #1666 — true for a child of a headless /work cycle (set by the cycle's
   * dispatch wrapper from DriverContext.headless). The child runs under the
   * trust marker, exactly as an interactive /work child does, and gets no
   * broker socket. Never set outside a driver cycle; PI_ENSEMBLE_STRICT_PERMISSIONS=1
   * overrides it (spawn-permission.ts).
   */
  workCycleTrust?: boolean;
  /** Whether Python in the child imports from its worktree (the fence root, or cwd when unfenced). */
  importsFromCwd?: boolean;
  /**
   * Group children from the same dispatch_parallel call under a shared id so
   * their session files sort together on disk.
   */
  runId?: string;
  /** Parent session directory used to resolve forge_read repository slugs. */
  sessionRepoRoot?: string;
  /** Sequence number within a parallel batch (helps disambiguate identical roles). */
  seq?: number;
  /**
   * Extra Pi CLI flags to insert before the positional prompt. Used by
   * specialised dispatchers (e.g. lens review pinning a specific --skill).
   */
  extraArgs?: readonly string[];
  /**
   * Optional tag appended to the transcript filename (e.g. "security",
   * "performance"). Distinguishes children sharing the same role within a
   * single parallel batch.
   */
  tag?: string;
  /**
   * Live-progress callback. Fires every time the child emits a `message_end`
   * event with `role: "assistant"` — i.e. once per turn completion. The
   * snapshot is a defensive copy; safe to mutate downstream.
   */
  onProgress?: (snapshot: RunningState) => void;
  /**
   * #2644 — the caller's stall lever: how long THIS child's stream may go quiet
   * before the caller aborts it (it owns the `AbortController`), and the reader of
   * whether a tool call of the child is in flight. A tool in flight is a silent
   * bash, not a hung request, and the reader is what keeps the two apart — the
   * spawn cannot answer it on the caller's behalf because the caller is the one
   * that armed the abort. Set only by `lean`'s budget arm.
   */
  stall?: {
    /** The window the caller armed, in whole minutes — what a verdict prints, and the threshold a
     *  caller that carries no `windowMs` is enforced at. */
    windowMinutes: number;
    /** The enforced threshold, ms. The step freezes it from the derived window, so a clamped
     *  sub-minute window is enforced as what it is and not as the whole minute above; a sibling
     *  child handed only the minutes (a lens, the adversarial reviewer) leaves this unset. */
    windowMs?: number;
    /** The reader of this child's stream — the spawn supplies the stream's own stamp. */
    silence: () => { sinceMs: number; toolInFlight: boolean };
    /** The step freezes the verdict of its own budget here, so a stall breach is one-shot and
     *  shared with the turns / tokens levers (`fireStall` in `lean/step-budget.ts`). The poll calls
     *  it on its own tick, having already read the stream; a caller that forwards only the window
     *  (a lens child, the adversarial reviewer) has no hook, and the named kill cause is the whole
     *  record of its child's ending. */
    fire?: (b: StallFired) => void;
  };
  /**
   * Stdin-handle callback (#153). Fires once after the child process has
   * been spawned and its stdio attached, BEFORE the initial prompt is
   * written. Callers use this to register the stdin handle in a registry
   * (e.g., async-jobs's `childHandles` map) so dispatch_steer can write
   * `{ type: "steer", message }` RPC commands later.
   *
   * The handle's lifetime is the child's lifetime. spawnSpecialist closes
   * stdin on agent_end (done-detection) or process exit; downstream code
   * MUST handle EPIPE / closed-stream errors gracefully.
   *
   * The `child` parameter is REQUIRED rather than optional: an optional one is
   * satisfied by a callback that simply drops it, and the registry that maps a
   * dispatch id to the process it launched then stays empty — a kill of that id
   * reports success over a running child. Required, a producer that stops
   * passing the handle is a type error at the call site.
   */
  onStdin?: (
    stdin: import("node:stream").Writable,
    child: import("node:child_process").ChildProcess,
  ) => void;
  /**
   * #543 F2/F6 — steer callback for driver-owned caps. Called with the steer
   * message and source tag when the token budget (F6) — or, in the future, the
   * loop-detector (F1) — needs to nudge a running child. spawn writes the
   * `{type:"steer",message}` RPC envelope directly (no jobId lookup needed) and
   * emits the lifecycle 'steered' entry tagged with `source`.
   *
   * `dispatchCore` wires this to the job's `jobId` so the steer reaches the
   * right child in the scrollback; direct callers (lens/adversarial) omit it
   * and the steer is skipped. Nothing arms a budget by default any more
   * (#1642 removed the last built-in), so for those callers it is a no-op.
   * The absence is not merely the loss of the courtesy steer: the budget
   * tracker is built only when `onSteer` is present (see `CapSessionOpts` in
   * `spawn-caps.ts`), so even an operator-armed
   * `PI_ENSEMBLE_TOKEN_BUDGET_<ROLE>` does nothing for a caller that omits
   * this — no steer *and* no kill.
   *
   * `SteerDelivery` is deliberately wider than the old `=> void`: a caller that
   * can answer whether the line reached the child (`dispatchCore` returns
   * `steerChild(…).delivered`) lets the #1991 progress steer leave its stage
   * open and retry; a caller that returns nothing is read as "delivered".
   */
  onSteer?: SteerDelivery;
  /**
   * #839 — raw-event observer for the dispatch deck's live view (epic #833
   * G5). Invoked from spawn.ts's stdout line handler for EVERY parsed child
   * event (assistant `message_end` blocks and `toolResult` messages in
   * practice; everything else is dropped inside the observer). The event is
   * the raw parsed shape (no `ProgressEvent` narrowing) so spawn does not
   * have to re-type its own line handler. The observer must be cheap and
   * non-throwing — it runs on the hot event path.
   */
  onRawEvent?: (event: PiJsonEvent) => void;
}

// Pi event shape (Pi 0.75.3) — emitted by `--mode rpc` to stdout as JSONL.
// The canonical assembled answer is at agent_end.messages[]; usage stats
// come from message_end.message.usage on assistant messages.
export interface PiContentBlock {
  type: "text" | "thinking" | "toolCall" | string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  /**
   * Pi's record of how large `arguments` was when it dropped the value for size
   * (`nested-tool-calls`, pi-ai's `NestedToolCalls`): the size of content the child
   * asked for, where `arguments` itself is absent. The segment accumulator charges
   * that size to its retention budget, so a stream of dropped-argument calls cannot
   * reach the byte ceiling by carrying nothing.
   */
  argumentsBytes?: unknown;
}
export interface PiUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** `totalFromProvider` (Pi >= 1.5) is true when `total` is the provider's billed figure
   * rather than the catalog estimate; absent on older Pi. */
  cost?: { total?: number; totalFromProvider?: boolean };
}
export interface PiMessage {
  /**
   * The three message roles Pi emits: assistant turns, user turns (prompts
   * and tool-result-bearing messages per Anthropic's shape), and the
   * `toolResult` role Pi uses for tool results as their OWN message (carrying
   * `toolName`, `toolCallId` and `isError` — see pi-ai's `ToolResultMessage`).
   * The version tolerance for any OTHER role an operator's Pi version might
   * emit lives at the JSON.parse cast in spawn.ts (`parsed` is cast from
   * plain parsed JSON), not here; the consumers (progress.ts,
   * dispatch-deck-live.ts) narrow with equality checks
   * (`=== "toolResult"` / `=== "assistant"`).
   */
  role: "user" | "assistant" | "toolResult";
  /** #839 — stamped on `toolResult` messages (pi-ai `ToolResultMessage`). */
  toolName?: string;
  /** #839 — stamped on `toolResult` messages (pi-ai `ToolResultMessage`). */
  toolCallId?: string;
  /** #839 — stamped on `toolResult` messages (pi-ai `ToolResultMessage`). */
  isError?: boolean;
  /**
   * #1756 round 2 — stamped on `toolResult` messages by pi-agent-core's
   * `createToolResultMessage` from the tool's own `result.details`, i.e.
   * whatever an extension put there. Typed `unknown` deliberately: Pi declares
   * no schema for it, so the only consumer (the plan reader) treats a shape it
   * cannot read as no echo at all.
   */
  details?: unknown;
  /** Pi (>= 1.1.0) stamps this on `toolResult` messages; read through `recordedDurationMs`. */
  durationMs?: unknown;
  /**
   * Calls this tool made to OTHER tools (a codemode script's bridge calls),
   * stamped on the parent's `toolResult` by Pi's nested-call recorder
   * (`nested-tool-calls.js`, pi-ai's `NestedToolCalls`). Pi keeps it for the
   * session record and does not send it to the model, so it is invisible to
   * every assistant-content reader: the ONLY record that a nested call happened
   * at all. `collapseEvents` credits the two lean companion names from here
   * (spawn-collapse-events.ts).
   *
   * Declared structurally rather than imported from Pi: the pi-ai types are not
   * a dependency of this project's type-check, and the shape is pinned here the
   * way the rest of this file's shapes are — by `test-pi-shape-live.ts` when the
   * pin moves.
   * `arguments` is absent when Pi dropped it past its per-call/total size bound
   * (`argumentsBytes` then carries the size), and `status` is `"unfinished"` for
   * a call still running when the calling tool ended.
   */
  nestedCalls?: {
    calls: Array<{
      id: string;
      name: string;
      arguments?: unknown;
      argumentsBytes?: number;
      status: "ok" | "error" | "unfinished";
      durationMs?: number;
      error?: string;
    }>;
    /** False when calls were dropped, arguments omitted, or calls had not finished. */
    complete: boolean;
  };
  content?: PiContentBlock[];
  toolResults?: unknown[];
  usage?: PiUsage;
  model?: string;
  provider?: string;
  api?: string;
  stopReason?: string;
  /**
   * Set by pi-ai providers when a request fails (timeout, transport, etc) —
   * see openai-completions.js:324-325, anthropic.js:522-523. Pi emits the
   * failed turn as a synthetic assistant message with `stopReason: "error"`,
   * empty content, and this field populated.
   */
  errorMessage?: string;
}
export interface PiJsonEvent {
  type?: string;
  messages?: PiMessage[];
  message?: PiMessage;
  /**
   * Pi stamps this on `agent_end` when it is about to retry a transient
   * provider failure itself (3 attempts, 2s/4s/8s backoff). The parent must not
   * close the child's stdin while it is set — doing so ends the process at the
   * moment it was about to recover. See `willRetryAfter` in spawn.ts.
   */
  willRetry?: boolean;
  /**
   * Pi (>= 1.1.0) stamps this on `agent_settled`: true when the run ended
   * because it was aborted, false when it finished. Read through
   * `settledAborted` (spawn-child-bound.ts), never directly.
   */
  aborted?: boolean;
  /**
   * Present on `tool_execution_start` / `tool_execution_end` / `tool_execution_update`
   * events (flat events, not message-bearing). The unique id of the tool call —
   * for nested (codemode) calls the id is `<callerId>/<n>`.
   */
  toolCallId?: string;
  /** Present on `tool_execution_*` events — the tool name being executed. */
  toolName?: string;
  /** Present on `tool_execution_start` / `tool_execution_update` — the call's arguments. */
  args?: unknown;
  /** Present on `tool_execution_update` — the call's output so far. */
  partialResult?: unknown;
  /**
   * Present on `tool_execution_*` events when the call is nested (made by a
   * tool via `ctx.executeTool()`, e.g. a codemode script). Identifies the
   * parent tool call that issued it. All of these flat fields (toolCallId,
   * toolName, args, parentToolCallId, result, isError) are set only on flat
   * `tool_execution_*` events — read them only after checking `event.type`
   * (message-level ids live on `message`).
   */
  parentToolCallId?: string;
  /** Present on `tool_execution_end` — the tool's result payload. */
  result?: unknown;
  /** Present on `tool_execution_end` — true when the tool reported an error. */
  isError?: boolean;
  /**
   * Pi (>= 1.1.0) stamps this on `tool_execution_end`: the ms the tool's
   * execution took. Read through `recordedDurationMs` (progress.ts).
   */
  durationMs?: unknown;
}

export interface ExtensionPackageJson {
  name?: string;
  pi?: {
    extensions?: string[];
  };
}
