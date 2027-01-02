/**
 * plan-types — the shared types and phase-0 primitives for the compiled
 * /plan pipeline. Split out of plan-driver.ts to keep each module under the
 * 500-line hard limit (AGENTS.md §12). Phase 0 (classify + title) lives here
 * because it is pure, stateless, and consumed by both the driver and the
 * tests.
 *
 * The `FilingFailure` type is a type-only import from plan-filing.ts —
 * erased at compile time, so no runtime edge between the two modules.
 */
import type { PlanChildDuration } from "./plan-child-timing.ts";
import type { DegradedAngle } from "./plan-degraded.ts";
import type { FilingFailure } from "./plan-filing.ts";
import type { GapGateLoopCapReason } from "./plan-gaps.ts";
import type { PlanOriginal } from "./plan-original.ts";
import type { PlanProvenance } from "./plan-provenance.ts";
import type { PlanTemplate } from "./plan-template.ts";
export type { DegradedAngle } from "./plan-degraded.ts";

export const PLAN_TYPES = ["bug", "feature", "epic", "chore", "spike"] as const;
export type PlanType = (typeof PLAN_TYPES)[number];

/**
 * The spec depth at which epic sub-issues stop getting a full spec. At
 * depth >= EPIC_SUB_ISSUE_DEPTH_LIMIT a sub-issue is filed with a minimal
 * body (task + acceptance criteria + out-of-scope) plus a note telling the
 * operator to run `start_plan_driver` on the descriptor for the full spec.
 * Tracked as an internal counter — never a schema parameter — so a
 * misaligned client cannot recurse the depth past the cap.
 */
export const EPIC_SUB_ISSUE_DEPTH_LIMIT = 3;

/**
 * One phase's wall-clock cost, recorded by the driver. The operator's
 * "20–30 minutes per ticket" report was structural inference until these
 * existed (outputs/spec-driven-plan-driver-gap.md §7 next-step #1) —
 * per-phase durations are what any further pipeline cut must be argued
 * from. Phases: inventory, investigate (duplicate-risk + angles barrier),
 * gap-gate (all rounds), filing, total.
 */
export interface PlanPhaseTiming {
  phase: string;
  ms: number;
}

/**
 * What KIND of proposed resolution the gate reviewer offered (#1111). Only
 * `concrete` — a statement of a behaviour — may be spliced into a spec body.
 * `instruction` ("add acceptance criteria for …"), `research` and
 * `operator-decision` (an either/or, or a choice the PM must make) are gate
 * meta-language and stay in Open Questions. A missing or unparseable type is
 * never spliced (fail closed).
 */
export const RESOLUTION_TYPES = [
  "concrete",
  "instruction",
  "research",
  "operator-decision",
] as const;
export type ResolutionType = (typeof RESOLUTION_TYPES)[number];

/** Narrows an unparsed value to a ResolutionType; only an exact member passes (#1111). */
export function isResolutionType(v: unknown): v is ResolutionType {
  return typeof v === "string" && (RESOLUTION_TYPES as readonly string[]).includes(v);
}

export interface PlanGap {
  severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  description: string;
  resolution: string;
  /** Parsed from the reviewer's `resolution-type:` field; undefined when absent or unparseable. */
  resolutionType?: ResolutionType;
  // #639 DECISION B: the old optional `status` field ("pending" | "resolved",
  // Bug 3 #606) is DELETED. It had ZERO consumers: the only writer was the
  // gap-gate loop's `{ ...g, status: "resolved" }` copy, and the only
  // "reader" was a string-prefix regex on the rendered question — nothing
  // ever read the field. The copy-on-carry invariant that readonly existed to
  // express (the spread-copy in runGapGateLoop) existed ONLY to protect this
  // field, so deleting it makes the invariant unnecessary rather than
  // losing it. Resolved-decision rendering now comes from the structured
  // `resolvedDecisions` parameter to draftSpec (plan-writeback.ts), never
  // from a field on the gap itself.
}

