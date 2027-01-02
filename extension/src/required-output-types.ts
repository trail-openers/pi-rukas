import type { DispatchResult, DispatchUsage } from "./types.ts";

/** The two items the harness can derive itself from git or the filesystem. */
export type RequiredOutputVerification = "changed-files" | "line-count";

/** A caller-declared final-report item. Strings are child-claimed sections. */
export interface RequiredOutputDeclarationObject {
  name: string;
  verify?: RequiredOutputVerification;
  /** Expected repository-relative paths for a harness-derived changed-files item. */
  paths?: readonly string[];
  /** Repository-relative file read by the harness for a line-count item. */
  path?: string;
  /** Maximum lines accepted by the harness. */
  maxLines?: number;
  /** Harness-side expectation: exact paths or an exact line count. */
  expected?: readonly string[] | number;
}

export type RequiredOutputDeclaration = string | RequiredOutputDeclarationObject;
export type RequiredOutputItem = RequiredOutputDeclaration;

/** Pre-child fingerprints for a dirty worktree's changed-file verification. */
export interface RequiredOutputBaseline {
  head: string | null;
  files: Record<string, string>;
  /** Every pre-child untracked path, including ignored ones, for exclude-rule pinning. */
  untracked?: string[];
  /** Repository root and actual git dir captured before the child ran. */
  root?: string;
  gitDir?: string;
  gitDirIdentity?: string;
  /** The worktree's `.git` file/directory, pinned before the child runs. */
  gitMetadata?: string;
  gitMetadataIdentity?: string;
}

export interface RequiredOutputCheckRow {
  name: string;
  section: "present" | "missing" | "empty";
  verification: "claimed" | "verified" | "not-verified";
  value?: string[] | number;
  problem?: string;
}

export interface RequiredOutputVerificationRow {
  name: string;
  kind: RequiredOutputVerification;
  status: "verified" | "failed";
  detail: string;
  verification?: "verified" | "not-verified";
  value?: string[] | number;
}

/** The harness's three-way report contract outcome. */
export interface RequiredOutputCheck {
  status: "complete" | "missing" | "truncated";
  present: string[];
  missing: string[];
  empty: string[];
  /** Harness-derived items whose own verification failed. */
  failed: string[];
  /** The child explicitly reported an unsuccessful final status. */
  reportFailed?: boolean;
  /** The harness could not finish its own check; not a child cut-off. */
  finalizationError?: string;
  verification?: RequiredOutputVerificationRow[];
  checks?: RequiredOutputCheckRow[];
  /** The single permitted continuation attempt, when one was available. */
  reask?: { attempted: true; ok: boolean; reason?: string };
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
  /** Whether a continuation child actually ran (spawn failures and missing sessions did not). */
  ran?: boolean;
  reason?: string;
  text?: string;
  usage?: DispatchUsage;
  ms?: number;
  stopReason?: string;
  transcriptPath?: string;
  exitCode?: number | null;
  /** Diagnostic evidence from a continuation which ran but did not answer. */
  stderrTail?: string;
  exit?: import("./rpc-oneshot-child.ts").OneShotChildExit;
  killCause?: DispatchResult["killCause"];
  errorStop?: DispatchResult["errorStop"];
}

export type RequiredOutputReask = (
  result: DispatchResult,
  declaration: readonly RequiredOutputItem[],
  signal?: AbortSignal,
) => Promise<RequiredOutputReaskResult>;
