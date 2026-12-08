/**
 * git-config-write-guard — the mode-independent `tool_call` hook that refuses a
 * bash write into the SHARED repository configuration (#2880).
 *
 * Three identity leaks into one file in one day. `.git/config` is the single
 * file every worktree of a checkout reads, and three separate agent commands
 * wrote into it: a test rig whose `git init` had not run wrote its fixture
 * identity and a synthetic remote URL into the enclosing repository; a
 * reviewer's scratch probe ran `git config user.name …` in a temp directory
 * that was not itself a repository, so git walked UP and wrote the checkout;
 * earlier ad-hoc agents wrote placeholder identities the same way. The prose in
 * dispatch briefs did not prevent it, and prose is not enforcement — this hook
 * is.
 *
 * ## What it refuses, and what it leaves alone
 *
 * A bash command that runs `git config` in a write form (a positional key and
 * value, `--add`, `--unset`, `--unset-all`, `--replace-all`, `--remove-section`,
 * `--rename-section`, `-e`/`--edit`) or `git remote add|set-url|remove|rm|
 * rename|set-head|set-branches`, WHEN the repository it resolves to is the main
 * checkout or one of its linked worktrees. Every read form runs; `--file`/`-f`
 * redirects run; `--global` and `--system` are OUT of this guard's scope and
 * stay governed as they are today. The vocabulary is the sibling classifier's
 * (`write-fence-bash-git.ts`), and the pure halves live in
 * `git-config-write-classify.ts` (the verdict on one invocation) and
 * `git-config-target.ts` (the three-valued target answer).
 *
 * ## The three answers, and why `outside` is not "no answer"
 *
 * - INSIDE-SET — the target resolves to the checkout or one of its worktrees:
 *   refuse.
 * - VERIFIED-REPOSITORY-OUTSIDE-SET — git FOUND a repository and its real path
 *   is none of those: allow. Reachable only from a resolution that found a
 *   repository and compared real paths on both sides.
 * - UNRESOLVED — git could not be asked, or the question cannot be put to it
 *   (no repository under a bare cwd, a variable or substitution in the
 *   directory, an unreadable path, a symlink loop, a listing that would not
 *   read): refuse.
 *
 * A bare cwd that is in no repository is UNRESOLVED, not OUTSIDE. That is the
 * exact spelling of the incident: git's answer there is "no repository here",
 * and the write lands in whatever encloses the directory.
 *
 * ## Registered twice, from one predicate, and idempotent per API object
 *
 * Two sites, because the two entry sets are disjoint:
 * `registerModeIndependentGuards` (`subagent-guard-guards.ts`) for every child
 * role in every mode, and `registerParentGuards` (`parent-guards.ts`, beside
 * `registerPmBashGuard`) for the parent — the PM session, whose bash the child
 * block never reaches. A strict child loaded with both entry points reaches
 * both sites with the same API object, so the hook is installed once per object
 * (a `WeakSet` keyed on the `pi` it was handed). Per OBJECT and not per process
 * because this extension's companion is deliberately loaded more than once in a
 * host process — several children in one parent, and the smoke fixtures that
 * compare what each mode registers. A process-wide flag made the guard vanish
 * from every load after the first, which is the class of bug this issue exists
 * to close.
 *
 * ## agents.json still grants these commands — this hook is the enforcement layer
 *
 * `agents.json` is a gate file and is NOT narrowed here: it grants `git remote*`
 * today and allows only `git config --get*`. That map is consulted in only two
 * of the four modes and not at all in trust or sandbox, so the allowlist cannot
 * carry this rule — exactly the situation `developer-push-guard.ts` documents
 * for its own case, and the reason both sit ahead of every bypass.
 *
 * ## Bash only
 *
 * The hook judges the bash tool's `command` input. A config write issued from
 * inside a codemode script, or by a test process that calls git directly, is an
 * acknowledged residual this hook cannot see — stated here, in
 * `docs/troubleshooting.md`, and in the reviewer prompts rather than silently
 * omitted. That residual is also why the same change adds a prompt rule: an
 * experiment that itself writes git config must run in a throwaway clone under
 * the system temp directory, never in a worktree of the real repository.
 *
 * ## Operator escape hatch
 *
 * `PI_ENSEMBLE_ALLOW_SHARED_GIT_CONFIG_WRITE=1` makes the hook inert for the
 * whole session, read at REGISTRATION (the same seam as
 * `PI_ENSEMBLE_ALLOW_DEVELOPER_PUSH`). Only the exact `1` enables it. The
 * variable is the operator's to set in their own shell — a harness-set value
 * would be the bypass itself.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execp } from "./exec.ts";
import {
  type GitAsk,
  type GuardContext,
  type TargetResolution,
  processCheckoutContext,
  resolveTarget,
} from "./git-config-target.ts";
import { type GitCallFound, gitCalls, gitConfigWriteCall } from "./git-config-write-classify.ts";
import { bashCommandOf } from "./memory-write-guard.ts";
import { trace, traceWarn } from "./trace.ts";
import { NOT_JUDGED_LOG_TOKEN } from "./write-fence-deletion-tokens.ts";
import { CHILD_TMP_ENV } from "./write-fence-deletion.ts";
import { appendWriteFenceRefusal } from "./write-fence-log.ts";

/** What the hook asks git, through the executor seam every sibling guard uses. */
export type { GitAsk } from "./git-config-target.ts";

