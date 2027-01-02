/**
 * lean/publish-body — the PR description the publish step opens with.
 *
 * The body is the run's OWN claim about itself, written from the step log rather
 * than a model's recollection: one row per acceptance criterion, with the test that
 * answers for it and the verdict the run's own gate recorded. A reviewer
 * can tell which criteria were executed and which were never run — the question a
 * prose PR description lets a writer blur.
 *
 * Everything untrusted goes through `text-fence`: criterion text is whatever the
 * issue author typed, and the verify reason is the tail of a build log. Both arrive
 * as markdown in the same document as the structure above them, so without the fence
 * a `\n### ` inside either becomes a section of the PR body.
 *
 * Every line is emitted unconditionally except where stated: a reader must tell "not
 * run" apart from "not applicable".
 */
import type { BindingRefusalPrefix } from "../adversarial-ledger-binding.ts";
import { testGateHead } from "../lean-certified-head.ts";
import type { DirectVerifyRecord, TicketReviewRecord } from "../lean-direct-fields.ts";
import { type DirectTakenBack, takenBackLines } from "../lean-direct-taken-back.ts";
import { WITHHELD } from "../lean-public-words.ts";
import { ticketReviewDisclosure } from "../lean-ticket-review.ts";
import { UNPREPARED_SENTENCE } from "../lean-unprepared.ts";
import type { SpecSource } from "./spec-for.ts";
import type { PiSpec } from "./spec.ts";
import { oneLine } from "./text-fence.ts";

/** The marker that says which renderer produced this body, for a later reader. */
const BODY_MARKER = "<!-- work-lean v1 -->";
const DRAFT_LINE =
  "- draft: verification is not green, a criterion needs a human, or a command criterion was not runnable";
const DRAFT_WORDING = /\bdrafts?\b|\bnot[\s-]+verified\b/i;

/**
 * The acceptance table quotes the issue's contract, not the run's status. Exclude that
 * quoted table from the ready-wording check; the host block after Run remains covered.
 */
function readyWordingProblem(body: string): boolean {
  const lines = body.split("\n");
  const acceptanceAt = lines.indexOf("## Acceptance criteria");
  const verificationAt = lines.indexOf("## Verification");
  if (acceptanceAt < 0 || verificationAt <= acceptanceAt) return DRAFT_WORDING.test(body);
  return DRAFT_WORDING.test(
    [...lines.slice(0, acceptanceAt), ...lines.slice(verificationAt)].join("\n"),
  );
}

/**
 * A path the body may print: a PRINT filter (no whitespace, no shell or markdown
 * metacharacters, no newline that could end the table row), not the pipeline's
 * traversal rule — `specify-tree`'s `pathProblem` refuses a test file at capture
 * time, and a path in the step log passed that gate. Tightening it here would drop
 * the paths the record says cover a criterion. Anything else is dropped.
 */

/** A base sha is printed only when it really is a full commit id. */
const FULL_SHA = /^[0-9a-f]{40}$/;

/** How long a printed command may be before the body clips it. */

export interface PublishBodyInput {
  issue: number;
  spec: PiSpec;
  /**
   * Where the contract came from. `derived` prints a provenance line under the
   * table: an authored list says what the author asked for, a derived one says what
   * a model read into the ticket, and only the second needs checking against the
   * issue. Absent (or `issue`) prints nothing.
   */
  specSource?: SpecSource;
  /** What the direct gate says of the head (`directGreenAt`); absent when it left no green. */
  directGreen?: string;
  /**
   * The criterion ids the gate EXECUTED as `command` criteria and that exited 0,
   * read off the verify record. A `command` row whose id is not here was not run
   * and says `not runnable (command is not a repo test path)` — it never borrows
   * the gate's overall verdict, which is about the tests and the tiers.
   */
  commandCriteria?: string[];
  /**
   * Why the gate did not execute each `command` criterion, keyed by criterion id —
   * e.g. the path it names is absent at base. When a row's id is absent the cell
   * says only `not executed (command)`; when present it says why, which is the
   * difference between an issue to fix and a step to re-run.
   */
  commandNotRunnable?: Record<string, string>;
  /** An `attempts` run's verdict as this step can state it (`readyLines`): CI has not run yet. */
  ready?: readonly string[];
  /** The run is unprepared: the sentence under "Verification" says so. */
  notConfigured?: boolean;
  draft: boolean;
  version: string;
  models: Record<string, string>;
  baseSha: string;
  /** The commit this step publishes. */
  head: string;
  /** A gate that passed the project tests at this head, when one is recorded. */
  testGateGreenAt?: string;
  /** The certified head and the gate/checks that established it, once the PR is ready. */
  verified?: {
    head: string;
    gate: string;
    checks: readonly string[];
  };
  /**
   * The commit the branch's latest completed lens review covered, read off the review
   * ledger. Absent when no completed lens review is on file for the branch.
   */
  reviewedHead?: string;
  /** A host's `tehas:spec v1` block (`issue-spec-block.ts`), printed last. */
  specBlock?: string;
  /** Findings left by the direct step's whole-change review. */
  ticketReview?: TicketReviewRecord;
  /** The protected paths the direct step's folds took back (#3269): one "Taken back" line under
   *  "Verification", so the person who owns those files learns the child changed them. */
  takenBack?: DirectTakenBack;
}

