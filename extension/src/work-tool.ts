/**
 * work-tool — the two tools that let PM reach the compiled workflows.
 *
 * The incident these exist for: a PM killed a `/work` cycle over
 * `needs-human-attention` labels, found it had no way to start another, and
 * reimplemented the driver by hand. No state file, no queue, no handoff
 * artifact, no review-cap timer, and a branch the driver knew nothing about.
 * Every guarantee the compiled pipeline provides was silently absent, and
 * nothing in the transcript said so. Doctrine telling PM not to do that already
 * existed; what was missing was the thing to call instead.
 *
 * Two tools rather than five. Measured: `/research`, `/plan`, `/audit` and
 * `/review` are prose bodies sent to the main agent, and PM already owns every
 * tool those bodies orchestrate. A dedicated tool per command would be PM
 * prompting itself — a worse way to get text into context than simply returning
 * it. `load_workflow_doctrine` returns any command's body as a tool result, so
 * all of them are reachable without four redundant registrations.
 *
 * `start_work_driver` is the real gap, because `/work` is not prose: it is a
 * compiled state machine that must actually be invoked. Since #2837 `/work`
 * means the lean engine, so the tool runs the lean engine too — the SAME entry
 * the slash command calls (`runWorkLean`, through `lean-tool.ts`'s one start) —
 * and reaches the classic driver only on the one argument that IS the classic
 * driver's own: `--restart`, which the lean verb refuses — and whose cycle says
 * in its own answer that it is the bridge, not `/work`. A manager session
 * that called this tool and got the classic step table was measuring the wrong
 * driver, which is the defect this closes.
 *
 * The `run` a test injects travels as a member the published schema does not
 * name (Pi validates the arguments against the schema before `execute` runs),
 * the same seam `registerLeanTool` keeps.
 *
 * `plan` is the SECOND compiled driver exclusion (#598). It used to be loadable
 * prose: PM could hand itself the 473-line /plan body and re-implement the
 * pipeline by hand — which is exactly what it did to file three non-trivial
 * issues inline in one session (#591/#592/#594). Issue creation is now gated
 * behind the `start_plan_driver` tool (plan-tool.ts), and the /plan slash
 * command is a thin alias that tells PM to call it. Handing PM the prose body
 * would reopen the door this module exists to close.
 *
 * **There is no `merge` parameter, deliberately.** `--merge` is one of two
 * `AuthoritySource`s and the only one bypassing the #406/#407 policy judge. An
 * LLM-settable boolean there is a cycle granting itself merge authority. Merge
 * authority stays operator-only: the slash command, or a grant in the project's
 * `AGENTS.md` that the judge verifies by citation. The same holds for
 * `--allow-protected` (#1090): a grant to edit the files that define
 * verification is the cycle grading its own work, so there is no parameter for
 * it either, and the classic path forces it empty.
 *
 * Tools receive an `ExtensionContext` as their fifth `execute` parameter — the
 * same object the command handler uses — so `ctx.cwd` is available and the
 * repo-root resolution is identical. (`ctx.isIdle()` is deliberately NOT
 * copied: a tool runs mid-turn by definition, so it would refuse always.)
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { setJobIssues } from "./async-jobs-registry.ts";
import { startJob } from "./async-jobs.ts";
import type { SlashCommand } from "./commands.ts";
import { expandArgs, loadPromptBody } from "./commands.ts";
import { type RunLean, startLeanRun } from "./lean-tool.ts";
import { classicFlagRefusal } from "./lean/classic-flags.ts";
import { armPmMode } from "./pm-mode.ts";
import { trace } from "./trace.ts";
import { piSessionHost } from "./work-driver-host.ts";
import { doctrinePresence } from "./work-driver-policy.ts";
import { parseWorkArgs, resolveRepoRoot, runDriver } from "./work-entry.ts";

/**
 * The merge-authority sentence of the `start_work_driver` launch notice, from
 * a cheap stat of the doctrine files — no policy judge runs here (that stays
 * at the merged step, #406/#407). The three-way split matters: an unreadable
 * file is NOT "will park", because the merged-step judge reads doctrine via
 * `git show <baseSha>`, a different read that can still succeed.
 */
export function mergeAuthorityNotice(presence: {
  files: Record<string, string>;
  presentFiles: string[];
}): string {
  if (presence.presentFiles.length > 0) {
    return `project doctrine present (${presence.presentFiles.join(", ")}) — the policy judge decides merge authority at the merged step (\`--merge\` is operator-only and was not passed)`;
  }
  const unreadable = Object.keys(presence.files).filter((f) => presence.files[f] === "unreadable");
  if (unreadable.length > 0) {
    return `doctrine file unreadable (${unreadable[0]}) — the policy judge will retry at merge time`;
  }
  return "no AGENTS.md/CLAUDE.md found — auto-merge is off; the cycle will park as awaiting-human-merge";
}

