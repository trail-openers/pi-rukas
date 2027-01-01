/**
 * headless/ask-session — persistence for one read-only question/answer
 * conversation. The record and the Pi child transcript live below the same
 * plan-session root, so a caller can keep both outside a read-only checkout.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isInside, safeResolve } from "../write-fence-path.ts";
import { isSessionId, planSessionDir } from "./plan-session.ts";

export const ASK_SESSION_VERSION = 1 as const;

export interface AskTurn {
  question: string;
  context?: string;
  answer: string;
  paths: string[];
}

export interface AskSession {
  v: typeof ASK_SESSION_VERSION;
  id: string;
  createdAt: string;
  updatedAt: string;
  turn: number;
  transcriptPath: string;
  /** A child attempt not yet committed to the JSON history. */
  pending?: { transcriptPath: string; turn: number };
  turns: AskTurn[];
}

/** Ask uses the same session root as plan, but never an override inside the checkout. */
export async function askSessionDir(repoRoot: string): Promise<string | undefined> {
  const override = process.env.PI_ENSEMBLE_PLAN_SESSION_DIR?.trim();
  const dir = await planSessionDir(repoRoot);
  if (override && dir !== undefined) {
    const root = safeResolve(repoRoot);
    const resolved = safeResolve(dir);
    if (root !== undefined && resolved !== undefined && isInside(resolved, root)) return undefined;
  }
  return dir;
}

export function newAskSession(dir: string): AskSession {
  const now = new Date().toISOString();
  const id = randomUUID();
  return {
    v: ASK_SESSION_VERSION,
    id,
    createdAt: now,
    updatedAt: now,
    turn: 0,
    transcriptPath: path.join(dir, `${id}.child.json`),
    turns: [],
  };
}

const fileOf = (dir: string, id: string) => path.join(dir, `${id}.json`);

/** A resumed record must not redirect the child's transcript outside its session root. */
function transcriptPathInside(dir: string, transcriptPath: string): boolean {
  const root = safeResolve(path.resolve(dir));
  const target = safeResolve(path.resolve(transcriptPath));
  return root !== undefined && target !== undefined && target !== root && isInside(target, root);
}

export async function readAskSession(
  dir: string,
  id: string,
): Promise<AskSession | "missing" | "corrupt"> {
  if (!isSessionId(id)) return "missing";
  const file = fileOf(dir, id);
  const root = safeResolve(path.resolve(dir));
  const resolvedFile = safeResolve(path.resolve(file));
  if (root === undefined || resolvedFile === undefined || !isInside(resolvedFile, root))
    return "corrupt";
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "corrupt";
  }
  try {
    const session = JSON.parse(raw) as AskSession;
    const pending = session.pending;
    const pendingOk =
      pending === undefined ||
      (typeof pending === "object" &&
        pending !== null &&
        typeof pending.transcriptPath === "string" &&
        transcriptPathInside(dir, pending.transcriptPath) &&
        pending.turn === session.turn + 1);
    const ok =
      session.v === ASK_SESSION_VERSION &&
      session.id === id &&
      Number.isInteger(session.turn) &&
      session.turn >= 0 &&
      typeof session.createdAt === "string" &&
      typeof session.updatedAt === "string" &&
      typeof session.transcriptPath === "string" &&
      transcriptPathInside(dir, session.transcriptPath) &&
      pendingOk &&
      Array.isArray(session.turns) &&
      session.turn === session.turns.length &&
      session.turns.every(
        (turn) =>
          typeof turn?.question === "string" &&
          typeof turn.answer === "string" &&
          Array.isArray(turn.paths) &&
          turn.paths.every((p) => typeof p === "string") &&
          (turn.context === undefined || typeof turn.context === "string"),
      );
    return ok ? session : "corrupt";
  } catch {
    return "corrupt";
  }
}

export async function writeAskSession(dir: string, session: AskSession): Promise<void> {
  if (!isSessionId(session.id)) throw new Error("invalid ask session id");
  if (!transcriptPathInside(dir, session.transcriptPath))
    throw new Error("ask transcript path escapes the session directory");
  if (session.pending !== undefined && !transcriptPathInside(dir, session.pending.transcriptPath))
    throw new Error("ask pending transcript path escapes the session directory");
  await fs.mkdir(dir, { recursive: true });
  const file = fileOf(dir, session.id);
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  session.updatedAt = new Date().toISOString();
  await fs.writeFile(tmp, `${JSON.stringify(session)}\n`, { flag: "wx" });
  await fs.rename(tmp, file);
}
