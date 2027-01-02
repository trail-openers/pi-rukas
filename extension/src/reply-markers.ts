/**
 * reply-markers — reading a `TOKEN: value` marker out of a subagent's reply.
 *
 * Every step in this driver asks a child to end with a structured marker, and
 * every step grew its own matcher for it. They drifted, and each drifted into
 * the same defect: **a marker that fails to parse produces a confident wrong
 * answer rather than an obvious failure.**
 *
 *   - `parseVerdict` (adversarial) was case-sensitive with no bold tolerance,
 *     so `**VERDICT: APPROVED**` fell through to `ISSUES_FOUND` — and handed
 *     the fix-developer the entire approval message as its list of findings.
 *   - the `ci` step used a bare `text.includes("ci-status: success")`, so any
 *     emphasis or capitalisation drift silently became a CI failure, burning
 *     the retry budget and parking a green cycle.
 *   - `PARK-REASON` was colon-anchored, so a resolver writing it as a heading
 *     got the synthesised default `underspecified` instead — which #397's
 *     override then read as a diagnosis and used to license building the
 *     wrong thing (#404).
 *
 * One reader, shared, tolerant of the shapes agents actually emit — and, just
 * as importantly, able to say **"absent"** distinctly from **"parsed as X"**.
 * The callers are what decide whether absence is safe; they cannot decide it
 * if the parser has already collapsed the two.
 */

/**
 * Read a `TOKEN: value` marker, in every shape real replies use.
 *
 * Accepted (`token` = `VERDICT`, values `APPROVED|ISSUES_FOUND`):
 *
 *     VERDICT: APPROVED
 *     **VERDICT:** APPROVED
 *     **VERDICT: APPROVED**
 *     verdict: approved
 *     ### VERDICT
 *     APPROVED
 *
 * `value` must contain exactly one capture group. Returns the matched value
 * lowercased, or `undefined` when the marker is genuinely absent — which is
 * information, not a failure to paper over.
 */
export function readMarker(text: string, token: string, value: RegExp): string | undefined {
  const v = value.source;
  // LAST match, not first. `text.match` without /g returns the first hit, and a
  // reviewer that mentions the token while thinking — "I will return VERDICT:
  // ISSUES_FOUND if the parser is wrong" — had its musing read as its verdict.
  // The marker a model means is the one it ends on.
  const inline = [...text.matchAll(new RegExp(`${token}\\s*:?\\s*\\**\\s*:?\\s*${v}\\b`, "gi"))];
  const lastInline = inline[inline.length - 1];
  if (lastInline?.[1]) return lastInline[1].toLowerCase();
  // Heading form: the token on its own line, the value on the next.
  const headings = [
    ...text.matchAll(
      new RegExp(`^#{1,6}\\s*\\**\\s*${token}\\s*\\**\\s*$\\n+\\s*\\**\\s*${v}\\b`, "gim"),
    ),
  ];
  return headings[headings.length - 1]?.[1]?.toLowerCase();
}

/**
 * Read a marker whose permitted values are a fixed set, returning the value in
 * its canonical (upper-case) form.
 *
 * Convenience over `readMarker` for the many call sites whose value space is
 * an enum; keeps the regex construction in one place so a new call site cannot
 * reintroduce a case-sensitive or emphasis-blind variant.
 */
export function readEnumMarker<T extends string>(
  text: string,
  token: string,
  allowed: readonly T[],
): T | undefined {
  if (allowed.length === 0) return undefined;
  const alt = allowed.map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const hit = readMarker(text, token, new RegExp(`(${alt})`, "i"));
  if (!hit) return undefined;
  return allowed.find((a) => a.toLowerCase() === hit);
}