/**
 * The input without the words of a ticket or a model: the structure and the driver's own facts stay. All of
 * them go together, because what is left standing would say which one the public-text check refused.
 * A host's spec block stays: a host reads it, so a refusal of that one hands the run back.
 */
export function withheldInput(o: PublishBodyInput): PublishBodyInput {
  const { commandNotRunnable: _why, takenBack: _paths, ticketReview, ready, ...rest } = o;
  return {
    ...rest,
    spec: { ...o.spec, criteria: o.spec.criteria.map((c) => ({ ...c, text: WITHHELD })) },
    ...(ready === undefined ? {} : { ready: [WITHHELD] }),
    ...(ticketReview === undefined
      ? {}
      : { ticketReview: { ...ticketReview, left: [WITHHELD], why: undefined } }),
  };
}

/**
 * The result cell for one criterion.
 *
 * A `command` criterion NEVER prints the gate's verdict: `verify` runs the repo's
 * tests and the configured tiers, and a criterion's own `command` is a third thing,
 * executed and recorded separately. So the cell reads the gate's `commandCriteria`
 * record — `passed (command)` for one the gate ran that exited 0, `not executed
 * (command): <reason>` for one it declined (absent at base, a symlink, or changed
 * since base), and `not executed (command)` when no reason was recorded. A declined
 * criterion is treated like `manual`, so publish opens a draft. Printing the overall
 * verdict here would be the body claiming an execution that never happened. A test row
 * names a green test gate at its head, or says no test is known to hold the criterion.
 */
function resultCell(
  c: PiSpec["criteria"][number],
  passedCommands: ReadonlySet<string>,
  notRunnable?: Record<string, string>,
  testGateGreenAt?: string,
): string {
  if (c.verify === "manual") return "manual — needs a human";
  if (c.verify === "command") {
    // The wording names the residual rather than implying isolation: the FILE was
    // pinned to the base commit, but the code it loads is HEAD's.
    if (passedCommands.has(c.id)) return "passed (command; test file unchanged since base)";
    const why = (notRunnable?.[c.id] ?? "").trim();
    // Two truths the reader must not confuse: the gate refused the command (the
    // spec's or the tree's own defect, and publish keeps a draft), versus a
    // criterion nobody declined but that never reached the runner either. The
    // reason is what says whether to fix the issue or re-run the step.
    return why === ""
      ? "not executed (command)"
      : `not executed (command): ${oneLine(why, COMMAND_NOT_RUNNABLE_MAX_CHARS)}`;
  }
  if (c.verify === "test")
    return testGateGreenAt === undefined
      ? "no test is known to hold it"
      : `test gate green at \`${testGateGreenAt}\``;
  return "no verdict recorded";
}

/** The why-not-run is prose out of a path check; it must not widen the row freely. */
const COMMAND_NOT_RUNNABLE_MAX_CHARS = 90;

/**
 * The ledger binding's word for a review whose head has since moved: the same refusal the
 * adversarial row's head check records, so the body and the ledger name one condition one way.
 */
const HEAD_MOVED: BindingRefusalPrefix = "head-moved";

/**
 * The review line: the commit the lens review covered beside the commit published. A review
 * of any other commit is stale, and says so; a head or reviewed sha that is not a full commit
 * id is not printed as one.
 */
function reviewLine(head: string, reviewedHead: string | undefined): string {
  const headCell = FULL_SHA.test(head) ? `\`${head}\`` : "unknown";
  if (reviewedHead === undefined || !FULL_SHA.test(reviewedHead))
    return `- review: no lens review on file, head ${headCell}`;
  const line = `- review: reviewed \`${reviewedHead}\`, head ${headCell}`;
  return reviewedHead === head ? line : `${line} — **stale** (${HEAD_MOVED})`;
}

