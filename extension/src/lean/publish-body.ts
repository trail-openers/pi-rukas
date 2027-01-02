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
import type { TicketReviewRecord } from "../lean-direct-fields.ts";
import { type DirectTakenBack, takenBackLines } from "../lean-direct-taken-back.ts";
import { WITHHELD } from "../lean-public-words.ts";
import { ticketReviewDisclosure } from "../lean-ticket-review.ts";
import { UNPREPARED_SENTENCE } from "../lean-unprepared.ts";
import type { RequiredOutputCheck, RequiredOutputItem } from "../required-output-types.ts";
import { requiredOutputEvidenceLines } from "./required-output-evidence.ts";
import type { SpecSource } from "./spec-for.ts";
import type { PiSpec } from "./spec.ts";
import type { PreexistingTierRecord } from "./state-outcome-maps.ts";
import { oneLine } from "./text-fence.ts";

/** The marker that says which renderer produced this body, for a later reader. */
const BODY_MARKER = "<!-- work-lean v1 -->";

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
  /** Direct-gate leg reds excused over the base, keyed by leg. */
  preexistingFailures?: Record<string, PreexistingTierRecord>;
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
  /** Declaration and selected report evidence for the required-output disclosure. */
  requiredOutputs?: readonly RequiredOutputItem[];
  requiredOutputEvidence?: RequiredOutputCheck;
}

/**
 * The input without the words of a ticket or a model: the structure and the driver's own facts stay. All of
 * them go together, because what is left standing would say which one the public-text check refused.
 * A host's spec block stays: a host reads it, so a refusal of that one hands the run back.
 */
export function withheldInput(o: PublishBodyInput): PublishBodyInput {
  const {
    commandNotRunnable: _why,
    takenBack: _paths,
    ticketReview,
    ready,
    preexistingFailures,
    ...rest
  } = o;
  return {
    ...rest,
    ...(preexistingFailures === undefined
      ? {}
      : {
          preexistingFailures: Object.fromEntries(
            Object.entries(preexistingFailures).map(([tier, record]) => [
              tier,
              { ...record, cmd: WITHHELD, names: [WITHHELD] },
            ]),
          ),
        }),
    spec: {
      ...o.spec,
      criteria: o.spec.criteria.map((c) => ({ ...c, text: WITHHELD })),
    },
    ...(ready === undefined ? {} : { ready: [WITHHELD] }),
    ...(ticketReview === undefined
      ? {}
      : {
          ticketReview: { ...ticketReview, left: [WITHHELD], why: undefined },
        }),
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
 * verdict here would be the body claiming an execution that never happened.
 */
function resultCell(
  c: PiSpec["criteria"][number],
  passedCommands: ReadonlySet<string>,
  notRunnable?: Record<string, string>,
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
  // The test criteria are judged by the direct gate, whose verdict this step does not
  // carry, so the row says it has no verdict to print rather than that tests were not run.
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

/** The direct gate's excused failures, named under the same heading CI uses. */
function preexistingLines(records: Record<string, PreexistingTierRecord>): string[] {
  const lines = ["## Pre-existing"];
  for (const [tier, record] of Object.entries(records)) {
    lines.push(`- direct gate ${oneLine(tier, 60)} (${oneLine(record.cmd, 200)}):`);
    for (const name of record.names) lines.push(`  - ${oneLine(name, Number.MAX_SAFE_INTEGER)}`);
    if (record.total > record.names.length)
      lines.push(`  - … ${String(record.total - record.names.length)} more failure(s)`);
  }
  return lines;
}

/**
 * The full PR body. No gate of this run judged the head as a verified one, so every test row reads
 * "not run" and the head line says so: the body never claims more than the log holds.
 */
export function publishBody(o: PublishBodyInput): string {
  const directGreen =
    o.directGreen === undefined || o.preexistingFailures === undefined
      ? o.directGreen
      : `${o.directGreen}; pre-existing failures disclosed below`;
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
      `| ${oneLine(c.id, 40)} | ${oneLine(c.text, 200)} | ${c.verify} | ${resultCell(c, passedCommands, o.commandNotRunnable)} |`,
    );
  }
  if (o.specSource === "derived")
    lines.push(
      "",
      "`spec: derived` — the criteria above were read out of the issue by this run (its issue carried no `pi-spec v1` block), not written by an author. Check them against the ticket.",
    );
  lines.push("", "## Verification");
  lines.push(`- head: not verified (draft)${directGreen === undefined ? "" : `: ${directGreen}`}`);
  lines.push(reviewLine(o.head, o.reviewedHead));
  const requiredOutputLines = requiredOutputEvidenceLines(
    o.requiredOutputs,
    o.requiredOutputEvidence,
  );
  if (requiredOutputLines.length > 0) lines.push("", ...requiredOutputLines);
  if (o.preexistingFailures !== undefined)
    lines.push("", ...preexistingLines(o.preexistingFailures));
  if (o.notConfigured === true) lines.push(`- ${UNPREPARED_SENTENCE}`);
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
  if (o.draft)
    lines.push(
      "- draft: verification is not green, a criterion needs a human, or a command criterion was not runnable",
    );
  if (o.specBlock !== undefined) lines.push("", o.specBlock);
  return `${lines.join("\n")}\n`;
}
