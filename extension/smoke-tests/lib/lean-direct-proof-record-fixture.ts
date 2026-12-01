/**
 * lib/lean-direct-proof-record-fixture — reading back the proof review's evidence records (#2758).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** Where the fixture's review (issue 7, stamp 1) keeps its records, from the repo root. */
export const REL = ".pi/lean-state/7-proof-1.jsonl";

export type Run = {
  exit: number | null;
  killed: boolean;
  ms: number;
  tail: string;
  tailTruncated: boolean;
};
export type Rec = {
  issue: number;
  head: string;
  base: string;
  severity: string;
  check: string;
  command: string;
  claim: string;
  reask: boolean;
  reviewReasked: boolean;
  pathRule: string | null;
  repathed: boolean;
  verdict: string;
  why: string;
  headRuns: Run[];
  baseRun: Run | null;
  checkText: string | null;
  checkTextTruncated: boolean;
  fixRounds: { round: number; head: string; state: string; why: string; runs: Run[] }[];
};

/** Every record the review in `repoRoot` wrote, or none. */
export function records(repoRoot: string): Rec[] {
  const file = path.join(repoRoot, REL);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Rec);
}

export const byCheck = (recs: Rec[], check: string) => recs.find((r) => r.check === check);
