/**
 * adversarial-verdict-reask-child — the second child that asks a reviewer for
 * its verdict line, and the plumbing that keeps that child a FOLLOW-UP rather
 * than a second reviewer.
 *
 * Split out of `adversarial-verdict-reask.ts` along the seam that already
 * existed there (AGENTS.md §12 size cap): this file is everything that touches
 * the child process — argv, env, stdin, the bound, the RPC stream — and nothing
 * that touches the loop. The rule that belongs to the child, and is what makes
 * the split safe: a re-ask is ONE prompt and ONE line, so the child is
 * configured like the reviewer it resumes (same role, model, provider, system
 * prompt, tool fence, child guards) and is given none of the machinery a review
 * needs — no deck row, no caps, no steer seam, no skill. A skill or a forwarded
 * extension would re-run the review, and a re-run is a second opinion rather
 * than an answer to the question.
 *
 * Sibling of `work-driver-resume-reattach.ts`, which resumes a crashed child the
 * same way: `pi --mode rpc --session <transcript>` plus a single prompt, with
 * the child env and the operator-config guard that `spawnSpecialist` would
 * otherwise own.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { VERDICT_REASK_SOURCE_TAG } from "./adversarial-verdict-reask-constants.ts";
import {
  createChildForgeConfigDir,
  forgeReadChildEnv,
  keepsForgeLogin,
} from "./child-forge-env.ts";
import { childGuardsArgs } from "./child-guards.ts";
import { stampChildRole } from "./child-role-env.ts";
import { classifyNoChildReason } from "./dispatch-empty-cause.ts";
import { gateIntegrityFields, gateIntegrityStdio } from "./gate-integrity.ts";
import { scrubGitLocation } from "./git-env.ts";
import { importEnv } from "./lean-import-env.ts";
import { resolveModel } from "./models.ts";
import { getPiInvocation } from "./pi-binary-resolve.ts";
import { refusalLoopTmpRoot } from "./refusal-loop-log.ts";
import { runOneShotChildWithRefusalLoop } from "./refusal-loop-one-shot.ts";
import { isReviewerRole } from "./review-bounds.ts";
import { excludeToolsFor } from "./role-tools.ts";
import { ROLES } from "./roles.ts";
import type { OneShotChildExit } from "./rpc-oneshot-child.ts";
import {
  groupSpawnOpts,
  killProcessTree,
  leadsProcessGroup,
  reapProcessGroup,
  registerChild,
  signalChildTree,
} from "./spawn-kill.ts";
import { withOperatorConfigGuard } from "./spawn-operator-config.ts";
import { attachStdinErrorGuard } from "./stdin-guard.ts";
import { trace } from "./trace.ts";
import type { AdversarialVerdict, DispatchNoChildReason, DispatchResult } from "./types.ts";

/** How a re-ask failed, for the trace line. The loop treats every one of these
 * the same way — today's infrastructure failure — but the reason is what an
 * operator needs in order to tell a wedged provider from a missing session. */
export type ReaskFailure = "no-session" | "spawn-failed" | "timeout" | "refusal-loop" | "no-answer";

/** #2745 — why a round's re-ask yielded no verdict, as the round record names it:
 * a {@link ReaskFailure}, or `unreadable` when the child answered and the strict
 * reader still found no verdict in the answer. */
export type ReaskRoundFailure = ReaskFailure | "unreadable";

/** What the re-ask returned: the re-ask child's own reply, or why it did not.
 *
 * There is exactly one shape that can carry an answer, and the reader of this
 * type (`reaskAdversarialVerdict`) accepts an answer from no other: a stream cut
 * short by the bound or a signal has nowhere to come from, so a partial reply is
 * not a verdict and no arm of this union can express one. */