export interface PlanResult {
  type: PlanType;
  title: string;
  spec: string;
  gaps: PlanGap[];
  priorContext: { source: string; fact: string }[];
  filed: boolean;
  /**
   * #1541 review (MEDIUM) — set when the run stopped because its async job was
   * aborted (`dispatch_kill`, or session shutdown killing every in-flight job).
   * The tool's renderer turns it into a `PLAN CANCELLED` report; without it a
   * killed run would render whatever draft it had reached under a normal
   * filed/dry-run head, which is a verdict the run never earned. `phase` is the
   * phase that had just completed; `by` names who asked for the kill.
   */
  cancelled?: { by: string; phase: string };
  issueUrl?: string;
  /**
   * #1377: the filed issue's number, when the forge response carried one.
   * Callers used to parse it out of `issueUrl`; the driver parses it by code so
   * they do not have to. Absent on a dry run or when the URL carried no number.
   */
  issueNumber?: number;
  /**
   * #1132: why investigators read the local checkout instead of origin/<default>
   * (a failed fetch or base tree). Absent when the run read the base. Disclosed
   * on the result; the investigation cache was not used for the run.
   */
  baseFallback?: string;
  capHit?: boolean;
  /**
   * The residual union (non-blocking findings across ALL gate rounds,
   * deduped) that the filed body's "## Residual gap-gate findings" section
   * discloses. Carried separately from `gaps` (the LAST round's gaps) so
   * the operator-visible cap message in plan-tool.ts can list the SAME
   * union as the filed body — with the old last-round list, a 2-round
   * CRITICAL-then-HIGH run disclosed the round-1 HIGH in the body but not
   * in the inline cap message. Present only when a residual disclosure
   * was written.
   */
  residualForDisclosure?: PlanGap[];
  /**
   * D1: the ACTUAL reason the gap gate stopped, so the operator-visible
   * text names the cause instead of the old message — "the reviewer asked
   * for another iteration over MEDIUM/LOW items ... the iteration cap was
   * reached" — which the no-op round elimination made false: a MEDIUM-only
   * NEEDS_ITERATION now terminates on a SINGLE dispatch, so neither a
   * second iteration was asked for nor the cap reached.
   * `residual-medium-low` (D2: routed to filing with disclosure, nothing
   * above LOW survived) vs `residual-high` (routed to filing with the
   * residual HIGH findings disclosed — #664 transposed: HIGH no longer
   * blocks, it travels) vs `unresolved-blocking` (a CRITICAL gap remains;
   * CRITICAL-only blocks, HIGH findings travel) vs `verdict-absent` (D3: the
   * reviewer never wrote a verdict line; HIGH/MEDIUM/LOW-only, so READY was
   * acceptable but the absence is recorded) vs `gate-unavailable` (the
   * gap-gate dispatch itself failed, so no reviewer ever saw the spec —
   * not filed, surfaced, matching the all-angles-failed halt).
   *
   * Declared ONCE in plan-gaps.ts (`GapGateLoopCapReason`) and referenced
   * here — a member added on the gap-gate side is forced onto this type,
   * and vice versa (the same single-declaration convention plan-filing.ts
   * carries for FilingFailure; lens review, PR #637 finding 2 — before
   * it, the two unions were structurally identical copies with nothing
   * tying them, and a new member on this side was silently accepted and
   * simply never produced).
   */
  capReason?: GapGateLoopCapReason;
  /**
   * D7: a DISCRIMINATED filing failure (or deliberate skip) carried on the
   * result so the operator-visible text can say WHY the issue did not file
   * — forge-unresolved / create-error (detail carries the forge stderr) /
   * empty-url / gate-unavailable
   * (the gap-gate dispatch itself failed, so no reviewer ever saw the spec)
   * — instead of the generic "filing failed or was blocked".
   *
   * The reason union is declared once in plan-filing.ts (FilingFailure) and
   * referenced here — a member added on the filing side is forced onto this
   * type, and vice versa.
   */
  filingFailure?: FilingFailure;
  /**
   * Investigation angles whose dispatch failed or returned nothing usable
   * (timeout, provider error, prose-only). Disclosed in the result text and
   * the drafted body — a killed child must never vanish silently (vipune
   * fixture run, 2026-09-09). Present only when at least one angle failed.
   */
  failedAngles?: { name: string; detail: string }[];
  /** Angles recorded degraded at the investigation barrier, with usage when known. */
  degradedAngles?: DegradedAngle[];
  /**
   * #1043: set when the investigation (inventory, duplicate-risk, angles) was
   * reused from the confirmed dry run; `ageMs` is that dry run's age.
   * Drafting, validation and the gap gate always re-ran.
   */
  investigationReused?: { ageMs: number };
  /**
   * #1043: set when the filed spec is the confirmed dry run's reviewed spec,
   * filed verbatim with no investigation, drafting or gate; `ageMs` is that
   * dry run's age.
   */
  filedFromDryRun?: { ageMs: number };
  /** #1043: on a fileable dry run, the digest of its title + body (see plan-filing-claim.ts). */
  reviewedDigest?: string;
  /**
   * #1854: the repository this run filed (or would have filed) into, as a
   * canonical `host/owner/repo`. Surfaced in the launch notice and the rendered
   * report only when the caller supplied a target: an omitted input keeps every
   * byte of the existing text, which is what the existing plan tests pin.
   */
  targetRepository?: string;
  /**
   * #1224: a confirm carried a reviewedDigest, the reviewed spec could not be
   * filed verbatim (`reason`), and the re-run pipeline drafted a different spec.
   * Nothing was filed; the new spec is cached as a dry run and must be shown again.
   */
  reviewedSpecChanged?: { reason: string };
  /** The confirm stopped before drafting because origin/<default> did not resolve. */
  baseResolutionFailed?: { reason: string };
  /** True when the body was compacted to fit the forge's 65,536-char limit. */
  compacted?: boolean;
  /**
   * #1383: the durable file under `.pi/work-state/plan-dropped/` holding the FULL dropped
   * list when the bounded `## Dropped investigation items` section omitted part
   * of it. The body's omission line names the same file. Absent when nothing
   * was omitted or the write failed (read-only / full checkout), in which case
   * the omission line states counts and bounds and promises no location.
   */
  droppedListFile?: string;
  /**
   * #2940: the file the drafted spec was kept at before the create call, named by
   * every failure report so a filing the forge refused is recoverable — and by a
   * success too, since the kept bytes are the uncompacted ones the description may
   * have been compacted from. Absent when the write failed or the run never
   * reached filing.
   */
  keptSpec?: string;
  /** Per-phase wall-clock durations, always present on a completed run. */
  timings?: PlanPhaseTiming[];
  /** Per-investigation-child and per-gap-gate-round observations. */
  childDurations?: PlanChildDuration[];
}