/**
 * MARKER_CONTRACTS — the declared registry of every PROSE marker the
 * drivers route on (seam audit 2026-09-09; the research's "declared
 * contract" P1, sized to this repo: a self-documenting table the canary
 * test walks, not JSON-schema machinery — the tool-call seams
 * (report_policy, report_finding, report_plan_item, report_research_claim)
 * are already TypeBox-validated in-process and are deliberately absent).
 *
 * Each row names the token, its canonical values (or a shape description
 * for open values), the module that routes on it, and what that consumer
 * does on ABSENCE — the axis every marker bug in this repo's history has
 * lived on. test-marker-contracts.ts enforces: every row's consumer exists
 * and contains the token, every enum value appears in the consumer's
 * source, and the known marker-consuming modules all appear here — a new
 * hand-rolled parser fails the gate.
 */
export interface MarkerContract {
  token: string;
  values: readonly string[] | string;
  /** The module that routes on the token, resolved relative to `src/`. The
   *  canary test asserts the file exists, names the token and carries every
   *  declared value — which is why a RETIRED marker sets `retired` instead: it
   *  has no consumer to name, and pointing the row at `reply-markers.ts` (the
   *  registry's own module) made the check pass by citing the declaration itself.
   *  That is a gate judging its own input: it could never have noticed the
   *  consumer going away, because there was never one. */
  consumer: string;
  onAbsence: string;
  /** Set on a marker the drivers no longer route on. The row stays declared — a
   *  row that silently disappears is indistinguishable from a row that was never
   *  needed — but the consumer checks are replaced by `retiredReason` being
   *  stated, and the canary asserts the token is genuinely NOT read any more. */
  retired?: boolean;
  /** What a retired row must state: why nothing reads it, and where the fact it
   *  used to carry comes from now. Required when `retired` is true. */
  retiredReason?: string;
}

