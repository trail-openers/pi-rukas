/**
 * headless/ask — one read-only question/answer turn over the working tree.
 *
 *   ask <question> [--context <text>] [--json]
 *   ask --resume <session> --answer <file> [--json]
 *
 * The child is an explore specialist: write, edit and multiedit are excluded
 * by the normal spawn path, while read-only MCP tools and forge-read remain
 * available. The session record and the Pi transcript stay below
 * PI_ENSEMBLE_PLAN_SESSION_DIR (or plan's git-common-dir default), never in
 * the checkout.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { NO_TEXT_PLACEHOLDER } from "../lens-review-incomplete.ts";
import type { SpawnOptions } from "../pi-event-shapes.ts";
import { codebaseMemoryProject } from "../reviewer-tree.ts";
import { spawnSpecialist } from "../spawn.ts";
import type { DispatchResult, DispatchSpec } from "../types.ts";
import {
  type AskSession,
  askSessionDir,
  newAskSession,
  readAskSession,
  writeAskSession,
} from "./ask-session.ts";
import { EXIT } from "./exit-code.ts";
import { isSessionId, lockSession } from "./plan-session.ts";
import { readAnswer } from "./plan-turn.ts";
import { type VerbContext, type VerbOutcome, parseFlags } from "./verb.ts";

export const ASK_FLAGS = ["--context", "--resume", "--answer", "--json"] as const;

const ASK_CHILD_TIMEOUT_MS = 30 * 60_000;

export type AskChild = (spec: DispatchSpec, opts: SpawnOptions) => Promise<DispatchResult>;
export interface AskDeps {
  child?: AskChild;
}

type AskArgs =
  | { kind: "start"; question: string; context?: string }
  | { kind: "resume"; id: string; answerFile: string };

export function parseAskArgs(argv: readonly string[]): AskArgs | { error: string } {
  const parsed = parseFlags(argv, {
    bool: ["--json"],
    value: ["--context", "--resume", "--answer"],
  });
  if ("error" in parsed) return parsed;
  const id = parsed.value.get("--resume");
  const answerFile = parsed.value.get("--answer");
  const context = parsed.value.get("--context");
  if (id !== undefined) {
    if (answerFile === undefined || context !== undefined || parsed.positional.length !== 0) {
      return {
        error: "ask --resume needs --answer <file> and takes no question or --context",
      };
    }
    if (!isSessionId(id)) return { error: `"${id}" is not a session id` };
    return { kind: "resume", id, answerFile };
  }
  if (answerFile !== undefined) return { error: "--answer needs --resume <session>" };
  if (parsed.positional.length !== 1 || (parsed.positional[0] as string).trim() === "") {
    return { error: "ask needs exactly one non-empty question argument" };
  }
  return {
    kind: "start",
    question: (parsed.positional[0] as string).trim(),
    context,
  };
}

function refused(
  reason: string,
  detail: string,
  session?: { id: string; turn: number },
): VerbOutcome {
  return {
    exitCode: EXIT.refused,
    doc: {
      subcommand: "ask",
      exitCode: EXIT.refused,
      status: "failed",
      failure: { reason, detail },
      ...(reason === "bad-arguments" ? { error: { code: "bad-arguments", message: detail } } : {}),
      ...(session === undefined ? {} : { session }),
    },
  };
}

function lost(id: string, detail: string): VerbOutcome {
  return {
    exitCode: EXIT.lost,
    doc: {
      subcommand: "ask",
      exitCode: EXIT.lost,
      status: "lost",
      lost: true,
      session: { id, turn: 0 },
      detail,
    },
  };
}

function normaliseCitedPath(raw: string, repoRoot: string): string | undefined {
  let candidate = raw.trim().replace(/^['"]|['"]$/g, "");
  candidate = candidate.replace(/:\d+(?::\d+)?$/, "");
  if (
    candidate === "" ||
    candidate.includes("://") ||
    candidate.includes(":") ||
    candidate.includes("=") ||
    /\s/.test(candidate)
  )
    return undefined;
  if (path.isAbsolute(candidate)) {
    const relative = path.relative(repoRoot, candidate);
    if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`)) {
      return undefined;
    }
    candidate = relative;
  }
  candidate = candidate.replace(/^\.\//, "");
  if (candidate.split(/[\\/]/).includes("..")) return undefined;
  if (!candidate.includes("/") && !/^[^/]+\.[A-Za-z0-9]+$/.test(candidate)) return undefined;
  return candidate;
}

/** Extract repo-relative paths from explicit citations, path-like code spans, and tool reads. */
export function citedPaths(text: string, repoRoot: string, toolUses: unknown[] = []): string[] {
  const candidates: string[] = [];
  const section = /^## Cited paths\s*$([\s\S]*)$/m.exec(text)?.[1] ?? "";
  for (const line of section.split("\n")) {
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line)?.[1];
    if (bullet !== undefined) candidates.push(bullet.replace(/^`|`$/g, ""));
  }
  // Path-like code spans are citations; commands and other prose are filtered
  // by normaliseCitedPath below.
  for (const match of text.matchAll(/`([^`\n]+)`/g)) candidates.push(match[1] as string);
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) candidates.push(match[1] as string);
  const paths: string[] = [];
  const add = (raw: string): void => {
    const candidate = normaliseCitedPath(raw, repoRoot);
    if (candidate !== undefined && !paths.includes(candidate)) paths.push(candidate);
  };
  for (const raw of candidates) add(raw);
  if (paths.length === 0) {
    for (const use of toolUses) {
      if (typeof use !== "object" || use === null) continue;
      const args = (use as { arguments?: unknown }).arguments;
      if (typeof args !== "object" || args === null) continue;
      for (const key of ["path", "filePath", "file"] as const) {
        const value = (args as Record<string, unknown>)[key];
        if (typeof value === "string") add(value);
      }
    }
  }
  return paths;
}

function promptFor(
  session: AskSession,
  question: string,
  context: string | undefined,
  repoRoot: string,
  resumed: boolean,
): string {
  const history = session.turns
    .map(
      (turn, index) =>
        `### Turn ${index + 1}\n\nQuestion: ${turn.question}\n\n${turn.context === undefined ? "" : `Context: ${turn.context}\n\n`}Answer: ${turn.answer}`,
    )
    .join("\n\n");
  return [
    `Answer a question about the working tree at ${repoRoot}.\n\n`,
    history === "" ? "" : `## Earlier turns in this session\n\n${history}\n\n`,
    `## Operator input\n\n${resumed ? "The operator's reply to the previous answer is:" : "Question:"}\n\n${question}\n\n`,
    context === undefined ? "" : `Context: ${context}\n\n`,
    `Code-index project for this checkout: "${codebaseMemoryProject(repoRoot)}". Use read-only tools to inspect the code. Use the code-index/MCP tools when their cache is available, and otherwise use read-only search and file reads. For git inspection use \`git -c core.fsmonitor=false ...\`; for diff, log, show, blame, stash list or stash show also pass \`--no-ext-diff --no-textconv\`. Forge reads are allowed for context; do not create or modify forge issues, comments, labels or pull requests. Do not modify the working tree, run \`vipune add\`, or perform any other write. Answer in Markdown and end with a \`## Cited paths\` section listing each working-tree path you relied on in backticks.`,
  ].join("");
}

