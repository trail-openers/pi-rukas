/**
 * `pi-rukas-headless ask` — one read-only explore turn over the working tree.
 *
 *   ask "<question>" [--context <text>] [--json]
 *   ask --resume <session> --answer <file> [--json]
 *
 * The child is an explore specialist, so write/edit/multiedit are excluded by
 * the spawn layer. Ask also removes bash and codemode: a command-text fence
 * cannot make an outside caller's shell safe. The child guard confines the
 * remaining filesystem reads to the checkout. The session record lives beside
 * plan sessions; no research artifact or forge write is produced.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ASK_EXCLUDED_TOOLS, ASK_ROOT_ENV } from "../ask-guard.ts";
import { execp } from "../exec.ts";
import { NO_TEXT_PLACEHOLDER } from "../lens-review-incomplete.ts";
import { codebaseMemoryProject } from "../reviewer-tree.ts";
import { spawnSpecialist } from "../spawn.ts";
import type { DispatchResult } from "../types.ts";
import {
  type AskSession,
  type AskTurn,
  newAskSession,
  readAskSession,
  writeAskSession,
} from "./ask-session.ts";
import { EXIT } from "./exit-code.ts";
import { isSessionId, lockSession, planSessionDir } from "./plan-session.ts";
import { readAnswer } from "./plan-turn.ts";
import { type VerbContext, type VerbOutcome, parseFlags } from "./verb.ts";

export const ASK_FLAGS = ["--context", "--resume", "--answer", "--json"] as const;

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
    if (id === undefined || answerFile === undefined)
      return {
        error: "ask --resume needs both --resume <session> and --answer <file>",
      };
    if (p.positional.length > 0 || context !== undefined)
      return { error: "ask --resume takes no question or --context" };
    if (!isSessionId(id)) return { error: `"${id}" is not a session id` };
    return { kind: "resume", id, answerFile };
  }
  if (p.positional.length !== 1)
    return { error: "ask needs exactly one non-empty question argument" };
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

function defaultCacheDir(): string {
  const configured = process.env.CBM_CACHE_DIR?.trim();
  if (configured) return configured;
  const xdg = process.env.XDG_CACHE_HOME?.trim();
  return xdg
    ? path.join(xdg, "codebase-memory-mcp")
    : path.join(os.homedir(), ".cache", "codebase-memory-mcp");
}

/** Keep spawn-owned transcripts and temporary state inside the ask session. */
async function withAskSpawnEnv<T>(
  dir: string,
  repoRoot: string,
  body: () => Promise<T>,
): Promise<T> {
  const agentDir = path.join(dir, "agent");
  const tmpDir = path.join(dir, "tmp");
  const cacheDir = process.env.CBM_CACHE_DIR?.trim() || defaultCacheDir();
  await fs.mkdir(tmpDir, { recursive: true });
  const overrides: Record<string, string> = {
    PI_CODING_AGENT_DIR: agentDir,
    PI_AGENT_DIR: agentDir,
    PI_ENSEMBLE_RUNS_DIR: path.join(agentDir, "ensemble-runs"),
    PI_ENSEMBLE_HOST_SPAWN_DIR: path.join(dir, "spawn-slots"),
    TMPDIR: tmpDir,
    TMP: tmpDir,
    TEMP: tmpDir,
    CBM_CACHE_DIR: cacheDir,
    VIPUNE_DATABASE_PATH: path.join(agentDir, "vipune.db"),
    PI_ENSEMBLE_CHILD_CODEMODE: "0",
    [ASK_ROOT_ENV]: repoRoot,
  };
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) saved[key] = process.env[key];
  Object.assign(process.env, overrides);
  try {
    return await body();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function hasCache(root: string, cacheDir: string): Promise<boolean> {
  const project = codebaseMemoryProject(root);
  for (const suffix of [".db", ".db.zst"]) {
    const stat = await fs.stat(path.join(cacheDir, `${project}${suffix}`)).catch(() => undefined);
    if (stat?.isFile()) return true;
  }
  return false;
}

async function mainCheckout(root: string): Promise<string | undefined> {
  try {
    const { stdout } = await execp("git rev-parse --path-format=absolute --git-common-dir", {
      cwd: root,
      timeout: 10_000,
    });
    const common = stdout.trim();
    if (!common || path.basename(common) !== ".git") return undefined;
    const main = path.dirname(common);
    return main === root ? undefined : main;
  } catch {
    return undefined;
  }
}

/** The indexed project for this checkout, or for its main checkout in a worktree. */
export async function codeIndexProject(
  repoRoot: string,
  cacheDir: string = defaultCacheDir(),
): Promise<string | undefined> {
  const root = path.resolve(repoRoot);
  if (await hasCache(root, cacheDir)) return codebaseMemoryProject(root);
  const main = await mainCheckout(root);
  if (main && (await hasCache(main, cacheDir))) return codebaseMemoryProject(main);
  return undefined;
}

function codeIndexNote(project: string): string {
  return [
    `[code index: a codebase-memory cache exists for project "${project}".`,
    `For mcp__codebase_memory__ lookups pass project "${project}".`,
    "The index may not include uncommitted changes; verify important claims against the working tree.]",
  ].join(" ");
}

function historyText(session: AskSession): string {
  if (session.turns.length === 0) return "";
  return `Previous turns in this session:\n${session.turns
    .map((t) => `Turn ${t.turn}\nUser: ${t.question}\nAnswer:\n${t.text}`)
    .join("\n\n")}`;
}

export function askPrompt(
  input: string,
  context: string | undefined,
  session: AskSession,
  project?: string,
): string {
  return [
    "Answer the user's question about the code in your working directory.",
    "You are read-only: shell and codemode are unavailable. Do not create, edit, or delete files, write memory or artifacts, or commit, push, or write to the forge. Forge reads are allowed. Filesystem reads stay inside the working directory.",
    historyText(session),
    context !== undefined ? `Additional context:\n${context}` : "",
    `Current user message:\n${input}`,
    "Reply in Markdown. Cite every repo-relative file path you rely on in backticks.",
    project ? codeIndexNote(project) : "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

function pathCandidate(raw: string): string | undefined {
  const value = raw.trim().replace(/^[<(]+|[)>\],;:.!?]+$/g, "");
  if (
    value === "" ||
    value.startsWith("/") ||
    value.startsWith("~/") ||
    value.startsWith("../") ||
    value.includes(" ") ||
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
  const candidates: string[] = [];
  for (const match of text.matchAll(/`([^`\n]+)`/g)) candidates.push(match[1] ?? "");
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) candidates.push(match[1] ?? "");
  for (const match of text.matchAll(
    /(?<![A-Za-z0-9_./-])(?:\.{0,2}\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+/g,
  ))
    candidates.push(match[0]);
  for (const match of text.matchAll(
    /(?<![A-Za-z0-9_./-])(?:\.{0,2}\/)?[A-Za-z0-9_.-]+\.[A-Za-z][A-Za-z0-9_+-]*(?![A-Za-z0-9_-]|\.[A-Za-z])/g,
  ))
    candidates.push(match[0]);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const p = pathCandidate(candidate);
    if (p !== undefined && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

export function answered(result: DispatchResult): boolean {
  return (
    result.ok === true &&
    result.errorStop === undefined &&
    result.killCause === undefined &&
    result.endedAsDone === undefined &&
    (result.exitCode === undefined || result.exitCode === null || result.exitCode === 0) &&
    // Exit status and stderr are not an answer.  Require a completed assistant
    // turn, rather than accepting a warning as the Markdown response.
    (result.stopReason === "stop" || result.stopReason === "end_turn") &&
    typeof result.usage?.turns === "number" &&
    result.usage.turns > 0 &&
    result.textFromStderr !== true &&
    typeof result.text === "string" &&
    result.text.trim() !== "" &&
    result.text.trim() !== "(no output)" &&
    result.text.trim() !== NO_TEXT_PLACEHOLDER
  );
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

  const dir = await planSessionDir(ctx.repoRoot);
  if (!dir)
    return failure(
      "no-session-dir",
      "no git directory and no PI_ENSEMBLE_PLAN_SESSION_DIR to keep the session in",
    );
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
      result = await withAskSpawnEnv(dir, ctx.repoRoot, () =>
        (seams.spawn ?? spawnSpecialist)(
          {
            role: "explore",
            prompt: askPrompt(input, context ?? promptSession.context, promptSession, project),
            cwd: ctx.repoRoot,
          },
          {
            processGroup: true,
            extraArgs: ["--no-skills"],
            excludeTools: [...ASK_EXCLUDED_TOOLS],
            writeFence: { root: dir, repo: ctx.repoRoot, scratch: dir },
          },
        ),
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
