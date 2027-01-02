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
 * the slash command calls (`runWorkLean`, through `lean-tool.ts`'s one start).
 * The classic driver has no start any more: the parameters only it implemented
 * (a queue of several issues, `--merge`, `--allow-protected`) are refused with the
 * sentence `/work` gives, saying the flag no longer exists and naming the lean
 * call. `restart` is NOT one of them: the lean verb has accepted `--restart`
 * since the lean accept change, so the tool publishes it and hands it to the engine.
 * A manager session that called this tool and got the classic step table was
 * measuring the wrong driver, which is the defect this closes.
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
 * it either, and the tool refuses the argument outright.
 *
 * Tools receive an `ExtensionContext` as their fifth `execute` parameter — the
 * same object the command handler uses — so `ctx.cwd` is available and the
 * repo-root resolution is identical. (`ctx.isIdle()` is deliberately NOT
 * copied: a tool runs mid-turn by definition, so it would refuse always.)
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { stripPmTools } from "./commands.ts";
import type { SlashCommand } from "./commands.ts";
import { expandArgs, loadPromptBody } from "./commands.ts";
import { type LeanToolParams, type RunLean, startLeanRun } from "./lean-tool.ts";
import { classicFlagRefusal } from "./lean/classic-flags.ts";
import { armPmMode } from "./pm-mode.ts";
import { resolveRepoRoot } from "./repo-root.ts";
import { requiredOutputParams } from "./required-output-schema.ts";
import { trace } from "./trace.ts";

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
// belongs here. `plan` is the deliberate omission: a compiled driver
// (start_plan_driver) whose prose body, handed to PM, invites the hand-rolling
// the tools exist to stop. `work` is excluded too, and for a third reason
// (#2837): it runs the lean engine and has no prose body at all.
const _doctrineCoversEveryProseCommand: Exclude<
  SlashCommand,
  (typeof DOCTRINE_COMMANDS)[number]
> extends "plan" | "work"
  ? true
  : never = true;
void _doctrineCoversEveryProseCommand;

/** The arguments no driver implements that the surviving tool refuses; each
 * refusal says the flag no longer exists and names only the lean call. `restart`
 * is NOT here: the lean `/work` accepts `--restart`, so the tool publishes it as
 * a parameter instead of refusing it. `continuePr` is refused by name below: it
 * belongs to the headless `work-lean` verb, not to this tool. */
const CLASSIC_FLAGS = ["--merge", "--allow-protected"] as const;

/** One camelCase parameter name → the flag a caller would have typed for it. */
const classicFlagOf = (name: string): string =>
  `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

export function registerWorkTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "start_work_driver",
    label: "Start /work Cycle",
    description:
      "Start the compiled /work driver for one GitHub issue — the same engine the /work slash command runs: the lean engine (ready → direct → publish → review → ci → land), driven by the issue's pi-spec v1 contract, with its state file at .pi/lean-state/<issue>.json and a per-issue lock. This tool returns a launch notification; the run continues in the background and delivers its outcome (landed, handed-back, not-ready, or crashed) via a steer message. Do not poll .pi/lean-state/ or run /work-status to check progress; the steer arriving in your session is the result, not this notification. NEVER reconstruct these steps by hand with dispatch tools — a hand-rolled cycle has none of the above guarantees. One issue per run; a second issue, or any removed argument (--merge, --allow-protected, --continue-pr), is refused with a message that says the flag no longer exists and names the lean call — the classic driver those arguments belonged to is deleted, so report to the operator what a classic cycle was needed for. Pass restart:true to supersede an issue whose state file records a FINISHED run and start a fresh attempt (what the operator types as --restart); against a record that has not finished it answers with a refusal and starts nothing, so call again without it to resume that run. Merge authority is operator-only and cannot be requested here; the land step asks three sources at the run's base — the word the headless caller stored on the run record, then .pi/work.json autoMerge, then the project's own prose in root AGENTS.md / CLAUDE.md through the judge — and no parameter here reaches any of them.",
    parameters: Type.Object({
      issue: Type.Integer({
        minimum: 1,
        description:
          "The issue number. The lean /work runs ONE issue per cycle — it resumes the position its own state file records, unless restart is set; a queue of several issues is refused, because no driver runs a queue any more.",
      }),
      specIntake: Type.Optional(
        Type.Union([Type.Literal("require"), Type.Literal("derive")], {
          description:
            "For this run only: `require` refuses a ticket with no pi-spec v1 block, `derive` drafts one. Same meaning as the headless verb's --spec-intake.",
        }),
      ),
      timeoutMinutes: Type.Optional(
        Type.Number({
          description: "Wall-clock deadline for this run, in minutes — the verb's --timeout.",
        }),
      ),
      ...requiredOutputParams,
      restart: Type.Optional(
        Type.Boolean({
          description:
            "Supersede a FINISHED run's record and start a fresh attempt, as the operator's --restart does. Against a run that has not finished it is refused and starts nothing; call again without it to resume that run.",
        }),
      ),
    }),
    async execute(_id, raw, _signal, _onUpdate, ctx: ExtensionContext) {
      const p = raw as LeanToolParams & Record<string, unknown>;
      // Nothing may reach a removed argument from a tool: each is refused with
      // the sentence `/work` gives, and a queue of issues too — an
      // argument this tool quietly dropped would be worse than a refusal, because
      // the caller would believe it ran. The judgement is by the WHOLE parameter
      // name, so `restartFoo` is not the (now lean) `restart` parameter.
      const classicName = Object.keys(p).find(
        (k) =>
          CLASSIC_FLAGS.includes(classicFlagOf(k) as (typeof CLASSIC_FLAGS)[number]) ||
          k === "continuePr",
      );
      if (classicName !== undefined) {
        return {
          content: [
            {
              type: "text",
              text: `start_work_driver refused: ${classicFlagRefusal(classicFlagOf(classicName), `${p.issue ?? ""}`)}`,
            },
          ],
          details: { started: false, reason: "classic-argument" },
        };
      }
      // A queue was the classic driver's shape, and it names no flag: the sentence is
      // built from what the caller actually passed, so it never tells the caller it
      // refused an option they did not send.
      if (Array.isArray(p.issues) && p.issues.length > 0) {
        return {
          content: [
            {
              type: "text",
              text: `start_work_driver refused: no driver runs a queue of issues — run /work ${p.issue ?? ""} (the lean /work runs one issue per call)`,
            },
          ],
          details: { started: false, reason: "classic-argument" },
        };
      }
      // PM mode is what gates the PM bash guard and re-injects the sticky
      // preamble, so the session that launched a cycle is in it before the run starts.
      armPmMode();
      stripPmTools(pi);
      const repoRoot = await resolveRepoRoot(ctx.cwd);
      // The SAME start the sibling lean tool runs, so the two agent entries
      // cannot drift apart again.
      const started = await startLeanRun(
        pi,
        repoRoot,
        {
          issue: p.issue,
          specIntake: p.specIntake,
          timeoutMinutes: p.timeoutMinutes,
          ...(p.requiredOutputs === undefined ? {} : { requiredOutputs: p.requiredOutputs }),
          // A value into this run's options; nothing here writes the environment.
          restart: p.restart,
        },
        !ctx.hasUI,
        // Pi validates the published schema before `execute` runs, so a test's
        // engine seam arrives as a member the schema does not publish.
        (raw as { run?: RunLean }).run,
      );
      if (started.jobId === undefined)
        return {
          content: [
            {
              type: "text",
              text: `start_work_driver refused: ${started.detail ?? ""}`,
            },
          ],
          details: { started: false, reason: started.notice },
        };
      trace(`start_work_driver → job ${started.jobId} for #${p.issue}`);
      return {
        content: [
          {
            type: "text",
            text: `pi-rukas: /work lean run started for #${p.issue} (jobId: ${started.jobId}). Its outcome — landed, handed-back, not-ready, or crashed — arrives as one [ensemble:async] steer naming this job. The land step asks three sources at the run's base — the word the headless caller stored on the run record, then .pi/work.json autoMerge, then the project's own prose in root AGENTS.md / CLAUDE.md through the judge; no parameter here can grant it. Until then there is no outcome to quote; do not poll .pi/lean-state/ or run /work-status to check progress.`,
          },
        ],
        details: {
          started: true,
          jobId: started.jobId,
          // #1295 — the async-result contract every report-delivering tool keeps.
          async: true,
          issue: p.issue,
        },
      };
    },
  });

  pi.registerTool({
    name: "load_workflow_doctrine",
    label: "Load Workflow Doctrine",
    description:
      "Return the full instructions for a pi-rukas workflow command (research, review, audit, start, do) as text, so you can follow them without the user having to type the slash command. Use this when you need to run one of these workflows yourself. For /work use start_work_driver (it runs the lean engine the /work verb runs) and for /plan use start_plan_driver — both are compiled drivers, not prose, and their bodies are deliberately not loadable here.",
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
            {
              type: "text",
              text: `Could not load /${params.name}: ${(err as Error).message}`,
            },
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
