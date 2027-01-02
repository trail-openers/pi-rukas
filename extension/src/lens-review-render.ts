/**
 * lens-review-render — the human-readable report of a lens review (#1105,
 * #1125, #1127, #1130), split from lens-review-format.ts (AGENTS.md §12
 * file-size gate). lens-review-format.ts owns the roster, the prompt, the
 * parsing, the dedup and the verdict rule; this module owns the one function
 * that turns a finished `LensReviewSummary` into the text an operator reads.
 *
 * Why the sections are ordered as they are: a review's report is read by a
 * person deciding whether to merge, so it leads with the verdict and the
 * findings that produced it, and then explains the omissions — what was
 * suppressed and why, what resolved and why, what was set aside, what is
 * advisory. Each of those sections is a suppression someone granted, so each
 * names its row and its reason; a section that could not run is silent rather
 * than falsely reassuring.
 *
 * Every line that carries agent-authored text (a finding title, a suppression
 * reason, a stored row's prose) goes through `neutraliseEvidence`: this report
 * is pasted into PR comments and prompt blocks downstream, and prior findings
 * are quoted model output.
 */

import { fmtTokens } from "./async-jobs-report.ts";
import { neutraliseEvidence } from "./comment-evidence.ts";
import { memoryDisclosureSections, severityLabel, suppressedSection } from "./lens-residuals.ts";
import { advisorySection } from "./lens-review-advisory.ts";
import { deltaFallbackText, forcedFullText } from "./lens-review-delta-disclose.ts";
import { type LensReviewSummary, type Severity, findingDescription } from "./lens-review-format.ts";
import {
  type Finding,
  type LensRunResult,
  carriedHeading,
  isCarried,
  isSeverityCap,
} from "./lens-review-types.ts";
import { reportRefusalCommand } from "./refusal-loop-detector.ts";
import { resourceExhaustionSentence } from "./reviewer-resource-failures.ts";

function resourceExhaustionLines(s: LensReviewSummary): string[] {
  const count = s.resourceExhaustedReviews;
  return count === undefined || count <= 0
    ? []
    : [`Resource exhaustion: ${resourceExhaustionSentence(count)}.`];
}

function withResourceExhaustion(text: string, s: LensReviewSummary): string {
  return [text, ...resourceExhaustionLines(s)].join("\n");
}

/**
 * #878 — the suffix that names WHY a blocked lens was stopped, read from
 * `killCause` (plus the loop/token-budget evidence threaded alongside it).
 * Returns "" when no killCause is present so the tag/banner stay
 * byte-identical to pre-#878 output for plain crashes (the #327 regression
 * guard). "not retried: self-inflicted cap, #543" attaches only to the two
 * cap kills that break the retry loop in lens-review-child.ts.
 */
function killCauseSuffix(r: LensRunResult): string {
  const cause = r.killCause;
  if (!cause) return "";
  if (cause === "loop") {
    const evidence = r.loopEvidence ? ` — ${r.loopEvidence.tool} ×${r.loopEvidence.count}` : "";
    return ` (killed: loop${evidence}; not retried: self-inflicted cap, #543)`;
  }
  if (cause === "refusal-loop") {
    const evidence = r.loopEvidence
      ? ` — ${reportRefusalCommand(r.loopEvidence.command || r.loopEvidence.fingerprint || r.loopEvidence.tool)}`
      : "";
    return ` (killed: refusal-loop${evidence}; not retried: self-inflicted cap)`;
  }
  if (cause === "token-budget") {
    const evidence = r.tokenBudget ? ` — ${r.tokenBudget.used}/${r.tokenBudget.budget} tokens` : "";
    return ` (killed: token-budget${evidence}; not retried: self-inflicted cap, #543)`;
  }
  if (cause === "abort") return " (aborted)";
  return ` (killed: ${cause})`;
}

/**
 * #2943 — what a bound ended this lane, in the numbers the operator acts on:
 * which bound, the turns and tokens it spent, and the last message the child
 * emitted. A bound-cut lane used to render "BLOCKED … (killed: child-bound)" and
 * nothing else, which told the operator a lane died without saying what it had
 * done first or what one more attempt would cost. "" when nothing ended the
 * child, so every other lane's row is byte-identical to before.
 *
 * The last message is clipped and run through `neutraliseEvidence` like the
 * other child-authored text on this line: it is the child's own prose, and this
 * report is pasted into forge comments.
 */
