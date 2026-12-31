import { clipRefusalCommand } from "./refusal-loop.ts";
import type { CapSession } from "./spawn-caps.ts";
import { tokenBudgetEnvKey } from "./spawn-support.ts";
import type { DispatchResult } from "./types.ts";

function appendRefusalLoopLine(caps: CapSession, appendStderr: (s: string) => void): void {
  if (!caps.refusalLoopKilled?.()) return;
  const ev = caps.refusalLoopEvidence?.();
  appendStderr(
    `\n[pi-rukas] killed: refusal-loop (${clipRefusalCommand(ev?.tool ?? "unknown")} × ${ev?.count ?? 0}: ${clipRefusalCommand(ev?.command ?? "repeated guard-refused command")}; override: PI_ENSEMBLE_REFUSAL_LOOP / PI_ENSEMBLE_DISPATCH_CAPS)`,
  );
}

/**
 * #543 — the post-exit cap-kill attribution. Called after the child's `exit`:
 * populates `killCause` + the structured trigger evidence
 * (`loopEvidence` / `refusalLoopEvidence` / `tokenBudget`) from the cap session, so the stderr
 * attribution line and the DispatchResult follow #296's structured-kill
 * contract. `appendStderr` receives the human-readable kill lines; the
 * evidence counters are snapshotted at kill time inside the session.
 */
export function capKillAttribution(
  caps: CapSession,
  spec: { role: string },
  totalTokens: number,
  appendStderr: (s: string) => void,
  result: DispatchResult,
  options: { includeRefusalLoop?: boolean } = {},
): void {
  const includeRefusalLoop = options.includeRefusalLoop !== false;
  caps.pollRefusalLoop?.();
  if (caps.loopKilled()) {
    const ev = caps.loopEvidence();
    const what =
      ev?.kind === "success"
        ? `repeated an already-successful ${ev.tool} call (${ev.count} times, identical output)`
        : `${ev?.tool ?? "unknown"} repeated ${ev?.count ?? 0} times after normalization`;
    appendStderr(
      `\n[pi-rukas] killed: loop detected (${what}; override: PI_ENSEMBLE_DISPATCH_CAPS / PI_ENSEMBLE_CAP_KILL_GRACE_MS)`,
    );
  }
  if (includeRefusalLoop) appendRefusalLoopLine(caps, appendStderr);
  if (caps.tokenBudgetTracker?.killed) {
    appendStderr(
      `\n[pi-rukas] killed: token budget exceeded (${totalTokens} tokens used; override: ${tokenBudgetEnvKey(spec.role)})`,
    );
  }
  // #1569 — a child that crossed the budget and then exited cleanly inside
  // the grace window (it heeded the wrap-up steer) was never killed, so no
  // cause above names it, yet it did not finish its assignment. Applied only
  // when nothing else ended the child and its exit looked clean: an abort, a
  // timeout or a crash keeps its own cause and retry semantics.
  const endedOverBudget =
    caps.killCause(!includeRefusalLoop) === undefined &&
    result.ok &&
    caps.tokenBudgetTracker?.exceeded === true;
  if (endedOverBudget) {
    appendStderr(
      `\n[pi-rukas] token budget exceeded; the child exited before the kill (${totalTokens} tokens used; override: ${tokenBudgetEnvKey(spec.role)})`,
    );
  }
  const killCause =
    (includeRefusalLoop ? caps.killCause() : caps.killCause(true)) ??
    (endedOverBudget ? "token-budget" : undefined);
  if (killCause) {
    result.killCause = killCause;
    if (killCause === "loop") {
      const ev = caps.loopEvidence();
      if (ev) result.loopEvidence = ev;
    }
    if (includeRefusalLoop && killCause === "refusal-loop") {
      result.ok = false;
      result.endedAsDone = undefined;
      const ev = caps.refusalLoopEvidence?.();
      if (ev) {
        result.refusalLoopEvidence = ev;
        result.loopEvidence = { ...ev, kind: "refusal" };
      }
    }
    if (killCause === "token-budget") {
      // The tracker's budget + the used count are the PAIR the kill fired
      // on: the budget the tracker was armed with, the token total its
      // check() read when it triggered. Attribution records exactly that
      // pair — not a re-read of the role env (a mid-spawn env mutation
      // could desync it from what actually killed the child).
      const tracker = caps.tokenBudgetTracker;
      if (tracker) {
        result.tokenBudget = { budget: tracker.budgetTokens, used: totalTokens };
      }
    }
  }
}

/** Apply the refusal cap after the child bound, preserving the loop's higher rank. */
export function applyRefusalLoopAttribution(
  caps: CapSession,
  appendStderr: (s: string) => void,
  result: DispatchResult,
): void {
  if (
    !caps.refusalLoopKilled?.() ||
    result.killCause === "loop" ||
    result.killCause === "refusal-loop"
  )
    return;
  const ev = caps.refusalLoopEvidence?.();
  result.ok = false;
  result.endedAsDone = undefined;
  result.killCause = "refusal-loop";
  if (ev) {
    result.refusalLoopEvidence = ev;
    result.loopEvidence = { ...ev, kind: "refusal" };
  }
  appendRefusalLoopLine(caps, appendStderr);
}
