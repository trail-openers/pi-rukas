/**
 * spawn-inflight — #951 in-flight tool-call tracking for the inactivity
 * watchdog.
 *
 * The #296 watchdog treats ANY stdout line as life, so a child whose last
 * event is a toolCall whose toolResult never arrives — a silent in-flight
 * bash (a full offline gate, a CI watch) — reads as a hang and is killed,
 * losing work in progress. Pi's JSONL has no tool_execution_start/end, so
 * the in-flight window is derived from the event shapes themselves: a
 * `toolCall` content block inside an assistant `message_end` OPENS a span,
 * and a `toolResult` message carrying the matching `toolCallId` CLOSES it
 * (whether or not the result is an error — an erroring tool is still a
 * result). Multiple concurrent toolCall blocks in one assistant turn are
 * each tracked, so one toolResult never closes a sibling's span (a boolean
 * would — exactly the early-fire shape #772's #543 notes warned about).
 * Top-level calls are still derived from message shapes; nested codemode
 * calls carry their own tool_execution_start/end events (#1032).
 *
 * The state is a per-spawn Set of open toolCall ids. It dies with the spawn
 * (a killed child never receives its toolResult, and a module-level map
 * would leak across children — the #772 lesson).
 */

import type { ChildProcess } from "node:child_process";
import type { BudgetProgressSteer } from "./budget-progress.ts";
import type { ChildProgress } from "./child-progress.ts";
import type { PiJsonEvent } from "./pi-event-shapes.ts";
import { type RunningState, ingestEvent, recordedDurationMs } from "./progress.ts";
import type { SkillReadGuard } from "./review-bounds.ts";
import type { CapSession } from "./spawn-caps.ts";
import type { DispatchSegments } from "./spawn-segments.ts";
import { willRetryAfter } from "./spawn-support.ts";
import { attachNewlineLineReader } from "./stdout-line-split.ts";
import { traceWarn } from "./trace.ts";

/** A span one event opens: the call's id, tool name and arguments. */
export interface SpanOpen {
  id: string;
  name: string;
  args: unknown;
}

/** The span edges of one event: the calls it opens, the call ids it closes. */
export interface SpanEdges {
  opens: SpanOpen[];
  closes: string[];
  /** The closed call's duration as Pi recorded it; absent when Pi sent none. */
  durationMs?: number;
}

const NO_EDGES: SpanEdges = { opens: [], closes: [] };

/**
 * The span edges one parsed child event carries. The single rule for what is
 * in flight, shared by `InFlightTools` and the progress tracker
 * (child-progress.ts) so the two cannot disagree about which calls run.
 */
export function spanEdges(event: PiJsonEvent): SpanEdges {
  // This open/delete covers BOTH call shapes: top-level calls, whose
  // flat events carry the same toolCallId as the toolCall block (so
  // the set/delete here is idempotent with the message-path close
  // below), and nested codemode calls (ctx.executeTool), whose
  // <callerId>/<n> ids never surface in a message. A span always
  // closes on its own tool_execution_end; an orphan dies with the
  // spawn.
  if (event.type === "tool_execution_start") {
    if (!event.toolCallId) return NO_EDGES;
    const open = { id: event.toolCallId, name: event.toolName ?? "unknown", args: event.args };
    return { opens: [open], closes: [] };
  }
  if (event.type === "tool_execution_end") return closeEdge(event.toolCallId, event.durationMs);
  const msg = event.message;
  if (!msg) return NO_EDGES;
  // A toolResult closes its span whether or not it is an error — a failed
  // tool that reported is no longer in flight. Pi stamps the same recorded
  // duration on it, so whichever close arrives first carries it.
  if (msg.role === "toolResult") return closeEdge(msg.toolCallId, msg.durationMs);
  // #1465 — only the assistant message_end opens spans. Pi's turn_end
  // re-carries the turn's assistant message AFTER its tool results, and
  // message_start / message_update carry it while it streams; opening on
  // those re-opened every completed call at turn end, so the set grew by
  // every call of every turn. An `error` / `aborted` message runs none of
  // its toolCalls (the agent loop returns before the tool batch), so its
  // blocks would never be closed either.
  if (event.type !== "message_end") return NO_EDGES;
  return assistantTurnEdges(msg);
}

function closeEdge(id: string | undefined, rawDurationMs: unknown): SpanEdges {
  if (!id) return NO_EDGES;
  const durationMs = recordedDurationMs(rawDurationMs);
  return { opens: [], closes: [id], ...(durationMs === undefined ? {} : { durationMs }) };
}

/**
 * The calls an assistant `message_end` opens — the message half of `spanEdges`,
 * split out because that function was carrying both the flat `tool_execution_*`
 * shapes and the message shapes, and `spawn.ts` has reached its size cap
 * (AGENTS.md §12). Same rule as before the split and one owner: **only** a
 * `message_end` whose role is `assistant` and whose turn was neither errored
 * nor aborted opens spans.
 */
