/**
 * `pi-rukas-headless ask` — one read-only explore turn over the working tree.
 *
 *   ask "<question>" [--context <text>] [--json]
 *   ask --resume <session> --answer <file> [--json]
 *
 * The child has the explore role's tool set, with write/edit/multiedit
 * structurally excluded. Its session and transient spawn state live in plan's
 * session directory or its read-only-checkout fallback; no research artifact or
 * forge write is produced.
 */
import { NO_TEXT_PLACEHOLDER } from "../lens-review-incomplete.ts";
import { spawnSpecialist } from "../spawn.ts";
import type { DispatchResult } from "../types.ts";
import {
  type AskSession,
  type AskTurn,
  askSessionDir,
  newAskSession,
  readAskSession,
  writeAskSession,
} from "./ask-session.ts";
import { codeIndexProject, withAskSpawnEnv } from "./ask-spawn.ts";
import { EXIT } from "./exit-code.ts";
import { isSessionId, lockSession } from "./plan-session.ts";
import { readAnswer } from "./plan-turn.ts";
import { type VerbContext, type VerbOutcome, parseFlags } from "./verb.ts";

export { codeIndexProject } from "./ask-spawn.ts";

export const ASK_FLAGS = ["--context", "--resume", "--answer", "--json"] as const;

// The headless launcher may inject the parent extension before the child's
// own flags. Keep that extension's orchestration and index-mutation tools out
// of an ask turn while retaining the read-only code-index tools.
const ASK_EXCLUDED_TOOLS = [
  "write",
  "edit",
  "multiedit",
  "dispatch_specialist",
  "dispatch_parallel",
  "dispatch_status",
  "dispatch_kill",
  "dispatch_peek",
  "dispatch_steer",
  "dispatch_lens_review",
  "check_review_cap",
  "adversarial_loop",
  "agents_md_run",
  "load_workflow_doctrine",
  "start_work_driver",
  "start_plan_driver",
  "start_research_driver",
  "start_lean_driver",
  "mcp__codebase_memory__index_repository",
  "mcp__codebase_memory__delete_project",
  "mcp__codebase_memory__manage_adr",
  "mcp__codebase_memory__ingest_traces",
];

export interface AskSeams {
  spawn?: typeof spawnSpecialist;
  /** Return the codebase-memory project to name when this checkout has a cache. */
  codeIndex?: (repoRoot: string) => Promise<string | undefined>;
}

export type AskArgs =
  | { kind: "new"; question: string; context?: string }
  | { kind: "resume"; id: string; answerFile: string };