/**
 * Commands whose body is prose for the main agent. `work` is excluded because
 * it is a compiled driver — handing PM its prose would invite exactly the
 * hand-rolling this module exists to stop.
 *
 * Written as an explicit tuple rather than `SLASH_COMMANDS.filter(...)`:
 * TypeBox needs literal types to build a discriminated union, and a mapped
 * array erases them. The assertion below keeps it honest if the command list
 * ever grows.
 */
const DOCTRINE_COMMANDS = ["start", "research", "review", "audit", "do", "agents-md"] as const;

// Fails to compile if a new slash command is added without deciding whether it
// belongs here. `work-classic` and `plan` are the two deliberate omissions: each
// is a compiled driver (start_work_driver / start_plan_driver) whose prose body,
// handed to PM, invites the hand-rolling the tools exist to stop. `work` is
// excluded too, and for a third reason (#2837): it now runs the lean engine and
// has no prose body at all.
const _doctrineCoversEveryProseCommand: Exclude<
  SlashCommand,
  (typeof DOCTRINE_COMMANDS)[number]
> extends "work-classic" | "plan" | "work"
  ? true
  : never = true;
void _doctrineCoversEveryProseCommand;

/** The shape the tool publishes; the engine seam travels on the raw arguments. */
interface StartWorkParams {
  issues: number[];
  restart?: boolean;
}

/** The issues as the operator would type them to the slash command. */
const issueText = (issues: number[]): string =>
  issues.length === 1 ? `${issues[0]}` : issues.join(" ");

