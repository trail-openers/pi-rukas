/**
 * lean/publish-body — the PR description the publish step opens with.
 *
 * The body is the run's OWN claim about itself, written from the step log rather
 * than a model's recollection: one row per acceptance criterion, with the frozen
 * test that answers for it and the verdict the run's own gate recorded. A reviewer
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
import { UNPREPARED_SENTENCE } from "../lean-unprepared.ts";
import { preservedLine } from "../preserved-disclose.ts";
import type { SpecSource } from "./spec-for.ts";
import type { PiSpec } from "./spec.ts";
import { PREEXISTING_NAMES_CAP, type PreexistingTierRecord } from "./state-outcome-maps.ts";
import type { Step } from "./state.ts";
import { budgetTrio } from "./step-budget.ts";
import { fenceText, oneLine } from "./text-fence.ts";

/** The marker that says which renderer produced this body, for a later reader. */
const BODY_MARKER = "<!-- work-lean v1 -->";

/**
 * A path the body may print: a PRINT filter (no whitespace, no shell or markdown
 * metacharacters, no newline that could end the table row), not the pipeline's
 * traversal rule — `specify-tree`'s `pathProblem` refuses a test file at capture
 * time, and a path in the step log passed that gate. Tightening it here would drop
 * the paths the record says cover a criterion. Anything else is dropped.
 */
const SAFE_PATH = /^[A-Za-z0-9._/-]+$/;

/** A base sha is printed only when it really is a full commit id. */
const FULL_SHA = /^[0-9a-f]{40}$/;

/** How much of the gate's reason the PR body quotes — see its use site. */
const VERIFY_REASON_CLIP = 2000;

/** How long a printed command may be before the body clips it. */
const PREEXISTING_COMMAND_CLIP = 120;

export interface PublishBodyInput {
  issue: number;
  spec: PiSpec;
  /** criterion id -> the test files that cover it, merged from the step log. */
  tests: Record<string, string[]>;
  /**
   * Where the contract came from. `derived` prints a provenance line under the
   * table: an authored list says what the author asked for, a derived one says what
   * a model read into the ticket, and only the second needs checking against the
   * issue. Absent (or `issue`) prints nothing.
   */
  specSource?: SpecSource;
  /** The verdict the run's own gate last recorded, or none if it never ran. */
  verifyKind: "green" | "red" | undefined;
  /** The 40-hex commit the green verdict was decided about. */
  verifiedHead?: string;
  /** What the direct gate says of the head when no `verify` judged it (`directGreenAt`). */
  directGreen?: string;
  /** The gate's own reason, verbatim, fenced. */
  verifyReason?: string;
  /**
   * The criterion ids the gate EXECUTED as `command` criteria and that exited 0,
   * read off the verify record. A `command` row whose id is not here was not run
   * and says `not runnable (command is not a repo test path)` — it never borrows
   * the gate's overall verdict, which is about the frozen tests and the tiers.
   */
  commandCriteria?: string[];
  /**
   * Why the gate did not execute each `command` criterion, keyed by criterion id —
   * e.g. the path it names is absent at base. When a row's id is absent the cell
   * says only `not executed (command)`; when present it says why, which is the
   * difference between an issue to fix and a step to re-run.
   */
  commandNotRunnable?: Record<string, string>;
  /**
   * The tiers the gate excused over the run's base commit, read off the verify
   * record. The body renders the bounded disclosure from THIS field and never from
   * the prose reason: a reader must be able to see which tier, which command, which
   * base commit and which tests without parsing a sentence the gate composed.
   */
  preexistingFailures?: Record<string, PreexistingTierRecord>;
  /** The criteria this run PRESERVED — its own clause, never the dropped-file list. */
  preserved?: string[];
  /** The challenge round's own ceiling, when the log carries a `budget` outcome — so a reader tells "the contract was never attacked" from "it was attacked and held". */
  challengeBudget?: { limit: "minutes" | "turns" | "tokens" | "stall"; value: number };
  /** The pre-verify bound's reason, when the log carries a `skipped` outcome — nothing was paid for, so the line says the round was never bought, not that it stopped at a ceiling. */
  challengeSkipped?: string;
  /** The run is unprepared: the sentence under "Verification" says so. */
  notConfigured?: boolean;
  draft: boolean;
  version: string;
  models: Record<string, string>;
  baseSha: string;
  /** A host's `tehas:spec v1` block (`issue-spec-block.ts`), printed last. */
  specBlock?: string;
}