export const MARKER_CONTRACTS: readonly MarkerContract[] = [
  {
    token: "VERDICT",
    values: ["CRITICAL_ISSUES_FOUND", "ISSUES_FOUND", "MINOR_OBSERVATIONS", "APPROVED"],
    // Two consumers read this token and must not be conflated: the loop's own
    // read is the LINE-level candidate rule, split across the two modules its
    // name lists (the per-line patterns in `adversarial-verdict-line.ts`, the
    // candidate/menu-run walk in `adversarial-verdict-read.ts`, whose
    // `readAdversarialVerdict` is what `parseVerdict` calls — naming
    // `adversarial-verdict.ts` here would point the row at the caller of a rule it
    // does not contain), while `review-bounds-verdict.ts` judges only the closing
    // text block of a tool-free message (#1827 — the whole-reply read ends a child
    // that merely echoes the prompt's menu). The live stop's own absence policy is
    // "do not stop", stated in its module header.
    consumer: "adversarial-verdict-read.ts",
    // #2312 — the loop's read is line-level, not whole-reply: the candidate rule
    // and its consequence are the row's content, and test-marker-contracts.ts
    // checks the token and every value against the consumer's source (the four
    // spellings are named in the menu-run walk below, and are declared in
    // `VERDICT_STATUSES`).
    onAbsence:
      "no candidate line — the last signature in the reply, which must start at column 0, excluding fenced/indented/quoted/bulleted/table rows and any line of a run of consecutive token lines naming 2+ values — → verdictParsed=false → fix round mid-loop, `incomplete` at the terminal round (never pass, never reject)",
  },
  {
    token: "VERDICT",
    values: ["CRITICAL_ISSUES_FOUND", "ISSUES_FOUND", "MINOR_OBSERVATIONS", "APPROVED"],
    consumer: "review-bounds-verdict.ts",
    onAbsence:
      "the live post-verdict stop does NOT fire — the child keeps reviewing (#1827: a menu echo or a fenced example must never end a review it never performed)",
  },
  {
    token: "ci-status",
    values: ["success", "failure", "pending"],
    retired: true,
    // The prose reader died with the classic driver's ci stepback. The event
    // survives as a typed workflow record — `kind: "ci-status"` is carried by
    // the state schema — so there is no marker read left to pin, and a stale
    // reply line is inert.
    retiredReason:
      "RETIRED #2950: the classic ci stepback's reply-text read went with the deleted driver; the ci fact now travels only as the typed ci-status workflow event (workflow-state-events.ts). Nothing calls readMarker with this token; a stale reply line blocks nothing and routes nothing.",
    consumer: "workflow-state-events.ts",
    onAbsence: "nothing routes on the prose either way",
  },
  {
    token: "INTENT-VERDICT",
    values: ["proceed", "proceed-with-assumptions", "park"],
    retired: true,
    // The resolver's parser died with the classic driver; the record it produced
    // (`IntentVerdict`) survives in `work-driver-intent.ts` as the shape the
    // state schema and the explore re-ask still carry, and the re-ask prompt
    // still requires the line, but nothing in this tree parses the token back.
    retiredReason:
      "RETIRED #2950: work-driver-intent.ts's readMarker on the resolver reply went with the deleted driver. The verdict survives as the IntentVerdict record the state schema carries and the explore re-ask prompt still demands the line for, but no module parses the token any more; a reply that still emits it is inert.",
    consumer: "work-driver-intent.ts",
    onAbsence:
      "nothing routes on it: the verdict comes from the typed record, never from a reply line (silence was never permission to build, #378)",
  },
  {
    token: "PARK-REASON",
    values: [
      "underspecified",
      "contradicted-by-code",
      "already-implemented",
      "too-large",
      "premise-unsound",
      "unresolved-critical-open-point",
      "blank-issue-body",
    ],
    retired: true,
    // Same retirement as the INTENT-VERDICT row beside it: the parser died with
    // the classic driver, and the `ParkReason` union the values name survives in
    // `work-driver-intent.ts` as the machine-readable shape the queue acts on.
    retiredReason:
      "RETIRED #2950: work-driver-intent.ts's readMarker on the resolver reply went with the deleted driver. The machine-readable ParkReason union these values name survives in work-driver-intent.ts, which the state schema and the park carriers import as a type; no module parses the token from a reply any more.",
    consumer: "work-driver-intent.ts",
    onAbsence:
      "nothing routes on the prose: the reason comes from the typed ParkReason record (an invented reason must never license building, #404)",
  },
  {
    token: "IMPLEMENTED-AT",
    values: "<commit sha, 7-40 hex> (`IMPLEMENTED-AT: <sha>` line on an already-implemented park)",
    retired: true,
    // The grounding read died with the classic driver and no lean path reads the
    // sha back: an already-implemented park is decided by the typed reason, and
    // the mainline trace went with the parser.
    retiredReason:
      "RETIRED #2950: work-driver-intent-grounding.ts's readMarker on the cited sha went with the deleted driver; no lean path re-derives the grounding, and the already-implemented verdict now comes only from the typed ParkReason. A stale reply line overturns nothing.",
    consumer: "work-driver-intent.ts",
    onAbsence:
      "nothing routes on it: the park stands on the typed reason, and the mainline trace the sha used to feed went with the parser (#1351)",
  },
  {
    token: "DUPLICATE_RISK",
    values: ["high", "medium", "low", "none"],
    consumer: "plan-investigate.ts",
    onAbsence:
      "medium (proceed; only high stops) — LAST real marker wins and the echoed `high|medium|low|none` menu is ignored",
  },
  {
    token: "GAP",
    values: "CRITICAL|HIGH|MEDIUM|LOW — <description> — proposed resolution: <r>",
    consumer: "plan-gaps.ts",
    onAbsence:
      "zero gaps, honestly; zero gaps with no VERDICT line is review-unparseable → one strict retry, then fail closed (never files)",
  },
  {
    token: "CLAIM-SUPPORT",
    values: ["full", "partial", "none", "unreachable"],
    consumer: "research-verify.ts",
    onAbsence: "claim stays unannotated (absence is not a verdict; annotation never upgrades)",
  },
  {
    token: "parallel-outcome",
    values: [
      "success",
      "credit-exhausted",
      "auth-missing",
      "network-failed",
      "empty-result",
      "unparseable",
    ],
    consumer: "research-fallback.ts",
    onAbsence: "unparseable → keep-parallel (never success, never a fallback trigger)",
  },
  {
    token: "pr",
    values: "<PR number> (`pr: <N>` line)",
    retired: true,
    // The commit-pr step's parser died with the classic driver; the lean publish
    // step reads the PR number from executed forge evidence, not from the ops
    // reply's prose, so there is no marker read left to pin.
    retiredReason:
      "RETIRED #2950: work-driver-merged-parse.ts's `pr: <N>` reader and its commit-pr caller went with the deleted driver; the lean publish step takes the PR number from the forge's own create evidence. Nothing calls readMarker with this token; a stale reply line names no PR.",
    consumer: "forge-mapping.ts",
    onAbsence:
      "nothing routes on it: downstream gates that need the PR read it from the forge, and fail their own checks without it",
  },
  {
    // #1847 — RETIRED for lens children; kept here because the reader is a
    // shared seam and a row that silently disappears is indistinguishable from
    // a row that was never needed. The token is no longer asked of any lens:
    // the parent reads `<skillDir>/SKILL.md` itself and inlines the body in the
    // child's prompt (lens-skill-inline.ts), so there is no read for the child
    // to self-report and no claim left to corroborate. The #1530 proof
    // (`skillLoadProof`) and its shadow `traceWarn` are gone from the lens path
    // — an inline-loaded lens records no read, so keeping them would have warn
    // fired on every lens in every round. `skillLoadProof` survives because
    // `isSkillReadWith` — the one predicate the #1827 re-read cap counts with —
    // lives in the same module.
    token: "Skill Load Status",
    values: ["SUCCESS", "FAILED"],
    // #1847 — RETIRED, and declared as such rather than pointed at this module.
    // A retired marker has no consumer; naming `reply-markers.ts` here made the
    // canary's "the consumer file exists and contains the token" check pass by
    // citing the registry row itself, so the gate was judging its own declaration
    // and could never have observed the consumer disappearing. `retired` moves the
    // obligation to a stated reason plus a real absence assertion in
    // test-marker-contracts.ts.
    retired: true,
    // The token is no longer asked of any lens: the parent reads
    // `<skillDir>/SKILL.md` itself and inlines the body in the child's prompt
    // (lens-skill-inline.ts), so there is no read for the child to self-report
    // and no claim left to corroborate. The #1530 proof (`skillLoadProof`) and
    // its shadow `traceWarn` are gone from the lens path — an inline-loaded lens
    // records no read, so keeping them would have warned on every lens in every
    // round. `skillLoadProof` survives because `isSkillReadWith` — the one
    // predicate the #1827 re-read cap counts with — lives in the same module.
    retiredReason:
      "RETIRED #1847: the parent reads <skillDir>/SKILL.md and inlines the body into the lens prompt (lens-skill-inline.ts), so there is no read for a child to self-report and no claim left to corroborate. Nothing calls readEnumMarker with this token; the driver records the delivery itself as the LensRunResult field skillDelivered, and a stale reply that still emits the marker is inert — it blocks nothing and warns nothing.",
    consumer: "lens-skill-inline.ts",
    onAbsence:
      "nothing routes on it either way (#1847): absence is the expected state of every lens reply, and presence is ignored. The delivery fact comes from the driver's own read, not from the child.",
  },
  {
    token: "Required report sections",
    values: "caller-named top-level `## <name>` headings followed by content",
    consumer: "required-output-contract.ts",
    onAbsence:
      "a declared section that is absent or empty makes the dispatch result incomplete and names the item; fenced, indented, quoted, bulleted and table lookalikes do not count",
  },
  {
    // Not a child reply: the gap gate writes this section into a filed issue body,
    // and the /work intent gate reads it back from there (#1151).
    token: "Open points",
    values: ["CRITICAL"],
    retired: true,
    // The intent-gate reader of this section was removed with its module; the
    // writer still emits the heading (open-points-contract.ts), and no module reads
    // it back. A stale CRITICAL bullet in an issue body is therefore inert.
    retiredReason:
      "no reader remains: the /work intent gate's open-points reader was removed with its module; the writer still emits the section, so the heading is written and not read back.",
    consumer: "open-points-contract.ts",
    onAbsence:
      "no section, or no CRITICAL bullet in it → no open points; the gate passes and the spec is unchanged",
  },
];
