/**
 * lean-direct-parts-record — the record of the parts a proof review broke (`lean-direct-parts.ts`):
 * one row per break, on the review's outcome as `directParts`, rebuilt field by field on load. The
 * rows are model and issue text by the time they are read back, so every string is bounded here.
 */
import type { LeanState } from "./lean/state.ts";

export const PART_CLASSES = ["held", "unseen", "not-judged", "refused"] as const;
export type PartClass = (typeof PART_CLASSES)[number];

/** One break of one part, and what became of it. Strings are the reviewer's and the issue's. */
export interface PartRow {
  /** The criterion's id, and its text from the spec (`""` when the spec does not have it). */
  criterion: string;
  text: string;
  /** The part, in the issue's words as the reviewer wrote them. */
  part: string;
  class: PartClass;
  /** Held: the test that holds it. Otherwise why it is not held, or not judged, or refused. */
  why: string;
  /** The package whose tests judged it. */
  package?: string;
  /** Held: every test red in both runs with the break, in name order, capped. */
  reds?: string[];
  /** How many of that package's tests skipped themselves on this host. */
  skipped?: number;
  /** The break and the probe as written, so a person can rule whether a row is right. */
  file?: string;
  probe?: string;
}

/**
 * The why of a break the judge could not judge for a fault of its own, not of the break or the
 * build: counted apart on the PR, so a broken judge never reads as a verdict.
 */
export const JUDGE_FAULT = "the judge found no record of the build";

/** How many rows the record keeps, and how long each text of a row may be. */
const ROWS_MAX = 12;
const TEXT_MAX = 600;
const PROBE_MAX = 4_000;
const REDS_MAX = 20;

const clip = (s: unknown, max = TEXT_MAX): string => (typeof s === "string" ? s.slice(0, max) : "");

/** The twice-red names of a row, as strings, capped in count and in length. */
const redsOf = (v: unknown): { reds?: string[] } => {
  const names = Array.isArray(v) ? v.filter((n) => typeof n === "string").slice(0, REDS_MAX) : [];
  return names.length === 0 ? {} : { reds: names.map((n) => clip(n, 300)) };
};

/** The record's two fields: the rows, and how many refused rows past the cap are only counted. */
export interface PartsFields {
  directParts?: PartRow[];
  directPartsRefused?: number;
}

/** `directParts`, rebuilt for the record: on a `review` step that ended `done`, each row held to its shape. */
export function directPartsField(
  oc: Record<string, unknown>,
  state: LeanState | undefined,
): PartsFields {
  if (state !== "review" || oc.kind !== "done" || !Array.isArray(oc.directParts)) return {};
  const more = oc.directPartsRefused;
  const refused = typeof more === "number" && Number.isSafeInteger(more) && more > 0;
  const rows = (oc.directParts as unknown[]).slice(0, ROWS_MAX).flatMap((r): PartRow[] => {
    if (typeof r !== "object" || r === null) return [];
    const o = r as Record<string, unknown>;
    if (!PART_CLASSES.includes(o.class as PartClass)) return [];
    const count = typeof o.skipped === "number" && Number.isInteger(o.skipped) && o.skipped > 0;
    return [
      {
        criterion: clip(o.criterion, 40),
        text: clip(o.text),
        part: clip(o.part),
        class: o.class as PartClass,
        why: clip(o.why),
        ...(typeof o.package === "string" ? { package: clip(o.package, 100) } : {}),
        ...redsOf(o.reds),
        ...(count ? { skipped: o.skipped as number } : {}),
        ...(typeof o.file === "string" ? { file: clip(o.file, 300) } : {}),
        ...(typeof o.probe === "string" ? { probe: clip(o.probe, PROBE_MAX) } : {}),
      },
    ];
  });
  if (rows.length === 0) return {};
  return { directParts: rows, ...(refused ? { directPartsRefused: more as number } : {}) };
}

/**
 * The outcome fields of a review's rows, absent when it has none. The judged rows come first, so the
 * cap never hides one; the refused rows past the cap are kept as a count only.
 */
export function partsField(rows: readonly PartRow[]): PartsFields {
  if (rows.length === 0) return {};
  const ordered = [
    ...rows.filter((r) => r.class !== "refused"),
    ...rows.filter((r) => r.class === "refused"),
  ];
  const past = ordered.length - ROWS_MAX;
  return {
    directParts: ordered.slice(0, ROWS_MAX),
    ...(past > 0 ? { directPartsRefused: past } : {}),
  };
}
