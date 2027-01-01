/**
 * Persistent turns for `pi-rukas-headless ask`.
 *
 * Ask sessions use plan's directory and lock when it is writable, with a
 * temporary fallback for read-only checkouts, but have their own record shape:
 * a plan record is not an ask record and must never be resumed as one.
 */
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { planSessionDir } from "./plan-session.ts";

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

async function writableSessionDir(dir: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dir);
    if (!stat.isDirectory()) return false;
    await fs.access(dir, constants.W_OK);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }
  try {
    await fs.mkdir(dir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ask keeps plan's session location when it is writable. A read-only checkout
 * cannot hold plan's default directory under `.git`, so use the same temporary
 * session root outside the checkout instead; an explicit absolute override is
 * always honoured.
 */
export async function askSessionDir(repoRoot: string): Promise<string | undefined> {
  const dir = await planSessionDir(repoRoot);
  if (!dir) return undefined;
  const override = process.env.PI_ENSEMBLE_PLAN_SESSION_DIR?.trim();
  if (override && path.isAbsolute(override)) return dir;
  return (await writableSessionDir(dir)) ? dir : path.join(os.tmpdir(), "pi-plan-sessions");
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
