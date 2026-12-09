/**
 * lean/lock — one run per issue.
 *
 * The engine has no other concurrency control: the step log makes a *resumed* run safe, and nothing makes a
 * *concurrent* one safe — two `runLean` calls on one issue both drive the whole table and both reach `land`.
 *
 * The lock is `<repoRoot>/.pi/lean-state/<issue>.lock`, taken ATOMICALLY WITH ITS OWNER INSIDE: bytes go to a
 * unique temp file in the same directory and are then `link`ed into place, so the moment the lock exists it
 * names the process that created it.
 *
 * The rename is what stealing is for: a stale lock is first renamed to a unique `<lock>.stale-<pid>-<rand>` and
 * only then unlinked, so two stealers that both judged it dead cannot both delete a fresh lock one created.
 *
 * An unparseable or empty lock is NEVER stolen. Only a body parsing as an OWNER IDENTITY (`<host> <pidns>
 * <pid> <starttime>`) whose process `judgeOwner` proves dead may be removed — a lock whose owner cannot be
 * identified is somebody's run. The body is an identity rather than a bare pid for the reason
 * `process-liveness.ts` gives: a pid in a namespace this process cannot see into proves nothing either way.
 */
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { formatIdentity, judgeOwner, parseIdentity, selfIdentity } from "../process-liveness.ts";
import { leanLockFile } from "./state.ts";

/**
 * The lock refusing to be taken.
 *
 * A TYPE, not a message: the headless `work-lean` verb must tell "a live run already holds this issue" (exit
 * 40) from "the engine blew up" (exit 30). EVERY refusal `acquireLock` raises is one of these.
 */
export class LeanLockError extends Error {
  override readonly name = "LeanLockError";
}

/**
 * Take the per-issue lock, or refuse. Returns the release function; the caller MUST call it in a `finally` so a
 * throw mid-drive does not wedge the issue for every later run.
 */
export function acquireLock(repoRoot: string, issue: number): () => void {
  const file = leanLockFile(repoRoot, issue);
  mkdirSync(dirname(file), { recursive: true });
  const own = formatIdentity(selfIdentity());
  // One attempt, then one more after a stale sweep — a second EEXIST means somebody took it in between.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (tryLink(file, own)) return releaser(file, own);
    const body = readLockBody(file);
    if (body === "unreadable") throw new LeanLockError(`lock unreadable: ${file}`);
    if (body !== undefined) {
      // Only a holder this process can PROVE dead may be cleared: `alive`, `foreign` and an unparseable body
      // all mean "somebody's run I cannot judge", so refuse.
      if (judgeOwner(parseIdentity(body), selfIdentity()) !== "dead")
        throw new LeanLockError(`run already in progress (${body}) for issue ${issue}`);
      stealStale(file);
    } else {
      // The path is there but unreadable — a permission or I/O problem, not a stale run.
      throw new LeanLockError(`lock unreadable: ${file}`);
    }
  }
  const racer = readLockBody(file);
  throw new LeanLockError(
    `run already in progress${racer !== undefined && racer !== "unreadable" ? ` (${racer})` : ""} for issue ${issue}`,
  );
}

/**
 * Who holds the issue's lock, without taking it: the owner's identity, `"unreadable"`, or `undefined` when
 * there is no lock or its owner is provably dead (a lock `acquireLock` would clear). A launcher asks this to
 * refuse up front; `acquireLock` stays the authority, so a run that starts in between is still refused there.
 */
export function lockHolder(repoRoot: string, issue: number): string | undefined {
  // One reader with the start path: `judgeLock` is the single judgement a
  // launcher makes, and a second copy of the rule here is a second answer to
  // one question that can drift from the first.
  const verdict = judgeLock(repoRoot, issue);
  switch (verdict.state) {
    case "free":
      return undefined;
    case "unreadable":
      return "unreadable";
    case "stale":
      // A lock `acquireLock` would clear — the caller's answer is "nobody".
      return undefined;
    case "held":
      return verdict.owner;
  }
}

/**
 * The one judgement the start path makes about a lock, and the only place a launcher decides
 * whether a body is somebody's run.
 *
 * `acquireLock` keeps its own copy of the rule because it is the authority and a launcher's read
 * is a courtesy; this is the launcher's, and the two agree because both ask `judgeOwner` the same
 * question of the same bytes. "Dead" is the one answer that clears: a lock whose owner this
 * process can name and cannot find is a corpse the previous run left behind, and a start replaces
 * it naming the pid it found. Every other answer — `alive`, `foreign`, an unreadable or
 * unparseable body — is somebody's run, and refusing over one is the direction the module has
 * always taken.
 */
export type LockVerdict =
  | { state: "free" }
  | { state: "held"; owner: string }
  | { state: "unreadable"; detail: string }
  | { state: "stale"; owner: string };