export interface PlanDriverInput {
  descriptor: string;
  /** The caller's issue title summary, derived and bounded by planTitle. */
  title?: string;
  type?: PlanType;
  context?: string;
  dryRun?: boolean;
  /**
   * #1856: the number of the EXISTING issue this plan is for — the issue a
   * headless session plans, or the one an explicit caller names. The
   * duplicate-risk child otherwise reads a near-copy of that issue's own title
   * and reports HIGH against it ("#869 already covers this exact scope
   * verbatim"), which hard-stopped the plan at exit 10. Absent → no exclusion
   * and a byte-identical duplicate-risk prompt.
   */
  sourceIssue?: number;
  /**
   * #1043: the digest a dry run reported. A confirm that echoes it files the
   * reviewed spec verbatim, but only when the cached title + body still hash to it.
   */
  reviewedDigest?: string;
  /**
   * #1377: labels to create the filed issue with, in the one forge call. Validated
   * in plan-tool.ts BEFORE any dispatch; verified to exist on the repo before
   * filing (see plan-labels.ts). Empty or absent → today's behaviour exactly.
   */
  labels?: string[];
  /**
   * #1854: the repository this plan FILES INTO, as a canonical identity
   * (`host/owner/repo`, or `owner/repo` for the default host). Absent → the
   * session repository, exactly as before. The identity is not a directory: a
   * caller that could name a path could redirect a filing into any checkout on
   * the machine while the label check certified a different one (plan-target.ts
   * owns the resolution and every refusal rule). Threaded through the forge
   * adapter, the label gate, the cache lineage, the digest and the children's
   * cwd — one resolution, so no consumer can disagree about the destination.
   */
  targetRepository?: string;
  /**
   * #1377: the caller's provenance — an italic line as the body's FIRST line and
   * an HTML-comment marker as its LAST line. Appended by code after drafting
   * (plan-provenance.ts), never by an LLM stage, and reserved out of the body
   * budget so compaction cannot trim it.
   */
  provenance?: PlanProvenance;
  /**
   * The caller's layout for the filed body (`plan --template`, plan-template.ts),
   * filled after the pipeline. Its SHA-256 is a digest and cache-lineage term.
   * Absent = the default layout, byte for byte.
   */
  template?: PlanTemplate;
  /**
   * The person's request as the caller approved it (`plan --original`, plan-original.ts),
   * kept verbatim in the body and named by the contract. Its SHA-256 is a digest and
   * cache-lineage term. Absent = none, the body byte for byte as before.
   */
  original?: PlanOriginal;
  /** Internal: epic recursion depth. Never agent-settable. */
  depth?: number;
}

