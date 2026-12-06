import { isFullCommitSha } from "../commit-sha.ts";
import {
  type CommandRecord,
  DIRECT_VERIFY_ANCHOR,
  NO_GATE_ANCHOR,
  NO_GREEN_VERIFY_CELL,
  RED_VERIFY_ANCHOR,
  certification,
  directGreenAt,
  movedHead,
  noGateCertified,
} from "../lean-certified-head.ts";
/**
 * lean/review-acceptance — the spec's criteria, their frozen tests and what the
 * gate said about them at the head, as ONE table the review seats read.
 *
 * The table is READ, never executed. `review` is entered only from a green
 * `publish`, which refuses to run unless the head equals the newest green
 * `verify`'s `verifiedHead`, and a fix wave routes the run back through `verify`;
 * the frozen files have already been run at this commit by the step that owns
 * executing them. Every cell is therefore read off the durable step log — the
 * spec, `testsFromLog`, and the newest green `verify`'s `verifiedHead`,
 * `commandCriteria` and `commandNotRunnable`. Executed evidence, not model output.
 *
 * A `command` cell reads the gate's OWN per-criterion record, never the gate's
 * overall verdict (a claim about the tier, not that file). A `test` criterion the
 * log records no frozen test for says `could-not-run`: `specify` answers
 * `uncovered` before a criterion rides this far, and a renderer guessing "pass"
 * for an absent entry would be the loudest lie this file could tell. Both payloads
 * are disarmed at the print site by `fenceText` (a criterion's text is issue
 * authorship; a `commandNotRunnable` reason is path-check prose) because this
 * section reaches six lens briefs, an adversarial brief and a public PR comment.
 */
import { testsFromLog } from "../lean-log.ts";
import type { ReviewDeps } from "./review-args.ts";
import { ReviewInfraError } from "./review-errors.ts";
import { pendingTestEdits, testEditSection } from "./review-test-accept.ts";
import { specFor } from "./spec-for.ts";
import { gitQuiet } from "./specify-reset.ts";
import type { ContractSource } from "./state-derived-spec.ts";
import type { Step } from "./state.ts";
import type { DispatchUsageRow } from "./step-budget.ts";
import { fenceText, oneLine } from "./text-fence.ts";

/** The heading the section opens with, in a seat's brief and the PR comment alike. */
export const LEAN_REVIEW_ACCEPTANCE_HEADING =
  "## The acceptance table (executed by the gate at the head)";

/** What the seat is told the table is: every cell came from the step that ran it. */
export const LEAN_REVIEW_ACCEPTANCE_LEAD =
  "Each row is one acceptance criterion of this issue, the frozen test the run recorded for it, and the result the verify step REPORTED for it at the head named below — read off that step's own record, not from a model. `pass at <head>` means that gate executed it there; `could-not-run` and `manual` are the gate's own answers, not this step's guesses. A finding whose fix would contradict a row is not a finding.";

/** The table's cap and clip notice — the bound these print sites carry, naming
 * WHICH payload was cut (see `review-criteria.ts`). */
const MAX_TABLE_CHARS = 20_000;
const TABLE_TRUNCATION_MARKER = "…(acceptance table truncated)";

/** Head clips to the 12 every lean reason line prints; the reason bound is the one
 * the durable record puts on `commandNotRunnable`, so a cell never outgrows the record. */
const HEAD_CLIP = 12;
const REASON_MAX_CHARS = 300;

/** The comment's cap on the head it names: a 40-hex oid, with room for a tree-ish. */
const HEAD_MAX_CHARS = 64;

/** Per-field print bounds, matching the PR body's criteria table and the fixer brief. */
const ID_MAX_CHARS = 40;
const TEXT_MAX_CHARS = 200;
const PATH_MAX_CHARS = 200;
const BRANCH_MAX_CHARS = 200;

/** What every executed row reads when no gate of this run certified the head the table is printed
 * at. RE-EXPORTED from the one rule (`lean-certified-head.ts`) so the table, its entry guard and its
 * suites all read one sentence — the rule and the wording cannot drift apart. "pass" with no head
 * attached is the one word this table exists to license, and the step's entry guard refuses a log
 * like this before pass 1; the renderer still refuses to print it. */
export { NO_GREEN_VERIFY_CELL } from "../lean-certified-head.ts";

/** One row, as the renderer, the comment and the tests all read it. */
export interface AcceptanceRow {
  id: string;
  /** The criterion's own text, verbatim from the spec (bounded only at print). */
  text: string;
  /** How the criterion is checked, straight from the spec. */
  verify: "test" | "command" | "manual";
  /** The frozen test paths the log records for this criterion, or none. */
  tests: string[];
  /** The cell: what the gate said about this criterion at the head. */
  result: string;
}