/**
 * The process's own executor, in the argv form.
 *
 * A guard that asked git through the shell-string form would re-parse a
 * directory name the agent typed — `$(…)`, a backtick or a `;` inside a path
 * would execute. The argv form hands git its arguments exactly, which is what
 * makes the resolver's two questions safe to ask about an untrusted command.
 */
export const gitAsk: GitAsk = (cmd, opts) =>
  execp(cmd, {
    argv: opts.argv,
    cwd: opts.cwd,
    timeout: opts.timeout,
    maxBuffer: opts.maxBuffer,
    env: opts.env,
  });

/** Operator-only opt-out, read at registration (see the module header). */
function sharedConfigWriteAllowed(): boolean {
  return process.env.PI_ENSEMBLE_ALLOW_SHARED_GIT_CONFIG_WRITE === "1";
}

/**
 * The per-`pi` registration set: the guard installs once for each `ExtensionAPI` it
 * is handed, not once per process.
 *
 * A process-wide flag was the first attempt and it is wrong here for the same reason
 * it is right for some of the sibling guards: this extension's companion is loaded
 * into several children in one host process, and the smoke tests deliberately call
 * `registerChildGuards` more than once in a process to compare what each mode
 * registers (the write-fence fixture does exactly that). A flag keyed on the process
 * made the second of those loads register nothing, so the guard silently vanished
 * from every hook-count assertion after the first — a guard that disappears when a
 * second session starts in the same process is the failure mode this whole issue is
 * about. Keyed on the `pi` it was handed, the guard is idempotent where idempotence
 * is needed (the two registration sites, child and parent, are reached with the same
 * API object) and re-registers where a fresh API object means a fresh session.
 */
const INSTALLED = new WeakSet<object>();

/** What the hook asks git, through the seam every sibling guard uses. */
export interface GitConfigWriteOpts {
  execFn?: GitAsk;
  /** The command's own directory. Pi's `tool_call` context carries no cwd, so this process's is the answer. */
  cwd?: string;
  /** The env the resolver reads for `GIT_DIR` / `GIT_WORK_TREE`. Defaults to this process's. */
  env?: NodeJS.ProcessEnv;
  /** The protected checkout. Defaults to the checkout this process sits in. */
  context?: GuardContext;
}

/** The one-line identity form every refusal names. */
const PER_COMMAND_IDENTITY = "git -c user.name=<name> -c user.email=<email>";

/**
 * The refusal, and the rule it states.
 *
 * It names the per-command identity form rather than a config write, points
 * config work at a scratch repository outside every worktree, and says the rule
 * holds for every role — an agent told only "denied" retries the same act
 * through another route. No path the child typed is echoed: a path is
 * agent-authored text, and the incident was a path.
 */
function refusalFor(why: string | undefined): string {
  return `Refused: this command writes the shared repository configuration — \`.git/config\`, the ONE file every worktree of this checkout reads — and this guard refuses that for every role, in every mode (${why ?? "the repository it resolves to could not be verified"}).\n\nWhat to do instead:\n- For a commit identity, pass it per command: \`${PER_COMMAND_IDENTITY} commit …\`. Nothing needs it in a config file, and a name written there is a name every sibling worktree and every later agent inherits.\n- For config work, point it at a scratch repository OUTSIDE every worktree of this checkout (build one with \`mktemp -d\`, \`git init\` it there, and run the command with \`git -C <that directory> …\`), or redirect the write to a file with \`git config --file <path> …\`.\n- If the checkout's own configuration genuinely must change, ask the operator — it is not any agent's to set.\n\nStill open to you: every read form (\`git config --get\`, \`--list\`, \`git remote -v\`, \`git remote get-url\`, \`git remote show\`) and a write redirected with \`--file\`.`;
}