/** The result cell for a `test` criterion, given the gate's verdict. */
function rowCells(kind: "green" | "red" | undefined): string {
  if (kind === "green") return "green";
  if (kind === "red") return "red";
  return "not run";
}

/**
 * The result cell for one criterion.
 *
 * A `command` criterion NEVER prints the gate's verdict: `verify` runs the frozen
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
  kind: "green" | "red" | undefined,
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
  return rowCells(kind);
}

/** The why-not-run is prose out of a path check; it must not widen the row freely. */
const COMMAND_NOT_RUNNABLE_MAX_CHARS = 90;

/** The test paths a criterion claims, filtered to printable ones. */
function testsCell(paths: string[] | undefined): string {
  const kept = (paths ?? []).filter((p) => SAFE_PATH.test(p));
  if (kept.length === 0) return "—";
  return kept.map((p) => `\`${p}\``).join("<br>");
}

/** The models the run dispatched with, as `role = model` pairs. */
function modelsLine(models: Record<string, string>): string {
  const pairs = Object.entries(models).map(
    ([role, model]) => `${oneLine(role, 60)} = ${oneLine(model, 80)}`,
  );
  return pairs.length === 0 ? "—" : pairs.join(", ");
}

/** The two challenge readers, both off the step log and both decided by the NEWEST decided
 *  challenge round — a later round that ran means an earlier stop says nothing the body may state. */
export function challengeSkipReasonFromLog(steps: Step[]): string | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.state !== "challenge" || step.outcome === undefined) continue;
    const reason = step.outcome.reason;
    return step.outcome.kind === "skipped" && typeof reason === "string" ? reason : undefined;
  }
  return undefined;
}

export function challengeBudgetFromLog(
  steps: Step[],
): { limit: "minutes" | "turns" | "tokens" | "stall"; value: number } | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.state !== "challenge" || step.outcome === undefined) continue;
    const fired = budgetTrio(step.outcome);
    return fired === undefined ? undefined : { limit: fired.limit, value: fired.value };
  }
  return undefined;
}

/**
 * The `## Pre-existing test failures` section, built from the recorded field.
 *
 * A green over a tier that exited non-zero is a claim a reviewer is entitled to see
 * spelled out: which tier, which command, which base commit, which tests and how many.
 * The heading and explanation are the SAME words the /work commit-pr body uses
 * (`preExistingFailuresSectionOf`), so one reader-facing name means one thing across
 * the drivers. Prints nothing when the record is empty — an absent section means "no
 * tier was excused", never an empty list.
 *
 * The names printed are the record's capped list; `N total` is the true count, so a
 * suite with more failures than the cap is disclosed honestly rather than read as
 * twenty.
 */
export function leanPreexistingFailuresSection(
  records: Record<string, PreexistingTierRecord> | undefined,
): string {
  const tiers = Object.entries(records ?? {});
  if (tiers.length === 0) return "";
  const lines: string[] = [
    "",
    "## Pre-existing test failures",
    "",
    "Failing on the base commit too; not introduced by this change.",
  ];
  for (const [tier, record] of tiers) {
    lines.push(
      "",
      `### \`${oneLine(tier, 60)}\``,
      `- command: \`${oneLine(record.cmd, PREEXISTING_COMMAND_CLIP)}\``,
      `- base commit: \`${record.baseSha}\``,
      `- ${String(record.total)} total, ${String(Math.min(record.names.length, PREEXISTING_NAMES_CAP))} named:`,
      ...record.names.map((name) => `  - \`${oneLine(name, 200)}\``),
    );
  }
  return lines.join("\n");
}

