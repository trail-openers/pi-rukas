/**
 * headless/plan — `pi-rukas-headless plan` (headless S6, #1021): one run of
 * the compiled /plan pipeline (runPlanPipeline) on the headless DriverHost.
 *
 *   plan <descriptor> (--dry-run | --file) [--type <t>] [--context <text>]
 *        [--reviewed-digest <d>] [--issue <N>] [--template <file>] [--original <file>] [--json]
 *   plan <descriptor> --start … | plan --resume <session> (--answer <file> | --retry | --confirm)
 *
 * The second form is a planning session held over several runs, one turn per
 * run (#1471): its flags and exit codes are in plan-turn.ts.
 *
 * `--dry-run` returns the drafted spec without filing; `--file` files it and
 * the result carries `url`. A `--file` run that echoes a dry run's
 * `reviewedDigest` files that reviewed spec verbatim (plan-confirm.ts).
 *
 * `--template <file>` lays the planned body out in the caller's layout
 * (plan-template.ts: the slots, and the checks that refuse a template, exit 40
 * `bad-arguments`, before anything is planned). A session keeps the template it
 * was started with.
 *
 * `--original <file>` hands over the person's request as it was approved: the
 * planned body keeps it verbatim in a `pi-original v1` block and the contract names
 * it by id and SHA-256 (plan-original.ts). With a template, the template must have
 * an `{{original}}` slot. A session keeps the original it was started with.
 *
 * `--issue <N>` names the existing issue the plan is for. Its body is read once
 * and planned from as operator context, ahead of `--context`, so the sections it
 * already carries (Acceptance criteria, Done when, Out of scope) hold operator
 * authority in the draft. A body that cannot be read refuses the run (40
 * `issue-unreadable`): planning the issue without its own text would draft
 * from the title alone.
 *
 * Exit codes:
 *   0   dry run with a fileable spec, or filed
 *  10   duplicate-risk, or a `--file` run that filed nothing without a failure
 *       (the reviewed spec changed: show the new one and ask again)
 *  11   needs-clarification (the JSON carries `questions`)
 *  40   bad arguments, public-hygiene-refused, or any other filing failure (`failure.reason` / `detail`)
 */

import { planPublicHygieneHalt } from "../plan-driver-phases.ts";
import { runPlanPipeline } from "../plan-driver.ts";
import { getPlanForge } from "../plan-filing.ts";
import { type PlanOriginal, planOriginal, readOriginalFile } from "../plan-original.ts";
import { planForgeForPreflight } from "../plan-pre-git.ts";
import { precheckDescriptor } from "../plan-precheck.ts";
import { type PlanTemplate, readPlanTemplate, slotsOf } from "../plan-template.ts";
import { PLAN_TYPES, type PlanResult, type PlanType, classifyPlanType } from "../plan-types.ts";
import { EXIT } from "./exit-code.ts";
import { isSessionId } from "./plan-session.ts";
import { hygieneTurnOutcome } from "./plan-turn-render.ts";
import { type TurnArgs, readAnswer, runPlanTurn } from "./plan-turn.ts";
import {
  type ParsedFlags,
  type VerbContext,
  type VerbOutcome,
  badArguments,
  parseFlags,
} from "./verb.ts";

export const PLAN_FLAGS = [
  "--dry-run",
  "--file",
  "--type",
  "--context",
  "--reviewed-digest",
  "--issue",
  "--template",
  "--original",
  "--json",
  "--start",
  "--resume",
  "--answer",
  "--retry",
  "--confirm",
] as const;

/** The flags that select a planning session (#1471) instead of a one-shot run. */
const TURN_FLAGS = ["--start", "--resume", "--answer", "--retry", "--confirm"] as const;

interface PlanArgs {
  descriptor: string;
  dryRun: boolean;
  type?: PlanType;
  context?: string;
  reviewedDigest?: string;
  /** #1856: the existing issue this plan is for (see PlanDriverInput.sourceIssue). */
  sourceIssue?: number;
  /** The caller's template file (`--template`), read and checked before the run. */
  templateFile?: string;
  /** The caller's original request file (`--original`), read before the run. */
  originalFile?: string;
}

