/** Duplicate-risk child prompt and marker parser, split from plan-investigate. */
import { DESCRIPTOR_DATA_FRAMING } from "./plan-angles.ts";
import type { MechanicalInventory } from "./plan-draft.ts";
import { renderPriorContext } from "./plan-draft.ts";
import type { DuplicateRisk, DuplicateRiskLevel } from "./plan-investigate.ts";
import { forbiddenPhrasesBlock } from "./plan-prior-context.ts";
import type { PlanType } from "./plan-types.ts";

/**
 * The duplicate-risk prompt. The mechanical inventory is only a mechanical
 * scan: it cannot see semantic overlap a different title hides, so the risk
 * call goes to an explore. SECURITY (six-lens re-review, PR #640): the
 * descriptor is untrusted operator input — the same DESCRIPTOR_DATA_FRAMING
 * constant as the angle and gap-gate prompts, one copy.
 *
 * REVERSAL vocabulary (vipune fixture run, C6): a CLOSED issue whose work
 * LANDED is prior art or a reversal target, never duplicate work — the old
 * prompt hard-blocked a deliberate reversal of a completed decision with no
 * path to filing. And the operator's context is threaded in so an explicit
 * acknowledgment ("this deliberately reverses #103") deterministically
 * reaches the risk child — the no-knob override path.
 *
 * #1856: `sourceIssue` names the existing issue this plan is FOR. Its descriptor
 * is a near-copy of that issue's own title, so without this line the child's
 * most confident duplicate is the ticket under plan. Absent → the prompt is
 * byte-identical to what it was before.
 */
export function duplicateRiskPrompt(
  type: PlanType,
  descriptor: string,
  inv: MechanicalInventory,
  priorContext: { source: string; fact: string }[] = [],
  forbiddenPhrases?: string[],
  sourceIssue?: number,
): string {
  const forbidden = forbiddenPhrasesBlock(forbiddenPhrases ?? []);
  const prior =
    priorContext.length > 0
      ? ` PM has already established: ${renderPriorContext(priorContext)} — if this context explicitly acknowledges an issue as prior art or a deliberate reversal, that issue is RECONCILED and must not raise the risk above medium.`
      : "";
  const subject =
    sourceIssue === undefined
      ? ""
      : ` This check covers the plan of EXISTING issue #${sourceIssue} (or one of its own split children, written #${sourceIssue}-1, #${sourceIssue}-2 …): that issue and its split children are the SUBJECT of this plan, never its duplicate — do not report them as duplicates, and a verdict that names nothing else is low or none.`;
  return [
    `${DESCRIPTOR_DATA_FRAMING}DUPLICATE RISK CHECK for a proposed ${type} ticket: "${descriptor}".`,
    `Mechanical scan found: ${
      inv.related.map((r) => `#${r.number} (${r.state}) ${r.title}`).join("; ") ||
      "no related issues"
    }.${prior}${forbidden}${subject}`,
    "Assess whether filing this ticket would duplicate existing work — check open + recently closed issues (gh issue list --state all --search '<keyword>' --limit 10) and vipune.",
    "high means DUPLICATE: an OPEN issue (or closed-but-unlanded work) already covers this scope. A CLOSED issue whose work landed is prior art or a REVERSAL target, not a duplicate — report medium at most and NAME the issue so the spec can reference it.",
    "Return a short verdict: DUPLICATE_RISK: high|medium|low|none plus 2-3 sentences of rationale with issue numbers.",
  ].join(" ");
}

/**
 * Parse the duplicate-risk child's marker line (absent marker → medium).
 *
 * Two hardenings from the live vipune fixture run (verified 2026-09-09):
 * the reply often ECHOES the prompt's template ("DUPLICATE_RISK:
 * high|medium|low|none") before the real verdict, and a first-match parse
 * read the echoed "high" as a HIGH hard-stop. A verdict immediately
 * followed by `|` is the menu, not a verdict, and the LAST real marker
 * wins (the verdict line closes the reply). The rationale is taken from
 * AROUND the matched marker rather than a blind head-slice, so the
 * operator sees the reasoning, not the child's task restatement.
 */
export function parseDuplicateRisk(text: string): DuplicateRisk {
  const re = /DUPLICATE_RISK\s*[:—-]\s*(high|medium|low|none)\b(?!\s*\|)/gi;
  let last: RegExpExecArray | undefined;
  for (const m of text.matchAll(re)) last = m;
  if (!last) return { level: "medium", rationale: text.slice(0, 400) };
  return {
    // The alternation admits exactly the four levels, so the captured group is
    // already a `DuplicateRiskLevel` once lower-cased; the cast records that the
    // regex and the union are one list, not two.
    level: (last[1] ?? "medium").toLowerCase() as DuplicateRiskLevel,
    rationale: text.slice(last.index, last.index + 400),
  };
}