/** The result cell for one criterion, read off the green gate's own record — never
 * off its overall verdict. */
function resultCell(
  id: string,
  verify: AcceptanceRow["verify"],
  tests: string[],
  head: string | undefined,
  commandCriteria: Record<string, string> | undefined,
  commandNotRunnable: Record<string, string> | undefined,
): string {
  // The head is the row's whole warrant: A1's `test` cell is `pass at <head12>` or
  // it is not a claim about executed bytes, so with none to name every executed row is
  // the refusal, never a bare `pass` (see `NO_GREEN_VERIFY_CELL`). A `manual` row is
  // the gate's standing "needs a human" whatever the log holds, so it precedes it.
  if (verify === "manual") return "manual — needs a human";
  if (head === undefined) return NO_GREEN_VERIFY_CELL;
  const at = ` at ${head.slice(0, HEAD_CLIP)}`;
  if (verify === "command") {
    if (commandCriteria?.[id] !== undefined) return `pass (command)${at}`;
    const why = (commandNotRunnable?.[id] ?? "").trim();
    return why === ""
      ? "could-not-run (command): no reason recorded by the gate"
      : `could-not-run (command): ${oneLine(why, REASON_MAX_CHARS)}`;
  }
  if (tests.length === 0)
    return "could-not-run — the step log records no frozen test for this criterion";
  return `pass${at}`;
}

/** The table's rows, in spec order, read from the run's own step log. `spec` is
 * the parsed `pi-spec` block, so the row count IS the spec's criteria count by
 * construction and a criterion outside the contract cannot gain a row.
 *
 * `head` is the commit the caller is printing the table AT — the head `review` resolved from
 * origin, or the head a suite names. It is what the certification must name for any cell to say
 * `pass`, and the whole reason the direct arm can certify anything: a direct green of some other
 * commit is a disclosure about bytes this table is not speaking of.
 */
export function acceptanceRows(
  steps: Step[],
  spec: { criteria: { id: string; text: string; verify: AcceptanceRow["verify"] }[] },
  head: string,
): AcceptanceRow[] {
  const gate = certification(steps, head);
  const at = "head" in gate ? gate.head : undefined;
  const commands: CommandRecord = "head" in gate ? gate : {};
  const tests = testsFromLog(steps);
  return spec.criteria.map((c) => {
    const paths = tests?.[c.id] ?? [];
    return {
      id: c.id,
      text: c.text,
      verify: c.verify,
      tests: paths,
      result: resultCell(
        c.id,
        c.verify,
        paths,
        at,
        commands.commandCriteria,
        commands.commandNotRunnable,
      ),
    };
  });
}
/** One row as a markdown line. Every field goes through `oneLine`, the renderer
 * for text that must stay on one line. */
function rowLine(row: AcceptanceRow): string {
  const tests =
    row.tests.length === 0
      ? "—"
      : row.tests.map((p) => `\`${oneLine(p, PATH_MAX_CHARS)}\``).join("<br>");
  return `| ${oneLine(row.id, ID_MAX_CHARS)} | ${oneLine(row.text, TEXT_MAX_CHARS)} | ${row.verify} | ${tests} | ${row.result} |`;
}

/** The five columns the PR body's criteria table uses, so a reader moving between
 * the two is not relearning a layout. */
const HEADER = "| Criterion | Requirement | Verify | Frozen tests | Result at head |";
const DIVIDER = "| --- | --- | --- | --- | --- |";

/**
 * Whether the DIRECT attempt's own gate is what looked at these bytes — the third of the three
 * absences an operator must not have confused (a `verify` that came back RED, no gate at all, and a
 * run the direct attempt delivered). Calling the third "no gate ran" would send the reader to a gate
 * that never existed while the one that did run sat in the log.
 */
function certifiedByDirectGate(steps: Step[]): boolean {
  return steps.some((s) => s.state === "direct" && s.outcome?.directVerify?.verdict !== undefined);
}

/** The section a review seat reads, or `undefined` when it has nothing to say — the
 * switch's off arm, and an unparsable spec. Read ONCE per step.
 *
 * The switch is read here and never in the renderer, so the step's call sites stay
 * the only place it is consulted, and "no table" is one answer (`undefined`) rather
 * than two (`""` and a missing key) a caller could conflate.
 */
