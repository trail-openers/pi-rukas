import type { DispatchResult, DispatchUsage } from "./types.ts";

export type RequiredOutputVerification = "changed-files" | "line-count";

/** One caller-declared final-report section. Strings are child-claimed items. */
export interface RequiredOutputDeclarationObject {
  name: string;
  verify?: RequiredOutputVerification;
  /** Expected paths for a harness-derived changed-files item. */
  paths?: string[];
  /** File read by the harness for a line-count item. */
  path?: string;
  /** Maximum lines accepted by the harness (the `expected` form is an exact count). */
  maxLines?: number;
  /** Harness-side expectation; never read from the child's section. */
  expected?: string[] | number;
}

export type RequiredOutputDeclaration = string | RequiredOutputDeclarationObject;
export type RequiredOutputItem = RequiredOutputDeclaration;

/** Pre-child file fingerprints for changed-file verification in a dirty tree. */
export interface RequiredOutputBaseline {
  head: string | null;
  /** Hash/mode fingerprints of paths already changed or untracked at dispatch start. */
  files: Record<string, string>;
}

export interface RequiredOutputCheckRow {
  name: string;
  section: "present" | "missing" | "empty";
  verification: "claimed" | "verified" | "not-verified";
  value?: string[] | number;
  problem?: string;
}

/** The harness's three-way report contract outcome. */
export interface RequiredOutputCheck {
  status: "complete" | "missing" | "truncated";
  present: string[];
  missing: string[];
  empty: string[];
  /** Harness-derived items whose own verification failed. */
  failed: string[];
  verification?: Array<{
    name: string;
    kind: RequiredOutputVerification;
    status: "verified" | "failed";
    detail: string;
    verification?: "verified" | "not-verified";
    value?: string[] | number;
  }>;
  /** Per-item rows, including child-claimed versus harness-verified status. */
  checks?: RequiredOutputCheckRow[];
  /** The single permitted continuation attempt, when one was available. */
  reask?: { attempted: true; ok: boolean; reason?: string };
  /** Alias used by report readers that only need the re-ask fact. */
  reasked?: boolean;
  reaskFailure?: string;
  /** Identity of the completed wrapper pass, used to avoid duplicate finalization. */
  finalization?: {
    declaration: string;
    report: string;
    cwd: string;
    base?: string | null;
    baseline?: RequiredOutputBaseline | null;
  };
}

export interface RequiredOutputReaskResult {
  ok: boolean;
  reason?: string;
  text?: string;
  usage?: DispatchUsage;
  ms?: number;
  stopReason?: string;
  transcriptPath?: string;
  exitCode?: number | null;
  killCause?: DispatchResult["killCause"];
  errorStop?: DispatchResult["errorStop"];
}

export type RequiredOutputReask = (
  result: DispatchResult,
  declaration: readonly RequiredOutputItem[],
) => Promise<RequiredOutputReaskResult>;