// ---------------------------------------------------------------------------
// Phase 0 — classify
// ---------------------------------------------------------------------------

const TYPE_TRIGGER_WORDS: Record<PlanType, RegExp> = {
  bug: /\b(broken|breaks|failing?|error|fail|doesn'?t work|does not work|regression)\b/i,
  feature: /\b(add|support|implement|introduce|feature)\b/i,
  epic: /\b(epic|overhaul|redesign|multi-?issue)\b/i,
  chore: /\b(chore|refactor|rename|bump|tidy|cleanup)\b/i,
  spike: /\b(spike|investigate|research|feasib\w*)\b/i,
};

export function classifyPlanType(descriptor: string, param?: PlanType): PlanType {
  if (param && (PLAN_TYPES as readonly string[]).includes(param)) return param;
  for (const t of PLAN_TYPES) {
    if (TYPE_TRIGGER_WORDS[t].test(descriptor)) return t;
  }
  return "feature";
}

export const TITLE_PREFIX: Record<PlanType, string> = {
  bug: "Bug: ",
  feature: "feat: ",
  epic: "EPIC: ",
  chore: "chore: ",
  spike: "research: ",
};

/** The filed title budget, including the type prefix. */
export const TOTAL_TITLE_BUDGET = 72;

/** A conventional or plan-driver prefix at the start of a title. */
const LEADING_TITLE_PREFIX_RE =
  /^(?:(?:feat|fix|perf|refactor|docs|build|style|test|ci|chore|revert|bug|feature|epic|research|spike)!?(?:\([^)]*\))?!?):\s*/i;

// “when one” is one dangling phrase; remove it in the same single pass.
const TRAILING_FRAGMENT_RE = /\s+(?:when one|when|and|or|with|to|the|a|an|of|for|in|on|at|by)$/i;
const STUB_TYPE_WORDS = new Set([
  "bug",
  "fix",
  "feature",
  "feat",
  "chore",
  "spike",
  "research",
  "epic",
]);

/**
 * Remove leading conventional/plan prefixes before deriving a title. Repeating
 * the strip prevents an already-prefixed descriptor from producing a doubled
 * prefix; each iteration consumes at least one prefix.
 */
export function stripTitlePrefix(title: string): string {
  let text = title.trim();
  while (LEADING_TITLE_PREFIX_RE.test(text)) {
    text = text.replace(LEADING_TITLE_PREFIX_RE, "").trim();
  }
  return text;
}

/** True when a title is only a type word after its prefix and punctuation are removed. */
export function isStubTitle(title: string): boolean {
  const text = stripTitlePrefix(title)
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .toLowerCase();
  return text.length === 0 || STUB_TYPE_WORDS.has(text);
}

/** The discriminated refusal for a type-word-only title. */
export function stubTitleFailure(descriptor: string): { failure: FilingFailure } {
  return {
    failure: {
      reason: "stub-title",
      detail: `the descriptor ${JSON.stringify(descriptor)} produced a stub title; nothing was filed`,
    },
  };
}

/** The first sentence or clause, ignoring delimiters inside balanced markup. */
function firstTitleClause(text: string): string {
  const open: { delimiter: "(" | "`" }[] = [];
  let inBacktick = false;
  for (let i = 0; i < text.length; i++) {
    if (open.length === 0 && /^(?:[.?!]\s+|[;:]| — )/.test(text.slice(i))) {
      return text.slice(0, i);
    }
    const ch = text[i];
    if (ch === "`") {
      if (inBacktick) {
        inBacktick = false;
        const at = open.map((entry) => entry.delimiter).lastIndexOf("`");
        if (at >= 0) open.splice(at, 1);
      } else {
        inBacktick = true;
        open.push({ delimiter: "`" });
      }
    } else if (!inBacktick) {
      if (ch === "(") open.push({ delimiter: "(" });
      else if (ch === ")") {
        const at = open.map((entry) => entry.delimiter).lastIndexOf("(");
        if (at >= 0) open.splice(at, 1);
      }
    }
  }
  return text;
}