function assistantTurnEdges(msg: NonNullable<PiJsonEvent["message"]>): SpanEdges {
  if (msg.stopReason === "error" || msg.stopReason === "aborted") return NO_EDGES;
  if (msg.role !== "assistant" || !msg.content) return NO_EDGES;
  const opens: SpanOpen[] = [];
  for (const block of msg.content) {
    if (block.type === "toolCall" && block.id) {
      opens.push({ id: block.id, name: block.name ?? "unknown", args: block.arguments });
    }
  }
  return { opens, closes: [] };
}

/** The per-spawn set of open toolCall ids. A toolCall block opens one; the
 * matching toolResult closes it. */
export class InFlightTools {
  private readonly open = new Map<string, string>();

  get size(): number {
    return this.open.size;
  }

  /** True when any toolCall has not yet received its toolResult. */
  get active(): boolean {
    return this.open.size > 0;
  }

  /** The tool names still open, for the kill report. */
  toolNames(): string[] {
    return [...this.open.values()];
  }

  /** Process one parsed child event against the in-flight state. */
  observe(event: PiJsonEvent): void {
    const { opens, closes } = spanEdges(event);
    // Set semantics: re-observing an id (a retried turn re-emitting
    // the same block) does not change the state.
    for (const o of opens) this.open.set(o.id, o.name);
    for (const id of closes) this.open.delete(id);
  }
}

/**
 * Stdout lines that are the child's rpc layer answering OUR stdin write, not
 * the agent doing anything: Pi acks every command with a `response` line and
 * reports the queued steer with `queue_update`, and it does both while the
 * agent is stuck inside a tool call. Counted as life, they let every steer
 * re-arm the watchdog: a review child hung in one bash call was steered by
 * the slow-run watch at 20 / 40 / 80 min (and by the PM in between), so the
 * 60-min tool-inactivity bound could first be met at 140 min.
 */
export function isStdinEcho(kind: string): boolean {
  return kind === "response" || kind === "queue_update";
}

/**
 * The stdout line handler, moved verbatim from spawn.ts (AGENTS.md §12
 * file-size limit; the comment-retention gate #948 enforces verbatim
 * moves). Processes one stdout line: resets activity tracking, parses the
 * JSONL event, streams into the running state, and advances the in-flight
 * tool state.
 */