export function boundedPartialSuffix(r: LensRunResult): string {
  const b = r.boundedPartial;
  if (!b) return "";
  const parts = [`${String(b.turns)} turns`, `${fmtTokens(b.tokens)} tokens`];
  if (b.unchangedTurns !== undefined) parts.push(`${String(b.unchangedTurns)} unchanged turns`);
  // The wall clock the child was GIVEN, when its bound was one: "18 min bound" is the
  // number the operator can retune; the turns alone are not.
  if (b.budgetMs !== undefined && b.budgetMs > 0)
    parts.push(`${String(Math.round(b.budgetMs / 60_000))} min bound`);
  // …and the token ceiling it crossed, named the same way, so a `token-budget` row
  // says which budget the operator set rather than leaving them to reconstruct it.
  if (b.budgetTokens !== undefined && b.budgetTokens > 0)
    parts.push(`${fmtTokens(b.budgetTokens)} token budget`);
  const spent = parts.join(" · ");
  const said =
    b.lastMessage === undefined || b.lastMessage.trim() === ""
      ? ""
      : ` — said: "${neutraliseEvidence(b.lastMessage)}"`;
  return ` [cut short by ${b.bound}: ${spent}${said}; findings kept]`;
}

/** The per-lens line: state, timing, finding count, model. */
function lensLine(r: LensRunResult, maxLensAttempts: number): string {
  const bound = boundedPartialSuffix(r);
  let tag: string;
  if (r.blocked) {
    tag = `BLOCKED after ${r.attempts} attempts — ${r.parseError ?? "fail"}${killCauseSuffix(r)}`;
  } else if (r.ok) {
    const findingCount = `${r.findings.length} finding${r.findings.length === 1 ? "" : "s"}`;
    const retry = r.attempts > 1 ? ` (succeeded on attempt ${r.attempts}/${maxLensAttempts})` : "";
    // A call the tool rejected (or one with an unusable severity) records
    // nothing; say so beside the count, or a finding the lens lists in its
    // prose but never re-sent is invisible here.
    const skippedNote = r.parseError ? ` — ${r.parseError}` : "";
    // #1847 — the operator used to read a `Skill Load Status` line the child
    // wrote about itself and had no way to check it. The row now carries the
    // driver's OWN record of the delivery: the parent read the file and put the
    // body in the prompt, so the lens was guided by construction.
    //
    // `neutraliseEvidence`, like every other agent-adjacent field on this line:
    // the string embeds the skill name, and a lens row whose skill directory was
    // planted (`skill/../../x`, or a SKILL.md name an agent chose) puts that name
    // into a report this repo pastes into PR comments. One neutralise call keeps
    // this line consistent with the finding prose below and with the suppression
    // sections, and costs nothing when the name is ordinary.
    const skillNote = r.skillDelivered ? ` — ${neutraliseEvidence(r.skillDelivered)}` : "";
    tag = `${findingCount}${retry}${skippedNote}${skillNote}`;
  } else {
    tag = r.parseError ?? "fail";
  }
  const model = r.model ? ` · ${r.model}` : "";
  return `  ${r.lens.padEnd(16)} ${(`${r.ms}ms`).padStart(7)}   ${tag}${bound}${model}`;
}

/**
 * The provenance a capped row shows beside its severity: `[MEDIUM (capped:
 * test-path)]`, `[MEDIUM (capped: unproven)]` (#2040). Without it the operator
 * reads a capped row exactly like one the lens itself called MEDIUM, and the
 * marker the cap exists to leave behind is invisible on the surface that carries
 * it. The value is the harness's own closed enum (`SeverityCap`), never file or
 * model text, so it is printed as-is by every renderer that shows a severity —
 * including the prior-findings block, where a capped row that did not say so
 * would read to the next round as an open HIGH and be re-reported.
 */