/**
 * The refusal for a command whose own text could not be read.
 *
 * Same rule as every sibling: an unreadable command is not an allowed one, and
 * the answer is this guard's named refusal rather than a handler fault.
 */
function unreadableReason(): string {
  return "Refused: this bash call could not be read, and a config-write guard that cannot read a command cannot clear it either. Nothing in the command was inspected, so this is not a finding about what it runs. Run it again as a plain literal command line; if it writes no repository configuration, that will pass. To do config work, use a scratch repository outside every worktree or point config at a file with `git config --file <path> …`.";
}

/** Where a refusal is recorded: the cycle scratch, else the child's per-spawn dir. */
function refusalLogDir(env: NodeJS.ProcessEnv): string {
  return env.PI_ENSEMBLE_WRITE_SCRATCH ?? env[CHILD_TMP_ENV] ?? "";
}

/**
 * Record one refusal the way the sibling rules do: through the write fence's own
 * channel, which is what the driver's count and the PM's async report read. An
 * allowed write (a read, a `--file` redirect, a verified outside repository)
 * records nothing — the log is a count of refusals, not a trace of commands.
 */
function recordRefusal(dir: string, token: string, reason: string, repo: string | undefined): void {
  if (dir !== "") {
    appendWriteFenceRefusal(dir, { tool: "bash", path: token, reason, at: Date.now() }, repo);
    trace("git-config-write-guard: refused a shared-config write");
    return;
  }
  traceWarn(
    "git-config-write-guard: refused a shared-config write — not counted, this process has no scratch dir",
  );
}

/**
 * The verdict on one command: a refusal reason, or nothing to report.
 *
 * `refused` — what the hook must block, with the reason and the log token.
 * `faulted` — the predicate itself threw, which is a block too, with the
 * unreadable text and the not-judged token.
 */
export interface GitConfigWriteDecision {
  refused?: { reason: string; token: string };
  faulted?: boolean;
}

/**
 * THE predicate: the reason a command's config write must not run, or `undefined`.
 *
 * Every git invocation in the command is asked (`git status && git config …`
 * contains one), and one write into the set refuses the whole call — the shell
 * runs the chain whatever the guard thought about its first half. Classification
 * comes from `git-config-write-classify.ts`, the target from
 * `git-config-target.ts`; this function decides what each of the three answers
 * means.
 */
export async function sharedConfigWriteRefusal(
  command: string,
  cwd: string,
  ask: GitAsk,
  env: NodeJS.ProcessEnv = process.env,
  context: GuardContext = { protectedRoot: () => process.cwd() },
): Promise<GitConfigWriteDecision> {
  let calls: GitCallFound[];
  try {
    calls = gitCalls(command);
  } catch {
    return { faulted: true };
  }
  for (const call of calls) {
    if (call.unlexable) {
      return { refused: { reason: unreadableReason(), token: NOT_JUDGED_LOG_TOKEN } };
    }
    const verdict = gitConfigWriteCall(call.args).verdict;
    // The classifier's own verdict decides. `unreadable` — an unknown leading
    // global, or an argv that defines its own alias — is refused on the spot:
    // its verb is not trustworthy, so there is nothing to resolve a target from.
    if (verdict === "unreadable") {
      return {
        refused: {
          reason: refusalFor("its own leading options are ones this guard cannot classify"),
          token: NOT_JUDGED_LOG_TOKEN,
        },
      };
    }
    if (verdict === "write") {
      const resolution: TargetResolution = await resolveTarget(call, cwd, ask, env, context);
      if (resolution.answer === "inside") {
        return {
          refused: {
            reason: refusalFor(resolution.why ?? "it resolves into this checkout"),
            token: "git config/remote",
          },
        };
      }
      if (resolution.answer === "unresolved") {
        return {
          refused: {
            reason: refusalFor(
              resolution.why ?? "the repository it resolves to could not be verified",
            ),
            token: NOT_JUDGED_LOG_TOKEN,
          },
        };
      }
      // `outside` — git found a repository and it is not this checkout's. The
      // next invocation is still asked: a chain may write two repositories.
    }
  }
  return {};
}