/**
 * #1856 — `--issue <N>` names the existing issue being planned. A positive
 * integer or a refusal naming what is wrong: a mistyped number must never
 * silently mean "no source issue", because that is the shape that re-introduces
 * the self-duplicate halt the flag exists to remove.
 */
export function parseIssueFlag(raw: string | undefined): { value?: number; error?: string } {
  if (raw === undefined) return {};
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { error: `--issue needs a positive issue number (got "${raw}")` };
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1) {
    return { error: `--issue needs a positive issue number (got "${raw}")` };
  }
  return { value: n };
}

type TurnArgv =
  | (Extract<TurnArgs, { kind: "start" }> & { templateFile?: string; originalFile?: string })
  | Exclude<TurnArgs, { kind: "answer" | "start" }>
  | { kind: "answer"; id: string; answerFile: string };

export function parsePlanArgs(
  argv: readonly string[],
): PlanArgs | { turn: TurnArgv } | { error: string } {
  const p = parseFlags(argv, {
    bool: ["--dry-run", "--file", "--json", "--start", "--retry", "--confirm"],
    value: [
      "--type",
      "--context",
      "--reviewed-digest",
      "--issue",
      "--template",
      "--original",
      "--resume",
      "--answer",
    ],
  });
  if ("error" in p) return p;
  if (TURN_FLAGS.some((f) => p.bool.has(f) || p.value.has(f))) return parseTurnArgs(p);
  if (p.positional.length !== 1) return { error: "plan needs exactly one descriptor argument" };
  const descriptor = (p.positional[0] as string).trim();
  if (descriptor === "") return { error: "plan needs a non-empty descriptor" };
  const dryRun = p.bool.has("--dry-run");
  if (dryRun === p.bool.has("--file"))
    return { error: "plan needs exactly one of --dry-run or --file" };
  const type = p.value.get("--type");
  if (type !== undefined && !(PLAN_TYPES as readonly string[]).includes(type)) {
    return { error: `unknown plan type "${type}" (one of ${PLAN_TYPES.join(", ")})` };
  }
  const issue = parseIssueFlag(p.value.get("--issue"));
  if (issue.error) return { error: issue.error };
  return {
    descriptor,
    dryRun,
    type: type as PlanType | undefined,
    context: p.value.get("--context"),
    reviewedDigest: p.value.get("--reviewed-digest"),
    sourceIssue: issue.value,
    templateFile: p.value.get("--template"),
    originalFile: p.value.get("--original"),
  };
}

function parseTurnArgs(p: ParsedFlags): { turn: TurnArgv } | { error: string } {
  if (p.bool.has("--dry-run") || p.bool.has("--file") || p.value.has("--reviewed-digest")) {
    return { error: "--dry-run, --file and --reviewed-digest are not used in a planning session" };
  }
  const type = p.value.get("--type");
  if (type !== undefined && !(PLAN_TYPES as readonly string[]).includes(type)) {
    return { error: `unknown plan type "${type}" (one of ${PLAN_TYPES.join(", ")})` };
  }
  const id = p.value.get("--resume");
  const answerFile = p.value.get("--answer");
  if (p.bool.has("--start")) {
    if (
      id !== undefined ||
      answerFile !== undefined ||
      p.bool.has("--retry") ||
      p.bool.has("--confirm")
    ) {
      return {
        error: "--start begins a session: it takes no --resume, --answer, --retry or --confirm",
      };
    }
    if (p.positional.length !== 1)
      return { error: "plan --start needs exactly one descriptor argument" };
    const descriptor = (p.positional[0] as string).trim();
    if (descriptor === "") return { error: "plan needs a non-empty descriptor" };
    const issue = parseIssueFlag(p.value.get("--issue"));
    if (issue.error) return { error: issue.error };
    return {
      turn: {
        kind: "start",
        descriptor,
        type: type as PlanType | undefined,
        context: p.value.get("--context"),
        sourceIssue: issue.value,
        templateFile: p.value.get("--template"),
        originalFile: p.value.get("--original"),
      },
    };
  }
  if (id === undefined) return { error: "--answer, --retry and --confirm need --resume <session>" };
  if (!isSessionId(id)) return { error: `"${id}" is not a session id` };
  if (p.positional.length > 0 || type !== undefined || p.value.has("--context")) {
    return { error: "--resume takes no descriptor, --type or --context: the session has them" };
  }
  if (p.value.has("--issue")) {
    return { error: "--resume takes no --issue: the session records the issue it plans" };
  }
  if (p.value.has("--template") || p.value.has("--original")) {
    return {
      error: "--resume takes no --template or --original: the session keeps what it started with",
    };
  }
  const actions = [answerFile !== undefined, p.bool.has("--retry"), p.bool.has("--confirm")];
  if (actions.filter(Boolean).length !== 1) {
    return { error: "--resume needs exactly one of --answer <file>, --retry or --confirm" };
  }
  if (answerFile !== undefined) return { turn: { kind: "answer", id, answerFile } };
  return { turn: { kind: p.bool.has("--retry") ? "retry" : "confirm", id } };
}