export function acceptanceSection(
  steps: Step[],
  issueBody: string | undefined,
  run: ContractSource = {},
  head = "",
): string | undefined {
  if (issueBody === undefined || issueBody.trim() === "") return undefined;
  // The accessor, with the record consulted: a table printed for a derived run must
  // be a table of the criteria it was built to, and "nothing to say" stays the answer
  // whenever no contract exists to tabulate — never a table invented from prose.
  const read = specFor(issueBody, run);
  if (!read.ok) return undefined;
  const rows = acceptanceRows(steps, read.spec, head);
  if (rows.length === 0) return undefined;
  // Which absence the reader is told about is a separate question from whether there is one, and the
  // direct arm never borrows the no-gate sentence: no `verify` ran on this route, so the table names
  // the step that did look at these bytes.
  const gate = certification(steps, head);
  const direct = "head" in gate && gate.certifier === "direct";
  const anchor =
    "head" in gate
      ? direct
        ? `Verified head: none — ${directGreenAt(gate.head)}.`
        : `Verified head: \`${gate.head.slice(0, HEAD_CLIP)}\``
      : gate.absent === "red"
        ? RED_VERIFY_ANCHOR
        : certifiedByDirectGate(steps)
          ? DIRECT_VERIFY_ANCHOR
          : NO_GATE_ANCHOR;
  const lead = LEAN_REVIEW_ACCEPTANCE_LEAD.replace("verify step", direct ? "direct gate" : "$&");
  // The edited tests that need a reviewer's acceptance ride the same section, so every seat that
  // reads the table — six lenses, both adversarial passes — is told which grants are open.
  const edits = testEditSection(pendingTestEdits(steps));
  return `${LEAN_REVIEW_ACCEPTANCE_HEADING}\n\n${lead}\n\n${anchor}\n\n${fenceText(
    [HEADER, DIVIDER, ...rows.map(rowLine)].join("\n"),
    MAX_TABLE_CHARS,
    TABLE_TRUNCATION_MARKER,
  )}${edits === "" ? "" : `\n\n${edits}`}`;
}

/** The section with the switch not consulted, for the renderers that own their own
 * absence rule (`acceptanceComment`) and for the suites that pin the rendering. */
export function renderAcceptanceSection(
  steps: Step[],
  issueBody: string | undefined,
  run: ContractSource = {},
  head = "",
): string {
  return acceptanceSection(steps, issueBody, run, head) ?? "";
}

/** The comment the step posts on its own PR, once per attempt. `publish` wrote the
 * PR body before this step ran and nothing re-enters it, so the body cannot carry
 * what this step learned: this is an ADDITIVE disclosure, and the body's own
 * `## Acceptance criteria` table and its `result` column are a different claim.
 * The reviewed head is stated beside the certified one so a reader can see which
 * commit each claim names. */
export function acceptanceComment(
  steps: Step[],
  issueBody: string | undefined,
  reviewedHead: string,
  run: ContractSource = {},
): string {
  const section = renderAcceptanceSection(steps, issueBody, run, reviewedHead);
  if (section === "") return "";
  const gate = certification(steps, reviewedHead);
  return `${section}\n\nReviewed head: \`${oneLine(reviewedHead, HEAD_MAX_CHARS)}\` — the commit the gates read, ${
    "head" in gate && gate.certifier === "verify"
      ? "which is the certified head."
      : "not the head a green verify named."
  }`;
}

/**
 * The entry guard: the head the step is about to buy a review for must be the head
 * the gate certified. `publish` already refused any other head, but the branch is
 * pushable by anything holding the credentials between that step and this one, and
 * `reviewedHead()` reads origin fresh — so a push in that window would have every
 * `pass at …` cell speak about bytes no gate ever ran. One git read, asked before
 * the first child is paid.
 *
 * A green that named no head is refused too: "nothing was certified" is not a state
 * in which a table of results at the head may be printed. Both shas are named so the
 * operator can tell which move to look at.
 */
export async function assertHeadIsVerified(
  deps: ReviewDeps,
  steps: Step[],
  repoRoot: string,
  branch: string,
  head: string,
  rows: DispatchUsageRow[],
): Promise<void> {
  const gate = certification(steps, head);
  const printedBranch = oneLine(branch, BRANCH_MAX_CHARS);
  // Read origin at the moment of the check: the guard's whole subject is whether
  // origin still holds the certified commit, not what the caller saw earlier.
  const read = await gitQuiet(deps.exec, repoRoot, ["rev-parse", `origin/${branch}`]);
  const onOrigin = read?.stdout.trim();
  if (onOrigin === undefined || !isFullCommitSha(onOrigin))
    throw new ReviewInfraError(
      `could not ask git what origin/${printedBranch} is, so the review cannot certify that it reads a verified head`,
      rows,
    );
  if (!("head" in gate)) throw new ReviewInfraError(noGateCertified(printedBranch, onOrigin), rows);
  if (gate.head === onOrigin && head === onOrigin) return;
  throw new ReviewInfraError(
    movedHead(gate.head, printedBranch, onOrigin, oneLine(head, HEAD_MAX_CHARS)),
    rows,
  );
}
