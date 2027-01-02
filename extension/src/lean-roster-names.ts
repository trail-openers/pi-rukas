/** lean-roster-names — naming, timing and outcome helpers for the project roster. */
import { PREEXISTING_NAME_MAX_CHARS } from "./lean/state-outcome-maps.ts";

export const JUNIT_REPORT_FILE = ".lean-roster-report.xml";

/**
 * The report file a roster run writes, so a fixture can name it too.
 *
 * One literal, exported: the fixtures that write a report by hand and the gate that reads it must name
 * the same file, and a second copy of the string is a second thing that can disagree with the first.
 */
export const ROSTER_REPORT_FILE = JUNIT_REPORT_FILE;

/** Order-preserving dedupe of non-blank whole names; stream order is what an operator re-running the suite sees. */
export function uniqueNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    if (name.trim() === "" || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** The names as the record holds them: cut to its bound, after every comparison has read them whole. */
export function recordNames(names: readonly string[]): string[] {
  return uniqueNames(names.map((name) => name.slice(0, PREEXISTING_NAME_MAX_CHARS)));
}

/** A short list for a reason line; the record carries the full capped sets. */
export function clip(names: readonly string[]): string {
  const shown = names.slice(0, 10);
  const rest = names.length - shown.length;
  return `${shown.join(", ")}${rest > 0 ? ` (+${String(rest)} more)` : ""}`;
}

/** Why a roster could not be built — prose for the hand-back, never a verdict. */
export function none(reason: string): { status: "none"; reason: string } {
  return { status: "none", reason };
}

/**
 * Why a roster red: the tests that were green at the base and fail now, named.
 *
 * One sentence for one verdict, written once: the roster's own comparison and the tier arm that ranks
 * with it must be able to say the same thing about the same names, and two copies of the wording are two
 * chances to say it differently.
 */
export function newlyFailingReason(names: readonly string[], baseSha: string): string {
  return `project tests that passed at the base commit now fail: ${clip(names)} — these were green at ${baseSha.slice(0, 12)}, so this run broke them`;
}

/**
 * Seconds one roster leg took, to two decimals — the figure the gate records per leg. The clock is
 * the gate's, threaded from `directVerifyOutcome` (`ctx.now`), so a driven case's frozen clock
 * decides what a leg cost; the figure then says that a leg RAN under that clock, and a leg under a
 * running clock still says what it cost.
 */
export function secondsOf(now: () => number, at: number): number {
  return Math.max(0, Math.round((now() - at) / 10) / 100);
}

/** What one roster leg cost, as the roster says it to the gate: the head run, the base run, and the
 *  edited files' base re-runs. A leg that never ran says nothing — silence is the absence of a figure,
 *  never a zero a reader could mistake for a run that took no time. */
export type RosterLegSeconds = { head?: number; base?: number; edited?: number };

/** The roster reports its own legs, because only it knows where its runs begin and end. */
export type RosterLegSink = (seconds: RosterLegSeconds) => void;

/** Escape a literal tree path for the retargeting regular expression. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The run's last words for a hand-back: stderr's tail (stdout's when stderr is empty), bounded. */
export function outputExcerpt(stderr: unknown, stdout: unknown): string {
  const pick = [stderr, stdout].find((s): s is string => typeof s === "string" && s.trim() !== "");
  if (pick === undefined) return ", no output";
  const flat = pick.trim().replace(/\s+/g, " ");
  return `: ${flat.length > 400 ? `…${flat.slice(-400)}` : flat}`;
}
