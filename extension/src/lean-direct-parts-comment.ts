/**
 * lean-direct-parts-comment — the parts of the issue no test checks, as the PR and the repair child
 * read them.
 *
 * The rows come from the review's outcome (`directParts`, `lean-direct-parts-record.ts`). Breaks of
 * one part fold into one part: unseen when any of its breaks is unseen, held when every judged break
 * is held. Only an unseen part is named, one row per part, in the issue's words: the criterion quoted
 * from the spec, the part as the reviewer named it, and the package whose tests ran. Held parts,
 * breaks that could not be judged and refused ones are counts only, so they can never be read as a
 * name; a break the judge could not judge for a fault of its own is counted apart. Every criterion
 * and part is model or issue text on a public page, so each row is made {@link inert}, as the
 * findings comment's rows are.
 *
 * Where the rows go is `certifiedReview`'s (`lean-direct-certificate-read.ts`): a comment of their
 * own through `ReviewDeps.commentPr`, apart from the findings comment so a forge that refuses one
 * keeps the other, when the review buys no repair and the land switch is on; nowhere on the PR when a
 * repair or the test round (`lean-direct-test-round.ts`) is bought, since that child's brief carries
 * them ({@link partsBrief}) and the next review posts its own, with the round's part after the list. A comment that already holds this head's parts is not posted again, so a
 * review asked again at one head adds no second list; a later head after a repair posts its own.
 */
import { inert } from "./lean-derive-inert.ts";
import { leanDirectLandEnabled } from "./lean-direct-land-switch.ts";
import { JUDGE_FAULT, type PartRow } from "./lean-direct-parts-record.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { prNumberFromLog } from "./lean/review-log.ts";
import { fenceText } from "./lean/text-fence.ts";
import { trace } from "./trace.ts";

export const PARTS_LEAD =
  "**Parts of the issue that no test checks.** The review broke each part below on purpose, and every test of its package still passed. They do not hold the change back.";

/** The lead of the test round's part of the comment (`lean-direct-test-round.ts`). */
export const ROUND_LEAD = "**A test round ran.**";

/** One part: its first unseen row when it has one, else its first row; and its class after the fold. */
function fold(rows: readonly PartRow[]): { row: PartRow; class: PartRow["class"] }[] {
  const parts = new Map<string, PartRow[]>();
  for (const r of rows) {
    if (r.class === "refused" || r.class === "not-judged") continue;
    const key = `${r.criterion}\0${r.part.toLowerCase()}`;
    parts.set(key, [...(parts.get(key) ?? []), r]);
  }
  return [...parts.values()].map((of) => {
    const unseen = of.find((r) => r.class === "unseen");
    return { row: unseen ?? (of[0] as PartRow), class: unseen === undefined ? "held" : "unseen" };
  });
}

/** The unseen parts, one row each, in the reviewer's order. */
export const unseenParts = (rows: readonly PartRow[] | undefined): PartRow[] =>
  fold(rows ?? [])
    .filter((p) => p.class === "unseen")
    .map((p) => p.row);

const count = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;

/** One unseen part, as the PR names it. */
export function partLine(r: PartRow): string {
  const skipped =
    r.skipped === undefined
      ? ""
      : `; ${String(r.skipped)} of its tests skipped ${r.skipped === 1 ? "itself" : "themselves"} on this host`;
  const where = r.package === undefined ? "its package" : r.package;
  return `- ${inert(`${r.criterion}, "${r.text}": the part "${r.part}" has no test in ${where}${skipped}`)}.`;
}

/**
 * The PR's text for a review's rows, `""` when no part is unseen. `criteria` are the spec's ids: a
 * criterion none of whose parts was judged is counted, never named. `refusedMore` are the refused
 * rows the record kept as a count only.
 */
