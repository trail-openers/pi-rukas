/**
 * Reuse a roster's whole-suite runs for an identical red full tier.
 *
 * The roster has already paid for a head run and a whole base run. A red full tier normally pays for
 * another head run, a flake re-run and a base probe. Those three answers are interchangeable only
 * when the command, commit, tree and provisioning are the same, the base was observably red, and the
 * existing baseline excuse accepts both streams. Every other shape keeps the old runs.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { callerTierAtBase } from "./lean-caller-verify.ts";
import { leanVerifyRosterReuseEnabled } from "./lean-verify-roster-reuse-switch.ts";
import { leanBaselineBaseSetupEnabled } from "./lean/baseline-base-setup-switch.ts";
import { headSha, porcelain } from "./lean/build-git.ts";
import { baselineExcuse } from "./lean/verify-baseline-excuse.ts";
import { type BaseProbe, classifyBaseRun, probeWorktreePath } from "./lean/verify-baseline.ts";
import {
  type SuiteRun,
  deriveSuiteTemplate,
  renderRosterCommand,
  retargetRosterCommand,
} from "./lean/verify-roster-command.ts";
import { isRosterCommand } from "./lean/verify-suite-command.ts";
import type { VerifyExec, VerifyRosterConfig } from "./lean/verify-types.ts";
import { WORKTREE_SETUP_HOOK } from "./worktree-provision.ts";

export type RenderedCommand = { bin: string; args: string[]; report: string };
export type ObservedSuiteRun = Extract<SuiteRun, { ran: true }> & {
  stream: string;
  exitCode: number;
};

/** The provenance and bytes of the two roster runs, kept out of the durable roster record. */
export interface RosterRunEvidence {
  head: ObservedSuiteRun;
  base: ObservedSuiteRun;
  headTree: string;
  baseTree: string;
  baseSha: string;
  command: RenderedCommand;
  baseCommand: RenderedCommand;
  baseProbe: BaseProbe & { stream: string; exitCode: number };
  baseProvisionedByHook: boolean;
  baseCommit: string;
  baseClean: boolean;
  unconfirmed: boolean;
  hookPresent: boolean;
  headRuns: number;
  edited: number;
  wholeBase: boolean;
}

/** Stable names for the three runs answered by one equivalent roster pair. */
export const ROSTER_REUSE_REASONS = [
  "verify.full head reused roster@head (same command and tree)",
  "verify.full flake re-run skipped (red roster@base makes either answer pass)",
  "verify.full base reused roster@base (same command and base tree)",
] as const;

const PLAIN_WORD = /^(?:[\w ./:=@%+-]|\{dir\}|\{report\})+$/;
const SHELL_WORDS = new Set(
  "if then elif else fi for while until do done case esac function select time coproc command builtin exec eval source . : true false test echo printf".split(
    " ",
  ),
);
const plainCommand = (text: string): boolean => {
  const bin = text.trim().split(/\s+/, 1)[0] ?? "";
  return PLAIN_WORD.test(text) && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(bin) && !SHELL_WORDS.has(bin);
};
const plainWord = (word: string): boolean => !/\s/.test(word) && PLAIN_WORD.test(word);
const sameTierCommand = (
  cmd: string,
  config: VerifyRosterConfig,
  wt: string,
  rendered: RenderedCommand | { reason: string },
): boolean => {
  const text = cmd.trim();
  const template =
    config.roster ?? (config.test === undefined ? undefined : deriveSuiteTemplate(config.test));
  if (template !== undefined && text === template.trim() && plainCommand(text)) return true;
  if ("reason" in rendered) return false;
  return (
    plainCommand(text) &&
    [rendered.bin, ...rendered.args].every(plainWord) &&
    isRosterCommand(cmd, config, wt)
  );
};
const sameCommand = (a: RenderedCommand, b: RenderedCommand): boolean =>
  a.bin === b.bin &&
  a.report === b.report &&
  a.args.length === b.args.length &&
  a.args.every((word, i) => word === b.args[i]);

/** Read the base commit and cleanliness before its throwaway checkout is removed. */
export async function observeRosterBase(
  exec: VerifyExec,
  tree: string,
  baseSha: string,
): Promise<{ commit: string; clean: boolean }> {
  const commit = await headSha(exec, tree).catch(() => "");
  const dirty = await porcelain(exec, tree).catch(() => "unreadable");
  return { commit, clean: commit === baseSha && dirty === "" };
}

/**
 * Capture only a simple, observed head + whole-base pair. A narrowed base, a roster re-run, an
 * edited pre-existing test, a missing stream or a hook-provisioned base is not reusable evidence.
 */
