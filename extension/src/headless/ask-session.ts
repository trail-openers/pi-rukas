/**
 * headless/ask-session — persistence for one read-only question/answer
 * conversation. The record and the Pi child transcript live below the same
 * plan-session root, so a caller can keep both outside a read-only checkout.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { planSessionDir } from "./plan-session.ts";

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

/** Ask uses the same session root as plan; child transcripts carry a suffix. */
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

/** A resumed record must not redirect the child's transcript outside its session root. */
function transcriptPathInside(dir: string, transcriptPath: string): boolean {
  const relative = path.relative(path.resolve(dir), path.resolve(transcriptPath));
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export async function readAskSession(
  dir: string,
  id: string,
): Promise<AskSession | "missing" | "corrupt"> {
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
      typeof session.turn === "number" &&
      typeof session.transcriptPath === "string" &&
      transcriptPathInside(dir, session.transcriptPath) &&
      Array.isArray(session.turns) &&
      session.turns.every(
        (turn) =>
          typeof turn?.question === "string" &&
          typeof turn.answer === "string" &&
          Array.isArray(turn.paths),
      );
    return ok ? session : "corrupt";
  } catch {
    return "corrupt";
  }
}

export async function writeAskSession(dir: string, session: AskSession): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const file = fileOf(dir, session.id);
  const tmp = `${file}.${process.pid}.tmp`;
  session.updatedAt = new Date().toISOString();
  await fs.writeFile(tmp, `${JSON.stringify(session)}\n`);
  await fs.rename(tmp, file);
}
