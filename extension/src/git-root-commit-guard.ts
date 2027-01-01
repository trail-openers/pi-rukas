/**
 * Refuse staging and branch/ref writes aimed at protected branches when the
 * command resolves to the protected MAIN checkout. Linked worktrees and verified
 * scratch repositories remain usable.
 *
 * This is a tool_call hook, not an exec-layer check: the driver's own in-process
 * branch and ref updates therefore keep working. It is registered for every
 * role and in every mode, beside the shared-config guard, and is idempotent per
 * ExtensionAPI object. The command scanner follows shell bodies that it can
 * read; git run by an interpreter or a script file remains a disclosed residual.
 */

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
  processCheckoutContext,
} from "./git-config-target.ts";
import { type GitCallFound, gitCalls, gitGlobalOptionSpan } from "./git-config-write-classify.ts";
import { gitAsk } from "./git-config-write-guard.ts";
import { scrubGitLocation } from "./git-env.ts";
import {
  type RootCommitCall,
  type RootCommitClassification,
  rootCommitAliasName,
  rootCommitClassification,
} from "./git-root-commit-classify.ts";
import { bashCommandOf } from "./memory-write-guard.ts";
import { trace, traceWarn } from "./trace.ts";
import { NOT_JUDGED_LOG_TOKEN } from "./write-fence-deletion-tokens.ts";
import { CHILD_TMP_ENV } from "./write-fence-deletion.ts";
import { appendWriteFenceRefusal } from "./write-fence-log.ts";

export type { GitAsk } from "./git-config-target.ts";
export { gitAsk } from "./git-config-write-guard.ts";

export interface RootCheckoutCommitOpts {
  execFn?: GitAsk;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  context?: GuardContext;
}

export interface RootCheckoutCommitDecision {
  refused?: { reason: string; token: string };
  faulted?: boolean;
}

const INSTALLED = new WeakSet<object>();