export function createStdoutLineHandler(opts: {
  start: number;
  inFlightTools: InFlightTools;
  /** #1567 — the per-spawn progress tracker (child-progress.ts). */
  childProgress: ChildProgress;
  appendStderr: (s: string) => void;
  runningState: RunningState;
  /** The #543 F1/F6 cap session; owns the per-spawn observers and caps. */
  caps: CapSession;
  /**
   * #1991 — the budget-progress steer (budget-progress.ts), driven when an
   * assistant turn ends or tool-result usage advances the token tally. Inert
   * and cheap for a child with no bound armed, so the call site stays unconditional.
   */
  budgetProgress: BudgetProgressSteer;
  /** Live progress, including token-only tool-result events needed by the budget hook. */
  onProgress?: (snapshot: RunningState) => void;
  onRawEvent?: (event: PiJsonEvent) => void;
  onAgentEnd: (parsed: PiJsonEvent) => void;
  /**
   * #2782 — the dispatch's segment accumulator. Fed EVERY `agent_end`, the retrying
   * ones included: pi replays a retrying segment, so the last one alone is not the
   * dispatch's call set. `onAgentEnd` above stays the done-detection seam and keeps
   * skipping retry boundaries — the two must not be collapsed into one callback.
   */
  observeSegment?: DispatchSegments["observe"];
  /** Every `agent_settled`, for the child bound's cancel-vs-done bit. */
  onAgentSettled?: (parsed: PiJsonEvent) => void;
  /**
   * #1827 — the reviewer skill re-read guard, fed from the same hot path as the
   * cap observers. Absent (every non-reviewer role, or no driver-supplied skill
   * path) means the guard observes nothing and can neither steer nor kill.
   */
  skillRead?: SkillReadGuard;
}): (line: string) => {
  kind: string;
  agentEnd: PiJsonEvent | null;
  assistantMessageEnd: PiJsonEvent | null;
  /** #2943 — the parsed line, or null when the line was not JSON. */
  parsed: PiJsonEvent | null;
} {
  const {
    start,
    inFlightTools,
    childProgress,
    appendStderr,
    runningState,
    caps,
    budgetProgress,
    onProgress,
    onRawEvent,
    onAgentEnd,
    onAgentSettled,
    observeSegment,
    skillRead,
  } = opts;
  return (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return { kind: "", agentEnd: null, assistantMessageEnd: null, parsed: null };
    let kind = "unparsed stdout";
    let parsed: PiJsonEvent | null = null;
    try {
      parsed = JSON.parse(trimmed) as PiJsonEvent;
    } catch {
      appendStderr(`${trimmed}\n`);
      return { kind, agentEnd: null, assistantMessageEnd: null, parsed: null };
    }
    // Stream into the running state. ingestEvent returns true only when an
    // assistant turn completed (the right cadence to surface to the user).
    // #543 F1 — pass the full block list to the loop detector (ops-role
    // children are exempt: the cap session returns no observer for them).
    // #772 — the 5th argument feeds the success-keyed counter with the
    // toolResult events the streak observer never sees. Without it the
    // counter's only input is invisible in production: the session eagerly
    // builds the observer, but nothing routes the event stream to it
    // (the "second detector that silently does not fire" class — exactly
    // what the ticket's gap gate condemned).
    const tokensBefore = runningState.totalTokens;
    const assistantTurn = ingestEvent(
      runningState,
      parsed as Parameters<typeof ingestEvent>[1],
      start,
      caps.loopObserver,
      caps.toolResultObserver,
    );
    // Tool results carry usage too. A toolResult can therefore cross a token
    // ceiling without another assistant message_end; pace and abort on that
    // spend as well as on an assistant turn.
    const tokensChanged = runningState.totalTokens !== tokensBefore;
    if (assistantTurn || tokensChanged) {
      // #543 F6 — check the token budget whenever usage advances. There is
      // deliberately NO onMessageEnd() call here: the budget's grace window is
      // absolute from the trigger, because new work IS the violation (each
      // one costs tokens). Resetting it per turn made the kill unreachable for
      // exactly the chatty child the cap exists to stop.
      caps.tokenBudgetTracker?.check(Date.now());
    }
    // #1991 — the two advisories on this seam are mutually exclusive by
    // construction: the nudge stands down when a bound is armed (inside
    // `turnNudge`), and the progress steer is inert when none is. The turn
    // nudge remains assistant-turn-only; token usage does not invent a turn.
    if (assistantTurn) caps.turnNudge?.(runningState.turns);
    if (assistantTurn || tokensChanged) {
      // #3043 — the child's cumulative spend rides the same call so the steer can
      // pace on the tokens lever: the closest-to-its-limit lever gets the line, and
      // a seat burning 150k a turn hears "conclude" before the ceiling aborts it.
      budgetProgress.onAssistantTurn(runningState.turns, Date.now(), runningState.totalTokens);
      onProgress?.({ ...runningState, usage: { ...runningState.usage } });
    }
    // #839 — raw-event observer for the dispatch deck's live view. Fires
    // for EVERY parsed child event; the observer (dispatch-deck-live.ts)
    // keeps only assistant message_end blocks and toolResult messages.
    onRawEvent?.(parsed);
    // #951 — advance the in-flight tool state (toolCall opens, toolResult
    // closes). Runs on the SAME hot path where lastActivityAt resets, so the
    // watchdog's poll below sees the current set at every tick.
    inFlightTools.observe(parsed);
    // #1567 — record progress (child-progress.ts); the poll's no-progress arm reads it.
    childProgress.observe(parsed);
    // #1827 — count this child's reads of its OWN skill file. Observation only
    // here: the caller decides when the count becomes a steer and when it
    // becomes a kill, because only the caller holds the stdin handle, the steer
    // seam and the kill path.
    skillRead?.observe(parsed);
    // Retain only the two events collapseEvents actually reads (the latest
    // agent_end + the latest assistant message_end as fallback). Everything
    // else is already absorbed by ingestEvent into runningState above, and
    // dropping the rest keeps per-spawn memory bounded.
    // #2943 — the parsed event, so the caller can drive a per-event bound (the
    // repeated-message detector) on the SAME line the handler already parsed.
    // The two slots below are the collapse's own inputs and are filled whatever
    // the fold does.
    kind = parsed.type ?? "unknown event";
    let agentEnd: PiJsonEvent | null = null;
    let assistantMessageEnd: PiJsonEvent | null = null;
    if (parsed.type === "agent_end") {
      agentEnd = parsed;
      // #2782 — the call fold, on the same boundary as every other observer here: an
      // accumulator that throws is a broken observer, not a broken child, so the
      // stream keeps flowing and the trace names the fault. The two slots below are
      // the collapse's own inputs and are filled whatever the fold does.
      try {
        observeSegment?.(parsed);
      } catch (err) {
        traceWarn(`stdout pump: segment accumulator failed: ${String(err)}`);
      }
      // Not while the child is retrying — see `willRetryAfter`.
      if (!willRetryAfter(parsed)) onAgentEnd(parsed);
    } else if (parsed.type === "agent_settled") {
      onAgentSettled?.(parsed);
    } else if (
      parsed.type === "message_end" &&
      (parsed as { message?: { role?: string } }).message?.role === "assistant"
    ) {
      assistantMessageEnd = parsed;
    }
    return { kind, agentEnd, assistantMessageEnd, parsed };
  };
}