export type ReaskOutcome = (
  | {
      ok: true;
      text: string;
      usage?: DispatchResult["usage"];
      ms?: number;
      exit?: OneShotChildExit;
    }
  | {
      ok: false;
      reason: ReaskFailure;
      /** The structured pre-spawn reason, when one is known. */
      causeReason?: DispatchNoChildReason;
      /** The child's own stderr, bounded and secret-redacted, present only when it
       * printed on stderr. A `no-answer` row that names no cause is a row nobody can
       * diagnose, and this is the only thing that ever was: the stream used to be
       * discarded. Read where it arrives, so no later reader has to remember to
       * redact it. */
      stderrTail?: string;
      /** The child's own reported exit code or signal — absent for a child that never
       * started and for one the bound killed, which the `reason` already names. */
      exit?: OneShotChildExit;
      /** Parent-owned evidence when the re-ask child hit the refusal cap. */
      loopEvidence?: DispatchResult["loopEvidence"];
    }
) & {
  gateIntegrityEvents?: DispatchResult["gateIntegrityEvents"];
};

/** The answer a re-ask yielded that the strict reader still refused — the fenced
 * answer, the menu echo, the prose — and what the loop keeps from one it did
 * read. Declared ONCE, in the loop-side module that consumes them
 * (`adversarial-verdict-reask.ts`), and re-exported here so a caller of either
 * half of the seam names the type without importing the other half across it.
 * The vocabulary both sides must agree on lives in
 * `adversarial-verdict-reask-constants.ts` for the same reason. */
export type { ReaskUnreadable, ReaskedVerdict } from "./adversarial-verdict-reask.ts";

/** The seam: asks the re-ask child. Tests inject this; production is
 * {@link spawnVerdictReaskChild}. */
export type VerdictReaskFn = (args: {
  transcriptPath: string;
  role: string;
  model?: string;
  cwd?: string;
  boundMs: number;
  prompt: string;
}) => Promise<ReaskOutcome>;

/** The assistant text of the LAST `agent_end` the stream carried.
 *
 * Only that reply counts: a resumed session replays earlier turns, so a reader
 * that took any assistant text would read the reviewer's own fenced report back
 * as the re-ask's answer.
 */
export function reaskReplyText(rawStdout: string): string {
  let last = "";
  for (const line of rawStdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    let event: { type?: string; messages?: unknown };
    try {
      event = JSON.parse(trimmed) as { type?: string; messages?: unknown };
    } catch {
      continue;
    }
    if (event.type !== "agent_end" || !Array.isArray(event.messages)) continue;
    let text = "";
    for (const message of event.messages as Array<{
      role?: string;
      content?: Array<{ type?: string; text?: string }>;
    }>) {
      if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block?.type === "text" && typeof block.text === "string") text += `${block.text}\n`;
      }
    }
    if (text.trim() !== "") last = text;
  }
  return last;
}

/** The flags that make a resumed child a FOLLOW-UP on one session: rpc mode, no
 * discovered extensions (the MCP built-in re-enabled), the session file, the
 * mode-independent guards. Shared with the explore reply re-ask
 * (`work-driver-explore-reask.ts`), which is the same child shape with a
 * different role and tool roster — one grammar for "one prompt, on that session". */
export function reResumeChildArgs(transcriptPath: string): string[] {
  return [
    "--mode",
    "rpc",
    "--no-extensions",
    "-e",
    "builtin:mcp",
    "--session",
    transcriptPath,
    ...childGuardsArgs(),
  ];
}

/** The re-ask child's argv: the reviewer's own role, system prompt, tool fence
 * and model, on the session file the reviewer wrote. */
export function reaskChildArgs(args: {
  transcriptPath: string;
  role: string;
  promptFile: string;
  model?: string;
  provider?: string;
}): string[] {
  const argv = [
    ...reResumeChildArgs(args.transcriptPath),
    "--append-system-prompt",
    args.promptFile,
  ];
  const excluded = excludeToolsFor(args.role);
  if (excluded) argv.push("--exclude-tools", excluded);
  if (args.provider) argv.push("--provider", args.provider);
  if (args.model) argv.push("--model", args.model);
  return argv;
}