/** The models the run dispatched with, as `role = model` pairs. */
function modelsLine(models: Record<string, string>): string {
  const pairs = Object.entries(models).map(
    ([role, model]) => `${oneLine(role, 60)} = ${oneLine(model, 80)}`,
  );
  return pairs.length === 0 ? "—" : pairs.join(", ");
}

/** The checks a direct gate recorded, as names rather than its prose log. */
function gateChecks(gate: DirectVerifyRecord | undefined): string[] {
  const checks = new Set<string>();
  for (const name of Object.keys(gate?.legSeconds ?? {})) {
    if (name === "roster" || name.startsWith("roster")) checks.add("project tests");
    else if (name === "commands") checks.add("command criteria");
    else checks.add(`verify.${name}`);
  }
  if (gate?.roster !== undefined) checks.add("project tests");
  if (gate?.commandCriteria !== undefined || gate?.commandNotRunnable !== undefined)
    checks.add("command criteria");
  if (checks.size === 0) checks.add("gate checks");
  return [...checks];
}

/** The verification lines shared by a draft body and the ready-body refresh. */
function verificationLines(o: {
  directGreen?: string;
  verified?: PublishBodyInput["verified"];
}): string[] {
  if (o.verified !== undefined) {
    const checks = o.verified.checks.map((check) => oneLine(check, 120));
    return [
      `- head: verified \`${o.verified.head}\` — gate: ${oneLine(o.verified.gate, 80)}`,
      `- checks: ${checks.join(", ")}`,
    ];
  }
  return [`- head: not verified (draft)${o.directGreen === undefined ? "" : `: ${o.directGreen}`}`];
}

/**
 * Refresh the generated sections of an existing lean PR body when review marks it ready.
 * A reused host description is preserved as the host block of a freshly rendered contract.
 */
export function refreshPublishBody(o: {
  body: string;
  spec: PiSpec;
  head: string;
  /** Draft refreshes may omit the gate: they only withdraw the ready claim. */
  gate?: DirectVerifyRecord;
  gateName?: string;
  /** Refresh to the draft wording instead of the certified ready wording. */
  draft?: boolean;
  issue?: number;
  version?: string;
  models?: Record<string, string>;
  baseSha?: string;
}): string {
  const ready = o.draft !== true;
  const gate = o.gate;
  const gateName = o.gateName;
  if (ready && (gate === undefined || gateName === undefined))
    throw new Error("a ready body refresh needs its gate and gate name");
  const testGateGreenAt = testGateHead(gate, o.head);
  const verified: PublishBodyInput["verified"] =
    ready && gate !== undefined && gateName !== undefined
      ? { head: o.head, gate: gateName, checks: gateChecks(gate) }
      : undefined;
  let lines = o.body.split("\n");
  const acceptanceAt = lines.indexOf("## Acceptance criteria");
  const verificationAt = lines.indexOf("## Verification");
  const runAt = lines.indexOf("## Run");
  const complete =
    lines[0] === BODY_MARKER &&
    acceptanceAt >= 0 &&
    verificationAt > acceptanceAt &&
    runAt > verificationAt &&
    lines[acceptanceAt + 1] === "| id | criterion | verify | result |";
  if (!complete) {
    if (o.issue === undefined) throw new Error("an issue is required to rebuild a reused PR body");
    return publishBody({
      issue: o.issue,
      spec: o.spec,
      draft: !ready,
      version: o.version ?? "unknown",
      models: o.models ?? {},
      baseSha: o.baseSha ?? "",
      head: o.head,
      testGateGreenAt,
      ...(verified === undefined ? {} : { verified }),
      ...(o.body.trim() === "" ? {} : { specBlock: o.body }),
    });
  }

  for (const criterion of o.spec.criteria) {
    const prefix = `| ${oneLine(criterion.id, 40)} |`;
    const matches: number[] = [];
    for (let index = acceptanceAt + 2; index < verificationAt; index++)
      if (lines[index]?.startsWith(prefix) === true) matches.push(index);
    if (matches.length !== 1)
      throw new Error(`the PR body does not hold one generated row for ${criterion.id}`);
    if (criterion.verify !== "test" || (!ready && gate === undefined)) continue;
    const index = matches[0];
    const line = index === undefined ? undefined : lines[index];
    if (index === undefined || line === undefined) throw new Error("the generated row disappeared");
    const pipes: number[] = [];
    for (let i = 0; i < line.length; i++) {
      if (line[i] === "\\") {
        i++;
        continue;
      }
      if (line[i] === "|") pipes.push(i);
    }
    const verifyEnd = pipes[3];
    if (pipes.length !== 5 || verifyEnd === undefined || !line.endsWith("|"))
      throw new Error(`the generated row for ${criterion.id} is malformed`);
    const result =
      testGateGreenAt === undefined
        ? "no test is known to hold it"
        : `test gate green at \`${testGateGreenAt}\``;
    lines[index] = `${line.slice(0, verifyEnd + 1)} ${result} |`;
  }

  // The renderer puts its head immediately after the heading. Later sections may
  // legitimately contain a line with the same prefix (an attempts row, for example).
  const headAt = verificationAt + 1;
  if (lines[headAt]?.startsWith("- head:") !== true)
    throw new Error("the PR body has no generated head line after Verification");
  const modelsAt = lines.findIndex((line, index) => index > runAt && line.startsWith("- models:"));
  // Only renderer-owned lines are removed. A host's spec block stays byte-for-byte
  // intact, and the final wording check refuses a ready write if that block says draft.
  lines = lines.filter((line, index) => {
    if (index === headAt) return false;
    if (index === headAt + 1 && line.startsWith("- checks:")) return false;
    if (index > verificationAt && index < runAt && line === `- ${UNPREPARED_SENTENCE}`)
      return false;
    if (modelsAt >= 0 && index === modelsAt + 1 && line === DRAFT_LINE) return false;
    return true;
  });
  const at = lines.indexOf("## Verification") + 1;
  lines.splice(at, 0, ...verificationLines({ verified }));
  if (!ready) {
    const models = lines.findIndex((line) => line.startsWith("- models:"));
    if (models < 0) throw new Error("the PR body has no generated models line");
    lines.splice(models + 1, 0, DRAFT_LINE);
  }
  const result = lines.join("\n");
  if (ready && readyWordingProblem(result))
    throw new Error("the ready body would retain draft or not-verified wording");
  return result;
}

