/**
 * lean-direct-parts-plant — the breaks of the issue's parts, asked of a child of their own after the
 * proof review, and judged.
 *
 * The proof review's brief no longer carries the PLANT instructions: in one long review the issue's
 * criteria were lost to the compaction of its context, and the reviewer wrote no PLANT line at all.
 * So once the review is done, one more child is sent, with a short, fresh context: the same model and
 * tools as the reviewer (`FIXER_ROLE`, in the same scratch tree at the head, under the same fence),
 * armed from the same clock (`arm`), and briefed with the issue's criteria verbatim, the run's diff
 * and the PLANT instructions alone. It names every part of every criterion first (PART lines), then
 * writes one break per part up to the cap (PLANT lines, read as `lean-direct-parts.ts` reads them,
 * and judged by the same judge). A named part with no break, and a criterion with neither, is a row
 * of its own, not judged with why: the rows are never silently fewer than the parts.
 *
 * A child that fails, is stopped or ends at a bound leaves every criterion's parts not judged, with
 * why: never a part read as unseen because nobody broke it. With no judge wired, or no parsable
 * criteria, no child is sent, as no reviewer was asked before.
 */
import { plantPlain, plantsIn, readPlantLine } from "./lean-direct-parts-line.ts";
import type { PartRow } from "./lean-direct-parts-record.ts";
import { PLANTS_MAX, type ReadParts, judgedParts, readParts } from "./lean-direct-parts.ts";
import {
  boundClause,
  boundEndWithoutQuote,
  budgetStopped,
  failedChild,
} from "./lean-direct-proof-bound.ts";
import type { DirectProofClock } from "./lean-direct-proof-clock.ts";
import { REVIEW_DONE } from "./lean-direct-proof-review-checks.ts";
import { roundToJudge } from "./lean-direct-test-round.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { fixWriteFence } from "./lean/review-deps.ts";
import { criteriaBlock } from "./lean/spec-blocks.ts";
import { specFor } from "./lean/spec-for.ts";
import type { Criterion } from "./lean/spec.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import { type DispatchUsageRow, FIXER_ROLE, dispatchUsageRow } from "./lean/step-budget.ts";
import { fenceText } from "./lean/text-fence.ts";
import { adversarialChildBoundMs } from "./review-bounds.ts";
import { tighterBound } from "./spawn-child-bound.ts";

/** The label the plant child's cost row is billed under. */
export const PROOF_PLANTER_ROLE = "proof-planter";

/** The most of the run's diff the brief quotes; the child reads the rest with git. */
const DIFF_MAX = 30_000;

/** The PLANT line, as the reply section states it. */
export const PLANT_FORM =
  "PLANT: <criterion id> | <the part, in the issue's words> | <plant file path relative to this tree>";

/** The PART line: one part of a criterion, named before any break is written. */
export const PART_FORM = "PART: <criterion id> | <the part, in the issue's words>";

/** What the child is asked to do: name every part, then one break per part, read by `lean-direct-parts.ts`. */
export const PLANT_NOTE = [
  "## Test the tests",
  "",
  "This is your whole job, and the breaks are REQUIRED, not optional. First split EVERY acceptance criterion above into all of its parts, the way the issue says them, and name each part in a PART line. Then write one break for EACH part you named, in the order you named them, up to six breaks; a part past the sixth gets no break, and the driver records it as past the cap. Do not skip a part because you believe the tests already cover it: whether a test catches a part is exactly what its break finds out.",
  "",
  'For each part, break it in the code once: the smallest change that makes that part alone wrong, while the rest of what the code does stays the same. Write the break as a plant file, a NEW JSON file: `{"criterion": "<id>", "file": "<source file>", "old": "<exact text, once in the file>", "new": "<the broken text>", "probe_file": "<a source file of the same package>", "probe": "<path of a new file holding the probe>", "probe_before": "<an exact line of probe_file, optional>"}`. The probe is one `#[cfg(test)] mod probe_<word> { ... }` with nothing outside it: a test that asserts what the part states, passes at the head and fails with the break. It may not read source files. The driver runs it at the head and with the break, then the package\'s own tests with the break.',
  "",
  "Do not break tests, test helpers, test-only code or documents. Name each part in the issue's own words, never in code names, and give its PLANT line the same words as its PART line. Do not edit source files, do not commit, do not push: the break lives only in its plant file.",
  "",
].join("\n");

