/**
 * headless/plan-turn — `pi-rukas-headless plan` as a session of turns (#1471).
 *
 *   plan <descriptor> --start [--type <t>] [--context <text>] [--issue <N>] [--template <file>]
 *        [--original <file>]
 *   plan --resume <session> --answer <file>
 *   plan --resume <session> --retry
 *   plan --resume <session> --confirm
 *
 * A turn runs the /plan pipeline as a dry run and exits when it has something
 * for the operator: questions (11), or a drafted plan to confirm (12). The
 * operator's answer starts the next turn in the same session; the answers so
 * far travel to the pipeline as context (plan-session.ts). `--retry` runs the
 * turn again with no new answer, after a failed one. Only `--confirm` files,
 * and it files the bytes the last turn showed, exactly once: a write-ahead
 * marker makes a confirm after a cut-off filing look for the issue first.
 *
 * Exit codes: 0 filed (or already filed), 10 duplicate-risk, 11 questions or
 * stub-title, 12 shown, 40 refused or failed (`error.code` or `failure.reason`),
 * 41 the session is gone (`"lost": true`).
 */

import fs from "node:fs/promises";
import { runPlanPipeline } from "../plan-driver.ts";
import { type PlanOriginal, planOriginal } from "../plan-original.ts";
import { precheckDescriptor } from "../plan-precheck.ts";
import { type PlanTemplate, parsePlanTemplate } from "../plan-template.ts";
import { type PlanResult, classifyPlanType, titleDerivationProblem } from "../plan-types.ts";
import { EXIT } from "./exit-code.ts";
import { confirmPlanTurn } from "./plan-confirm.ts";
import {
  type PlanQuestion,
  type PlanSession,
  type TurnStatus,
  lockSession,
  newSession,
  planSessionDir,
  readSession,
  sessionContext,
  sessionProvenance,
  writeSession,
} from "./plan-session.ts";
import type { VerbContext, VerbOutcome } from "./verb.ts";

/** The most an answer file may hold. */
export const MAX_ANSWER_CHARS = 20_000;

export type TurnArgs =
  | {
      kind: "start";
      descriptor: string;
      type?: PlanResult["type"];
      context?: string;
      /** #1856: the existing issue the session plans (see PlanSession.sourceIssue). */
      sourceIssue?: number;
      /** The caller's checked template (`--template`), kept in the session. */
      template?: PlanTemplate;
      /** The person's original request (`--original`); the session keeps its text. */
      original?: PlanOriginal;
    }
  | { kind: "answer"; id: string; answer: string }
  | { kind: "retry"; id: string }
  | { kind: "confirm"; id: string };

const TURN_EXIT: Record<TurnStatus, number> = {
  question: EXIT.clarification,
  "stub-title": EXIT.clarification,
  shown: EXIT.shown,
  "duplicate-risk": EXIT.handoff,
  "policy-skip": EXIT.refused,
  // #2940: an issue exists and only the overflow comment is missing — a handoff,
  // not a refusal: the remedy is to post the kept spec, never to re-file.
  "filed-comment-failed": EXIT.handoff,
  failed: EXIT.refused,
};

function refused(code: string, message: string, extra: Record<string, unknown> = {}): VerbOutcome {
  return {
    exitCode: EXIT.refused,
    doc: {
      subcommand: "plan",
      mode: "turn",
      status: "refused",
      error: { code, message },
      ...extra,
    },
  };
}

function lost(id: string, why: string): VerbOutcome {
  return {
    exitCode: EXIT.lost,
    doc: {
      subcommand: "plan",
      mode: "turn",
      status: "lost",
      lost: true,
      session: { id },
      detail: why,
    },
  };
}

/** Read an answer file; undefined with a reason when it cannot be one. */
export async function readAnswer(file: string): Promise<{ text?: string; error?: string }> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (err) {
    return { error: `cannot read the answer file: ${(err as Error).message}` };
  }
  if (text.trim() === "") return { error: "the answer file is empty" };
  if (text.length > MAX_ANSWER_CHARS)
    return { error: `the answer is over ${MAX_ANSWER_CHARS} characters` };
  return { text: text.trim() };
}

