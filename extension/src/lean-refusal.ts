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
 * A run that ended on questions ({@link decisionQuestions}) is outside both: it keeps its own comment and
 * its record replays until a person removes it.
 */
import { createHash } from "node:crypto";
import { parsePrNumberFromResponse } from "./forge-mapping.ts";
import type { Forge } from "./forge.ts";
import { inert } from "./lean-derive-inert.ts";
import { replyPublishProblem } from "./lean-derive-publish.ts";
import { NEEDS_DECISION, decisionQuestions } from "./lean-derive-reply.ts";
import type { AttentionOutcome } from "./lean-refusal-fields.ts";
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

/** The outcome kinds that refuse the ticket, as `ready` and `specify` return them. */
const REFUSALS: readonly string[] = ["fail", "no-spec", "no-red-test"];

/** The only states a refused run has stood in. A log with any other step is no refusal to restart. */
const BEFORE_REFUSAL: readonly LeanState[] = ["ready", "direct", "specify", "decline"];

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
 * A refusal raised before any read (no base, an unreadable issue) gets none: it judged no text.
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
  if (body === undefined || !REFUSALS.includes(outcome.kind) || outcome.reason === NEEDS_DECISION)
    return outcome;
  const omitted = outcome.kind === "no-spec" ? omissionLine(body) : undefined;
  const rules: Quote[] = (outcome.failedRules ?? []).map((text) => ({ text, from: SPEC_BLOCK }));
  if (omitted !== undefined) rules.push({ text: omitted, from: OMISSION });
  return {
    ...outcome,
    refusedText: textDigest(body),
    failedRules: await publicRules(repoRoot, rules),
  };
}

/** One line of a refusal, and the section of the ticket whose words it may hold. */
interface Quote {
  text: string;
  from: string;
}
const SPEC_BLOCK = "the ticket's `pi-spec v1` block";
const OMISSION = "the ticket's `pi-spec block omitted` line";

/** How much of one quoted line is kept. */
const QUOTE_MAX = 400;

/** The lines as they may be published: the original is judged first, and one that fails gives way to the
 * rule that fired and the section that holds the text. */
async function publicRules(repoRoot: string, lines: Quote[]): Promise<string[]> {
  const clean =
    (await replyPublishProblem(repoRoot, lines.map((l) => l.text).join("\n"))) === undefined;
  const out: string[] = [];
  for (const { text, from } of lines) {
    const problem = clean ? undefined : await replyPublishProblem(repoRoot, text);
    out.push(
      problem === undefined
        ? clip(inert(text), QUOTE_MAX)
        : `a rule that quotes ${from} is withheld: ${problem}`,
    );
  }
  return [...new Set(out)];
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
  return `<!-- pi-rukas:not-ready issue=${String(issue)} text=${text} -->`;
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
  if (decisionQuestions(run.steps) !== undefined) return false;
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

/** Apply the attention label the way the `work` driver's handoff does. Never throws: a label that did
 * not arrive is `failed` on the record, and a closed issue is owed none. */
export async function askForAttention(
  forge: Forge,
  issue: number,
  steps: Step[],
): Promise<AttentionOutcome> {
  const state = await forge.issueView(issue).then(
    (v) => v.state,
    () => undefined,
  );
  if (state?.toLowerCase() === "closed") return "issue-closed";
  const url = validPrUrl(newestDecided(steps, "publish")?.outcome?.prUrl);
  const pr = url === undefined ? undefined : parsePrNumberFromResponse(url)?.number;
  const done = await Promise.all([
    applyAttentionLabel(forge, "issue", issue, "lean issue label failed"),
    ...(pr === undefined ? [] : [applyAttentionLabel(forge, "pr", pr, "lean PR label failed")]),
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
    throw new Error(`the earlier comments could not be read: ${(err as Error).message}`);
  });
  return own.some((body) => body.split(/\r?\n/, 1)[0] === marker);
}