/** The exit code and status a plan result maps to. */
export function planExit(r: PlanResult, dryRun: boolean): { exitCode: number; status: string } {
  const reason = r.filingFailure?.reason;
  if (reason === "needs-clarification" || reason === "stub-title")
    return { exitCode: EXIT.clarification, status: reason };
  if (reason === "duplicate-risk") return { exitCode: EXIT.handoff, status: reason };
  // #2940: an issue EXISTS and only the overflow comment is missing. Its own exit
  // status, not "failed": a caller that retried on a failure would file a second
  // issue, which is the exact harm the distinct outcome exists to prevent.
  if (reason === "created-comment-failed") {
    return { exitCode: EXIT.handoff, status: "filed-comment-failed" };
  }
  // #2940: the create refused us (a proxy or body-too-large page), or the create
  // was a generic error — both refused, and the detail names the kept spec.
  if (reason !== undefined) return { exitCode: EXIT.refused, status: "failed" };
  if (dryRun) return { exitCode: EXIT.merged, status: "dry-run" };
  if (r.filed) return { exitCode: EXIT.merged, status: "filed" };
  return { exitCode: EXIT.handoff, status: "not-filed" };
}

/** Read and check the `--template` file into the args; an error when it is refused. */
async function withTemplate<T extends { templateFile?: string }>(
  a: T,
): Promise<(Omit<T, "templateFile"> & { template?: PlanTemplate }) | { error: string }> {
  const { templateFile, ...rest } = a;
  if (templateFile === undefined) return rest;
  const template = await readPlanTemplate(templateFile);
  return "error" in template ? template : { ...rest, template };
}

/** Read the `--original` file into the args; an error when the layout has no slot for it. */
async function withOriginal<
  T extends { originalFile?: string; sourceIssue?: number; template?: PlanTemplate },
>(a: T): Promise<(Omit<T, "originalFile"> & { original?: PlanOriginal }) | { error: string }> {
  const { originalFile, ...rest } = a;
  if (originalFile === undefined) return rest;
  if (rest.template && !slotsOf(rest.template).has("original")) {
    return { error: "--original needs a template with an {{original}} slot" };
  }
  const read = await readOriginalFile(originalFile);
  if ("error" in read) return read;
  const original = planOriginal(read.text, { issue: rest.sourceIssue });
  return "error" in original ? original : { ...rest, original };
}

/** Fold the source issue's body into the context, ahead of it; an error when it cannot be read. */
async function withIssueBody<T extends { context?: string; sourceIssue?: number }>(
  a: T,
  repoRoot: string,
): Promise<T | { error: string }> {
  const n = a.sourceIssue;
  if (n === undefined) return a;
  const forge = await (getPlanForge() ?? (() => planForgeForPreflight(repoRoot)))();
  if (!forge) return { error: `no forge resolved to read issue #${n}` };
  let body: string;
  try {
    body = ((await forge.issueView(n)).body ?? "").trim();
  } catch (err) {
    return { error: `issue #${n} could not be read: ${(err as Error).message}` };
  }
  if (body === "") return a;
  return { ...a, context: a.context ? `${body}\n\n${a.context}` : body };
}