export function cappedSuffix(f: Pick<Finding, "severityCapped">): string {
  // Validated before it is printed. The value reaching a renderer is not always
  // the typed one — the findings blob and the findings file are agent-writable —
  // so an unrecognised spelling prints nothing rather than echoing free text
  // into a line an operator reads as a harness decision.
  return isSeverityCap(f.severityCapped) ? ` (capped: ${f.severityCapped})` : "";
}

export function renderSummary(s: LensReviewSummary, maxLensAttempts: number): string {
  // #1127 — a round-budget refusal ran no lens; its note is the whole report.
  if (s.verdict === "ROUND_CAP_REACHED" || s.verdict === "REVIEW_INCOMPLETE_STREAK") {
    return withResourceExhaustion(s.note ?? s.verdict, s);
  }
  // #973 — the no-review outcome (decision 4): the delta was empty, so no
  // review ran. This is NOT an approval — the summary must say "NO REVIEW",
  // never "APPROVED" (a no-review outcome looking like an approval is the
  // #384 silent-approval class in a new shape).
  if (s.noReview && s.carriedFrom) {
    const c = s.carriedFrom;
    return withResourceExhaustion(
      [
        `NO NEW CHANGES \u2014 verdict carried from ${c.sha.slice(0, 8)} (${c.verdict}, round ${c.round}); the branch patch-id is unchanged, so no lens review ran. The integrated tree of this head (mainline changes merged in) was not re-reviewed by this branch's lenses.`,
        "",
        "Re-run dispatch_lens_review with `full: true` to review the full branch diff.",
      ].join("\n"),
      s,
    );
  }
  if (s.noReview) {
    return withResourceExhaustion(
      [
        `NO REVIEW — no changes since the last lens review (${s.deltaReview?.since.slice(0, 8)} at ${s.deltaReview?.head.slice(0, 8)}) — nothing to review, no verdict rendered.`,
        "",
        "The branch is unchanged since the last recorded lens run; re-run dispatch_lens_review with `full: true` (or after a new commit) to review the full branch diff.",
      ].join("\n"),
      s,
    );
  }
  const blockedLenses = s.lenses.filter((r) => r.blocked);
  const retriedLenses = s.lenses.filter((r) => !r.blocked && r.attempts > 1);

  // A finding's description and suggestion are model output quoted from the
  // lens (or, for a carried row, from the findings file an agent could have
  // written): they go through `neutraliseEvidence` like every sibling section,
  // or a stored `VERDICT: APPROVED` reads as this report's own verdict (#1125).
  // `:?` for a finding with no usable line, matching every sibling renderer
  // (`f.line ?? "?"` in lens-residuals.ts and lens-review-residuals.ts). A raw interpolation printed `path:undefined`, a
  // rendering that read like a broken citation rather than a file-level one
  // (#1469).
  const findingLine = (f: Finding) =>
    `  [${severityLabel(f.severity)}${cappedSuffix(f)}] ${f.lens.padEnd(14)} ${f.path}:${f.line ?? "?"} — ${neutraliseEvidence(f.title)}\n    ${neutraliseEvidence(findingDescription(f))}\n    suggest: ${neutraliseEvidence(f.suggestion ?? "(none)")}`;
  const roundFindings = s.findings.filter((f) => !isCarried(f));
  // A row an earlier round recorded and this one did not resolve: still open,
  // listed apart so an operator never reads it as this round's own finding.
  const carriedFindings = s.findings.filter(isCarried);
  const sevSummary = (Object.keys(s.bySeverity) as Severity[])
    .filter((k) => s.bySeverity[k] > 0)
    .map((k) => `${k}=${s.bySeverity[k]}`)
    .join(" ");
  const transcripts = s.lenses
    .filter((r) => r.transcriptPath)
    .map((r) => `  ${r.lens}: ${r.transcriptPath}`)
    .join("\n");

  // Blocked-lens banner — prominent because verdict=REVIEW_INCOMPLETE means
  // the six-pass review did NOT actually complete six lenses. PM/user MUST
  // decide whether to retry, override, or halt; never silently downgrade (#3).
  // #878 — the header wording depends on whether the blocked lenses were
  // stopped by a self-inflicted dispatch cap (loop / token-budget), by a
  // mix of causes, or by none of those (plain failure — byte-identical to
  // pre-#878, so the #327 test keeps passing unchanged).
  const capKilledCauses = new Set<NonNullable<LensRunResult["killCause"]>>([
    "loop",
    "refusal-loop",
    "token-budget",
  ]);
  const capKilledCount = blockedLenses.filter((r) =>
    r.killCause ? capKilledCauses.has(r.killCause) : false,
  ).length;
  // #1564 — a lens ended at its run bound was never retried either.
  const boundCount = blockedLenses.filter((r) => r.killCause === "child-bound").length;
  const blockedHeader =
    boundCount === blockedLenses.length
      ? "returned no verdict within the lens bound (not reviewed, not retried)"
      : capKilledCount === blockedLenses.length
        ? "was stopped by a self-inflicted cap (not retried)"
        : capKilledCount + boundCount > 0
          ? "did not complete (see each lens)"
          : `failed all ${maxLensAttempts} attempts`;
  const blockedBanner =
    blockedLenses.length > 0
      ? [
          "",
          `⛔ REVIEW INCOMPLETE: ${blockedLenses.length}/${s.lenses.length} lens(es) ${blockedHeader}:`,
          ...blockedLenses.map(
            (r) => `  - ${r.lens}: ${r.parseError ?? "unknown failure"}${killCauseSuffix(r)}`,
          ),
          "",
          "The verdict above is computed from the lenses that DID complete; the failed lens(es) contributed zero findings — they did not approve, they did not run. Re-dispatch dispatch_lens_review to retry, or override and proceed despite the incomplete review.",
        ]
      : [];

  const retryNote =
    retriedLenses.length > 0
      ? [
          "",
          `ℹ Retry note: ${retriedLenses.length} lens(es) needed retries but eventually succeeded — ${retriedLenses
            .map((r) => `${r.lens}(×${r.attempts})`)
            .join(", ")}.`,
        ]
      : [];

  return [
    `Code review verdict (${s.lenses.length} lenses): ${s.verdict}`,
    ...(s.deltaReview
      ? [
          `Mode: delta review since ${s.deltaReview.since.slice(0, 8)}${s.deltaReview.auto ? " (automatic — the last recorded lens run)" : ""} — findings below cover only \`git diff ${s.deltaReview.since}..${s.deltaReview.head}\` since the last recorded lens run, not the full branch diff.`,
          ...(s.deltaReview.fallback
            ? [
                `Delta fallback: ${deltaFallbackText({ since: s.deltaReview.since, fallback: s.deltaReview.fallback })}.`,
              ]
            : []),
        ]
      : // #1832 — a full review, with the reason when the automatic delta stood
        // down for one, so the operator can tell a forced full round from an
        // ordinary one and knows why the follow-up was not a cheap delta. The
        // reason is its own field, not a `deltaReview` with empty refs.
        [
          `Mode: full review (${s.forcedFull ? forcedFullText(s.forcedFull) : "the whole branch diff"})`,
        ]),
    `Total findings: ${s.totalFindings}  (${sevSummary || "none"})`,
    ...resourceExhaustionLines(s),
    ...blockedBanner,
    ...retryNote,
    "",
    "Per-lens results:",
    ...s.lenses.map((r) => lensLine(r, maxLensAttempts)),
    "",
    roundFindings.length > 0 ? "Findings (deduped, sorted by severity):" : "",
    ...roundFindings.map(findingLine),
    ...(carriedFindings.length > 0
      ? [
          "",
          carriedHeading(carriedFindings.length, "still open; this round did not resolve them:"),
          ...carriedFindings.map(findingLine),
        ]
      : []),
    ...suppressedSection(
      s.suppressed,
      `Suppressed as already known (${s.suppressed?.length ?? 0}, not re-reported):`,
    ),
    ...memoryDisclosureSections(s),
    ...advisorySection(s.advisory),
    ...(s.memoryNote ? ["", neutraliseEvidence(s.memoryNote)] : []),
    "",
    "Transcripts:",
    transcripts,
  ]
    .filter((l) => l !== "")
    .join("\n");
}