export function parseAskArgs(argv: readonly string[]): AskArgs | { error: string } {
  const p = parseFlags(argv, {
    bool: ["--json"],
    value: ["--context", "--resume", "--answer"],
  });
  if ("error" in p) return p;
  const id = p.value.get("--resume");
  const answerFile = p.value.get("--answer");
  const context = p.value.get("--context");
  if (id !== undefined || answerFile !== undefined) {
    if (id === undefined || answerFile === undefined) {
      return {
        error: "ask --resume needs both --resume <session> and --answer <file>",
      };
    }
    if (p.positional.length > 0 || context !== undefined) {
      return { error: "ask --resume takes no question or --context" };
    }
    if (!isSessionId(id)) return { error: `"${id}" is not a session id` };
    return { kind: "resume", id, answerFile };
  }
  if (p.positional.length !== 1) {
    return { error: "ask needs exactly one non-empty question argument" };
  }
  const question = (p.positional[0] as string).trim();
  if (question === "") return { error: "ask needs a non-empty question" };
  return {
    kind: "new",
    question,
    ...(context !== undefined ? { context } : {}),
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function failure(
  reason: string,
  detail: string,
  session?: AskSession,
  errorCode?: string,
): VerbOutcome {
  return {
    exitCode: EXIT.refused,
    doc: {
      subcommand: "ask",
      exitCode: EXIT.refused,
      status: errorCode === "bad-arguments" ? "refused" : "failed",
      ...(session ? { session: { id: session.id, turn: session.turn } } : {}),
      failure: { reason, detail },
      ...(errorCode ? { error: { code: errorCode, message: detail } } : {}),
    },
  };
}

function badArguments(message: string): VerbOutcome {
  return failure("bad-arguments", message, undefined, "bad-arguments");
}

function lost(id: string, detail: string): VerbOutcome {
  return {
    exitCode: EXIT.lost,
    doc: {
      subcommand: "ask",
      exitCode: EXIT.lost,
      status: "lost",
      lost: true,
      session: { id },
      detail,
    },
  };
}

function historyText(session: AskSession): string {
  if (session.turns.length === 0) return "";
  return `Previous turns in this session:\n${session.turns
    .map((t) => `Turn ${t.turn}\nUser: ${t.question}\nAnswer:\n${t.text}`)
    .join("\n\n")}`;
}

function codeIndexNote(project: string): string {
  return [
    `[code index: a codebase-memory cache exists for project "${project}".`,
    `For mcp__codebase_memory__ lookups pass project "${project}".`,
    "The index may not include uncommitted changes; verify important claims against the working tree.]",
  ].join(" ");
}

export function askPrompt(
  input: string,
  context: string | undefined,
  session: AskSession,
  project?: string,
): string {
  return [
    "Answer the user's question about the code in your working directory.",
    "You are read-only: do not create, edit, or delete files, write memory or artifacts, or commit, push, or write to the forge. Forge reads are allowed.",
    historyText(session),
    context !== undefined ? `Additional context:\n${context}` : "",
    `Current user message:\n${input}`,
    "Reply in Markdown. Cite every repo-relative file path you rely on in backticks.",
    project ? codeIndexNote(project) : "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

function pathCandidate(raw: string, allowSpaces = false): string | undefined {
  const value = raw.trim().replace(/^[<(]+|[)>\],;:.!?]+$/g, "");
  if (
    value === "" ||
    value.startsWith("/") ||
    value.startsWith("~/") ||
    value.startsWith("../") ||
    (value.includes(" ") && !allowSpaces) ||
    value.includes("\t") ||
    value.includes("\n") ||
    /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)
  )
    return undefined;
  const normalized = value.replace(/^\.\//, "");
  if (normalized === "" || normalized.startsWith("../")) return undefined;
  if (normalized.includes("/") || /\.[A-Za-z][A-Za-z0-9_+-]*$/.test(normalized)) return normalized;
  return undefined;
}

/** Repo-relative paths cited by the Markdown answer, in first-citation order. */
export function citedPaths(text: string): string[] {
  const candidates: { value: string; at: number; explicit: boolean }[] = [];
  const explicitSpans: { start: number; end: number }[] = [];
  const add = (
    match: RegExpMatchArray,
    value = match[0],
    explicit = false,
    span?: { start: number; end: number },
  ): void => {
    const at = match.index ?? 0;
    candidates.push({ value, at, explicit });
    if (span) explicitSpans.push(span);
  };
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const at = match.index ?? 0;
    add(match, match[1] ?? "", true, { start: at, end: at + match[0].length });
  }
  // Excluding `[` from the label makes repeated unmatched brackets fail at the
  // next character instead of rescanning the rest of the answer.
  for (const match of text.matchAll(/\[[^\[\]\n]*\]\(([^)\s]+)\)/g)) {
    const at = match.index ?? 0;
    const destination = match[1] ?? "";
    const start = at + match[0].lastIndexOf("(") + 1;
    add(match, destination, true, { start, end: start + destination.length });
  }
  for (const match of text.matchAll(
    /(?<![A-Za-z0-9_./-])(?:\.{0,2}\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+/g,
  ))
    add(match);
  for (const match of text.matchAll(
    /(?<![A-Za-z0-9_./-])(?:\.{0,2}\/)?[A-Za-z0-9_.-]+\.[A-Za-z][A-Za-z0-9_+-]*(?![A-Za-z0-9_-]|\.[A-Za-z])/g,
  ))
    add(match);
  candidates.sort((a, b) => a.at - b.at);
  explicitSpans.sort((a, b) => a.start - b.start);
  const out: string[] = [];
  const seen = new Set<string>();
  let spanIndex = 0;
  for (const candidate of candidates) {
    while (spanIndex < explicitSpans.length && (explicitSpans[spanIndex]?.end ?? 0) <= candidate.at)
      spanIndex++;
    const span = explicitSpans[spanIndex];
    // A bare-path match inside an explicit citation is a fragment, not another
    // citation. Keep the explicit value (which may contain spaces) instead.
    if (!candidate.explicit && span && candidate.at >= span.start && candidate.at < span.end)
      continue;
    const p = pathCandidate(candidate.value, candidate.explicit);
    if (p !== undefined && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

/** Whether a dispatch contains a completed, non-error Markdown answer. */
export function answered(result: DispatchResult): boolean {
  if (!result.ok || result.errorStop || result.killCause) return false;
  if (result.exitCode !== undefined && result.exitCode !== null && result.exitCode !== 0)
    return false;
  if (result.stopReason !== undefined && !["stop", "end_turn"].includes(result.stopReason))
    return false;
  if (result.textFromStderr === true) return false;
  const text = typeof result.text === "string" ? result.text.trim() : "";
  return text !== "" && text !== "(no output)" && text !== NO_TEXT_PLACEHOLDER;
}

function resultFailure(result: DispatchResult): string {
  const text = typeof result.text === "string" ? result.text.trim() : "";
  const detail =
    result.errorStop?.message ??
    (result.killCause ? `child ended: ${result.killCause}` : text) ??
    "the explore child did not answer";
  return detail.slice(0, 1000) || "the explore child did not answer";
}

/** Run one ask turn. The optional seams keep the smoke tests offline. */
export async function runAskVerb(
  argv: readonly string[],
  ctx: VerbContext,
  seams: AskSeams = {},
): Promise<VerbOutcome> {
  const parsed = parseAskArgs(argv);
  if ("error" in parsed) return badArguments(parsed.error);

  let input: string;
  let context: string | undefined;
  let session: AskSession | undefined;
  let id: string;
  if (parsed.kind === "new") {
    input = parsed.question;
    context = parsed.context;
    session = newAskSession(context);
    id = session.id;
  } else {
    const answer = await readAnswer(parsed.answerFile);
    if (answer.text === undefined) return badArguments(answer.error ?? "no answer");
    input = answer.text;
    id = parsed.id;
  }

  const dir = await askSessionDir(ctx.repoRoot);
  if (!dir) {
    return failure(
      "no-session-dir",
      "no git directory and no PI_ENSEMBLE_PLAN_SESSION_DIR to keep the session in",
    );
  }
  let release: (() => Promise<void>) | undefined;
  try {
    release = await lockSession(dir, id);
  } catch (err) {
    return failure("session-lock-failed", errorMessage(err), session);
  }
  if (!release) return failure("session-busy", "another run holds this session", session);
  try {
    if (parsed.kind === "resume") {
      const read = await readAskSession(dir, id);
      if (read === "missing") return lost(id, "no such session");
      if (read === "corrupt") return lost(id, "the session record cannot be read");
      session = read;
    }
    if (session === undefined) return failure("ask-failed", "session was not initialized");
    session.turn += 1;
    await writeAskSession(dir, session);
    const project = await (seams.codeIndex ?? codeIndexProject)(ctx.repoRoot).catch(
      () => undefined,
    );
    ctx.host.sendUserMessage(`ask: session ${id} turn ${session.turn}`, {
      deliverAs: "steer",
    });
    const promptSession = session;
    let result: DispatchResult;
    try {
      result = await withAskSpawnEnv(
        dir,
        () =>
          (seams.spawn ?? spawnSpecialist)(
            {
              role: "explore",
              prompt: askPrompt(input, context ?? promptSession.context, promptSession, project),
              cwd: ctx.repoRoot,
            },
            {
              processGroup: true,
              extraArgs: ["--no-skills", "--exclude-tools", ASK_EXCLUDED_TOOLS.join(",")],
              writeFence: { root: dir, repo: ctx.repoRoot, scratch: dir },
              sessionRepoRoot: ctx.repoRoot,
            },
          ),
        Boolean(project),
      );
    } catch (err) {
      return failure("child-failed", errorMessage(err), session);
    }
    if (!answered(result)) return failure("child-failed", resultFailure(result), session);
    const paths = citedPaths(result.text);
    const turn: AskTurn = {
      turn: session.turn,
      at: new Date().toISOString(),
      question: input,
      text: result.text,
      paths,
    };
    session.turns.push(turn);
    await writeAskSession(dir, session);
    ctx.host.sendUserMessage("ask: answered (exit 0)", { deliverAs: "steer" });
    return {
      exitCode: EXIT.merged,
      doc: {
        subcommand: "ask",
        exitCode: EXIT.merged,
        status: "answered",
        session: { id: session.id, turn: session.turn },
        text: result.text,
        paths,
      },
    };
  } catch (err) {
    return failure("ask-failed", errorMessage(err), session);
  } finally {
    await release().catch(() => undefined);
  }
}