/** Find the earliest opening delimiter that was never closed. */
function unclosedMarkupStart(text: string): number {
  const open: { delimiter: "(" | "`"; at: number }[] = [];
  let inBacktick = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "`") {
      if (inBacktick) {
        inBacktick = false;
        const at = open.map((entry) => entry.delimiter).lastIndexOf("`");
        if (at >= 0) open.splice(at, 1);
      } else {
        inBacktick = true;
        open.push({ delimiter: "`", at: i });
      }
    } else if (!inBacktick) {
      if (ch === "(") open.push({ delimiter: "(", at: i });
      else if (ch === ")") {
        const at = open.map((entry) => entry.delimiter).lastIndexOf("(");
        if (at >= 0) open.splice(at, 1);
      }
    }
  }
  return open.length === 0 ? -1 : Math.min(...open.map((entry) => entry.at));
}

/** Remove an unclosed markup fragment, including delimiters exposed by the cut. */
function stripUnclosedMarkup(text: string): string {
  let summary = text;
  for (;;) {
    const at = unclosedMarkupStart(summary);
    if (at < 0) return summary;
    summary = summary.slice(0, at);
  }
}

/** Clean a derived summary without adding an ellipsis or repeatedly stripping words. */
function cleanTitleSummary(summary: string): string {
  let text = stripUnclosedMarkup(summary)
    .replace(/[\s.,;:!?…\-–—/\\|]+$/g, "")
    .trim();
  if (TRAILING_FRAGMENT_RE.test(text)) text = text.replace(TRAILING_FRAGMENT_RE, "").trim();
  return text;
}

type TitleDerivationProblem = "title-too-long";

interface DerivedTitleSummary {
  text: string;
  problem?: TitleDerivationProblem;
}

function deriveTitleSummary(
  descriptor: string,
  type: PlanType,
  title?: string,
): DerivedTitleSummary {
  const prefix = TITLE_PREFIX[type] ?? "";
  const source = title?.trim().replace(/\s+/g, " ") || descriptor.trim().replace(/\s+/g, " ");
  const clause = firstTitleClause(stripTitlePrefix(source));
  let summary = stripUnclosedMarkup(clause);
  const budget = TOTAL_TITLE_BUDGET - prefix.length;
  if (summary.length > budget) {
    const cut = summary.slice(0, budget);
    const boundary = cut.lastIndexOf(" ");
    if (boundary <= 0) return { text: "", problem: "title-too-long" };
    summary = cut.slice(0, boundary);
  }
  return { text: cleanTitleSummary(summary) };
}

/** Why a descriptor cannot produce a bounded title without cutting a word. */
export function titleDerivationProblem(
  descriptor: string,
  type: PlanType,
  title?: string,
): TitleDerivationProblem | undefined {
  return deriveTitleSummary(descriptor, type, title).problem;
}

/** Ask for a shorter title when no word boundary fits the total budget. */
export function titleLengthFailure(descriptor: string): { failure: FilingFailure } {
  return {
    failure: {
      reason: "needs-clarification",
      detail: `the descriptor ${JSON.stringify(descriptor)} cannot be bounded at a word boundary within ${TOTAL_TITLE_BUDGET} characters; re-run with a shorter descriptor or title`,
    },
  };
}

/**
 * Derive a bounded, readable issue title. The source is the caller's title when
 * supplied, otherwise the descriptor; leading conventional/plan prefixes are
 * removed before the first sentence/clause is selected. Long summaries back off
 * only at a space, never at a hyphen, and unclosed markup is removed with its
 * fragment. An unbounded token returns the prefix as a refusal sentinel.
 */
export function planTitle(descriptor: string, type: PlanType, title?: string): string {
  const prefix = TITLE_PREFIX[type] ?? "";
  const derived = deriveTitleSummary(descriptor, type, title);
  return derived.problem === undefined ? `${prefix}${derived.text}` : prefix;
}