export function judgeLock(repoRoot: string, issue: number): LockVerdict {
  const body = readLockBody(leanLockFile(repoRoot, issue));
  if (body === undefined) return { state: "free" };
  if (body === "unreadable") return { state: "unreadable", detail: "its bytes could not be read" };
  const holder = judgeOwner(parseIdentity(body), selfIdentity());
  // An unparseable body parses to `undefined`, which `judgeOwner` answers `foreign` for: not an
  // identity, so not a corpse anyone may clear.
  return holder === "dead" ? { state: "stale", owner: body } : { state: "held", owner: body };
}

/**
 * Replace a lock whose owner `judgeOwner` proves dead, from OUTSIDE the engine's own acquire.
 *
 * `acquireLock` does this itself for the lock it is trying to take; a launcher needs the same move
 * because a stale lock is the reason it refused, and leaving it in place would have the engine's
 * acquire sweep the same bytes moments later — two answers, neither of them the one the operator
 * read. It goes through `stealStale`, so the rename-then-unlink race rule holds here exactly as it
 * does inside the acquire path, and a lock a live run took in between survives this call.
 */
export function clearStaleLock(repoRoot: string, issue: number): void {
  const file = leanLockFile(repoRoot, issue);
  // A body this process cannot judge is left exactly where it is: a corpse is an identity with a
  // dead pid, and anything else is somebody's run.
  const verdict = judgeLock(repoRoot, issue);
  if (verdict.state !== "stale") return;
  // The judged bytes, re-read INSIDE the steal. Between the judgement above and
  // the rename below a live run can take the path — and a stealer that renames
  // on the strength of a judgement it made against bytes that are no longer
  // there deletes somebody's live lock. So `stealStale` compares the bytes at
  // the path with what was judged and refuses when they differ, exactly as
  // `stealStale`'s own rename-then-unlink rule refuses a racer's fresh lock.
  stealStale(file, verdict.owner);
}

/**
 * Link a pid-bearing temp file into the lock path. True means we hold it.
 *
 * `link` fails with EEXIST when the target exists; every other errno is a real error, reported as one.
 */
function tryLink(file: string, body: string): boolean {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, body, "utf8");
    try {
      linkSync(tmp, file);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw new LeanLockError(`cannot lock ${file}: ${(err as Error).message}`);
    }
  } finally {
    // Only ever our own file at a path we generated; the lock, if present, is a separate directory entry this
    // unlink cannot touch.
    try {
      unlinkSync(tmp);
    } catch {
      /* nothing to clean; the outcome above already says what happened */
    }
  }
}

/**
 * Move a dead owner's lock out of the way, then remove it. The rename is the race-proof part: exactly one of
 * two concurrent stealers renames a given inode, and the loser finds nothing at the lock path and stops.
 *
 * `expected` makes the move conditional on the bytes still being the ones the
 * caller judged dead. It is read again immediately before the rename and
 * compared, because the judgement was made earlier and against a different read:
 * a lock replaced in between is a LIVE run's lock and this call has no business
 * removing it. A path that vanished is the outcome we want (a racer swept it),
 * and an unreadable one is refused rather than guessed at.
 */
function stealStale(file: string, expected?: string): void {
  if (expected !== undefined) {
    const now = readLockBody(file);
    if (now !== expected) return; // Replaced, unreadable, or gone — none is ours to remove.
  }
  const moved = `${file}.stale-${process.pid}-${randomUUID()}`;
  try {
    renameSync(file, moved);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // ENOENT: another stealer already moved it — the outcome we want.
    if (code !== "ENOENT")
      throw new LeanLockError(`cannot clear the stale lock ${file}: ${(err as Error).message}`);
    return;
  }
  try {
    unlinkSync(moved);
  } catch {
    /* a leftover `.stale-*` file is inert — nothing reads it */
  }
}

/** The release closure: it may only ever delete the lock it wrote. */
function releaser(file: string, own: string): () => void {
  return () => {
    let current: string;
    try {
      current = readFileSync(file, "utf8");
    } catch {
      return;
    }
    // "Still us", not "still this pid" — a recycled pid is what the identity's start time tells apart, and
    // deleting a lock that now names somebody else would release a run that is not ours. Compared against the
    // very bytes we linked.
    if (current.trim() !== own.trim()) return;
    try {
      unlinkSync(file);
    } catch {
      /* best effort — a leftover lock ages out the moment this pid is gone */
    }
  };
}

/**
 * The lock's body verbatim. Two deliberately distinct answers: the trimmed bytes, and `"unreadable"` (path
 * exists but its bytes cannot be read, or are empty). No judgement here.
 */
function readLockBody(file: string): string | "unreadable" | undefined {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    return "unreadable";
  }
  const trimmed = raw.trim();
  if (trimmed === "") return "unreadable";
  return trimmed;
}
