/**
 * Reuse a roster's whole-suite runs for an identical red full tier.
 *
 * The roster has already paid for a head run and a whole base run. A red full tier normally pays for
 * another head run, a flake re-run and a base probe. Those three answers are interchangeable only
 * when the command, commit, tree and provisioning are the same, the base was observably red, and the
 * existing baseline excuse accepts both streams. Every other shape keeps the old runs.
 */
import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import { callerTierAtBase } from "./lean-caller-verify.ts";
import { leanVerifyRosterReuseEnabled } from "./lean-verify-roster-reuse-switch.ts";
import { leanBaselineBaseSetupEnabled } from "./lean/baseline-base-setup-switch.ts";
import { headSha } from "./lean/build-git.ts";
import { NO_HOOKS } from "./lean/specify-reset.ts";
import { baselineExcuse } from "./lean/verify-baseline-excuse.ts";
import {
  type BaseProbe,
  baselineProbeWorktreePath,
  classifyBaseRun,
  probeWorktreePath,
} from "./lean/verify-baseline.ts";
import {
  type SuiteRun,
  deriveSuiteTemplate,
  renderRosterCommand,
  retargetRosterCommand,
} from "./lean/verify-roster-command.ts";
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
// A superset of POSIX/Bash keywords and builtins: argv and shell must not give a word different meanings.
const SHELL_WORDS = new Set(
  "if then elif else fi for while until do done case esac function select time coproc command builtin exec eval source . : true false test echo printf set unset alias unalias bg fg jobs kill wait suspend trap return break continue shift exit export readonly local declare typeset in times cd pwd read ulimit umask getopts type hash fc history bind caller compgen complete compopt dirs disown enable help let mapfile popd pushd readarray which".split(
    " ",
  ),
);
const plainCommand = (text: string): boolean => {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "");
  const bin = words[0] ?? "";
  return (
    words.length > 0 &&
    PLAIN_WORD.test(text) &&
    !/^[A-Za-z_][A-Za-z0-9_]*=/.test(bin) &&
    words.every((word) => !SHELL_WORDS.has(word))
  );
};
const sameTierCommand = (cmd: string, config: VerifyRosterConfig): boolean => {
  const template =
    config.roster ?? (config.test === undefined ? undefined : deriveSuiteTemplate(config.test));
  return template !== undefined && cmd.trim() === template.trim() && plainCommand(template);
};
const sameCommand = (a: RenderedCommand, b: RenderedCommand): boolean =>
  a.bin === b.bin &&
  a.report === b.report &&
  a.args.length === b.args.length &&
  a.args.every((word, i) => word === b.args[i]);
const sameNames = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((name) => right.has(name));
};

async function gitOutput(
  exec: VerifyExec,
  tree: string,
  argv: string[],
): Promise<string | undefined> {
  const result = await exec("git", {
    argv: [...NO_HOOKS, ...argv],
    cwd: tree,
    timeout: 30_000,
    maxBuffer: 8 * 1024 * 1024,
  }).catch(() => undefined);
  return result?.stdout;
}

/** A complete clean-tree proof: ordinary and ignored state, plus hidden index flags. */
async function treeState(
  exec: VerifyExec,
  tree: string,
  expected: string,
): Promise<{ commit: string; clean: boolean }> {
  const commit = await headSha(exec, tree).catch(() => "");
  const status = await gitOutput(exec, tree, [
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--ignored",
  ]);
  const flags = await gitOutput(exec, tree, ["ls-files", "-v", "-z"]);
  const hidden =
    flags === undefined ||
    flags.split("\0").some((entry) => entry !== "" && (entry.length <= 2 || entry[0] !== "H"));
  return { commit, clean: commit === expected && status === "" && !hidden };
}

function pathPresent(tree: string): boolean | undefined {
  try {
    lstatSync(tree);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? false : undefined;
  }
}

async function registeredWorktrees(
  exec: VerifyExec,
  repoRoot: string,
): Promise<Set<string> | undefined> {
  const output = await gitOutput(exec, repoRoot, ["worktree", "list", "--porcelain"]);
  if (output === undefined) return undefined;
  return new Set(
    output
      .split(/\r?\n/)
      .filter((line) => line.startsWith("worktree "))
      .map((line) => path.resolve(line.slice("worktree ".length))),
  );
}

/** Read the base commit and cleanliness before its throwaway checkout is removed. */
export async function observeRosterBase(
  exec: VerifyExec,
  tree: string,
  baseSha: string,
): Promise<{ commit: string; clean: boolean }> {
  return await treeState(exec, tree, baseSha);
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
  if (
    head.failed.length === 0 ||
    !sameNames(head.failed, base.failed) ||
    !sameNames(head.passed, base.passed) ||
    head.passed.length === 0 ||
    typeof head.exitCode !== "number" ||
    !Number.isInteger(head.exitCode) ||
    head.exitCode === 0 ||
    typeof base.exitCode !== "number" ||
    !Number.isInteger(base.exitCode) ||
    base.exitCode === 0 ||
    head.exitCode !== base.exitCode ||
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
    !sameNames(evidence.head.failed, evidence.base.failed) ||
    !sameNames(evidence.head.passed, evidence.base.passed) ||
    evidence.head.exitCode !== evidence.base.exitCode ||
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
    !sameTierCommand(cmd, config)
  )
    return false;
  const baseTree = probeWorktreePath(repoRoot, issue, "roster");
  const baselineTree = baselineProbeWorktreePath(repoRoot, issue);
  const baseCommand = retargetRosterCommand(rendered, wt, baseTree);
  const hookPresent = existsSync(path.join(repoRoot, WORKTREE_SETUP_HOOK));
  const registered = await registeredWorktrees(exec, repoRoot);
  const basePath = pathPresent(baseTree);
  const baselinePath = pathPresent(baselineTree);
  if (
    basePath !== false ||
    baselinePath !== false ||
    registered === undefined ||
    registered.has(path.resolve(baseTree)) ||
    registered.has(path.resolve(baselineTree)) ||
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
    bothWays: true,
  });
  if (excuse.kind !== "excused") return false;
  const headState = await treeState(exec, wt, head);
  if (!headState.clean) return false;
  if (left() <= 0 || callerTierAtBase(cmd, evidence.baseProbe.status) !== undefined) return false;
  reasons.push(...ROSTER_REUSE_REASONS);
  return true;
}
