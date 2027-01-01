/** Refuse staging and branch/ref writes aimed at the protected main checkout. */

import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  type CheckoutLocationResolution,
  indexOverrideTargetsMain,
  resolveCheckoutLocation,
} from "./git-checkout-location.ts";
import {
  GIT_TARGET_TIMEOUT_MS,
  type GitAsk,
  type GuardContext,
  namedAskEnv,
  processCheckoutContext,
  real,
  targetDirectory,
} from "./git-config-target.ts";
import { gitGlobalOptionSpan } from "./git-config-write-classify.ts";
import { gitAsk } from "./git-config-write-guard.ts";
import {
  type RootCommitCall,
  type RootCommitClassification,
  rootCommitAliasName,
  rootCommitClassification,
} from "./git-root-commit-classify.ts";
import { type RootGitCall, rootGitCalls } from "./git-root-commit-scan.ts";
import { bashCommandOf } from "./memory-write-guard.ts";
import { SESSION_REPO_ROOT_ENV, currentSessionRepoRoot } from "./session-repo-root.ts";
import { trace, traceWarn } from "./trace.ts";
import type { Word } from "./write-fence-bash-lex.ts";
import { NOT_JUDGED_LOG_TOKEN } from "./write-fence-deletion-tokens.ts";
import { CHILD_TMP_ENV } from "./write-fence-deletion.ts";
import { appendWriteFenceRefusal } from "./write-fence-log.ts";

export type { GitAsk } from "./git-config-target.ts";
export { gitAsk } from "./git-config-write-guard.ts";

export interface RootCheckoutCommitOpts {
  execFn?: GitAsk;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  context?: GuardContext & { ready?: () => Promise<void> };
}

export interface RootCheckoutCommitDecision {
  refused?: { reason: string; token: string };
  faulted?: boolean;
}

const INSTALLED = new WeakSet<object>();

function refusalFor(why?: string): string {
  return `Refused: this command stages files or writes a commit/branch in the protected main checkout or its checked-out branches. The root-checkout commit guard refuses that for every role, in every mode (${why ?? "the target could not be verified"}). Use a linked worktree for commits and adds, or a scratch repository outside every worktree of this checkout. Creating a new branch with -b/-c is allowed; branch-forcing forms aimed at main, the checkout's current branch, or a branch checked out in a linked worktree are refused.`;
}

function unreadableReason(): string {
  return "Refused: this bash call could not be read, and the root-checkout commit guard cannot clear it. Run it again as a plain literal command line; if it writes no protected branch or stages no protected files, that will pass.";
}

function refusalLogDir(env: NodeJS.ProcessEnv): string {
  return env.PI_ENSEMBLE_WRITE_SCRATCH ?? env[CHILD_TMP_ENV] ?? "";
}

function recordRefusal(dir: string, token: string, reason: string, repo: string | undefined): void {
  if (dir !== "") {
    appendWriteFenceRefusal(dir, { tool: "bash", path: token, reason, at: Date.now() }, repo);
    trace("git-root-commit-guard: refused a protected-checkout write");
    return;
  }
  traceWarn(
    "git-root-commit-guard: refused a protected-checkout write — not counted, no scratch dir",
  );
}

function dynamic(word: RootCommitCall["branch"]): boolean {
  return word === undefined || word.dyn === true || word.glob === true || word.text === "";
}

