/**
 * Report-formatting helpers for async dispatch jobs — pure functions, no
 * ExtensionAPI coupling. Renders the bounded single/failure/batch reports
 * that async-jobs.ts pushes back to the parent agent via
 * `pi.sendUserMessage(report, { deliverAs: "steer" })`.
 */
import { gateIntegrityReport } from "./gate-integrity.ts";
import { formatPlanChildDurationFailure } from "./plan-child-timing.ts";
import { reportRefusalCommand } from "./refusal-loop-detector.ts";
import { isReviewerRole } from "./review-bounds.ts";
import {
  hasResourceExhaustion,
  resourceExhaustionReportSuffix,
} from "./reviewer-resource-failures.ts";
import { endedAtVerdictStop } from "./spawn-review-bounds.ts";
import { type DispatchResult, isRateLimit429Msg } from "./types.ts";
import { classifyFailureCause } from "./work-driver-failure-taxonomy.ts";

export function totalTokens(result: DispatchResult): number {
  const u = result.usage;
  if (!u) return 0;
  return (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
}

/**
 * #1541 review: the one clamp both background-launch surfaces share — the
 * launch notice's quoted subject and the result's `details` identifier print
 * the caller's string, and neither needs more than the first 80 characters to
 * identify a run. Lives here (rather than in plan-tool.ts, which the research
 * tool used to import it from) because it belongs to the report/notice layer
 * both tools share, not to either tool: a tool-to-tool import is the kind of
 * coupling that turns one tool's refactor into the other's build break.
 */
export function noticeSubject(text: string): string {
  return text.slice(0, 80);
}

export function fmtElapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}m${s.toString().padStart(2, "0")}s`;
}

/** "12.3k" / "1.2M" / "456" — bounded to 4-5 chars regardless of input size. */
export function fmtTokens(n: number | undefined): string {
  if (!n || n <= 0) return "0";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

/**
 * "12.3k tokens · cerebras/zai-glm-4.7" — the in-context observables we
 * actually care about: how much context this run consumed and which model
 * produced it. Cost is omitted; for users on flat-rate plans (e.g. Cerebras
 * Coder) it's just noise, and per-token billing users can derive their own
 * cost from the token count if needed.
 */
export function fmtUsage(result: {
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  model?: string;
  provider?: string;
}): string {
  const u = result.usage;
  const totalTokens = u ? u.input + u.output + u.cacheRead + u.cacheWrite : 0;
  const tokens = totalTokens > 0 ? ` · ${fmtTokens(totalTokens)} tokens` : "";
  const modelTag = result.model
    ? ` · ${result.provider ? `${result.provider}/` : ""}${result.model}`
    : "";
  return `${tokens}${modelTag}`;
}

/**
 * Bounded report. The body is the child's final assistant text (same bytes
 * sync dispatch would have returned). The header is ~100 chars. NEVER includes
 * raw transcript content.
 */
/**
 * How a dispatch ended, in one place.
 *
 * Both report shapes need this and only the single-job one had it: the batch
 * report rendered `text || "(no output)"`, so a child killed by a 429 after 41
 * tool calls was announced as `fail (exit 0) · 1 turns · (no output)`. A PM read
 * that, concluded "a dispatch failure, not a research failure", and re-dispatched
 * with tighter prompts — a rate limit misdiagnosed as a prompting problem, and
 * ~136k characters of gathered research thrown away.
 */
/**
 * Report-facing wording for a 429, keyed off the shared classification.
 *
 * The taxonomy's own `failureCauseReason` is phrased for the driver, which is
 * about to act ("waiting it out and resuming"). Here the child is already dead,
 * so the wording differs — but the *judgment* is the same function, so the two
 * can never disagree about whether a wait would have helped.
 */
function rateLimitHeadline(cls: { cause: string; waitMs?: number }): string {
  switch (cls.cause) {
    case "rate-limited:burst":
      return `rate-limited: 429 — provider asked for a ${Math.round((cls.waitMs ?? 0) / 1000)}s wait`;
    case "rate-limited:quota-window":
      return `rate-limited: 429 — a ~${Math.round((cls.waitMs ?? 0) / 3600000)}h quota window, so retrying now cannot help`;
    case "rate-limited:quota-terminal":
      return "rate-limited: 429 — provider spend cap, waiting cannot help";
    default:
      return "rate-limited: 429 — no retry delay stated";
  }
}

/**
 * `· 41 tool calls` when the child worked but the replay lost it.
 *
 * Only rendered for a failed child, and only when the replay carried none:
 * that is precisely the case where the report otherwise implies nothing
 * happened. A successful child's activity is already evident from its output.
 */
export function fmtObservedWork(result: DispatchResult): string {
  if (result.ok || !result.observedToolCalls) return "";
  return ` · ${result.observedToolCalls} tool calls before it died`;
}

/** The parent-owned evidence for a refusal-loop stop, never the child's narrative. */
export function refusalLoopBody(
  result: Pick<DispatchResult, "killCause" | "loopEvidence">,
): string | undefined {
  if (result.killCause !== "refusal-loop") return undefined;
  const evidence = result.loopEvidence;
  const command = reportRefusalCommand(
    evidence?.command || evidence?.fingerprint || evidence?.tool || "unknown",
  );
  const tool = reportRefusalCommand(evidence?.tool || "tool");
  const count = evidence?.count === undefined ? "unknown" : String(evidence.count);
  return `Harness evidence: ${count} guard-refused ${tool} call(s); untrusted command data: ${command}`;
}

export function describeOutcome(result: DispatchResult): {
  status: string;
  bodyPrefix: string | null;
} {
  // #309 — killCause wins over errorStop. A self-kill is never reported
  // as a provider error.
  if (result.killCause === "timeout") {
    return {
      status: `FAILED (self-killed: wall-clock timeout, ${result.killBudgetMs ? `${Math.round(result.killBudgetMs / 1000)}s` : "budget exceeded"})`,
      bodyPrefix: null,
    };
  }
  if (result.killCause === "inactivity") {
    return { status: "FAILED (self-killed: inactivity watchdog)", bodyPrefix: null };
  }
  // #951 — a distinct headline from the model-silence watchdog: this child
  // had a tool call in flight when it went silent (the tool bound fired), so
  // the operator can tell a silent model from a silent tool.
  if (result.killCause === "tool-inactivity") {
    return { status: "FAILED (self-killed: tool-inactivity watchdog)", bodyPrefix: null };
  }
  if (result.killCause === "abort") {
    return { status: "FAILED (cancelled: abort signal)", bodyPrefix: null };
  }
  // #543 — the F1/F6 cap kills are self-inflicted, reported distinctly from a
  // provider failure (the same five-way ordering the timeout/inactivity/abort
  // kills follow). A looped/budgeted child was killed BY the harness, so the
  // headline must not read as a provider fault or a bad prompt.
  // #772 — a success-keyed loop kill gets its own wording: "repeated an
  // already-successful command" is a different incident than "repeated the
  // same tool call" (the #753 shape — a green test re-issued with identical
  // output), and reporting it generically sends the operator after the wrong
  // cause.
  if (result.killCause === "loop") {
    if (result.loopEvidence?.kind === "success") {
      return {
        status: `FAILED (self-killed: repeated an already-successful command — ${result.loopEvidence.tool} × ${result.loopEvidence.count})`,
        bodyPrefix: null,
      };
    }
    return {
      status: "FAILED (self-killed: loop detected)",
      bodyPrefix: null,
    };
  }
  if (result.killCause === "refusal-loop") {
    const evidence = result.loopEvidence;
    const command = reportRefusalCommand(
      evidence?.command || evidence?.fingerprint || evidence?.tool || "unknown",
    );
    return {
      status: `FAILED (self-killed: refusal-loop — ${evidence?.count === undefined ? "unknown" : String(evidence.count)} refused ${command})`,
      bodyPrefix: null,
    };
  }
  if (result.killCause === "token-budget") {
    return { status: "FAILED (self-killed: token budget crossed)", bodyPrefix: null };
  }
  if (result.killCause === "no-progress") {
    return {
      status: "FAILED (self-killed: no progress past PI_ENSEMBLE_PROGRESS_SILENCE_MS)",
      bodyPrefix: null,
    };
  }
  // #754 — the plan step's own bound expired. Distinct from the generic
  // wall-clock timeout headline: the bound is on planning, not on the work.
  if (result.killCause === "plan-timeout") {
    return {
      status: `FAILED (self-killed: plan-step wall-clock bound, ${result.killBudgetMs ? `${Math.round(result.killBudgetMs / 60_000)}min` : "budget exceeded"})`,
      bodyPrefix: null,
    };
  }
  // #1827 — the reviewer skill re-read cap. Its own headline, not the loop
  // detector's: "repeated the same tool call" is false for this shape (the
  // child alternated read/cat/grep, which is exactly why no fingerprint
  // repeated) and would send the operator to the loop knobs.
  if (result.killCause === "review-skill-reread") {
    return {
      status:
        "FAILED (self-killed: re-read its own skill file past PI_ENSEMBLE_REVIEW_SKILL_READS)",
      bodyPrefix: null,
    };
  }
  // #1827 — NOT a failure, and it never reaches this branch: a post-verdict
  // stop sets no `killCause` at all (it is recorded as `reviewStopReason`), so
  // the reviewer that wrote its verdict and was stopped before the tail reads
  // as the `finished` result it is. `describeOutcome` therefore has no
  // post-verdict case to maintain — a cause in this list is a failure or a cap
  // by definition, and this shape is neither.
  if (result.errorStop && isRateLimit429Msg(result.errorStop.message)) {
    // #366's distinction, not a second one. A per-minute token bucket and a
    // 24-hour quota exhaustion arrive as the same status code and differ only
    // in the delay they state. This branch used to say "retrying cannot help"
    // for both, which is true of the quota and precisely backwards for the
    // burst — there, waiting the stated delay is the whole remedy.
    const cls = classifyFailureCause({
      kind: "dispatch-failed-provider",
      providerMessage: result.errorStop.message,
    });
    return {
      status: `FAILED (${rateLimitHeadline(cls)})`,
      bodyPrefix: result.errorStop.message
        ? `Provider request error: ${result.errorStop.message}`
        : "Provider request error: 429 retry delay requested",
    };
  }
  if (result.errorStop) {
    return {
      status: "FAILED-PROVIDER-ERROR",
      bodyPrefix: result.errorStop.message
        ? `Provider request error: ${result.errorStop.message}`
        : "Provider request error: (no error message captured from pi-ai)",
    };
  }
  if (result.ok) {
    // #1827 round 2 — the clean post-verdict end has a reader: the stop sets
    // no `killCause` (it rides on `reviewStopReason`), so without this branch
    // it would fall through to the plain `finished` headline and an operator
    // could not tell a reviewer stopped at its verdict from one that ran its
    // natural tail. Still NOT a failure — and it is checked after every kill
    // cause above, so a cause another pass named always outranks it.
    return {
      status: endedAtVerdictStop(result) ? "finished (stopped after its verdict)" : "finished",
      bodyPrefix: null,
    };
  }
  return { status: `FAILED (exit ${result.exitCode ?? "?"})`, bodyPrefix: null };
}

/**
 * #546 — mid-stream truncation of a long dispatch.
 *
 * Three subagents died mid-stream during the #543/#544 session (a 95-min
 * silent reviewer, a 159-turn fix developer, a 231-turn lens-mediums fix
 * developer). Each ended exit 0 whose final assistant text was a
 * tool-narration line — "Now editing the file…" — so the report read like
 * partial success and recovery cost a full re-dispatch until a human
 * noticed. The three deaths are the calibration: every healthy short run
 * ends with a structured summary (output-standards.md: "Task complete" /
 * "Status:" line), so a narration-shaped tail on a long run is the tell.
 * The heuristic is intentionally conservative: a false positive costs one
 * "verify on disk" line, a false negative reproduces the failure.
 */
export const TRUNCATION_TURN_THRESHOLD = 80;

// The completion shapes a healthy subagent's final text contains
// (output-standards.md § Subagent Output Contract): a "Task complete" status
// line, a "Status:" line, or an explicit test-gate verdict. Matched on the
// whole text because a structured report can carry the completion line
// several lines above its trailing sections.
const COMPLETION_MARKER_RE = /task complete|\bstatus:|all tests pass|offline gate/i;

/**
 * True when the final text contains a completion marker. Matched on the
 * whole text (not just the last line) because a structured report can end
 * with a trailing "Key findings:" or similar after the "Task complete" line.
 */
export function looksLikeCompletion(text: string): boolean {
  if (!text || !text.trim()) return false;
  // Scan every line. A healthy subagent's final text contains a
  // completion-shaped line ("Task complete" / "Status:" / "All tests pass" /
  // "Offline gate"). A truncated run's final text is a tool-narration line
  // with no completion marker anywhere.
  return COMPLETION_MARKER_RE.test(text);
}

/**
 * True when a run that ended without an explicit kill/provider failure looks
 * truncated mid-narration: more than {@link TRUNCATION_TURN_THRESHOLD} turns
 * and a final line that is not completion-shaped. The caller owns conditions
 * (a) and (b) — no killCause, no errorStop — this predicate is (b)+(c).
 */
export function isTruncatedNarration(text: string, turns: number): boolean {
  if (turns <= TRUNCATION_TURN_THRESHOLD) return false;
  return !looksLikeCompletion(text);
}

/**
 * The tag a truncated long run earns. Suggests the resume-from-disk pattern
 * the three #546 recoveries proved: survey git status/log in the target
 * worktree, classify done/missing/broken, and resume with the full contract
 * — not a blind re-run, which discards the on-disk work.
 */
export function truncationBadge(result: DispatchResult): string {
  return ` — POSSIBLY-TRUNCATED: final text is a tool-narration line at ${result.usage?.turns ?? 0} turns with no completion summary. Verify on-disk state (git status/log in the target worktree) before re-dispatching: survey disk, classify done/missing/broken, resume with the full contract rather than a blind re-run.`;
}

/**
 * #911 — the review-gate reminder a PM-owned developer completion carries.
 *
 * Hand-managed development (a hand-dispatched developer, /do, free-form
 * requests) has no driver step to force the gates, so the report itself names
 * them at the moment the developer finishes. Keyed on the LABEL the job was
 * dispatched under (a "developer" or "developer[...]" job) AND on the
 * computed outcome being "finished" — never on `result.ok` alone, because a
 * 429-killed child can carry ok:true with an errorStop and is not a
 * completion. Other roles (explore, ops, reviewers) are not developer
 * completions and do not get the line.
 */
export const GATE_LINE =
  "Hand-managed work gets the same gates as /work: before any commit/PR/merge, run `adversarial_loop` on the diff AND `dispatch_lens_review` on the PR, with CRITICAL/HIGH findings fixed. A developer's self-report plus CI is NOT a pass.";

/**
 * The gate line with the truncation caveat prefixed. A finished-developer
 * report that also carries the POSSIBLY-TRUNCATED badge would otherwise end
 * with a plain "run the gates" instruction that contradicts the badge above
 * it; the prefixed form orders the two: verify disk first, then gate.
 */
export const GATE_LINE_TRUNCATED = `First verify the on-disk state (the report may be truncated); then: ${GATE_LINE}`;

/** #1015 — the roles whose reports carry the harness git-state line. Decided once, from the role, at the dispatch call site. */
export function reportsGitState(role: string): boolean {
  return role === "developer" || role === "ops";
}

function isDeveloperLabel(label: string): boolean {
  return label === "developer" || label.startsWith("developer[");
}

/**
 * A developer job whose computed outcome is "finished" — the predicate both
 * report formatters use for the gate footer, so the single and batch paths
 * cannot drift on what counts as a developer completion.
 */
export function isFinishedDeveloper(label: string, result: DispatchResult): boolean {
  return isDeveloperLabel(label) && describeOutcome(result).status === "finished";
}

export function formatSingleReport(
  jobId: string,
  label: string,
  result: DispatchResult,
  gitLine?: string,
): string {
  const turns = result.usage?.turns ?? 0;
  const elapsed = fmtElapsed(result.ms);
  // Five-way status: killCause (#296) is checked first — pi-rukas's own
  // kill is never a provider failure. Then 429 rate-limit. Then errorStop
  // (provider error-stop, transport severance). Then process-level FAILED.
  // See DispatchResult.errorStop and DispatchResult.killCause.
  const { status, bodyPrefix } = describeOutcome(result);

  // #546 — a clean exit (no killCause, no errorStop) whose long run ended on a
  // narration-shaped tail is a warning, never a failure: the run's own
  // evidence (exit 0, no error) stays intact, the badge only adds what to do.
  const truncated =
    !result.killCause &&
    !result.errorStop &&
    result.text !== undefined &&
    result.text.trim().length > 0 &&
    isTruncatedNarration(result.text, turns);

  const head = `[ensemble:async] Subagent \`${label}\` (job ${jobId}) ${status} — ${turns} turns, ${elapsed}${fmtObservedWork(result)}${fmtUsage(result)}${truncated ? truncationBadge(result) : ""}`;
  let body = refusalLoopBody(result) ?? (result.text?.trim() || "(no output)");
  if (bodyPrefix) {
    body = [
      bodyPrefix,
      result.errorStop && !isRateLimit429Msg(result.errorStop.message)
        ? "Last text below is the agent's pre-failure activity — VERIFY DIRECTLY before assuming progress (worktree may be unchanged)."
        : "The provider asked for a wait before retrying — honour the delay it stated.",
      "",
      body,
    ].join("\n");
  }
  const footer =
    status === "finished" && isDeveloperLabel(label)
      ? `---\n${truncated ? GATE_LINE_TRUNCATED : GATE_LINE}\n\nYou started this async dispatch earlier. Continue the workflow.`
      : result.ok && result.killCause !== "refusal-loop"
        ? "---\nYou started this async dispatch earlier. Continue the workflow."
        : `---\n(See /runs for full transcript at ${result.transcriptPath ?? "ensemble-runs/"}.)`;
  // The operator's git/gh config was changed and restored (`spawn-operator-
  // config.ts`). Disclosure between body and footer — the status line stays the
  // run's own outcome, so a restored file never reads as a failed dispatch.
  const violations = (result.operatorConfig ?? []).map((line) => `VIOLATION: ${line}`);
  const violationBlock = violations.length > 0 ? `${violations.join("\n")}\n\n` : "";
  const integrity = gateIntegrityReport(result);
  const integrityBlock = integrity === undefined ? "" : `GATE INTEGRITY: ${integrity}\n\n`;
  const resourceExhaustedReviews =
    result.resourceExhaustedReviews ??
    (isReviewerRole(result.role) && hasResourceExhaustion(result.resourceExhaustion)
      ? 1
      : undefined);
  return `${head}\n\n${body}${resourceExhaustionReportSuffix(resourceExhaustedReviews)}\n\n${violationBlock}${integrityBlock}${gitLine ? `${gitLine}\n\n` : ""}${footer}`;
}