export function makeRosterRunEvidence(opts: {
  config: VerifyRosterConfig;
  rendered: RenderedCommand;
  repoRoot: string;
  wt: string;
  baseSha: string;
  issue: number;
  head: SuiteRun;
  base: SuiteRun;
  baseProvisionedByHook: boolean | undefined;
  baseEvidence?: { commit: string; clean: boolean };
  unconfirmed?: boolean;
  wholeBase: boolean;
  runBase: boolean;
  edited: number;
  rerun?: unknown;
}): RosterRunEvidence | undefined {
  if (
    !leanVerifyRosterReuseEnabled() ||
    opts.rerun !== undefined ||
    !opts.runBase ||
    !opts.wholeBase ||
    opts.edited !== 0 ||
    opts.baseProvisionedByHook !== false ||
    opts.unconfirmed === true ||
    opts.baseEvidence?.clean !== true ||
    opts.baseEvidence.commit !== opts.baseSha ||
    !opts.head.ran ||
    !opts.base.ran
  )
    return undefined;
  const { head, base } = opts;
  const baseFailed = new Set(base.failed);
  if (
    head.failed.length === 0 ||
    !head.failed.every((name) => baseFailed.has(name)) ||
    head.passed.length === 0 ||
    typeof head.exitCode !== "number" ||
    !Number.isInteger(head.exitCode) ||
    head.exitCode === 0 ||
    typeof base.exitCode !== "number" ||
    !Number.isInteger(base.exitCode) ||
    base.exitCode === 0 ||
    typeof head.stream !== "string" ||
    typeof base.stream !== "string"
  )
    return undefined;
  const { rendered } = opts;
  const current = renderRosterCommand(opts.config, opts.wt);
  if ("reason" in current || !sameCommand(current, rendered)) return undefined;
  const baseTree = probeWorktreePath(opts.repoRoot, opts.issue, "roster");
  const baseCommand = retargetRosterCommand(rendered, opts.wt, baseTree);
  if (baseCommand.bin === "") return undefined;
  const baseProbe = {
    ...classifyBaseRun({
      code: base.exitCode,
      stdout: base.stream,
      stderr: "",
    }),
    stream: base.stream,
    exitCode: base.exitCode,
  };
  if (baseProbe.status !== "red") return undefined;
  return {
    head: { ...head, stream: head.stream, exitCode: head.exitCode },
    base: { ...base, stream: base.stream, exitCode: base.exitCode },
    headTree: opts.wt,
    baseTree,
    baseSha: opts.baseSha,
    command: rendered,
    baseCommand,
    baseProbe,
    baseProvisionedByHook: opts.baseProvisionedByHook,
    baseCommit: opts.baseEvidence.commit,
    baseClean: opts.baseEvidence.clean,
    unconfirmed: opts.unconfirmed ?? false,
    hookPresent: existsSync(path.join(opts.repoRoot, WORKTREE_SETUP_HOOK)),
    headRuns: 1,
    edited: opts.edited,
    wholeBase: opts.wholeBase,
  };
}

/**
 * May this exact full-tier command use the captured pair? The caller still performs the ordinary
 * leg accounting; this function only supplies the three stable reason lines when it may skip them.
 */
export async function reusableRosterTier(opts: {
  exec: VerifyExec;
  repoRoot: string;
  wt: string;
  baseSha: string;
  issue: number;
  head: string;
  cmd: string;
  config: VerifyRosterConfig;
  evidence: RosterRunEvidence | undefined;
  left: () => number;
  reasons: string[];
}): Promise<boolean> {
  const { exec, repoRoot, wt, baseSha, issue, head, cmd, config, evidence, left, reasons } = opts;
  if (
    !leanVerifyRosterReuseEnabled() ||
    evidence === undefined ||
    left() <= 0 ||
    evidence.headRuns !== 1 ||
    evidence.edited !== 0 ||
    !evidence.wholeBase ||
    evidence.baseProvisionedByHook !== false ||
    evidence.baseClean !== true ||
    evidence.baseCommit !== evidence.baseSha ||
    evidence.unconfirmed ||
    evidence.head.passed.length === 0 ||
    !evidence.head.failed.every((name) => evidence.base.failed.includes(name)) ||
    evidence.baseProbe.status !== "red" ||
    !Number.isInteger(evidence.head.exitCode) ||
    !Number.isInteger(evidence.base.exitCode) ||
    !Number.isInteger(evidence.baseProbe.exitCode) ||
    evidence.baseProbe.exitCode === 0 ||
    evidence.baseProbe.exitCode !== evidence.base.exitCode ||
    evidence.baseProbe.stream !== evidence.base.stream ||
    typeof evidence.head.stream !== "string" ||
    typeof evidence.base.stream !== "string" ||
    evidence.head.exitCode === 0 ||
    evidence.head.ran !== true ||
    evidence.base.ran !== true
  )
    return false;
  const rendered = renderRosterCommand(config, wt);
  if (
    "reason" in rendered ||
    !sameCommand(rendered, evidence.command) ||
    !sameTierCommand(cmd, config, wt, rendered)
  )
    return false;
  const baseTree = probeWorktreePath(repoRoot, issue, "roster");
  const baseCommand = retargetRosterCommand(rendered, wt, baseTree);
  const hookPresent = existsSync(path.join(repoRoot, WORKTREE_SETUP_HOOK));
  if (
    existsSync(baseTree) ||
    evidence.headTree !== wt ||
    evidence.baseTree !== baseTree ||
    evidence.baseSha !== baseSha ||
    !sameCommand(baseCommand, evidence.baseCommand) ||
    evidence.hookPresent !== hookPresent ||
    (hookPresent && leanBaselineBaseSetupEnabled())
  )
    return false;
  const excuse = baselineExcuse({
    tierName: "full",
    cmd,
    baseSha,
    probe: evidence.baseProbe,
    headStream: evidence.head.stream,
    baseStream: evidence.base.stream,
    headRoot: wt,
    probeRoot: evidence.baseTree,
  });
  if (excuse.kind !== "excused") return false;
  try {
    if ((await headSha(exec, wt)) !== head || (await porcelain(exec, wt)) !== "") return false;
  } catch {
    return false;
  }
  if (left() <= 0 || callerTierAtBase(cmd, evidence.baseProbe.status) !== undefined) return false;
  reasons.push(...ROSTER_REUSE_REASONS);
  return true;
}
