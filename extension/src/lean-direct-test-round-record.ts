/**
 * lean-direct-test-round-record — the record of a run's one test round (`lean-direct-test-round.ts`),
 * field by field, each owned by the step that saw it:
 *
 *  - `directTestRound` (`review`): the breaks of the unseen parts that bought the round, each with the
 *    verdict it had before it, and the break and probe as the judge laid them, so the same judge can lay
 *    them again on the round's head;
 *  - `directNoTestRound` (`review`): why two or more unseen parts bought no round;
 *  - `directTestRoundRan` (`direct`): when the round's visit started and ended, the head it started at
 *    and the head it delivered, and why it was dropped when it was;
 *  - `directTestRoundParts` (`review`): each break's verdict before and after the round, and when the
 *    round started and ended.
 *
 * Every string is reviewer or issue text by the time it is read back, so each one is bounded here. A
 * break or probe too long to keep whole is not cut, since a cut break is another break: its row is kept
 * without it, and the judge cannot lay it again.
 */
import { isFullCommitSha } from "./commit-sha.ts";
import { PART_CLASSES, type PartClass } from "./lean-direct-parts-record.ts";
import type { LeanState } from "./lean/state.ts";

/** One break of an unseen part, as the round takes it and the judge lays it again. */
export interface RoundPlant {
  criterion: string;
  text: string;
  part: string;
  /** The verdict before the round, and why. */
  before: PartClass;
  why: string;
  package?: string;
  /** The break and its probe; absent when they were too long for the record. */
  file?: string;
  old?: string;
  new?: string;
  probeFile?: string;
  probe?: string;
  probeBefore?: string;
}

/** The round's visit, as the `direct` step saw it. Times are epoch ms of the run's clock. */
export interface TestRoundRan {
  startedAt: number;
  endedAt: number;
  /** The ready head the round started at, and the head the visit delivered. */
  from: string;
  head: string;
  /** Why the round was dropped and the head went back to `from`. */
  dropped?: string;
}

/** One break's verdict before and after the round. */
export interface RoundPartAfter {
  criterion: string;
  text: string;
  part: string;
  before: PartClass;
  after: PartClass;
  why: string;
  package?: string;
}

/** The round as the review after it judged it. */
export interface TestRoundAfter {
  startedAt?: number;
  endedAt: number;
  /** Why the round was dropped, as its visit said. */
  dropped?: string;
  parts: RoundPartAfter[];
}

export interface TestRoundFields {
  directTestRound?: RoundPlant[];
  directNoTestRound?: string;
  directTestRoundRan?: TestRoundRan;
  directTestRoundParts?: TestRoundAfter;
}

const ROWS_MAX = 12;
const TEXT_MAX = 600;
/** The longest break or probe kept; a longer one is left out whole, never cut. */
const BREAK_MAX = 8_000;

const clip = (s: unknown, max = TEXT_MAX): string => (typeof s === "string" ? s.slice(0, max) : "");
const classOf = (v: unknown): PartClass | undefined =>
  PART_CLASSES.includes(v as PartClass) ? (v as PartClass) : undefined;
const time = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const rowsOf = (v: unknown): Record<string, unknown>[] =>
  (Array.isArray(v) ? v : [])
    .slice(0, ROWS_MAX)
    .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null);

/** The part words of a row, bounded. */
const words = (o: Record<string, unknown>) => ({
  criterion: clip(o.criterion, 40),
  text: clip(o.text),
  part: clip(o.part),
  why: clip(o.why),
  ...(typeof o.package === "string" ? { package: clip(o.package, 100) } : {}),
});

/** The break and probe of a row, whole, or none of them. */
function breakOf(o: Record<string, unknown>): Partial<RoundPlant> {
  const keys = ["file", "old", "new", "probeFile", "probe"] as const;
  const fits = (v: unknown) => typeof v === "string" && v !== "" && v.length <= BREAK_MAX;
  if (!keys.every((k) => fits(o[k]))) return {};
  const before = fits(o.probeBefore) ? { probeBefore: o.probeBefore as string } : {};
  return { ...Object.fromEntries(keys.map((k) => [k, o[k] as string])), ...before };
}

function plantsField(v: unknown): RoundPlant[] | undefined {
  const rows = rowsOf(v).flatMap((o): RoundPlant[] => {
    const before = classOf(o.before);
    return before === undefined ? [] : [{ ...words(o), before, ...breakOf(o) }];
  });
  return rows.length === 0 ? undefined : rows;
}

function ranField(v: unknown): TestRoundRan | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (!time(o.startedAt) || !time(o.endedAt)) return undefined;
  const sha = (x: unknown) => typeof x === "string" && isFullCommitSha(x);
  if (!sha(o.from) || !sha(o.head)) return undefined;
  const { startedAt, endedAt, from, head } = o as unknown as TestRoundRan;
  const dropped = typeof o.dropped === "string" ? { dropped: clip(o.dropped) } : {};
  return { startedAt, endedAt, from, head, ...dropped };
}

function afterField(v: unknown): TestRoundAfter | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (!time(o.endedAt)) return undefined;
  const parts = rowsOf(o.parts).flatMap((r): RoundPartAfter[] => {
    const [before, after] = [classOf(r.before), classOf(r.after)];
    return before === undefined || after === undefined ? [] : [{ ...words(r), before, after }];
  });
  return {
    ...(time(o.startedAt) ? { startedAt: o.startedAt } : {}),
    endedAt: o.endedAt,
    ...(typeof o.dropped === "string" ? { dropped: clip(o.dropped) } : {}),
    parts,
  };
}

/** The round's fields, rebuilt for the record: each only on the step that owns it. */
export function testRoundField(
  oc: Record<string, unknown>,
  state: LeanState | undefined,
): TestRoundFields {
  const review = state === "review" && oc.kind === "done";
  const plants = review ? plantsField(oc.directTestRound) : undefined;
  const no = review && typeof oc.directNoTestRound === "string" ? clip(oc.directNoTestRound) : "";
  const ran = state === "direct" ? ranField(oc.directTestRoundRan) : undefined;
  const after = review ? afterField(oc.directTestRoundParts) : undefined;
  return {
    ...(plants === undefined ? {} : { directTestRound: plants }),
    ...(no === "" ? {} : { directNoTestRound: no }),
    ...(ran === undefined ? {} : { directTestRoundRan: ran }),
    ...(after === undefined ? {} : { directTestRoundParts: after }),
  };
}