/**
 * #1044 — the rendered text of a compiled driver that is NOT a subagent.
 *
 * `formatSingleReport` renders "Subagent `<label>` … N turns, …" and appends
 * the developer gate footer. Both are false for a plan / research run: there
 * is no subagent (the pipeline is in-process TypeScript that dispatches
 * children of its own), no turn count, and no hand-managed-work gate for the
 * PM to run on a spec it did not write. What must survive verbatim is the
 * rendered result the tool used to RETURN — dry-run specs and NOT-FILEABLE
 * blocks included (the #1044 acceptance criterion).
 *
 * The header keeps the two invariants every async report has: the
 * `[ensemble:async]` prefix and the `(job <id>)` token, which is what
 * `test-pending-jobs-signal.ts` pins for clients and what correlates a
 * concurrent pair of launches to its own descriptor/topic.
 */
export function formatDriverReport(
  jobId: string,
  label: string,
  subject: string,
  text: string,
): string {
  const head = `[ensemble:async] ${label} \`${subject}\` (job ${jobId}) complete`;
  const body = text?.trim() || "(no output)";
  return `${head}\n\n${body}\n\n---\nYou started this driver earlier. Continue the workflow.`;
}

/**
 * The stand-in for a `reportKind: "driver"` job whose run COMPLETED but whose
 * report never reached the host (#1541 review HIGH).
 *
 * Sits beside `formatDriverReport`, the text it replaces when that text could
 * not be handed over — and is deliberately NOT that function's FAILED sibling,
 * `formatFailReport`. The generic wording says FAILED and "its result is lost;
 * re-dispatch", and both are false for this branch: the work function settled,
 * its rendered text was built, and the only thing that failed was the send. An
 * operator reading FAILED re-runs a plan that already drafted — and on a filing
 * run already FILED — its spec. The truthful report says the run is done, the
 * delivery is what broke, and names where the answer still lives.
 *
 * Keeps the two invariants every async report has (`[ensemble:async]` prefix,
 * `(job <id>)` token) so a client that correlates concurrent launches to their
 * descriptors keeps working on the fallback path. Swallow-safe by its caller:
 * `deliverStandIn` owns the never-throws contract.
 *
 * `err` is flattened and clamped before it is interpolated (#1541 review round 4,
 * same shape `formatFailReport` uses — `(err.message ?? "").slice(-200)`). This
 * text is a steer message, i.e. it goes into the PM's context and then into the
 * next model turn. An unbounded `String(err)` from a formatter that threw on a
 * multi-hundred-line report would put the very text that broke the render back in
 * front of the model that has to recover from it, and its newlines would break
 * the one-line-per-report shape the session reads.
 *
 * `where` is supplied by the caller rather than guessed here: this layer renders
 * reports, it does not know what the pipeline it never ran wrote to disk, and a
 * stand-in pointing at an artifact or issue that does not exist would be a
 * second lie on top of the first.
 */
export function driverReportStandIn(
  jobId: string,
  label: string,
  subject: string,
  err: unknown,
  where: string,
): string {
  const tail = String(err).replace(/\s+/g, " ").trim().slice(0, 200);
  return (
    `[ensemble:async] Job \`${label}\` \`${subject}\` (job ${jobId}) COMPLETED \u2014 but its ` +
    `report could not be delivered: ${tail}. The run is not lost and should NOT be ` +
    `re-run blindly. Look for its result: ${where}.`
  );
}

export function formatFailReport(jobId: string, label: string, err: Error): string {
  const tail = (err.message ?? "").slice(-200);
  const report = [
    `[ensemble:async] Subagent \`${label}\` (job ${jobId}) FAILED before producing output`,
    `error tail: ${tail}`,
    "",
    "(See /runs for any partial transcript.)",
  ].join("\n");
  return `${report}${formatPlanChildDurationFailure(err)}`;
}

// The batch report lives in async-jobs-batch-report.ts (§12 size split) and
// is re-exported here so every caller keeps importing the report layer from one
// module — the split is a file boundary, not an API change.
export { type BatchReportInput, formatBatchReport } from "./async-jobs-batch-report.ts";
