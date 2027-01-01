/**
 * lean-report — what the two reporting steps of a lean run say, on each channel, and whether it arrived.
 *
 * `lean/report-handlers.ts` picks the channel and stamps the host's; this builds the text. Three claims are
 * kept apart on the record: this run posted the comment, an earlier comment that opens with the same marker
 * already says it (both `posted: true`, told apart by `reason`), or it did not arrive and why.
 */
import { checkedForPublish } from "./lean-derive-publish.ts";
import { WITHHELD, eachText, publicWords, withoutRule } from "./lean-public-words.ts";
import { handbackMarker, notReadyBody, refusalMarker, refusalNext } from "./lean-refusal.ts";
import { unpreparedLines } from "./lean-unprepared.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import { handbackOutcome } from "./lean/handback.ts";
import { askRecordedPr, deliverComment, postAttention, startHandbackReads } from "./lean/io.ts";
import { REPORT_FAILED_KIND } from "./lean/machine.ts";
import type { RecordedPr } from "./lean/recorded-pr.ts";
import type { Outcome, Step } from "./lean/state.ts";
import { oneLine } from "./lean/text-fence.ts";
import { PublicHygieneError } from "./public-hygiene-config.ts";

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
    if (step.state !== "ready") continue;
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
  recorded: Promise<RecordedPr>,
): Promise<Pick<Outcome, "attention">> {
  const attention = await postAttention(repoRoot, issue, recorded);
  return attention === undefined ? {} : { attention };
}

/** The refusal's parts, from the log. */
function refusalParts(issue: number, steps: Step[]) {
  return {
    rules: failedRulesFromLog(steps),
    marker: refusalMarker(issue, steps),
    next: refusalNext(steps),
  };
}

/** `done`, so the run still ends `not-ready` at exit 11. The host posts `report`; `reason` is its rules. */
export function hostDecline(issue: number, steps: Step[]): Outcome {
  const { rules, marker, next } = refusalParts(issue, steps);
  const bounded = rules.map((rule) => oneLine(rule, DECLINE_RULE_MAX_CHARS));
  return {
    kind: "done",
    reason: oneLine(bounded.join("; "), DECLINE_BODY_MAX_CHARS),
    report: `${marker}\n${notReadyBody(issue, bounded, next)}`,
  };
}

/** Deliver what `say` makes of the report's own words, or of {@link WITHHELD} when the adapter refused them.
 * The marker is taken from what is said: a digest of withheld words would let a reader test a guess. */
async function deliver(
  own: string,
  say: (words: string) => Promise<"posted" | "found">,
): Promise<{ how: "posted" | "found"; withheld?: string }> {
  try {
    return { how: await say(own) };
  } catch (err) {
    if (!(err instanceof PublicHygieneError)) throw err;
    return { how: await say(WITHHELD), withheld: WITHHELD };
  }
}

export async function forgeDecline(
  repoRoot: string,
  issue: number,
  steps: Step[],
): Promise<Outcome> {
  const { rules, marker, next } = refusalParts(issue, steps);
  const asked = asking(repoRoot, issue, askRecordedPr(repoRoot, steps));
  const own = notReadyBody(issue, rules, next);
  try {
    const { how, withheld } = await deliver(own, (words) => {
      const body = words === own ? own : notReadyBody(issue, [words], next);
      return deliverComment(repoRoot, issue, body, "not-ready", marker);
    });
    return {
      kind: "done",
      posted: true,
      channel: "forge",
      reason: how === "found" ? FOUND : "not-ready comment posted",
      report: withheld === undefined ? own : notReadyBody(issue, [withheld], next),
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
export function withheldReport(issue: number, steps: Step[]): string {
  return [
    ...unpreparedLines(steps),
    `work-lean: issue #${String(issue)} is handed back.`,
    "",
    `${WITHHELD.charAt(0).toUpperCase()}${WITHHELD.slice(1)}.`,
    "",
    `The operator finds the run's record on the machine that ran it: \`.pi/lean-state/${String(issue)}.json\`.`,
  ].join("\n");
}

/** The steps as a report may quote them: a step that was refused by the public-text check names no rule. */
const quotable = (ctx: HandlerCtx): HandlerCtx => ({
  ...ctx,
  steps: eachText(ctx.steps, withoutRule),
});

/** The comment opens with a marker over the ticket text and the report, so a fresh container that ends the
 * same way does not say it twice. */
export async function forgeHandback(
  repoRoot: string,
  issue: number,
  ctx: HandlerCtx,
): Promise<Outcome> {
  const reads = startHandbackReads(repoRoot, issue);
  const recorded = askRecordedPr(repoRoot, ctx.steps);
  let sent: { how?: "posted" | "found"; withheld?: string } = {};
  const post = async (root: string, n: number, body: string): Promise<void> => {
    const text = await reads?.text;
    sent = await deliver(body, (words) => {
      const said = words === body ? body : withheldReport(issue, ctx.steps);
      const marker = handbackMarker(issue, ctx.steps, publicWords(said, root), text);
      return deliverComment(root, n, said, "handback", marker, reads?.earlier);
    });
  };
  const [outcome, asked] = await Promise.all([
    handbackOutcome(quotable(ctx), post, undefined, recorded),
    asking(repoRoot, issue, recorded),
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
): Promise<Outcome> {
  const post = async () => {
    /* the host delivers the body from the result */
  };
  const recorded = askRecordedPr(repoRoot, ctx.steps);
  const outcome = await handbackOutcome(quotable(ctx), post, undefined, recorded);
  if (outcome.report === undefined) return outcome;
  const checked = await checkedForPublish(repoRoot, outcome.report);
  return checked === undefined
    ? { ...outcome, report: withheldReport(issue, ctx.steps), withheld: WITHHELD }
    : { ...outcome, report: checked.text };
}