async function repositoryAlias(
  ask: GitAsk,
  call: RootGitCall,
  cwd: string,
  env: NodeJS.ProcessEnv,
  location: CheckoutLocationResolution,
  name: string,
): Promise<string | undefined> {
  const located = targetDirectory(call, cwd, env);
  const named = located.named === true && located.dir !== undefined;
  const askEnv: NodeJS.ProcessEnv = namedAskEnv();
  const global = call.env.GIT_CONFIG_GLOBAL;
  if (global !== undefined) askEnv.GIT_CONFIG_GLOBAL = global.text;
  if (named) askEnv.GIT_DIR = located.dir;
  try {
    const result = await ask("git", {
      argv: ["config", "--get", `alias.${name}`],
      cwd: located.runDir ?? location.toplevel ?? cwd,
      env: askEnv,
      timeout: GIT_TARGET_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    return result.stdout.trim() || undefined;
  } catch (error) {
    // git config --get uses exit 1 for "not present". Other failures mean the
    // alias could not be ruled out, and must not become an allow in a scratch
    // repository merely because alias lookup failed.
    if ((error as { code?: unknown }).code === 1) return undefined;
    throw error;
  }
}

interface Classified {
  call: RootGitCall;
  verdict: RootCommitClassification;
  location?: CheckoutLocationResolution;
}

async function classify(
  call: RootGitCall,
  cwd: string,
  ask: GitAsk,
  env: NodeJS.ProcessEnv,
  context: GuardContext,
): Promise<Classified> {
  let verdict = rootCommitClassification(call, env);
  let location: CheckoutLocationResolution | undefined;
  const aliasName = verdict.kind === "ignore" ? rootCommitAliasName(call, env) : undefined;
  if (aliasName !== undefined) {
    location = await resolveCheckoutLocation(call, cwd, ask, env, context);
    if (location.answer === "unresolved") {
      verdict = { kind: "unreadable" };
    } else {
      const global = call.env.GIT_CONFIG_GLOBAL;
      if (global?.dyn === true || global?.glob === true) {
        verdict = { kind: "unreadable" };
        return { call, verdict, location };
      }
      const target = await repositoryAlias(ask, call, cwd, env, location, aliasName);
      if (
        target === undefined &&
        (location.answer === "main" || indexOverrideTargetsMain(call, cwd, env, location))
      ) {
        verdict = { kind: "unreadable" };
      }
      if (target !== undefined) {
        if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(target)) {
          verdict = { kind: "unreadable" };
        } else {
          const span = gitGlobalOptionSpan(call.args.map((word) => word.text));
          const args = call.args.map((word, index) =>
            index === span.span ? { ...word, text: target } : word,
          );
          verdict = rootCommitClassification({ ...call, args }, {}, false);
        }
      }
    }
  }
  return { call, verdict, location };
}

function tracked(location: CheckoutLocationResolution): boolean {
  return location.answer === "main" || location.answer === "linked";
}

/** The pure predicate: a refusal reason for one bash command, or no refusal. */
export async function rootCheckoutCommitRefusal(
  command: string,
  cwd: string,
  ask: GitAsk,
  env: NodeJS.ProcessEnv = process.env,
  context: GuardContext = { protectedRoot: () => process.cwd() },
): Promise<RootCheckoutCommitDecision> {
  let calls: RootGitCall[];
  try {
    calls = rootGitCalls(command, env);
  } catch {
    return { faulted: true };
  }
  if (calls.some((call) => call.unlexable)) {
    return {
      refused: { reason: unreadableReason(), token: NOT_JUDGED_LOG_TOKEN },
    };
  }
  const classified: Classified[] = [];
  for (const call of calls) {
    try {
      classified.push(await classify(call, cwd, ask, env, context));
    } catch {
      return { faulted: true };
    }
  }

  const current = new Map<string, string>();
  const possibleCurrent = new Set<string>();
  const known = new Set<string>();
  const unknown = new Set<string>();
  let possibleUnknown = false;

  const remember = (location: CheckoutLocationResolution): void => {
    for (const record of location.worktrees ?? []) {
      if (record.branch !== undefined) possibleCurrent.add(record.branch);
      if (!known.has(record.path)) {
        known.add(record.path);
        if (record.branch !== undefined) current.set(record.path, record.branch);
      }
    }
  };
  const markCurrent = (location: CheckoutLocationResolution, branch: Word): void => {
    if (!tracked(location)) return;
    const key = location.toplevel ?? "";
    current.set(key, branch.text);
    possibleCurrent.add(branch.text);
    unknown.delete(key);
  };
  const markUnknown = (location?: CheckoutLocationResolution): void => {
    if (location?.answer === "outside") return;
    possibleUnknown = true;
    const key = location !== undefined && tracked(location) ? (location.toplevel ?? "") : "*";
    unknown.add(key);
    if (location === undefined || location.answer === "main") current.delete(key);
    else if (tracked(location)) current.delete(key);
  };
  const markDetached = (location: CheckoutLocationResolution): void => {
    if (!tracked(location)) return;
    const key = location.toplevel ?? "";
    current.delete(key);
    unknown.delete(key);
  };
  const markSpeculative = (location: CheckoutLocationResolution, branch?: Word): void => {
    markUnknown(location);
    if (branch !== undefined && !dynamic(branch)) possibleCurrent.add(branch.text);
  };

  let sawOr = false;
  for (const item of classified) {
    const { call, verdict } = item;
    if (call.preceding === "||") sawOr = true;
    if (verdict.kind === "ignore") continue;
    if (verdict.kind === "unreadable") {
      return {
        refused: { reason: unreadableReason(), token: NOT_JUDGED_LOG_TOKEN },
      };
    }
    const kind = verdict.kind;
    const branch = verdict.branch;
    const location = item.location ?? (await resolveCheckoutLocation(call, cwd, ask, env, context));

    if (kind === "worktree-add") {
      remember(location);
      if (call.speculative === true) {
        markSpeculative(location, branch);
        continue;
      }
      if (!tracked(location)) {
        if (location.answer !== "outside") markUnknown(location);
        continue;
      }
      const worktreePath = verdict.worktreePath;
      if (
        branch === undefined ||
        dynamic(branch) ||
        worktreePath === undefined ||
        dynamic(worktreePath)
      ) {
        markUnknown(location);
        continue;
      }
      const located = targetDirectory(call, cwd, env);
      const resolved = real(
        path.isAbsolute(worktreePath.text)
          ? path.normalize(worktreePath.text)
          : path.resolve(located.runDir ?? cwd, worktreePath.text),
      );
      if (resolved === undefined || resolved === location.worktrees?.[0]?.path) {
        markUnknown(location);
        continue;
      }
      // The new worktree checks out this branch even though the main
      // worktree's current branch does not change.
      current.set(resolved, branch.text);
      known.add(resolved);
      possibleCurrent.add(branch.text);
      unknown.delete(resolved);
      continue;
    }

    if (
      kind === "branch-create" ||
      kind === "branch-switch" ||
      kind === "branch-detach" ||
      kind === "branch-unknown"
    ) {
      remember(location);
      if (call.speculative === true) {
        markSpeculative(location, branch);
        continue;
      }
      if (kind === "branch-detach") {
        if (tracked(location)) markDetached(location);
        else markUnknown(location);
      } else if (kind === "branch-unknown" || dynamic(branch) || !tracked(location)) {
        markUnknown(location);
      } else if (branch !== undefined) {
        markCurrent(location, branch);
      }
      continue;
    }

    remember(location);
    if (location.answer === "unresolved") {
      return {
        refused: {
          reason: refusalFor(location.why ?? "the repository could not be verified"),
          token: NOT_JUDGED_LOG_TOKEN,
        },
      };
    }
    if (
      (kind === "add" || kind === "commit") &&
      indexOverrideTargetsMain(call, cwd, env, location)
    ) {
      return {
        refused: {
          reason: refusalFor("the index or work-tree override targets the protected main checkout"),
          token: `git ${kind}`,
        },
      };
    }
    if (location.answer !== "main") {
      if (location.answer === "linked" && kind === "branch-force" && verdict.switches === true) {
        if (call.speculative === true) markSpeculative(location, branch);
        else if (dynamic(branch)) markUnknown(location);
        else if (branch !== undefined) markCurrent(location, branch);
      }
      continue;
    }
    if (kind === "add" || kind === "commit") {
      return { refused: { reason: refusalFor(), token: `git ${kind}` } };
    }
    if ((kind === "update-ref" && verdict.stdin === true) || dynamic(branch)) {
      return {
        refused: {
          reason: refusalFor("the branch or repository target could not be verified"),
          token: NOT_JUDGED_LOG_TOKEN,
        },
      };
    }
    if (branch !== undefined) {
      const key = location.toplevel ?? "";
      const currentValues = [...current.values()];
      const currentMain = current.get(key);
      const headProtected = branch.text === "HEAD" && currentMain !== undefined;
      const target = branch.text === "HEAD" ? currentMain : branch.text;
      if (target === undefined) {
        return {
          refused: {
            reason: refusalFor("the current branch could not be verified"),
            token: NOT_JUDGED_LOG_TOKEN,
          },
        };
      }
      const useCurrent = call.preceding === "&&" && !sawOr;
      const currentProtected =
        target === "main" ||
        target === currentMain ||
        currentValues.includes(target) ||
        headProtected;
      const possibleProtected =
        target === "main" ||
        possibleCurrent.has(target) ||
        currentValues.includes(target) ||
        headProtected;
      const isUnknown = possibleUnknown || unknown.size > 0;
      if (isUnknown || (useCurrent ? currentProtected : possibleProtected)) {
        return { refused: { reason: refusalFor(), token: `git ${kind}` } };
      }
    }
    if (kind === "branch-force" && verdict.switches === true) {
      if (call.speculative === true) markSpeculative(location, branch);
      else if (dynamic(branch)) markUnknown(location);
      else if (branch !== undefined) markCurrent(location, branch);
    }
  }
  return {};
}

/** Register the mode-independent protected-main-checkout hook. */
export function registerRootCheckoutCommitGuard(
  pi: ExtensionAPI,
  opts: RootCheckoutCommitOpts = {},
): void {
  if (INSTALLED.has(pi)) return;
  INSTALLED.add(pi);
  const ask = opts.execFn ?? gitAsk;
  const env = opts.env ?? process.env;
  const context =
    opts.context ??
    processCheckoutContext(
      ask,
      opts.cwd ?? env[SESSION_REPO_ROOT_ENV] ?? currentSessionRepoRoot() ?? process.cwd(),
    );
  const settle = context.ready?.() ?? Promise.resolve();
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return;
    let command: string;
    try {
      command = bashCommandOf(event.input);
    } catch {
      const reason = unreadableReason();
      recordRefusal(refusalLogDir(env), NOT_JUDGED_LOG_TOKEN, reason, env.PI_ENSEMBLE_WRITE_REPO);
      return { block: true, reason };
    }
    if (command.trim() === "") return;
    const ctxCwd =
      typeof (ctx as { cwd?: unknown } | undefined)?.cwd === "string"
        ? (ctx as { cwd: string }).cwd
        : undefined;
    const cwd = ctxCwd ?? opts.cwd ?? process.cwd();
    let decision: RootCheckoutCommitDecision;
    try {
      await settle;
      decision = await rootCheckoutCommitRefusal(command, cwd, ask, env, context);
    } catch {
      decision = { faulted: true };
    }
    if (decision.faulted === true) {
      const reason = unreadableReason();
      recordRefusal(refusalLogDir(env), NOT_JUDGED_LOG_TOKEN, reason, env.PI_ENSEMBLE_WRITE_REPO);
      return { block: true, reason };
    }
    if (decision.refused === undefined) return;
    const { reason, token } = decision.refused;
    traceWarn(`git-root-commit-guard: BLOCKED a protected-checkout write (${token})`);
    recordRefusal(refusalLogDir(env), token, reason, env.PI_ENSEMBLE_WRITE_REPO);
    return { block: true, reason };
  });
}
