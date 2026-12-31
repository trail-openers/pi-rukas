/**
 * memory-stats — is the memory actually being used?
 *
 * The operator's condition for keeping memory on is *"as long as it provides
 * value to agents."* That is only a condition if it can be checked, and until
 * now it could not be: nothing in pi-rukas recorded whether an injected
 * memory was read, ignored or contradicted.
 *
 * vipune maintains the answer: `retrieval_count` and `last_retrieved_at` are
 * real columns, kept up to date on every read that does not pass
 * `--no-touch`. `vipune list --json` returns both per row, and `search --json`
 * returns them per hit (upstream randomm/vipune#179, closed) — but no command
 * aggregates a whole project, which is what the operator's condition needs.
 *
 * So this reads the SQLite file directly, **read-only**, and computes the
 * aggregates the CLI will not: rows by status and type, total and max
 * retrievals, the never-retrieved count, median content length, and the newest
 * candidate ids with their types. Per-row `last_retrieved_at` is not among
 * them — the panel is an aggregate view, and the per-row age lives in
 * `vipune list --json`. That direct read is a deliberate and bounded exception
 * to "go through the seam": the seam spawns a binary that does not answer the
 * aggregate question, and opening the database `mode=ro` cannot alter a byte
 * of it.
 *
 * Measured on a live project store: 111 rows (103 active, 2 candidate,
 * 6 superseded), 1186 retrievals, max 31, and only 8 rows never
 * retrieved. The corpus is heavily used — just not by this harness, which
 * contributes none of those reads. That number is the baseline this is meant to
 * move.
 */

import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface MemoryStats {
  project: string;
  rows: number;
  byStatus: Record<string, number>;
  byType: Record<string, number>;
  totalRetrievals: number;
  maxRetrievals: number;
  /** Rows that have never been read. The clearest single signal of dead weight. */
  neverRetrieved: number;
  /** Median content length — the injection-cost driver. */
  medianChars: number;
  /**
   * Newest candidates' ids and types, up to `MAX_LISTED_CANDIDATES`. A candidate
   * reaches no brief until an operator promotes it (#1103), so `/audit` names
   * them by id. Content is deliberately NOT read: it is LLM-derived from
   * untrusted diffs and would reach the PM's context verbatim.
   */
  candidates: Array<{ id: string; type: string }>;
}

/** Candidates listed by `/audit`. The count in `byStatus` covers the rest. */
const MAX_LISTED_CANDIDATES = 10;

/** VIPUNE_DATABASE_PATH selects vipune's store; blank paths are unset, unlike name-valued VIPUNE_PROJECT reads. */
export function defaultDbPath(): string {
  const fromEnv = process.env.VIPUNE_DATABASE_PATH?.trim();
  return fromEnv ? fromEnv : path.join(os.homedir(), ".vipune", "memories.db");
}

/**
 * Read usage statistics for one project.
 *
 * Returns undefined rather than throwing on every failure path — an absent
 * database, an unreadable one, a schema that has moved on. This is an
 * observability helper; it must never be the reason a command fails.
 */
export async function readMemoryStats(
  project: string,
  dbPath = defaultDbPath(),
): Promise<MemoryStats | undefined> {
  if (!existsSync(dbPath)) return undefined;
  let db: { query: (sql: string) => { all: (...p: unknown[]) => unknown[] }; close: () => void };
  try {
    // `bun:sqlite` is available in the runtime this extension targets, but
    // tsconfig declares only node types, so the specifier is held in a variable
    // to keep it out of static module resolution. Opened read-only: this module
    // must be INCAPABLE of mutating the operator's memory, not merely
    // disinclined to.
    const specifier = "bun:sqlite";
    const { Database } = (await import(specifier)) as {
      Database: new (p: string, o: { readonly: boolean }) => typeof db;
    };
    db = new Database(dbPath, { readonly: true });
  } catch {
    return undefined;
  }
  try {
    const rows = db
      .query(
        "select status, type, coalesce(retrieval_count,0) as rc, length(content) as len from memories where project_id = ?",
      )
      .all(project) as Array<{ status: string; type: string; rc: number; len: number }>;
    if (rows.length === 0) return undefined;

    const byStatus: Record<string, number> = {};
    const byType: Record<string, number> = {};
    let total = 0;
    let max = 0;
    let never = 0;
    const lens: number[] = [];
    for (const r of rows) {
      byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
      byType[r.type] = (byType[r.type] ?? 0) + 1;
      total += r.rc;
      if (r.rc > max) max = r.rc;
      if (r.rc === 0) never++;
      lens.push(r.len);
    }
    lens.sort((a, b) => a - b);
    const candidates = db
      .query(
        "select id, type from memories where project_id = ? and status = 'candidate' order by created_at desc limit ?",
      )
      .all(project, MAX_LISTED_CANDIDATES) as MemoryStats["candidates"];
    return {
      project,
      rows: rows.length,
      byStatus,
      byType,
      totalRetrievals: total,
      maxRetrievals: max,
      neverRetrieved: never,
      medianChars: lens[Math.floor(lens.length / 2)] ?? 0,
      candidates,
    };
  } catch {
    return undefined;
  } finally {
    try {
      db.close();
    } catch {
      /* best effort */
    }
  }
}

/** One-screen summary for `/audit`. */
export function renderMemoryStats(s: MemoryStats): string {
  const pct = s.rows > 0 ? Math.round((100 * s.neverRetrieved) / s.rows) : 0;
  const kv = (o: Record<string, number>) =>
    Object.entries(o)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}=${v}`)
      .join(" ");
  return [
    `Memory — ${s.project}`,
    `  rows            ${s.rows}   (${kv(s.byStatus)})`,
    `  types           ${kv(s.byType)}`,
    `  retrievals      ${s.totalRetrievals} total, max ${s.maxRetrievals} on one row`,
    `  never retrieved ${s.neverRetrieved} (${pct}%)`,
    `  median length   ${s.medianChars} chars`,
  ].join("\n");
}