export async function runPlanTurn(args: TurnArgs, ctx: VerbContext): Promise<VerbOutcome> {
  const dir = await planSessionDir(ctx.repoRoot);
  if (!dir) {
    return refused(
      "no-session-dir",
      "no git directory and no PI_ENSEMBLE_PLAN_SESSION_DIR to keep the session in",
    );
  }
  const fresh =
    args.kind === "start"
      ? newSession(
          args.descriptor,
          args.type,
          args.context,
          args.sourceIssue,
          args.template?.text,
          args.original?.text,
        )
      : undefined;
  const sessionId = fresh ? fresh.id : (args as { id: string }).id;
  ctx.host.sendUserMessage(
    fresh
      ? `plan: session ${sessionId} started — ${fresh.descriptor}`
      : `plan: session ${sessionId} — ${args.kind}`,
    { deliverAs: "steer" },
  );
  // Lock before reading: a run that read first could act on a record another run has since changed.
  const release = await lockSession(dir, sessionId);
  if (!release) {
    return refused("session-busy", "another run holds this session", {
      session: { id: sessionId },
    });
  }
  try {
    let session: PlanSession;
    if (fresh) {
      session = fresh;
      await writeSession(dir, session);
    } else {
      const read = await readSession(dir, sessionId);
      if (read === "missing") return lost(sessionId, "no such session");
      if (read === "corrupt") return lost(sessionId, "the session record cannot be read");
      session = read;
    }
    if (args.kind === "confirm")
      return await confirmPlanTurn(dir, session, ctx, sessionTemplate, sessionOriginal);
    if (session.filed) {
      return refused("already-filed", `this session filed ${session.filed.url}`, {
        session: { id: session.id },
        url: session.filed.url,
      });
    }
    if (args.kind === "answer") {
      session.answers.push({
        turn: session.turn,
        at: new Date().toISOString(),
        asked: session.pending?.questions ?? [],
        shownTitle: session.pending?.status === "shown" ? session.shown?.title : undefined,
        text: args.answer,
      });
    }
    return await turn(dir, session, ctx);
  } finally {
    await release();
  }
}

/** The session's template, checked again; undefined for the default layout. */
function sessionTemplate(s: PlanSession): PlanTemplate | undefined | { error: string } {
  return s.template === undefined ? undefined : parsePlanTemplate(s.template);
}

/** The session's original request, its id minted from the issue or the session; undefined for none. */
function sessionOriginal(s: PlanSession): PlanOriginal | undefined | { error: string } {
  return s.original === undefined
    ? undefined
    : planOriginal(s.original, { issue: s.sourceIssue, session: s.id });
}

/** Run one turn: a dry run of the pipeline with every answer so far. */
async function turn(dir: string, s: PlanSession, ctx: VerbContext): Promise<VerbOutcome> {
  const template = sessionTemplate(s);
  if (template && "error" in template) {
    return refused("template-invalid", template.error, { session: { id: s.id } });
  }
  const original = sessionOriginal(s);
  if (original && "error" in original) {
    return refused("original-invalid", original.error, { session: { id: s.id } });
  }
  s.turn += 1;
  s.shown = undefined;
  s.pending = undefined;
  await writeSession(dir, s);
  const context = sessionContext(s);
  const result = await runPlanPipeline(
    ctx.host,
    {
      descriptor: s.descriptor,
      type: s.type,
      context,
      dryRun: true,
      provenance: sessionProvenance(s.id),
      // #1856: the issue this session plans is not its own duplicate.
      ...(s.sourceIssue !== undefined ? { sourceIssue: s.sourceIssue } : {}),
      ...(template ? { template } : {}),
      ...(original ? { original } : {}),
    },
    ctx.repoRoot,
  );
  const { status, questions } = outcomeOf(result, s, context);
  s.pending = { status, questions };
  if (status === "shown" && result.reviewedDigest) {
    s.shown = {
      title: result.title,
      spec: result.spec,
      digest: result.reviewedDigest,
      turn: s.turn,
    };
  }
  await writeSession(dir, s);
  const exitCode = TURN_EXIT[status];
  ctx.host.sendUserMessage(`plan: turn ${s.turn} ${status} (exit ${exitCode})`, {
    deliverAs: "steer",
  });
  return {
    exitCode,
    doc: {
      subcommand: "plan",
      mode: "turn",
      exitCode,
      ...result,
      status,
      session: { id: s.id, turn: s.turn },
      text: textOf(status, result, questions),
      questions,
      ...(result.filingFailure ? { failure: result.filingFailure } : {}),
    },
  };
}

