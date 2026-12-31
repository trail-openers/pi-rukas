/**
 * Persistent turns for `pi-rukas-headless ask`.
 *
 * Ask sessions use the same directory and locking rules as planning sessions,
 * but have their own record shape. The working tree is never a session store.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const ASK_SESSION_VERSION = 1 as const;

export interface AskTurn {
  turn: number;
  at: string;
  /** The user's question, or the text supplied by --answer on resume. */
  question: string;
  /** The child's Markdown answer. */
  text: string;
  paths: string[];
}

export interface AskSession {
  v: typeof ASK_SESSION_VERSION;
  id: string;
  createdAt: string;
  updatedAt: string;
  turn: number;
  context?: string;
  turns: AskTurn[];
}

export function newAskSession(context?: string): AskSession {
  const now = new Date().toISOString();
  return {
    v: ASK_SESSION_VERSION,
    id: randomUUID(),
    createdAt: now,
    updatedAt: now,
    turn: 0,
    ...(context !== undefined ? { context } : {}),
    turns: [],
  };
}

const fileOf = (dir: string, id: string) => path.join(dir, `${id}.json`);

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
    const s = JSON.parse(raw) as AskSession;
    const turns = Array.isArray(s.turns)
      ? s.turns.every(
          (t) =>
            t &&
            typeof t.turn === "number" &&
            typeof t.at === "string" &&
            typeof t.question === "string" &&
            typeof t.text === "string" &&
            Array.isArray(t.paths) &&
            t.paths.every((p) => typeof p === "string"),
        )
      : false;
    const ok =
      s.v === ASK_SESSION_VERSION &&
      s.id === id &&
      Number.isInteger(s.turn) &&
      s.turn >= 0 &&
      (s.context === undefined || typeof s.context === "string") &&
      turns;
    return ok ? s : "corrupt";
  } catch {
    return "corrupt";
  }
}

export async function writeAskSession(dir: string, session: AskSession): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const file = fileOf(dir, session.id);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(
    tmp,
    `${JSON.stringify({ ...session, updatedAt: new Date().toISOString() })}\n`,
  );
  await fs.rename(tmp, file);
}
