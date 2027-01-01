/**
 * lean-refusal — a `work-lean` run refused its ticket: which text it refused, what it says about it, the
 * label that asks for a person, and when a second run judges the ticket again.
 *
 * Nobody watches a headless run, so a refusal has to be visible once and stay quiet after that. Two
 * things bind it to the ticket's text. The step that refused records a digest of the body it read
 * (`Outcome.refusedText`), so a rerun in the same checkout replays an unchanged ticket and starts fresh on
 * a changed one. The comment opens with a marker holding the same digest, so a run with no record (a
 * fresh container) finds it on the forge and does not post again.
 *
 * The words of the ticket reach the record in one place, {@link bindRefusal}: judged by the public-hygiene
 * check as written, then made inert. The comment, the host's body, `failure.message` and the summary are
 * all read from that record.
 *
 * A run that ended on questions ({@link decisionQuestions}) is one of these refusals, under a marker of its
 * own: the same ticket text refused under `require` earlier must not silence the questions.
 */
import { createHash } from "node:crypto";
import { parsePrNumberFromResponse } from "./forge-mapping.ts";
import type { Forge } from "./forge.ts";
import { inert } from "./lean-derive-inert.ts";
import { checkedForPublish, replyPublishProblem } from "./lean-derive-publish.ts";
import { DECISION_NEXT, NEEDS_DECISION, decisionQuestions } from "./lean-derive-reply.ts";
import { WITHHELD } from "./lean-public-words.ts";
import type { AttentionOutcome } from "./lean-refusal-fields.ts";
import type { RecordedPr } from "./lean/recorded-pr.ts";
import { validPrUrl } from "./lean/state-outcome.ts";
import {
  type LeanRun,
  type LeanState,
  type Outcome,
  type Step,
  newestDecided,
} from "./lean/state.ts";
import { clip } from "./pi-spec-map.ts";
import { PI_SPEC_OMISSION_PREFIX } from "./plan-pi-spec.ts";
import { trace } from "./trace.ts";
import { applyAttentionLabel } from "./work-driver-handoff-post.ts";

/** The outcome kinds that refuse the ticket, as `ready` returns them. */
const REFUSALS: readonly string[] = ["fail", "no-spec"];

/** The only states a refused run has stood in. A log with any other step is no refusal to restart. */
const BEFORE_REFUSAL: readonly LeanState[] = ["ready", "direct", "decline"];

type FetchBody = (repoRoot: string, issue: number) => Promise<string>;

/** One digest per ticket text. CRLF, trailing blanks and the final newline are layout; a lone CR is not,
 * because the parser does not end a line there. */