function outcomeOf(
  r: PlanResult,
  s: PlanSession,
  context: string | undefined,
): { status: TurnStatus; questions: PlanQuestion[] } {
  const reason = r.filingFailure?.reason;
  if (reason === "stub-title") return { status: "stub-title", questions: [] };
  if (reason === "needs-clarification") {
    const type = classifyPlanType(s.descriptor, s.type);
    if (titleDerivationProblem(s.descriptor, type)) {
      return {
        status: "question",
        questions: numbered([
          {
            question:
              r.filingFailure?.detail ??
              "Provide a shorter descriptor or title with a word boundary within the title budget.",
          },
        ]),
      };
    }
    const pre = precheckDescriptor(type, s.descriptor, context);
    return { status: "question", questions: numbered(pre.questions.map((q) => ({ question: q }))) };
  }
  if (reason === "duplicate-risk") return { status: "duplicate-risk", questions: [] };
  if (reason === "home-path-in-public-text") return { status: "policy-skip", questions: [] };
  // #2940: the filing that filed the issue and lost the comment is its own status.
  if (reason === "created-comment-failed") {
    return { status: "filed-comment-failed", questions: [] };
  }
  if (reason !== undefined || !r.reviewedDigest) return { status: "failed", questions: [] };
  // A shown plan asks what the gate left for the operator: CRITICAL gaps and either/or choices.
  const open = r.gaps.filter(
    (g) => g.severity === "CRITICAL" || g.resolutionType === "operator-decision",
  );
  return {
    status: "shown",
    questions: numbered(open.map((g) => ({ question: g.description, resolution: g.resolution }))),
  };
}

function numbered(qs: { question: string; resolution?: string }[]): PlanQuestion[] {
  return qs.map((q, i) => ({ id: `q${i + 1}`, options: [], ...q }));
}

function textOf(status: TurnStatus, r: PlanResult, questions: PlanQuestion[]): string {
  switch (status) {
    case "question":
      return `The plan needs answers before it can be drafted (${questions.length} question${questions.length === 1 ? "" : "s"}).`;
    case "stub-title":
      return `The descriptor produced only a type-word title. Re-run with a descriptor that names the change (${r.filingFailure?.detail ?? "stub-title"}).`;
    case "shown":
      return questions.length > 0
        ? `Drafted plan: ${r.title}. It has ${questions.length} open point${questions.length === 1 ? "" : "s"}: answer them, ask for changes, or confirm to file it as it is.`
        : `Drafted plan: ${r.title}. Ask for changes, or confirm to file it.`;
    case "duplicate-risk":
      return "The plan looks like a duplicate of open work. Answer to explain why it is not, or stop here.";
    case "policy-skip":
      return "The plan was not filed because public text contains a home-derived path.";
    case "filed-comment-failed":
      return `The plan was filed as ${r.issueUrl ?? "an issue"} but its full-text comment could not be posted${
        r.keptSpec ? `; the complete spec is kept at ${r.keptSpec}` : ""
      }. Do not file it again — post the kept spec as a comment on the issue.`;
    case "failed":
      return `The turn failed (${r.filingFailure?.reason ?? "no reviewed spec"}). Run it again with --retry.`;
  }
}