/**
 * The full PR body. When the run never reached a verdict both `verifyKind` and
 * `verifiedHead` are absent and every row reads "not run": the body never claims
 * more than the log holds.
 */
export function publishBody(o: PublishBodyInput): string {
  const lines: string[] = [
    BODY_MARKER,
    `Closes #${o.issue}`,
    "",
    "## Acceptance criteria",
    "| id | criterion | verify | tests | result |",
    "| --- | --- | --- | --- | --- |",
  ];
  const passedCommands = new Set(o.commandCriteria ?? []);
  for (const c of o.spec.criteria) {
    lines.push(
      `| ${oneLine(c.id, 40)} | ${oneLine(c.text, 200)} | ${c.verify} | ${testsCell(o.tests[c.id])} | ${resultCell(c, o.verifyKind, passedCommands, o.commandNotRunnable)} |`,
    );
  }
  if (o.specSource === "derived")
    lines.push(
      "",
      "`spec: derived` — the criteria above were read out of the issue by this run (its issue carried no `pi-spec v1` block), not written by an author. Check them against the ticket.",
    );
  lines.push("", "## Verification");
  lines.push(
    `- head: ${o.verifiedHead === undefined ? `not verified (draft)${o.directGreen === undefined ? "" : `: ${o.directGreen}`}` : `\`${o.verifiedHead}\``}`,
  );
  if (o.notConfigured === true) lines.push(`- ${UNPREPARED_SENTENCE}`);
  if (o.verifyReason !== undefined && o.verifyReason !== "") {
    // Deliberately SHORTER than the record's own bound (`RED_REASON_CLIP` in
    // `verify.ts`, 4096): the record keeps the tail `build`'s re-entry prompt
    // needs, while the PR is read by a person, and a 4 KB log tail in a comment is
    // a wall nobody scrolls. The two bounds are different claims — what a machine
    // may re-read versus what a reviewer can read — so they are not kept equal.
    lines.push("- last verify:", fenceText(o.verifyReason, VERIFY_REASON_CLIP));
  }
  lines.push("", "## Run");
  lines.push(`- pi-rukas ${oneLine(o.version, 40)}`);
  if (FULL_SHA.test(o.baseSha)) lines.push(`- base \`${o.baseSha}\``);
  lines.push(`- models: ${modelsLine(o.models)}`);
  // The pre-existing failures come AFTER the verification section they qualify and
  // before the run's own bookkeeping: the reader learns the gate was green, then
  // learns which part of it was green only because the base was already red.
  const preexisting = leanPreexistingFailuresSection(o.preexistingFailures);
  if (preexisting !== "") lines.push(preexisting);
  // A blank line before the clause, as every other break in this list has: pushed bare, the clause sits
  // against the bullet above it and markdown reads the run's bullet list as two lists.
  const preserved = preservedLine(o);
  if (preserved !== "") lines.push("", preserved);
  // One line, only when the log records the stop. The counter pair is the one
  // the run carries into verify either way, so this is the only place the fact
  // survives into the PR; `value`/`limit` are typed numbers/enums off the step
  // record, hence printed directly rather than as prose.
  if (o.challengeBudget !== undefined) {
    lines.push(
      `- challenge stopped at its ${o.challengeBudget.limit} budget (${String(o.challengeBudget.value)}); no extra tests were added`,
    );
  }
  // The skip's own line: the bench counts skipped rounds per cell, so a stop that printed
  // nothing would be counted as a round that ran.
  if (o.challengeSkipped !== undefined) {
    lines.push(`- challenge skipped: ${oneLine(o.challengeSkipped, 200)}`);
  }
  if (o.draft)
    lines.push(
      "- draft: verification is not green, a criterion needs a human, or a command criterion was not runnable",
    );
  if (o.specBlock !== undefined) lines.push("", o.specBlock);
  return `${lines.join("\n")}\n`;
}
