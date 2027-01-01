/**
 * lean-direct-parts-line — the reviewer's PLANT line: one break of one part of a criterion.
 *
 * `PLANT: <criterion id> | <the part, in the issue's words> | <plant file path>`. A PLANT line is
 * never a finding: both reply readers drop it before the finding grammar and its closed repairs run
 * (`lean-direct-proof-review-checks.ts`), so a part that holds "CRITICAL finding" leaves the reply
 * readable. Dressing is read the closed way the finding repair reads it: one list marker, bold or
 * underline around the whole line (`unbold`), bold around the keyword, one pair of backticks. A line
 * that opens with the exact keyword `PLANT:` and is off the grammar is still a PLANT line: it is
 * refused, and counted. Any other line that only looks like one (`**Plant:** CRITICAL ...`) is left to
 * the finding grammar and its guard, so a finding cannot hide behind the word.
 */
import { unbold } from "./lean-direct-proof-review-normalise.ts";

/** One PLANT line, exactly, once its dressing is off. */
export const PLANT_LINE = /^PLANT: ([^|\s][^|]*?) \| ([^|\s][^|]*?) \| ([^|\s][^|]*?)$/;

/** The line without one list marker, whole-line bold or underline, a bold keyword and one pair of backticks. */
export function plantPlain(line: string): string {
  let s = line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "");
  s = unbold(s).replace(/^__([^_].*)__$/, (_m, inner: string) => inner);
  s = s.replace(/^\*\*PLANT:\*\*\s*/, "PLANT: ");
  s = /^`([^`]+)`$/.exec(s)?.[1] ?? s;
  return s.trim();
}

/** Whether a reply line is a PLANT line: in the grammar, or opening with the exact keyword. */
export const isPlantLine = (line: string): boolean => plantPlain(line).startsWith("PLANT:");

/** One PLANT line read, or `undefined` when it is off the grammar. */
export function readPlantLine(
  line: string,
): { criterion: string; part: string; file: string } | undefined {
  const m = PLANT_LINE.exec(plantPlain(line));
  if (m === null) return undefined;
  return { criterion: m[1] as string, part: m[2] as string, file: m[3] as string };
}

/** A reply's trimmed lines with its PLANT lines gone: what the finding grammar reads. */
export const findingLines = (text: string): string[] =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => !isPlantLine(l));

/** A reply's PLANT lines, as the outcome field of a read reply: absent when it has none. */
export function plantsIn(text: string): { plants?: string[] } {
  const plants = text.split("\n").filter(isPlantLine);
  return plants.length === 0 ? {} : { plants: plants.map(plantPlain) };
}

/**
 * The PLANT lines of a review: the first reply's, then the ones a re-ask added, each once. A re-ask is
 * sent only for an unreadable first reply, whose breaks are still in the scratch tree.
 */
export function plantsOf(first: string, again: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const l of [...(plantsIn(first).plants ?? []), ...(again ?? []).map(plantPlain)])
    if (!out.includes(l)) out.push(l);
  return out;
}