/** The plant child's brief: the criteria verbatim, the run's diff, and the PLANT instructions alone. */
export function plantPrompt(o: {
  issue: number;
  criteria: string;
  range: string;
  diff: string | undefined;
  turnBudget?: number;
}): string {
  const diff =
    o.diff === undefined
      ? `Read it with \`git diff ${o.range}\`.`
      : `Here it is, as \`git diff ${o.range}\` gives it:\n\n${fenceText(o.diff, DIFF_MAX, `(cut: read the rest with \`git diff ${o.range}\`)`)}`;
  return [
    `You test the tests of a delivered change for issue #${String(o.issue)}. Your working directory is a throwaway copy of the change's head: nothing you write here ships.`,
    `## Criteria\n\n${o.criteria}`,
    `## The change\n\nThe run's diff is \`${o.range}\`. ${diff}`,
    ...(o.turnBudget === undefined
      ? []
      : [
          `## Turn budget\n\nYou have ${String(o.turnBudget)} assistant turns. When the driver steers you near them, write your PART and PLANT lines and end your turn.`,
        ]),
    PLANT_NOTE.trimEnd(),
    [
      "## Reply",
      "",
      "Write no findings. End your reply with one PART line per part, then one PLANT line per break, then the done line as the very last line, each exactly as shown: no bullet, bold or backticks. A part with no PLANT line is recorded as not judged: no break written for this part.",
      "",
      PART_FORM,
      PLANT_FORM,
      REVIEW_DONE,
    ].join("\n"),
  ].join("\n\n");
}

/** What the plant child needs of the review: its tree, its range, its clock and its cost rows. */
export interface PlantAt {
  ctx: Pick<HandlerCtx, "run" | "steps" | "now" | "repoRoot" | "issue">;
  facts: { head?: string; issueBody?: string; parts?: ReadParts };
  scratch: string;
  range: string;
  clock: Pick<DirectProofClock, "arm" | "stopped" | "left">;
  rows: DispatchUsageRow[];
  verify: Parameters<typeof readParts>[5];
}

/** One not-judged row per criterion: the child that should have broken its parts did not finish. */
export const unplanted = (criteria: readonly Criterion[], why: string): PartRow[] =>
  criteria.map((c) => ({
    criterion: c.id,
    text: c.text,
    part: "",
    class: "not-judged",
    why: `no part was broken: ${why}`,
  }));

/** The parts a reply names in its PART lines, each once, in its order. */
export function partsNamed(text: string): { criterion: string; part: string }[] {
  const out: { criterion: string; part: string }[] = [];
  for (const line of text.split("\n")) {
    const m = /^PART: ([^|\s][^|]*?) \| ([^|\s][^|]*?)$/.exec(plantPlain(line));
    const named = m === null ? undefined : { criterion: m[1] as string, part: m[2] as string };
    if (named !== undefined && !out.some((n) => key(n) === key(named))) out.push(named);
  }
  return out;
}

const key = (p: { criterion: string; part: string }): string =>
  `${p.criterion}\0${p.part.trim().toLowerCase()}`;

/**
 * A row for every part the child named and broke not, and for every criterion it named no part of
 * and broke nothing of: never silently fewer rows than parts. A part past the cap of breaks says so.
 */
