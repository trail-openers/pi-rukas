/** Persistence for one read-only headless Q&A conversation. */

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
  turns: AskTurn[];
}

/** Ask and plan deliberately share their session root and environment override. */
export async function askSessionDir(repoRoot: string): Promise<string | undefined> {
  return planSessionDir(repoRoot);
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

function transcriptInside(dir: string, transcriptPath: string): boolean {
  const root = safeResolve(path.resolve(dir));
  const target = safeResolve(path.resolve(transcriptPath));
  return root !== undefined && target !== undefined && target !== root && isInside(target, root);
}

export async function readAskSession(
  dir: string,
  id: string,
): Promise<AskSession | "missing" | "corrupt"> {
  if (!isSessionId(id)) return "missing";
  let raw: string;
  try {
    raw = await fs.readFile(fileOf(dir, id), "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "corrupt";
  }
  try {
    const session = JSON.parse(raw) as AskSession;
    const ok =
      session.v === ASK_SESSION_VERSION &&
      session.id === id &&
      Number.isInteger(session.turn) &&
      session.turn >= 0 &&
      typeof session.transcriptPath === "string" &&
      transcriptInside(dir, session.transcriptPath) &&
      Array.isArray(session.turns) &&
      session.turns.every(
        (turn) =>
          typeof turn?.question === "string" &&
          typeof turn.answer === "string" &&
          (turn.context === undefined || typeof turn.context === "string") &&
          Array.isArray(turn.paths) &&
          turn.paths.every((p) => typeof p === "string"),
      );
    return ok ? session : "corrupt";
  } catch {
    return "corrupt";
  }
}

export async function writeAskSession(dir: string, session: AskSession): Promise<void> {
  if (!isSessionId(session.id)) throw new Error("invalid ask session id");
  if (!transcriptInside(dir, session.transcriptPath))
    throw new Error("ask transcript path escapes the session directory");
  await fs.mkdir(dir, { recursive: true });
  const file = fileOf(dir, session.id);
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  session.updatedAt = new Date().toISOString();
  await fs.writeFile(tmp, `${JSON.stringify(session)}\n`, { flag: "wx" });
  await fs.rename(tmp, file);
}