export function textDigest(body: string): string {
  const text = body
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .trimEnd();
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Run a step that reads the ticket through `fetchBody`, and put the digest of what it read on a refusal.
 * A refusal raised before any read (no base, an unreadable issue) gets none: it judged no text. One bad
 * rule withholds every rule that may quote the ticket ({@link publicLines}).
 */
export async function bindRefusal(
  repoRoot: string,
  fetchBody: FetchBody,
  step: (fetchBody: FetchBody) => Promise<Outcome>,
): Promise<Outcome> {
  const read: string[] = [];
  const outcome = await step(async (root, issue) => {
    const body = await fetchBody(root, issue);
    read.push(body);
    return body;
  });
  const body = read.at(-1);
  if (!REFUSALS.includes(outcome.kind)) return outcome;
  const rules = outcome.failedRules ?? [];
  if (body === undefined) return { ...outcome, failedRules: await causeLines(repoRoot, rules) };
  const refusedText = textDigest(body);
  // The questions went through the same check, and were made inert, where the reply was read.
  if (outcome.reason === NEEDS_DECISION) return { ...outcome, refusedText };
  // "No block" is the driver's own sentence; every other rule may quote the ticket.
  const own = outcome.kind === "no-spec" ? rules : [];
  const omitted = outcome.kind === "no-spec" ? omissionLine(body) : undefined;
  const quoted = outcome.kind === "no-spec" ? (omitted === undefined ? [] : [omitted]) : rules;
  return {
    ...outcome,
    refusedText,
    failedRules: [...own, ...(await publicLines(repoRoot, quoted))],
  };
}

/** How much of one quoted line is kept. */
const QUOTE_MAX = 400;

/** Lines that may quote the ticket, as they may be published: the originals are judged together, then made
 * inert. One that fails takes all of them with it: the ones left standing would say which one it was. */
export async function publicLines(repoRoot: string, lines: string[]): Promise<string[]> {
  if (lines.length === 0) return [];
  const problem = await replyPublishProblem(repoRoot, lines.join("\n"));
  return problem === undefined
    ? [...new Set(lines.map((text) => clip(inert(text), QUOTE_MAX)))]
    : [problem];
}

/** The cause of a refusal that read no ticket: git's or the forge's words, with this host's paths rewritten. */
async function causeLines(repoRoot: string, lines: string[]): Promise<string[]> {
  const checked = await Promise.all(lines.map((text) => checkedForPublish(repoRoot, text)));
  return checked.some((c) => c === undefined) ? [WITHHELD] : checked.map((c) => c?.text ?? "");
}

/** The plan driver's own account of why it filed this ticket without a block. */
function omissionLine(body: string): string | undefined {
  const line = body.split(/\r?\n/).find((l) => l.startsWith(PI_SPEC_OMISSION_PREFIX));
  return line === undefined || line.slice(PI_SPEC_OMISSION_PREFIX.length).trim() === ""
    ? undefined
    : line;
}

/** The newest step that refused the ticket. */
function refusing(steps: readonly Step[]): Outcome | undefined {
  return [...steps].reverse().find((s) => REFUSALS.includes(s.outcome?.kind ?? ""))?.outcome;
}

/** Sha256 of a cause with what varies between two runs of it taken out: temp paths, commits, and
 * numbers that stand alone (`AC1` keeps its own). */
function causeDigest(cause: string): string {
  const stable = cause
    .replace(/\S*\/(?:tmp|var)\/\S*/g, "/")
    .replace(/\b[0-9a-f]{7,64}\b/g, "")
    .replace(/(?<!\w)\d+(?:\.\d+)?(?:m?s)?\b/g, "");
  return createHash("sha256").update(stable).digest("hex").slice(0, 12);
}

/** The comment's first line, made of the issue number and digests only. A refusal that judged no text is
 * told from another one by its cause. */
export function refusalMarker(issue: number, steps: readonly Step[]): string {
  const refused = refusing(steps);
  const text =
    refused?.refusedText ?? `none cause=${causeDigest((refused?.failedRules ?? []).join("\n"))}`;
  const kind = decisionQuestions(steps) === undefined ? "not-ready" : NEEDS_DECISION;
  return `<!-- pi-rukas:${kind} issue=${String(issue)} text=${text} -->`;
}

/** A handback's first line: the ticket text it ran on, and the report with its PR. `body` is the text now. */
export function handbackMarker(
  issue: number,
  steps: Step[],
  report: string,
  body: string | undefined,
): string {
  const pr = validPrUrl(newestDecided(steps, "publish")?.outcome?.prUrl);
  const at = pr === undefined ? "" : ` pr=${String(parsePrNumberFromResponse(pr)?.number ?? "")}`;
  const text = body === undefined ? "none" : textDigest(body);
  return `<!-- pi-rukas:handed-back issue=${String(issue)} text=${text} cause=${causeDigest(report)}${at} -->`;
}

/** The not-ready comment: the failed rules, then what a person does next. Its marker is added where it is
 * delivered. */
export function notReadyBody(issue: number, rules: string[], next: string): string {
  return [
    `work-lean: issue #${issue} is not ready to build from.`,
    "",
    ...rules.map((r) => `- ${r}`),
    "",
    next,
  ].join("\n");
}

/** What a person does next, from what was refused. */
export function refusalNext(steps: readonly Step[]): string {
  if (decisionQuestions(steps) !== undefined) return DECISION_NEXT;
  const outcome = refusing(steps);
  if (outcome?.kind === "no-spec")
    return "This ticket has no `pi-spec v1` block, so lean does not work on it. Create or regenerate the ticket with the plan driver (`/plan`), then run it again.";
  if (outcome?.refusedText === undefined)
    return "The ticket itself was not judged. Fix the cause above, then run it again.";
  return "Fix the `pi-spec v1` block, or run /plan to regenerate it, then start the run again.";
}

/**
 * Must a second run judge this refused ticket again? Only a `not-ready` record whose log never went past
 * the refusal may say yes: its ticket's text changed, or it recorded no text at all. A ticket that cannot
 * be read now is not known to have changed, so the record replays.
 */
export async function refusalIsStale(run: LeanRun, fetchBody: () => Promise<string>) {
  if (run.state !== "not-ready" || run.result === undefined) return false;
  if (run.steps.some((s) => !BEFORE_REFUSAL.includes(s.state))) return false;
  const was = refusing(run.steps)?.refusedText;
  if (was === undefined) return true;
  try {
    return textDigest(await fetchBody()) !== was;
  } catch (err) {
    trace(
      `lean #${String(run.issue)}: ticket unreadable, refusal replayed: ${(err as Error).message}`,
    );
    return false;
  }
}

/** Apply the attention label the way the `work` driver's handoff does, to the issue and to the run's own PR. Never throws: a label that did
 * not arrive is `failed` on the record, and a closed issue is owed none. */
export async function askForAttention(
  forge: Forge,
  issue: number,
  recorded: Promise<RecordedPr>,
): Promise<AttentionOutcome> {
  const state = await forge.issueView(issue).then(
    (v) => v.state,
    () => undefined,
  );
  if (state?.toLowerCase() === "closed") return "issue-closed";
  const onPr = recorded.then((pr) => {
    if (pr.kind === "ours")
      return applyAttentionLabel(forge, "pr", pr.number, "lean PR label failed");
    // One of another repository is owed no label; one nobody could ask about did not get its own.
    return pr.kind !== "unsaid";
  });
  const done = await Promise.all([
    applyAttentionLabel(forge, "issue", issue, "lean issue label failed"),
    onPr,
  ]);
  return done.every(Boolean) ? "applied" : "failed";
}

/** Does the forge already hold the comment this marker opens: the whole first line of one this account
 * wrote? Throws when it cannot be asked. */
export async function alreadySaid(
  forge: Forge,
  issue: number,
  marker: string,
  earlier: Promise<string[]> = forge.ownIssueComments(issue),
): Promise<boolean> {
  const own = await earlier.catch((err: unknown) => {
    // Without the command: it is a whole query, and the cause behind it would be cut off.
    const why = (err as Error).message.replace(/Command failed: [^\n]*\n?/, "").trim();
    throw new Error(`the earlier comments could not be read: ${why || "the forge command failed"}`);
  });
  return own.some((body) => body.split(/\r?\n/, 1)[0] === marker);
}