async function runAsk(args: AskArgs, ctx: VerbContext, child: AskChild): Promise<VerbOutcome> {
  const dir = await askSessionDir(ctx.repoRoot);
  if (dir === undefined) {
    return refused(
      "no-session-dir",
      "no usable session directory outside the checkout; set PI_ENSEMBLE_PLAN_SESSION_DIR",
    );
  }
  const fresh = args.kind === "start" ? newAskSession(dir) : undefined;
  const id = fresh?.id ?? (args.kind === "resume" ? args.id : "");
  const release = await lockSession(dir, id);
  if (release === undefined) {
    return refused("session-busy", "another run holds this session", {
      id,
      turn: 0,
    });
  }
  try {
    let session: AskSession;
    if (fresh !== undefined) {
      session = fresh;
      await writeAskSession(dir, session);
    } else {
      const read = await readAskSession(dir, id);
      if (read === "missing") return lost(id, "no such session");
      if (read === "corrupt") return lost(id, "the session record cannot be read");
      session = read;
    }
    let question = args.kind === "start" ? args.question : "";
    let context: string | undefined;
    if (args.kind === "start") {
      context = args.context;
    } else {
      const answer = await readAnswer(args.answerFile);
      if (answer.text === undefined) return refused("bad-arguments", answer.error ?? "no answer");
      question = answer.text;
    }
    // Write a pending marker before the child. A normal resume can use the
    // committed Pi transcript; after a crash or a failed commit, the marker
    // makes the next turn start fresh from the JSON history instead.
    const recovering = session.pending !== undefined;
    const transcriptPath = recovering
      ? path.join(dir, `${id}.child-${randomUUID()}.json`)
      : session.transcriptPath;
    if (recovering) await fs.rm(transcriptPath, { force: true });
    session.pending = { transcriptPath, turn: session.turn + 1 };
    await writeAskSession(dir, session);
    const result = await child(
      {
        role: "explore",
        prompt: promptFor(session, question, context, ctx.repoRoot, args.kind === "resume"),
        cwd: ctx.repoRoot,
        runId: id,
        // Ask keeps the real checkout as its cwd, but it is not a writable root.
        failOpen: true,
      },
      {
        runId: id,
        transcriptPath,
        tempRoot: dir,
        askReadOnly: true,
        writeFence: { root: dir, repo: dir, scratch: dir },
        sessionRepoRoot: ctx.repoRoot,
        processGroup: true,
        timeoutMs: ASK_CHILD_TIMEOUT_MS,
      },
    );
    const text = result.text.trim();
    const incompleteStop =
      result.stopReason !== undefined &&
      result.stopReason !== "end_turn" &&
      result.stopReason !== "stop";
    if (
      !result.ok ||
      result.exitCode !== 0 ||
      result.errorStop !== undefined ||
      incompleteStop ||
      result.answerFromAssistant !== true ||
      result.thinkingOnly === true ||
      text === "" ||
      text === NO_TEXT_PLACEHOLDER ||
      text === "(no output)"
    ) {
      const detail =
        result.errorStop?.message ??
        (incompleteStop ? `child stopped with ${result.stopReason}` : undefined) ??
        result.killCause ??
        `child exited ${String(result.exitCode)}`;
      return refused("child-failed", detail, { id, turn: session.turn });
    }
    const paths = citedPaths(text, ctx.repoRoot, result.toolUses);
    session.transcriptPath = transcriptPath;
    session.pending = undefined;
    session.turn += 1;
    session.turns.push({
      question,
      ...(context === undefined ? {} : { context }),
      answer: text,
      paths,
    });
    await writeAskSession(dir, session);
    ctx.host.sendUserMessage(`ask: session ${id} turn ${session.turn} answered`, {
      deliverAs: "steer",
    });
    return {
      exitCode: EXIT.merged,
      doc: {
        subcommand: "ask",
        exitCode: EXIT.merged,
        status: "answered",
        session: { id, turn: session.turn },
        text,
        paths,
      },
    };
  } finally {
    await release();
  }
}

export async function runAskVerb(
  argv: readonly string[],
  ctx: VerbContext,
  deps: AskDeps = {},
): Promise<VerbOutcome> {
  ctx.host.sendUserMessage("ask: started", { deliverAs: "steer" });
  const parsed = parseAskArgs(argv);
  if ("error" in parsed) return refused("bad-arguments", parsed.error);
  try {
    return await runAsk(parsed, ctx, deps.child ?? spawnSpecialist);
  } catch (err) {
    return refused("ask-failed", err instanceof Error ? err.message : String(err));
  }
}