function issueUnreadable(message: string, ctx: VerbContext): VerbOutcome {
  ctx.host.sendUserMessage(`plan: refused — ${message}`, { deliverAs: "steer" });
  return {
    exitCode: EXIT.refused,
    doc: { subcommand: "plan", status: "refused", error: { code: "issue-unreadable", message } },
  };
}

function publicHygieneOutcome(result: PlanResult, dryRun: boolean, ctx: VerbContext): VerbOutcome {
  const { exitCode, status } = planExit(result, dryRun);
  ctx.host.sendUserMessage(`plan: ${status} (exit ${exitCode})`, { deliverAs: "steer" });
  return {
    exitCode,
    doc: {
      subcommand: "plan",
      exitCode,
      status,
      mode: dryRun ? "dry-run" : "file",
      ...result,
      ...(result.filingFailure ? { failure: result.filingFailure } : {}),
    },
  };
}

export async function runPlanVerb(argv: readonly string[], ctx: VerbContext): Promise<VerbOutcome> {
  const parsed = parsePlanArgs(argv);
  if ("error" in parsed) return badArguments(parsed.error);
  if ("turn" in parsed) {
    const t = parsed.turn;
    if (t.kind === "start") {
      const hygieneHalt = planPublicHygieneHalt(t);
      if (hygieneHalt) return hygieneTurnOutcome(hygieneHalt, ctx);
      const templated = await withTemplate(t);
      const laid = "error" in templated ? templated : await withOriginal(templated);
      if ("error" in laid) return badArguments(laid.error);
      const start = await withIssueBody(laid, ctx.repoRoot);
      return "error" in start ? issueUnreadable(start.error, ctx) : runPlanTurn(start, ctx);
    }
    if (t.kind !== "answer") return runPlanTurn(t, ctx);
    const answer = await readAnswer(t.answerFile);
    if (answer.text === undefined) return badArguments(answer.error ?? "no answer");
    return runPlanTurn({ kind: "answer", id: t.id, answer: answer.text }, ctx);
  }
  const hygieneHalt = planPublicHygieneHalt(parsed);
  if (hygieneHalt) return publicHygieneOutcome(hygieneHalt, parsed.dryRun, ctx);
  const templated = await withTemplate(parsed);
  const laid = "error" in templated ? templated : await withOriginal(templated);
  if ("error" in laid) return badArguments(laid.error);
  const args = await withIssueBody(laid, ctx.repoRoot);
  if ("error" in args) return issueUnreadable(args.error, ctx);
  const foldedHygieneHalt = planPublicHygieneHalt(args);
  if (foldedHygieneHalt) return publicHygieneOutcome(foldedHygieneHalt, args.dryRun, ctx);
  ctx.host.sendUserMessage(`plan: ${args.dryRun ? "dry run" : "file"} — ${args.descriptor}`, {
    deliverAs: "steer",
  });
  const result = await runPlanPipeline(ctx.host, args, ctx.repoRoot);
  const { exitCode, status } = planExit(result, args.dryRun);
  ctx.host.sendUserMessage(`plan: ${status} (exit ${exitCode})`, { deliverAs: "steer" });
  // The precheck is pure: re-running it recovers the questions the halt's spec text lists.
  const questions =
    status === "needs-clarification"
      ? precheckQuestions(args.descriptor, args.type, args.context)
      : undefined;
  return {
    exitCode,
    doc: {
      subcommand: "plan",
      exitCode,
      status,
      mode: args.dryRun ? "dry-run" : "file",
      ...result,
      ...(result.issueUrl ? { url: result.issueUrl } : {}),
      ...(result.filingFailure ? { failure: result.filingFailure } : {}),
      ...(questions ? { questions } : {}),
    },
  };
}

function precheckQuestions(descriptor: string, type?: PlanType, context?: string): string[] {
  const pre = precheckDescriptor(classifyPlanType(descriptor, type), descriptor, context);
  return pre.ok ? [] : pre.questions;
}
