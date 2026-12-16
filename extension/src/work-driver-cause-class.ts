/**
 * work-driver-cause-class — the cause class, reason, evidence and user action
 * of one park or failure, derived from the cap, the failure kind and the
 * cycle's recorded evidence. Pure: reads a WorkState, never writes.
 *
 * Order of derivation (first match wins):
 *   1. no cap recorded          → pi-rukas (the driver lost its own record)
 *   2. awaiting-human-merge     → no class: the work is done, it is not a failure
 *   3. every other cap          → its FIXED_CAP_CAUSE / TEMPLATE_CAP_CAUSE entry;
 *                                 a kind-driven entry takes its class from the
 *                                 failed dispatch's failure kind (KIND_CLASS)
 *
 * The `causeEvidence` lines are bounded (six lines, 300 characters each) and
 * redacted. Producers that print the verdict go through causeForCycle
 * (work-driver-cause-for.ts), which also scrubs it, so every surface carries
 * identical text.
 */

import { redactClip } from "./decision-log.ts";
import type { FixedCap } from "./headless/caps.ts";
import type { FailureKind, ResultFailure } from "./headless/failure.ts";
import {
  ACTION_FOR_CLASS,
  type CapCause,
  type CauseClass,
  FIXED_CAP_CAUSE,
  KIND_ACTION,
  KIND_CLASS,
  TEMPLATE_CAP_CAUSE,
} from "./work-driver-cause-table.ts";
import { lastCapHit } from "./workflow-state-cap.ts";
import type { WorkState } from "./workflow-state.ts";

/** What a park or failure carries for the headless result and every renderer. */
export interface CauseVerdict {
  /** Absent for a non-failure (awaiting merge). */
  causeClass?: CauseClass;
  /** One plain sentence: why the cycle stopped. */
  causeReason: string;
  /** Bounded, redacted evidence lines. */
  causeEvidence: string[];
  /** What the user can do; null for pi-rukas (the defect is ours). */
  userAction: string | null;
}

/** The evidence bound: at most six lines, each clipped to 300 characters. */
export const EVIDENCE_MAX_LINES = 6;
const LINE_MAX = 300;

/** Dedupe, clip and redact candidate evidence into the bounded evidence list. */
function evidenceLines(texts: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const text of texts) {
    for (const raw of (text ?? "").split("\n")) {
      if (out.length >= EVIDENCE_MAX_LINES) return out;
      const line = raw.trim();
      if (line.length === 0) continue;
      const clipped = redactClip(line, LINE_MAX);
      if (seen.has(clipped)) continue;
      seen.add(clipped);
      out.push(clipped);
    }
  }
  return out;
}

/** The table entry a cap names: a fixed literal first, then its template family. */
export function capRuleOf(cap: string): CapCause | undefined {
  if (Object.prototype.hasOwnProperty.call(FIXED_CAP_CAUSE, cap)) {
    return FIXED_CAP_CAUSE[cap as FixedCap];
  }
  const i = cap.indexOf(":");
  if (i < 0) return undefined;
  const family = cap.slice(0, i);
  if (!Object.prototype.hasOwnProperty.call(TEMPLATE_CAP_CAUSE, family)) return undefined;
  return TEMPLATE_CAP_CAUSE[family as keyof typeof TEMPLATE_CAP_CAUSE];
}

/** A failure read from a dispatch carries structured fields; a cap-derived one does not. */
function dispatchDerived(failure: ResultFailure | undefined): boolean {
  return (
    failure !== undefined &&
    (failure.cause !== undefined ||
      failure.killCause !== undefined ||
      failure.providerMessage !== undefined ||
      failure.errorTail !== undefined ||
      failure.exitCode !== undefined)
  );
}

/** Evidence for a dispatch-derived failure, or the cap-hit's own evidence. */
function capEvidence(state: WorkState, cap: string, failure: ResultFailure | undefined): string[] {
  const hit = lastCapHit(state, cap)?.evidence;
  if (failure !== undefined && dispatchDerived(failure)) {
    return evidenceLines([failure.providerMessage, failure.message, failure.evidence]);
  }
  return evidenceLines([hit, failure?.message]);
}

/** The action for a class, with `{issue}` filled in; null when there is none. */
function actionOf(cls: CauseClass, rule: CapCause | undefined, issue: number): string | null {
  const raw = rule && rule.cls === cls ? rule.action : ACTION_FOR_CLASS[cls];
  return raw === null ? null : raw.replaceAll("{issue}", String(issue));
}

/**
 * The action for a cap whose class came from its failure kind. A kind that
 * moved the cap out of its own entry's class takes the kind's action (a host
 * exit names the host); otherwise the entry's own class action applies.
 */
function actionForKind(
  kind: FailureKind | undefined,
  cls: CauseClass,
  rule: CapCause,
  issue: number,
): string | null {
  const kindAction = kind === undefined ? undefined : KIND_ACTION[kind];
  if (kindAction !== undefined && rule.cls !== cls) {
    return kindAction.replaceAll("{issue}", String(issue));
  }
  return actionOf(cls, rule, issue);
}

/** The awaiting-merge verdict: not a failure, so no class. The text is the table's. */
function awaitingVerdict(issue: number): CauseVerdict {
  const rule = FIXED_CAP_CAUSE["awaiting-human-merge"];
  return {
    causeReason: rule.reason,
    causeEvidence: [],
    userAction: rule.action?.replaceAll("{issue}", String(issue)) ?? null,
  };
}

/** The verdict for one park or failure. Undefined only when the cycle merged. */
export function causeVerdictOf(
  state: WorkState,
  cap: string | undefined,
  failure: ResultFailure | undefined,
): CauseVerdict | undefined {
  if (state.pipelineState.status === "merged") return undefined;
  const issue = state.issue;
  if (cap === undefined) {
    return {
      causeClass: "pi-rukas",
      causeReason:
        "the cycle stopped without recording the gate that stopped it (a gap in the driver's own record)",
      causeEvidence: [],
      userAction: null,
    };
  }
  if (cap === "awaiting-human-merge") return awaitingVerdict(issue);
  const rule = capRuleOf(cap);
  if (rule === undefined || rule.cls === null) {
    return {
      causeClass: "pi-rukas",
      causeReason: `the driver recorded the cap ${cap}, which this build does not classify (a driver defect)`,
      causeEvidence: capEvidence(state, cap, failure),
      userAction: null,
    };
  }
  // A kind-driven cap takes its class from the failure kind, whether or not a
  // dispatch explains it: a child that exited with no structured cause is `process`.
  const kind = rule.kindDriven && failure !== undefined ? failure.kind : undefined;
  const kindClass = kind === undefined ? undefined : KIND_CLASS[kind];
  const cls: CauseClass = kindClass ?? rule.cls;
  return {
    causeClass: cls,
    causeReason: rule.reason,
    causeEvidence: capEvidence(state, cap, failure),
    userAction: actionForKind(kind, cls, rule, issue),
  };
}