/**
 * The full PR body. A draft body says so; a ready body carries the certified head and its checks.
 */
export function publishBody(o: PublishBodyInput): string {
  const lines: string[] = [
    BODY_MARKER,
    `Closes #${o.issue}`,
    "",
    "## Acceptance criteria",
    "| id | criterion | verify | result |",
    "| --- | --- | --- | --- |",
  ];
  const passedCommands = new Set(o.commandCriteria ?? []);
  for (const c of o.spec.criteria) {
    lines.push(
      `| ${oneLine(c.id, 40)} | ${oneLine(c.text, 200)} | ${c.verify} | ${resultCell(c, passedCommands, o.commandNotRunnable, o.testGateGreenAt)} |`,
    );
  }
  if (o.specSource === "derived")
    lines.push(
      "",
      "`spec: derived` — the criteria above were read out of the issue by this run (its issue carried no `pi-spec v1` block), not written by an author. Check them against the ticket.",
    );
  lines.push("", "## Verification");
  lines.push(...verificationLines(o));
  lines.push(reviewLine(o.head, o.reviewedHead));
  if (o.notConfigured === true && o.verified === undefined) lines.push(`- ${UNPREPARED_SENTENCE}`);
  // Under "Verification" in every mode: an `attempts` run's section below would otherwise take it.
  if (o.takenBack !== undefined)
    lines.push(...takenBackLines(o.takenBack, "markdown").map((l) => `- ${l}`));
  if (o.ready !== undefined)
    lines.push("", "## Independent attempts", ...o.ready.map((l) => oneLine(l, 400)));
  const ticketNote = o.ticketReview === undefined ? "" : ticketReviewDisclosure(o.ticketReview);
  if (ticketNote !== "") lines.push(`- ${ticketNote}`);
  lines.push("", "## Run");
  lines.push(`- pi-rukas ${oneLine(o.version, 40)}`);
  if (FULL_SHA.test(o.baseSha)) lines.push(`- base \`${o.baseSha}\``);
  lines.push(`- models: ${modelsLine(o.models)}`);
  // One line, only when the log records the stop. The counter pair is the one
  // the run carries into verify either way, so this is the only place the fact
  // survives into the PR; `value`/`limit` are typed numbers/enums off the step
  // record, hence printed directly rather than as prose.
  if (o.draft && o.verified === undefined) lines.push(DRAFT_LINE);
  if (o.specBlock !== undefined) lines.push("", o.specBlock);
  const result = `${lines.join("\n")}\n`;
  if (o.verified !== undefined && readyWordingProblem(result))
    throw new Error("a ready body cannot contain draft or not-verified wording");
  return result;
}