export function registerWorkTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "start_work_driver",
    label: "Start /work Cycle",
    description:
      "Start the compiled /work driver for one or more GitHub issues — the same engine the /work slash command runs: the lean engine (ready → direct → publish → review → ci → land), driven by the issue's pi-spec v1 contract, with its state file at .pi/lean-state/<issue>.json and a per-issue lock. This tool returns a launch notification; the run continues in the background and delivers its outcome (landed, handed-back, not-ready, or crashed) via a steer message. Do not poll .pi/lean-state/ or run /work-status to check progress; the steer arriving in your session is the result, not this notification. NEVER reconstruct these steps by hand with dispatch tools — a hand-rolled cycle has none of the above guarantees. One issue per lean run; a second issue, or the classic-only arguments (--restart, --merge, --allow-protected), is refused with a message naming the classic verb /work-classic, which is typed by an operator and has no agent-callable tool. Merge authority is operator-only and cannot be requested here.",
    parameters: Type.Object({
      issues: Type.Array(Type.Integer({ minimum: 1 }), {
        minItems: 1,
        description:
          "The issue number. The lean /work runs ONE issue per cycle — a second number is refused with the classic-verb message, because grouping several issues into a queue is what /work-classic does.",
      }),
      restart: Type.Optional(
        Type.Boolean({
          description:
            "Classic only: it runs the classic `/work-classic` cycle, which is the sole way this tool reaches the older driver, and the answer names that verb. The lean /work has no restart — it resumes the position its own state file records.",
        }),
      ),
    }),
    async execute(_id, raw, _signal, _onUpdate, ctx: ExtensionContext) {
      const p = raw as StartWorkParams;
      armPmMode();
      // One issue, and no classic argument, is what `/work` takes: that run is
      // launched by the SAME start the agent-callable lean tool runs, so the two
      // entries cannot drift apart again.
      if (p.restart !== true && p.issues.length === 1) {
        const repoRoot = await resolveRepoRoot(ctx.cwd);
        const issue = p.issues[0] as number;
        const started = await startLeanRun(
          pi,
          repoRoot,
          { issue },
          !ctx.hasUI,
          // Pi validates the published schema before `execute` runs, so a test's
          // engine seam arrives as a member the schema does not publish.
          (raw as { run?: RunLean }).run,
        );
        if (started.jobId === undefined)
          return {
            content: [{ type: "text", text: `start_work_driver refused: ${started.detail ?? ""}` }],
            details: { started: false, reason: started.notice },
          };
        trace(`start_work_driver → job ${started.jobId} for #${issue} (lean)`);
        return {
          content: [
            {
              type: "text",
              text: `pi-rukas: /work lean run started for #${issue} (jobId: ${started.jobId}). Its outcome — landed, handed-back, not-ready, or crashed — arrives as one [ensemble:async] steer naming this job. Until then there is no outcome to quote; do not poll .pi/lean-state/ or run /work-status to check progress.`,
            },
          ],
          details: {
            started: true,
            jobId: started.jobId,
            // #1295 — the async-result contract every report-delivering tool keeps.
            async: true,
            issues: [issue],
            engine: "lean",
          },
        };
      }

      // Anything else is the classic driver's own shape — a queue of issues, or
      // `--restart`, which the lean engine has no switch for. A queue is refused
      // with the sentence `/work` gives (nothing is silently dropped); only
      // `--restart`, whose meaning only the classic driver implements, starts a
      // classic cycle, and says in its own answer that it is the bridge.
      if (p.restart !== true)
        return {
          content: [
            {
              type: "text",
              text: `start_work_driver refused: ${classicFlagRefusal("--merge", issueText(p.issues))}`,
            },
          ],
          details: { started: false, reason: "classic-argument" },
        };

      const parsed = parseWorkArgs([...p.issues.map(String), "--restart"].join(" "), {
        repoRoot: await resolveRepoRoot(ctx.cwd),
      });
      if ("error" in parsed) {
        return { content: [{ type: "text", text: parsed.error }], details: { started: false } };
      }
      // mergeGrant and protectedGrant (#1090) are forced off regardless of
      // what parseWorkArgs derived — nothing an LLM writes can reach them.
      // See the module docstring.
      const invocation = {
        ...parsed,
        mergeGrant: false,
        protectedGrant: [],
        headless: !ctx.hasUI,
      };

      const repoRoot = await resolveRepoRoot(ctx.cwd);
      const presence = await doctrinePresence(repoRoot);
      const runDriverHandle = startJob(pi, {
        label: "work-driver",
        role: "work-driver",
        skipDeck: true,
        work: (signal, hooks) =>
          runDriver(piSessionHost(pi), {
            repoRoot,
            invocation,
            sink: { notify: (t) => trace(t) },
            signal,
          }),
      });

      setJobIssues(runDriverHandle.jobId, p.issues);

      const issues = issueText(p.issues);
      trace(`start_work_driver → job ${runDriverHandle.jobId} for ${issues} (classic)`);

      return {
        content: [
          {
            type: "text",
            text: `pi-rukas: /work-classic driver started for ${issues} (jobId: ${runDriverHandle.jobId}) — --restart is the classic driver's argument, so this is the bridge cycle, not the lean /work. A structured report will be delivered via steer when complete. ${mergeAuthorityNotice(presence)} Do not poll .pi/work-state/ or run /work-status to check progress.`,
          },
        ],
        details: {
          started: true,
          jobId: runDriverHandle.jobId,
          // #1295 — the async-result contract every report-delivering tool keeps.
          async: true,
          issues: parsed.issues,
          engine: "classic",
          mergeGrant: false,
          protectedGrant: [],
        },
      };
    },
  });

  pi.registerTool({
    name: "load_workflow_doctrine",
    label: "Load Workflow Doctrine",
    description:
      "Return the full instructions for a pi-rukas workflow command (research, review, audit, start, do) as text, so you can follow them without the user having to type the slash command. Use this when you need to run one of these workflows yourself. For /work use start_work_driver and for /plan use start_plan_driver — both are compiled drivers, not prose, and their bodies are deliberately not loadable here.",
    parameters: Type.Object({
      name: Type.Union(
        [
          Type.Literal("start"),
          Type.Literal("research"),
          Type.Literal("review"),
          Type.Literal("audit"),
          Type.Literal("do"),
          Type.Literal("agents-md"),
        ],
        { description: "Which workflow's instructions to load." },
      ),
      args: Type.Optional(
        Type.String({
          description:
            "Arguments the command would have received, substituted into $ARGUMENTS / $1 / $2 placeholders.",
        }),
      ),
    }),
    async execute(_id, raw) {
      const params = raw as { name: SlashCommand; args?: string };
      let body: string;
      try {
        body = await loadPromptBody(params.name);
      } catch (err) {
        return {
          content: [
            { type: "text", text: `Could not load /${params.name}: ${(err as Error).message}` },
          ],
          details: { loaded: false, name: params.name, chars: 0 },
        };
      }
      const expanded = expandArgs(body, params.args ?? "");
      armPmMode();
      trace(`load_workflow_doctrine(${params.name}) → ${expanded.length} chars`);
      return {
        content: [{ type: "text", text: expanded }],
        details: { loaded: true, name: params.name, chars: expanded.length },
      };
    },
  });
}