export function partsComment(
  rows: readonly PartRow[] | undefined,
  criteria: readonly string[] = [],
  refusedMore = 0,
): string {
  const unseen = unseenParts(rows);
  if (unseen.length === 0) return "";
  const all = rows ?? [];
  const held = fold(all).filter((p) => p.class === "held").length;
  const fault = (r: PartRow) => r.class === "not-judged" && r.why.startsWith(JUDGE_FAULT);
  const faults = all.filter(fault).length;
  const notJudged = all.filter((r) => r.class === "not-judged" && !fault(r)).length;
  const refused = all.filter((r) => r.class === "refused").length + refusedMore;
  const judged = new Set(fold(all).map((p) => p.row.criterion));
  const none = criteria.filter((c) => !judged.has(c)).length;
  const counts = [
    count(
      held,
      "part has a test that fails when the part is broken",
      "parts have a test that fails when the part is broken",
    ),
    count(notJudged, "planted break could not be judged", "planted breaks could not be judged"),
    `${String(refused)} ${refused === 1 ? "was" : "were"} refused`,
    ...(faults === 0
      ? []
      : [
          count(
            faults,
            "break was not judged for a fault of the judge",
            "breaks were not judged for a fault of the judge",
          ),
        ]),
    ...(none === 0
      ? []
      : [count(none, "criterion had no part judged", "criteria had no part judged")]),
  ];
  return [PARTS_LEAD, "", ...unseen.map(partLine), "", `Also checked: ${counts.join("; ")}.`].join(
    "\n",
  );
}

/** The repair child's section for the unseen parts: `[]` when none. Reviewer text is data in its fence. */
export function partsBrief(rows: readonly PartRow[] | undefined): string[] {
  const unseen = unseenParts(rows);
  if (unseen.length === 0) return [];
  return [
    "## Parts of the issue that no test checks",
    "",
    "For each part below, write one test that fails when that part alone is wrong. The review's probe shows one way to break it. Put the test in the project's tests, in their style. Do not change source for this.",
    "",
    ...unseen.flatMap((r, i) => [
      `### Part ${String(i + 1)} — criterion ${r.criterion}`,
      "",
      "Criterion:",
      "",
      fenceText(r.text, 2_000),
      "",
      "Part:",
      "",
      fenceText(r.part, 2_000),
      "",
      ...(r.probe === undefined ? [] : ["Probe:", "", fenceText(r.probe, 8_000), ""]),
    ]),
  ];
}

/** The hidden line that ties a parts comment to the head it is about. */
const headMark = (head: string): string => `<!-- lean parts at ${head} -->`;

/**
 * Post the rows as a comment of their own, with the land switch on, on a review that buys no repair.
 * A comment of the PR that already holds this head's parts is not posted again; a list of comments
 * that cannot be read does not stop the post. A failed post is tried once more, then traced: it
 * changes nothing the review decided.
 */
export async function postParts(
  ctx: Pick<HandlerCtx, "steps" | "repoRoot">,
  deps: ReviewDeps,
  body: string,
  head: string | undefined,
): Promise<void> {
  if (body === "" || deps.commentPr === undefined || !leanDirectLandEnabled()) return;
  const number = prNumberFromLog(ctx.steps);
  if (number === undefined)
    return trace("lean/direct: parts not posted: the step log records no PR");
  const mark = head === undefined ? "" : headMark(head);
  const said = await deps.readComments?.(ctx.repoRoot, number).catch((err: unknown) => {
    trace(`lean/direct: the PR's comments were not read (${String(err)}); parts posted anyway`);
    return [];
  });
  const ours = (c: string) => c.includes(PARTS_LEAD) || c.includes(ROUND_LEAD);
  if (mark !== "" && said?.some((c) => ours(c) && c.includes(mark)))
    return trace("lean/direct: parts not posted: the PR already holds this head's");
  const text = mark === "" ? body : `${body}\n\n${mark}`;
  for (const attempt of [1, 2])
    try {
      await deps.commentPr(ctx.repoRoot, number, text);
      return;
    } catch (err) {
      trace(
        `lean/direct: parts not posted (try ${String(attempt)}): ${String((err as Error)?.message ?? err)}`,
      );
    }
}