function refusalFor(kind: string, why?: string): string {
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

function protectedBranch(branch: string, branches: string[] | undefined): boolean {
  if (branch === "main") return true;
  return branches?.includes(branch) === true;
}

function isDynamic(word: RootCommitCall["branch"]): boolean {
  return word === undefined || word.dyn === true || word.glob === true || word.text === "";
}

async function repositoryAlias(
  cwd: string,
  ask: GitAsk,
  env: NodeJS.ProcessEnv,
  call: GitCallFound,
  location: CheckoutLocationResolution,
  name: string,
): Promise<string | undefined> {
  const aliasEnv = { ...env };
  for (const [key, word] of Object.entries(call.env)) aliasEnv[key] = word.text;
  scrubGitLocation(aliasEnv);
  const result = await ask("git", {
    argv: ["config", "--list"],
    cwd: location.toplevel ?? cwd,
    env: aliasEnv,
    timeout: GIT_TARGET_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
  });
  const key = `alias.${name}`.toLowerCase();
  let target: string | undefined;
  for (const line of result.stdout.split("\n")) {
    const equals = line.indexOf("=");
    if (equals < 0 || line.slice(0, equals).toLowerCase() !== key) continue;
    target = line.slice(equals + 1);
  }
  return target;
}

/** The pure predicate: a refusal reason for one bash command, or no refusal. */
export async function rootCheckoutCommitRefusal(
  command: string,
  cwd: string,
  ask: GitAsk,
  env: NodeJS.ProcessEnv = process.env,
  context: GuardContext = { protectedRoot: () => process.cwd() },
): Promise<RootCheckoutCommitDecision> {
  let calls: GitCallFound[];
  try {
    calls = gitCalls(command);
  } catch {
    return { faulted: true };
  }
  const classified: Array<{
    call: GitCallFound;
    verdict: RootCommitClassification;
    location?: CheckoutLocationResolution;
  }> = [];
  for (const call of calls) {
    let verdict = rootCommitClassification(call, env);
    let location: CheckoutLocationResolution | undefined;
    const aliasName = verdict.kind === "ignore" ? rootCommitAliasName(call, env) : undefined;
    if (aliasName !== undefined) {
      try {
        location = await resolveCheckoutLocation(call, cwd, ask, env, context);
        if (location.answer !== "unresolved") {
          const target = await repositoryAlias(cwd, ask, env, call, location, aliasName);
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
      } catch {
        verdict = { kind: "unreadable" };
      }
    }
    classified.push({ call, verdict, location });
    if (verdict.kind === "unreadable") {
      return {
        refused: { reason: unreadableReason(), token: NOT_JUDGED_LOG_TOKEN },
      };
    }
  }

  // Keep both the state on the path where the current && chain succeeded and
  // the set of states reachable on short-circuited paths. A write after &&
  // runs only on the former; a write after ; or || must consider the latter.
  let currentBranch: string | undefined;
  const currentByWorktree = new Map<string, string>();
  const possibleCurrent = new Set<string>();
  const unknownWorktrees = new Set<string>();
  let possibleUnknown = false;
  const knownWorktrees = new Set<string>();
  const tracked = (location: CheckoutLocationResolution): boolean =>
    location.answer === "main" || location.answer === "linked";
  const rememberWorktrees = (location: CheckoutLocationResolution): void => {
    for (const record of location.worktrees ?? []) {
      if (record.branch !== undefined) possibleCurrent.add(record.branch);
      const first = !knownWorktrees.has(record.path);
      knownWorktrees.add(record.path);
      if (first && record.branch !== undefined) {
        currentByWorktree.set(record.path, record.branch);
        if (location.answer === "main" && currentBranch === undefined) {
          currentBranch = record.branch;
        }
      }
    }
  };
  const markUnknown = (location?: CheckoutLocationResolution): void => {
    if (location?.answer === "outside") return;
    possibleUnknown = true;
    const key = location !== undefined && tracked(location) ? (location.toplevel ?? "") : "*";
    unknownWorktrees.add(key);
    if (location === undefined || location.answer === "main") currentBranch = undefined;
    if (location !== undefined && tracked(location)) currentByWorktree.delete(key);
  };
  const markCurrent = (
    location: CheckoutLocationResolution,
    branch: NonNullable<RootCommitCall["branch"]>,
  ): void => {
    if (!tracked(location)) return;
    const key = location.toplevel ?? "";
    currentByWorktree.set(key, branch.text);
    possibleCurrent.add(branch.text);
    unknownWorktrees.delete(key);
    if (location.answer === "main") currentBranch = branch.text;
  };
  const markDetached = (location: CheckoutLocationResolution): void => {
    if (!tracked(location)) return;
    const key = location.toplevel ?? "";
    currentByWorktree.delete(key);
    unknownWorktrees.delete(key);
    if (location.answer === "main") currentBranch = undefined;
  };

  let sawOr = false;
  for (const { call, verdict, location: knownLocation } of classified) {
    if (call.preceding === "||") sawOr = true;
    if (verdict.kind === "ignore" || verdict.kind === "unreadable") continue;
    const kind = verdict.kind as RootCommitCall["kind"];
    const branch = verdict.branch;
    // After A || B && C, C can run with A's state when B was skipped. Once
    // any || appears, retain the possible-state view for the rest of the line.
    const useCurrent = call.preceding === "&&" && !sawOr;
    if (kind === "branch-detach" || kind === "branch-unknown") {
      const location =
        knownLocation ?? (await resolveCheckoutLocation(call, cwd, ask, env, context));
      rememberWorktrees(location);
      if (kind === "branch-detach") markDetached(location);
      else markUnknown(location);
      continue;
    }
    if (kind === "branch-create") {
      const location =
        knownLocation ?? (await resolveCheckoutLocation(call, cwd, ask, env, context));
      rememberWorktrees(location);
      if (branch === undefined || isDynamic(branch)) markUnknown(location);
      else markCurrent(location, branch);
      continue;
    }
    const location = knownLocation ?? (await resolveCheckoutLocation(call, cwd, ask, env, context));
    rememberWorktrees(location);
    if (location.answer === "unresolved") {
      return {
        refused: {
          reason: refusalFor(kind, location.why ?? "the repository could not be verified"),
          token: NOT_JUDGED_LOG_TOKEN,
        },
      };
    }
    // The refusal is scoped to the resolved MAIN checkout. Linked worktrees
    // and verified outside repositories retain their existing behaviour.
    if (
      (kind === "add" || kind === "commit") &&
      indexOverrideTargetsMain(call, cwd, env, location)
    ) {
      return {
        refused: {
          reason: refusalFor(kind, "the index override targets the protected main checkout"),
          token: `git ${kind}`,
        },
      };
    }
    if (location.answer !== "main") {
      if (location.answer === "linked" && kind === "branch-force" && verdict.switches === true) {
        if (branch === undefined || isDynamic(branch)) markUnknown(location);
        else markCurrent(location, branch);
      }
      continue;
    }
    if (kind === "add" || kind === "commit") {
      return { refused: { reason: refusalFor(kind), token: `git ${kind}` } };
    }
    if ((kind === "update-ref" && verdict.stdin === true) || isDynamic(branch)) {
      return {
        refused: {
          reason: refusalFor(kind, "the branch or repository target could not be verified"),
          token: NOT_JUDGED_LOG_TOKEN,
        },
      };
    }
    if (branch !== undefined) {
      const current = currentByWorktree.get(location.toplevel ?? "") ?? currentBranch;
      const currentValues = [...currentByWorktree.values()];
      const headProtected =
        branch.text === "HEAD" &&
        (current !== undefined || (location.worktrees === undefined && location.answer === "main"));
      const currentProtected =
        branch.text === "main" ||
        branch.text === currentBranch ||
        currentValues.includes(branch.text) ||
        headProtected ||
        (location.worktrees === undefined && protectedBranch(branch.text, location.branches));
      const possibleProtected =
        branch.text === "main" ||
        possibleCurrent.has(branch.text) ||
        currentValues.includes(branch.text) ||
        (location.worktrees === undefined && protectedBranch(branch.text, location.branches));
      const unknown = useCurrent
        ? unknownWorktrees.size > 0
        : possibleUnknown || unknownWorktrees.size > 0;
      if (unknown || (useCurrent ? currentProtected : possibleProtected)) {
        return { refused: { reason: refusalFor(kind), token: `git ${kind}` } };
      }
    }
    if (kind === "branch-force" && verdict.switches === true) {
      if (branch === undefined || isDynamic(branch)) markUnknown(location);
      else markCurrent(location, branch);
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
  const context: GuardContext & { ready?: () => Promise<void> } =
    opts.context ?? processCheckoutContext(ask, opts.cwd ?? process.cwd());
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