export function unbrokenParts(
  criteria: readonly Criterion[],
  named: readonly { criterion: string; part: string }[],
  plants: readonly string[],
): PartRow[] {
  const broken = plants.flatMap((l) => {
    const said = readPlantLine(l);
    return said === undefined ? [] : [said];
  });
  const full = plants.length >= PLANTS_MAX;
  const row = (criterion: string, part: string, why: string): PartRow => ({
    criterion,
    text: criteria.find((c) => c.id === criterion)?.text ?? "",
    part,
    class: "not-judged",
    why,
  });
  return [
    ...named
      .filter((n) => !broken.some((b) => key(b) === key(n)))
      .map((n) =>
        row(n.criterion, n.part, full ? "past the cap" : "no break written for this part"),
      ),
    ...criteria
      .filter((c) => ![...named, ...broken].some((p) => p.criterion === c.id))
      .map((c) => row(c.id, "", "no part of this criterion was named or broken")),
  ];
}

/** The plant child sent, and its PLANT lines and named parts; or why it gave none to read. */
async function sendPlanter(
  deps: ReviewDeps,
  at: PlantAt,
  criteria: string,
): Promise<{ lines: string[]; named: { criterion: string; part: string }[] } | { failed: string }> {
  const late = at.clock.stopped();
  if (late !== undefined) return { failed: late };
  const diff = await gitQuiet(deps.exec, at.scratch, ["diff", "--end-of-options", at.range]);
  const budget = at.clock.arm();
  const { childBoundMs, ...arms } = budget.opts;
  const prompt = plantPrompt({
    issue: at.ctx.issue,
    criteria,
    range: at.range,
    diff: diff?.stdout,
    ...(arms.budgetTurns === undefined ? {} : { turnBudget: arms.budgetTurns }),
  });
  let result: Awaited<ReturnType<ReviewDeps["dispatch"]>>;
  try {
    result = await deps.dispatch(
      { role: FIXER_ROLE, cwd: at.scratch, prompt },
      {
        childBoundMs: tighterBound(childBoundMs, adversarialChildBoundMs()),
        writeFence: fixWriteFence(at.scratch, at.ctx.repoRoot, at.ctx.issue),
        reviewerSeat: true,
        ...arms,
      },
    );
  } catch (err) {
    return { failed: `the child could not be started: ${(err as Error)?.message ?? String(err)}` };
  }
  at.rows.push({ ...dispatchUsageRow(result), role: PROOF_PLANTER_ROLE });
  const fired = budget.fired(result);
  const bound = boundClause(result);
  const ended = bound === undefined ? undefined : boundEndWithoutQuote(bound);
  const failed =
    fired === undefined ? (failedChild(result, ended) ?? ended) : budgetStopped(result, fired);
  // The bound and failure sentences name the reviewer; this child is the plant child.
  if (failed !== undefined)
    return { failed: failed.replace(/the (?:proof )?reviewer/g, "the plant child") };
  const text = result.text ?? "";
  return { lines: plantsIn(text).plants ?? [], named: partsNamed(text) };
}

/**
 * The parts field of a done review: the plant child's breaks read from the scratch tree, with the test
 * round this review judges again, and the judge's word on all of them. What was read is left on
 * `facts`, as the certificate reads it.
 */
export async function plantedParts(
  deps: ReviewDeps,
  at: PlantAt,
): Promise<Awaited<ReturnType<typeof judgedParts>>> {
  const { ctx, facts } = at;
  const spec = facts.issueBody === undefined ? undefined : specFor(facts.issueBody, ctx.run);
  let read: ReadParts = { plants: [], rows: [] };
  if (deps.judgeParts !== undefined && spec?.ok === true) {
    const sent = await sendPlanter(deps, at, criteriaBlock(spec.spec));
    if ("failed" in sent) read = { plants: [], rows: unplanted(spec.spec.criteria, sent.failed) };
    else {
      read = await readParts(deps, ctx, facts, at.scratch, sent.lines, at.verify);
      read.rows.push(...unbrokenParts(spec.spec.criteria, sent.named, sent.lines));
    }
  }
  const round = roundToJudge(ctx.steps, facts.head, ctx.now);
  facts.parts = round === undefined ? read : { ...read, round };
  const head = facts.head ?? "";
  return judgedParts(deps, facts.parts, {
    repoRoot: ctx.repoRoot,
    scratch: at.scratch,
    head,
    issue: ctx.issue,
    stop: at.clock.stopped,
    left: at.clock.left,
  });
}