/**
 * Refuse a bash call that writes the shared repository configuration.
 *
 * Call from `registerModeIndependentGuards` AND from `registerParentGuards`,
 * ahead of every bypass, or in practice it never runs. Idempotent per API object.
 */
export function registerGitConfigWriteGuard(pi: ExtensionAPI, opts: GitConfigWriteOpts = {}): void {
  if (sharedConfigWriteAllowed()) {
    trace(
      "git-config-write-guard: PI_ENSEMBLE_ALLOW_SHARED_GIT_CONFIG_WRITE=1 — shared config writes permitted",
    );
    return;
  }
  if (INSTALLED.has(pi)) {
    trace("git-config-write-guard: already registered on this API — skipping the second hook");
    return;
  }
  INSTALLED.add(pi);
  // The executor is named at the registration site (the #1788 lesson): a guard
  // whose production behaviour depends on an executor its call site does not
  // show is a guard nobody can audit by reading the call.
  const ask: GitAsk = opts.execFn ?? gitAsk;
  const env = opts.env ?? process.env;
  // The protected checkout is resolved ONCE, from the directory this extension was
  // loaded into — a /work child's own worktree, the session's directory for the
  // parent. A guard that instead asked git from the command's own target directory
  // would report whatever repository the command aimed at as "the checkout", and
  // the throwaway the contract allows would be refused.
  //
  // `cwd` is honoured for the injected context too, and this is where it was wrong
  // first: the option was read only when the context was defaulted, so a caller that
  // passed `cwd` alongside a context got the process's own directory as the protected
  // root. Every row aimed at the real host repository and the fixture's throwaway was
  // refused.
  const context: GuardContext & { ready?: () => Promise<void> } =
    opts.context ?? processCheckoutContext(ask, opts.cwd ?? process.cwd());
  // A caller that supplies its own context owns its readiness, and one that supplies
  // a `cwd` owns the process checkout the context was resolved from: either way the
  // first judgement must not race an unfinished worktree listing, so the hook waits.
  const settle = context.ready?.() ?? Promise.resolve();
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return;
    let command: string;
    try {
      command = bashCommandOf(event.input);
    } catch {
      const dir = refusalLogDir(env);
      recordRefusal(dir, NOT_JUDGED_LOG_TOKEN, unreadableReason(), env.PI_ENSEMBLE_WRITE_REPO);
      traceWarn("git-config-write-guard: BLOCKED an unreadable bash command (unreadable input)");
      return { block: true, reason: unreadableReason() };
    }
    if (command.trim() === "") return;
    // Pi hands every `tool_call` handler a context carrying the directory the call
    // runs in, and that is the directory git discovers a repository FROM — the whole
    // question this guard asks. Reading the process's own directory instead made
    // every command look as though it ran in the checkout, so a write into a scratch
    // repository outside every worktree — the one arm the contract must ALLOW — was
    // refused, and the row is what caught it. The process directory is the fallback
    // only when the host hands no cwd (an older Pi, or a driver calling the hook
    // directly): same-directory is the fail-closed assumption, never same-as-target.
    const ctxCwd =
      typeof (ctx as { cwd?: unknown } | undefined)?.cwd === "string"
        ? (ctx as { cwd: string }).cwd
        : undefined;
    const cwd = ctxCwd ?? opts.cwd ?? process.cwd();
    let decision: GitConfigWriteDecision;
    try {
      // Never judge before the checkout is known: an unfinished lookup would read
      // as "no protected repository" and wave a write through.
      await settle;
      decision = await sharedConfigWriteRefusal(command, cwd, ask, env, context);
    } catch {
      decision = { faulted: true };
    }
    if (decision.faulted === true) {
      const reason = unreadableReason();
      recordRefusal(refusalLogDir(env), NOT_JUDGED_LOG_TOKEN, reason, env.PI_ENSEMBLE_WRITE_REPO);
      traceWarn("git-config-write-guard: BLOCKED a command its predicate could not read");
      return { block: true, reason };
    }
    if (decision.refused === undefined) return;
    const { reason, token } = decision.refused;
    // The label only — never the command text, which is untrusted and may hold
    // secrets (the sibling guards' rule).
    traceWarn(
      `git-config-write-guard: BLOCKED a write into the shared repository config (${token})`,
    );
    recordRefusal(refusalLogDir(env), token, reason, env.PI_ENSEMBLE_WRITE_REPO);
    return { block: true, reason };
  });
}
