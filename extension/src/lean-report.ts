/**
 * lean-report — what the two reporting steps of a lean run say, on each channel, and whether it arrived.
 *
 * `lean/report-handlers.ts` picks the channel and stamps the host's; this builds the text. Three claims are
 * kept apart on the record: this run posted the comment, an earlier comment that opens with the same marker
 * already says it (both `posted: true`, told apart by `reason`), or it did not arrive and why.
 */
import { checkedForPublish } from "./lean-derive-publish.ts";
import { DECISION_NEXT, decisionQuestions } from "./lean-derive-reply.ts";
import { handbackMarker, notReadyBody, refusalMarker, refusalNext } from "./lean-refusal.ts";
import { unpreparedLines } from "./lean-unprepared.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { Rewind } from "./lean/handback-rewind.ts";
import { handbackOutcome } from "./lean/handback.ts";
import { deliverComment, postAttention, startHandbackReads } from "./lean/io.ts";
import { REPORT_FAILED_KIND } from "./lean/machine.ts";
import type { Outcome, Step } from "./lean/state.ts";
import { oneLine } from "./lean/text-fence.ts";
import { PublicHygieneError } from "./public-hygiene-config.ts";

type RewindTo = (verifiedHead: string) => Promise<Rewind>;

/**
 * How much of one refused rule the host-channel `decline` body carries, and how much of the joined body the
 * whole record carries. Each rule passes the same `oneLine` every other piece of untrusted prose here goes
 * through, and the joined total is bounded separately: a per-rule clip does not bound a run that refused the
 * spec on a hundred rules.
 */
const DECLINE_RULE_MAX_CHARS = 200;
const DECLINE_BODY_MAX_CHARS = 1000;

/**
 * The newest DECIDED `ready` or `specify` step whose outcome carries `failedRules` — read from the step log,
 * the durable record, rather than from a closure only a live `ready` fills. `specify` is consulted because it
 * is the other state that can refuse a run, and `ready` is asked LAST so its rules shadow an earlier round's.
 */
function failedRulesFromLog(steps: Step[]): string[] {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step === undefined || step.outcome === undefined) continue;
    if (step.state !== "ready" && step.state !== "specify") continue;
    const rules = step.outcome.failedRules;
    if (Array.isArray(rules) && rules.length > 0) return rules;
  }
  return ["no failed rule was recorded on the step log"];
}

const FOUND = "an earlier comment already says this";

/** The label, asked for beside the comment and never after it: the report's own wall must not grow by it. */
async function asking(
  repoRoot: string,
  issue: number,
  steps: Step[],
): Promise<Pick<Outcome, "attention">> {
  const attention = await postAttention(repoRoot, issue, steps);
  return attention === undefined ? {} : { attention };
}

/** The refusal's parts, from the log. Questions keep their own comment: no marker, no report, no label. */
function refusalParts(issue: number, steps: Step[]) {
  const questions = decisionQuestions(steps) !== undefined;
  return {
    questions,
    rules: failedRulesFromLog(steps),
    marker: questions ? undefined : refusalMarker(issue, steps),
    next: questions ? DECISION_NEXT : refusalNext(steps),
  };
}

/** `done`, so the run still ends `not-ready` at exit 11. The host posts `report`; `reason` is its rules. */
export function hostDecline(issue: number, steps: Step[]): Outcome {
  const { questions, rules, marker, next } = refusalParts(issue, steps);
  const bounded = rules.map((rule) => oneLine(rule, DECLINE_RULE_MAX_CHARS));
  return {
    kind: "done",
    reason: oneLine(bounded.join("; "), DECLINE_BODY_MAX_CHARS),
    ...(questions ? {} : { report: `${marker}\n${notReadyBody(issue, bounded, next)}` }),
  };
}

export async function forgeDecline(
  repoRoot: string,
  issue: number,
  steps: Step[],
): Promise<Outcome> {
  const { questions, rules, marker, next } = refusalParts(issue, steps);
  const asked = questions ? {} : asking(repoRoot, issue, steps);
  const body = notReadyBody(issue, rules, next);
  try {
    const how = await deliverComment(repoRoot, issue, body, "not-ready", marker);
    return {
      kind: "done",
      posted: true,
      channel: "forge",
      ...(questions
        ? {}
        : { reason: how === "found" ? FOUND : "not-ready comment posted", report: body }),
      ...(await asked),
    };
  } catch (err) {
    // NOT `done`: the step log memoizes a completed step forever, so a swallowed throw here would read as
    // "the comment was posted" when it meant "the network dropped". `report-failed` records the attempt
    // honestly; the run still ends `not-ready` at exit 11 and it is NOT retried on resume.
    return {
      kind: REPORT_FAILED_KIND,
      posted: false,
      channel: "forge",
      reason: `comment not posted: ${(err as Error).message}`,
      ...(await asked),
    };
  }
}

/** What stands in for a report whose own words may not be published. */
function withheldReport(issue: number, problem: string, steps: Step[]): string {
  return [
    ...unpreparedLines(steps),
    `work-lean: issue #${String(issue)} is handed back.`,
    "",
    `The report is withheld: ${problem}. The text is in the run's own step reports, on the machine that ran it: \`.pi/lean-state/${String(issue)}.json\`.`,
  ].join("\n");
}

/** The comment opens with a marker over the ticket text and the report, so a fresh container that ends the
 * same way does not say it twice. */
export async function forgeHandback(
  repoRoot: string,
  issue: number,
  ctx: HandlerCtx,
  rewind: RewindTo,
): Promise<Outcome> {
  const reads = startHandbackReads(repoRoot, issue);
  const sent: { how?: "posted" | "found"; withheld?: string } = {};
  const post = async (root: string, n: number, body: string): Promise<void> => {
    const marker = handbackMarker(issue, ctx.steps, body, await reads?.text);
    try {
      sent.how = await deliverComment(root, n, body, "handback", marker, reads?.earlier);
    } catch (err) {
      if (!(err instanceof PublicHygieneError)) throw err;
      const checked = await checkedForPublish(root, body);
      sent.withheld = "problem" in checked ? checked.problem : "the forge refused its text";
      const notice = withheldReport(issue, sent.withheld, ctx.steps);
      sent.how = await deliverComment(root, n, notice, "handback", marker, reads?.earlier);
    }
  };
  const [outcome, asked] = await Promise.all([
    handbackOutcome(ctx, post, rewind),
    asking(repoRoot, issue, ctx.steps),
  ]);
  return {
    ...outcome,
    ...(outcome.posted === true && sent.how === "found" ? { reason: FOUND } : {}),
    ...(sent.withheld === undefined ? {} : { withheld: sent.withheld }),
    ...asked,
  };
}

/** The host posts `report` itself, and no adapter checks it there, so the same check runs here. */
export async function hostHandback(
  repoRoot: string,
  issue: number,
  ctx: HandlerCtx,
  rewind: RewindTo,
): Promise<Outcome> {
  const outcome = await handbackOutcome(
    ctx,
    async () => {
      /* the host delivers the body from the result */
    },
    rewind,
  );
  if (outcome.report === undefined) return outcome;
  const checked = await checkedForPublish(repoRoot, outcome.report);
  return "problem" in checked
    ? {
        ...outcome,
        report: withheldReport(issue, checked.problem, ctx.steps),
        withheld: checked.problem,
      }
    : { ...outcome, report: checked.text };
}