/**
 * #1827 — the stdout line pump for one child, moved out of `spawn.ts` for the
 * §12 size cap (spawn.ts sits at the limit and the reviewer bounds had to add
 * lines somewhere).
 *
 * The body is the same one spawn ran: count the line, run it through
 * `createStdoutLineHandler`, ignore our own steered-stdin echo, and record what
 * the handler saw. The one addition is the reviewer-bounds hook, and it is
 * wrapped in a try/catch that spawn did not have: this is the hot path of a
 * live child, so a bound that throws must not take the handler — and with it
 * the child's entire event stream, activity tracking and every watchdog that
 * reads it — down. A broken cap becomes a traced line and a child that its
 * ordinary timeouts still end.
 */
export function attachStdoutLinePump(opts: {
  child: ChildProcess;
  handler: (line: string) => {
    kind: string;
    agentEnd: PiJsonEvent | null;
    assistantMessageEnd: PiJsonEvent | null;
    parsed: PiJsonEvent | null;
  };
  /** Called with every non-echo line's outcome; must not throw (it is ours). */
  onLine: (res: {
    kind: string;
    agentEnd: PiJsonEvent | null;
    assistantMessageEnd: PiJsonEvent | null;
    parsed: PiJsonEvent | null;
  }) => void;
  /** Passed through to the reader; see `attachNewlineLineReader`. */
  witness?: (bytes: number) => void;
  /** Passed through to the reader; see `attachNewlineLineReader`. */
  onEnd?: () => void;
}): {
  lines: () => number;
  /** The instant the last non-echo line arrived — the inactivity poll's clock. */
  lastActivityAt: () => number;
  /**
   * The SHAPE of the silence, so a kill can be attributed rather than merely
   * tuned: `linesSeen: 0` is a provider stall or auth failure, not a hang.
   * Full reasoning in test-kill-attribution.ts.
   */
  lastActivityKind: () => string;
  /**
   * #951 — the one seam that lets a tool-inactivity kill name the tools it found
   * in flight. The pump owns the shape (it is the only writer from the stream),
   * so the poll's kill and the stream's last line can never disagree about which
   * silence the report names.
   */
  setActivityKind: (kind: string) => void;
  close: () => void;
} {
  let lines = 0;
  let lastActivityAt = Date.now();
  let lastActivityKind = "nothing yet";
  // #2783 — the line rule is `stdout-line-split.ts`'s, not `readline`'s: bun's `readline` also ends
  // a line at U+2028, U+2029 and U+0085, all three legal raw inside a JSON string, so a child that
  // printed the file contents it read had its `agent_end` torn in two and its spawn sat to the bound
  // with the answer already in hand. The reader's bound holds the UNTERMINATED remainder, so a child
  // that never writes a newline cannot grow the parent.
  // `child.stdout` is null before the stdio pipes are up, and the reader tolerates that: a child
  // without one simply never pumps, the same shape the readline interface had.
  const reader = attachNewlineLineReader(
    opts.child.stdout as NodeJS.ReadableStream | null | undefined,
    (line) => {
      lines += 1;
      const res = opts.handler(line);
      // Our own steer acked back — not life, and not a bound's business.
      if (isStdinEcho(res.kind)) return;
      // The clock resets on any line the child itself produced, parseable or not —
      // which is what makes the watchdog a SILENCE detector rather than a parser.
      lastActivityAt = Date.now();
      if (res.kind) lastActivityKind = res.kind;
      try {
        opts.onLine(res);
      } catch (err) {
        // The one caller of this pump feeds the reviewer bounds. A bound that
        // throws is a broken cap, not a broken child: the stream keeps flowing,
        // the watchdogs keep their notion of life, and the trace names the fault.
        traceWarn(`stdout pump: observer failed: ${String(err)}`);
      }
    },
    { witness: opts.witness, onEnd: opts.onEnd },
  );
  return {
    lines: () => lines,
    lastActivityAt: () => lastActivityAt,
    lastActivityKind: () => lastActivityKind,
    setActivityKind: (kind: string) => {
      lastActivityKind = kind;
    },
    // #1827 round 2 — `close` is called from the spawn's `finally`. It is not strictly required for
    // a child that exits cleanly (its stdout ends and the reader's own `end` handles fire), but a
    // child that lingers after `exit` — a grandchild holding the pipe — otherwise keeps the reader
    // and its callback alive past the spawn that made them.
    close: () => reader.close(),
  };
}