/**
 * The production re-ask: one `pi` child on the reviewer's session, one prompt,
 * its own wall clock, and nothing else — no deck row, no caps, no steer seam.
 *
 * The child env comes from the same helper `spawn.ts` uses, because a re-ask is
 * the same helper role with the same credentials; a strip placed only at the
 * other site would leave this one fully authenticated. The strip is asked for
 * with `args.role` — the role actually being re-asked — and never a literal, so
 * the env matches the child rather than the first caller this feature had.
 * `withOperatorConfigGuard` wraps it for the same reason the reattach path wraps
 * its own spawn: this child runs outside `spawnSpecialist`, so it guards its own
 * operator-config window.
 *
 * `cwd` is the review's own tree, threaded from the loop's `workCwd` (which is
 * required on every non-reportOnly round). The child resumes the reviewer's
 * session file by absolute path, so the tree it starts in changes only what a
 * `bash` call it makes would resolve against — and the tool fence strips
 * `write`/`edit`/`multiedit` and the child guards register, so a re-ask child
 * cannot write anything anywhere. It is still the reviewer's tree, because a
 * second reviewer child that looked at a different checkout is a second opinion
 * rather than a follow-up.
 */
export async function spawnVerdictReaskChild(args: {
  transcriptPath: string;
  role: string;
  model?: string;
  provider?: string;
  cwd?: string;
  boundMs: number;
  prompt: string;
}): Promise<ReaskOutcome> {
  if (!existsSync(args.transcriptPath)) return { ok: false, reason: "no-session" };
  // The SAME resolution the reviewer's own dispatch went through — the caller's
  // answer when it gave one, the role's configured model otherwise. A re-ask on
  // a different model would be a second opinion rather than a follow-up.
  const choice = resolveModel(args.role, args.model);
  const model = args.model ?? choice.model;
  const provider = args.provider ?? choice.provider;
  return withOperatorConfigGuard(args.role, async () => {
    // The prompt file is written inside the guard's own window, so every fs call
    // it makes — reading the role's prompt, `mkdtemp`, the write — can fail here.
    // The contract on this function is that every failure is an OUTCOME: an
    // exception would propagate through `reaskRoundOnce` into the round body and
    // end the loop where a wedged temp root only costs the re-ask. The prompt dir
    // is removed once the child settles, on every arm (a spawn that never started
    // still runs its own kill and settle), so the `finally` covers success,
    // failure and the bound alike.
    let promptDir: string | undefined;
    // Set by `runReaskChild` so the `finally` can reap the tree it launched
    // before removing the prompt dir (#3074).
    let reap: (() => Promise<boolean>) | undefined;
    try {
      const written = await writeReviewerPromptFile(args.role);
      if (written === undefined) return { ok: false, reason: "spawn-failed" };
      promptDir = written.dir;
      const invocation = getPiInvocation(
        reaskChildArgs({
          transcriptPath: args.transcriptPath,
          role: args.role,
          promptFile: written.promptFile,
          ...(model === undefined ? {} : { model }),
          ...(provider === undefined ? {} : { provider }),
        }),
      );
      return await runReaskChild(
        invocation.command,
        invocation.args,
        args,
        written.dir,
        (reapFn) => {
          reap = reapFn;
        },
      );
    } catch (err) {
      const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      trace(`${VERDICT_REASK_SOURCE_TAG}: prompt file could not be prepared (${reason})`);
      return {
        ok: false,
        reason: "spawn-failed",
        causeReason: classifyNoChildReason(err),
      };
    } finally {
      // #3074 — the group dies before its scratch goes: the prompt dir is
      // deleted only once the tree the child started is reaped (or recorded as
      // SIGKILL-proof, which `reapProcessGroup` warns about and does not hold
      // cleanup for). Best-effort teardown, same rule as the rm below.
      if (reap !== undefined) await reap().catch(() => undefined);
      if (promptDir !== undefined) {
        const fs = await import("node:fs/promises");
        await fs.rm(promptDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  });
}

async function runReaskChild(
  command: string,
  argv: string[],
  args: { role: string; cwd?: string; boundMs: number; prompt: string },
  childTmp: string,
  /** Hands the caller's `finally` the group reaper for this exact child. */
  onReap: (reap: () => Promise<boolean>) => void,
): Promise<ReaskOutcome> {
  // The prompt directory is owned and removed by spawnVerdictReaskChild's
  // finally. Allocate the forge config below it so settlement removes both the
  // inner config dir and its parent on every outcome.
  const configDir = keepsForgeLogin(args.role) ? undefined : createChildForgeConfigDir(childTmp);
  const childEnv = forgeReadChildEnv(process.env, args.role, undefined, configDir);
  childEnv.PI_ENSEMBLE_CHILD_TMP = childTmp;
  childEnv.PI_ENSEMBLE_REFUSAL_LOOP_TMP = refusalLoopTmpRoot();
  // The role stamp, asked through the same helper the spawn path uses — gated
  // and verbatim like the continuation child's, AFTER `forgeReadChildEnv`
  // deleted the inherited name at the shared copy point, so the only value the
  // child reads is the one this dispatch stamped. Without it the child is
  // role-less and every role-scoped guard stands down.
  stampChildRole(childEnv, args.role);
  scrubGitLocation(childEnv);
  Object.assign(childEnv, importEnv(args.cwd ?? process.cwd(), childEnv));
  // #3074 — the re-ask child leads its own process group (`processGroup:
  // true`, as `lens-review-tool` already passes): the bare `child.kill()` below
  // reached the leader alone, so a child — or a probe it started — that trapped
  // SIGTERM was orphaned. Every kill here goes to the whole group and the
  // group's death is awaited in `spawnVerdictReaskChild`'s `finally`, before the
  // prompt dir is deleted.
  const startedAt = Date.now();
  const leadsGroup = leadsProcessGroup(true);
  const child = spawn(command, argv, {
    // Absent means the parent's cwd, which is the loop's process directory, not
    // the reviewed tree — so the loop always names one (adversarial.ts).
    cwd: args.cwd,
    shell: false,
    stdio: gateIntegrityStdio(args.role),
    env: childEnv,
    ...groupSpawnOpts(leadsGroup),
  });
  registerChild(child, leadsGroup);
  onReap(() => reapProcessGroup(child));
  attachStdinErrorGuard(child.stdin, VERDICT_REASK_SOURCE_TAG);
  // ONE prompt, stdin held open, and the close done by the first `agent_end`. The
  // bound below stays the backstop: this kills nothing, so a child that never
  // answers is ended by the timer exactly as it was before.
  const settle = () => {
    let done = false;
    let timer: ReturnType<typeof setTimeout>;
    return new Promise<{ timedOut: boolean; spawnError?: string }>((resolve) => {
      const finish = (r: { timedOut: boolean; spawnError?: string }): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        // #3074 — the whole group, escalated: a re-ask child that trapped
        // SIGTERM used to leave its probe running behind the settle.
        killProcessTree(child);
        resolve(r);
      };
      // The bound is the backstop this module does not replace: a child that never
      // answers is ended here, exactly as it was before this module existed.
      timer = setTimeout(() => {
        // A child killed by the bound may still have printed its reply, and that
        // reply is the answer: SIGTERM ends it and the verdict below reads whatever
        // arrived. Only a child that printed nothing at all fails as a timeout.
        signalChildTree(child, "SIGTERM");
        finish({ timedOut: true });
      }, args.boundMs);
      child.on("exit", () => finish({ timedOut: false }));
      // A child that never started emits `error` and NEVER `exit`, so a promise
      // listening only for `exit` would hold the round for the life of the parent.
      child.on("error", (err: NodeJS.ErrnoException) =>
        finish({ timedOut: false, spawnError: err.code ?? String(err) }),
      );
    });
  };
  const run = await runOneShotChildWithRefusalLoop(child, args.prompt, settle, childTmp);
  const text = reaskReplyText(run.rawStdout);
  if (run.refusalLoopEvidence !== undefined) {
    return {
      ok: false,
      reason: "refusal-loop",
      loopEvidence: run.refusalLoopEvidence,
      ...gateIntegrityFields(run),
      ...detailFields(run),
    };
  }
  if (run.spawnError !== undefined) {
    // A child that never started said nothing about the verdict; the reason goes
    // to the trace, where the operator reads why the round fell back.
    trace(`${VERDICT_REASK_SOURCE_TAG}: child spawn failed (${run.spawnError})`);
    return {
      ok: false,
      reason: "spawn-failed",
      causeReason: classifyNoChildReason(run.spawnError),
      ...gateIntegrityFields(run),
      ...detailFields(run),
    };
  }
  if (run.timedOut)
    return { ok: false, reason: "timeout", ...gateIntegrityFields(run), ...detailFields(run) };
  if (text === "")
    return { ok: false, reason: "no-answer", ...gateIntegrityFields(run), ...detailFields(run) };
  return {
    ok: true,
    text,
    ms: Date.now() - startedAt,
    ...(run.exit === undefined ? {} : { exit: run.exit }),
    ...gateIntegrityFields(run),
  };
}

/** The diagnosis fields of a failed outcome, kept off an outcome that has nothing
 *  to add: a row that carries `stderrTail: ""` or `exit: {}` states a fact the
 *  child never gave. */
function detailFields(run: {
  stderrTail?: string;
  exit?: OneShotChildExit;
}): { stderrTail?: string; exit?: OneShotChildExit } {
  return {
    ...(run.stderrTail === undefined ? {} : { stderrTail: run.stderrTail }),
    ...(run.exit === undefined ? {} : { exit: run.exit }),
  };
}

/** The role's system prompt, written to a temp file the way `spawnSpecialist`
 * does, so the re-ask child is configured the same as the child it resumes.
 * Only a reviewer (for its verdict) and explore (for its spec title, see
 * the explore title ask) are re-asked; any other role gets none.
 * The temp DIRECTORY travels with the file because the caller owns its removal:
 * the ask outlives this call, and a prompt file left in a shared /tmp per round
 * is a role's system prompt nobody cleans up. */
async function writeReviewerPromptFile(
  role: string,
): Promise<{ dir: string; promptFile: string } | undefined> {
  if (!isReviewerRole(role) && role !== "explore") return undefined;
  const roleDef = ROLES[role as keyof typeof ROLES];
  if (roleDef === undefined) return undefined;
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const systemPrompt = await fs.readFile(roleDef.promptFile, "utf8");
  return writeReaskPromptFile(role, systemPrompt, os.tmpdir(), path.join);
}

/** The temp-file write, split out so the file the child is configured with comes
 * from one function a test can drive without touching a role's prompt. Returns
 * the temp dir alongside the file so the caller can remove the whole tree. */
export async function writeReaskPromptFile(
  role: string,
  systemPrompt: string,
  tmpRoot: string,
  join: (...parts: string[]) => string,
): Promise<{ dir: string; promptFile: string }> {
  const fs = await import("node:fs/promises");
  const tmpDir = await fs.mkdtemp(join(tmpRoot, "pi-rukas-reask-"));
  await fs.chmod(tmpDir, 0o700);
  const promptFile = join(tmpDir, `${role}.md`);
  // 0600 explicitly, not the umask's default: the harness reads this tree by
  // owner AND mode, and a group/world-readable copy of the role's system prompt
  // in a shared /tmp is the thing that walk is meant to refuse.
  await fs.writeFile(promptFile, systemPrompt, { mode: 0o600 });
  return { dir: tmpDir, promptFile };
}
