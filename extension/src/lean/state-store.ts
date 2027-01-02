/**
 * lean/state-store — the run's file: where it lives, and the two operations
 * that touch it.
 *
 * `state.ts` says what a run IS (its fields, its states, its validator); this
 * file says where one is kept and how a write survives a crash.
 * The paths are exported from here and re-exported by `state.ts`, so callers keep
 * one import site and the layout of `.pi/lean-state/` is stated once.
 */
import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { formatIdentity, judgeOwner, parseIdentity, selfIdentity } from "../process-liveness.ts";
import { refreshRunRecord } from "./progress-record.ts";
import { type LeanRun, LeanStateError, assertRunFile } from "./state.ts";

/** The directory every run's record lives in, under the repo root. */
export function leanStateDir(repoRoot: string): string {
  return path.join(repoRoot, ".pi", "lean-state");
}

/** The one file that says where issue `issue`'s run stands. */
export function leanStateFile(repoRoot: string, issue: number): string {
  return path.join(leanStateDir(repoRoot), `${issue}.json`);
}

/** Lock file path for a run. One per issue, alongside the state file. */
export function leanLockFile(repoRoot: string, issue: number): string {
  return `${leanStateFile(repoRoot, issue)}.lock`;
}

/** A run as found on disk, or `undefined` when no file exists yet. Throws on garbage.
 * Liveness is refreshed on the read and written back when it changes, so the raw JSON cannot
 * continue to claim a process is alive after the read has proved otherwise. The read, refresh and
 * conditional write share the write lock with saveRun, so a status read cannot write an old run over
 * a newer terminal record. */
export function loadRun(repoRoot: string, issue: number): LeanRun | undefined {
  const file = leanStateFile(repoRoot, issue);
  if (!existsSync(file)) return undefined;
  return withWriteLock(file, () => {
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      throw new LeanStateError(`cannot read ${file}: ${(err as Error).message}`);
    }
    let obj: unknown;
    try {
      obj = JSON.parse(raw);
    } catch (err) {
      throw new LeanStateError(`${file} is not valid JSON: ${(err as Error).message}`);
    }
    const run = assertRunFile(obj, file);
    const refreshed = refreshRunRecord(run);
    if (refreshed !== run) writeRun(file, refreshed);
    return refreshed;
  });
}

/**
 * Persist atomically. A failed write cleans up its tmp file and rethrows: the
 * caller keeps the previous good file and learns the save did not happen,
 * rather than believing a step was durable when it was not.
 *
 * No validation on the write path. `assertRunFile` is the load gate, and the
 * suites that pin it hand `saveRun` a deliberately-invalid record and assert
 * that `loadRun` is the one that refuses it — validating here would fire one
 * call earlier and test the writer instead of the reader. A derived spec a
 * `ready` handler attaches is checked by that same reader on the next load.
 */
export function saveRun(repoRoot: string, run: LeanRun): void {
  const file = leanStateFile(repoRoot, run.issue);
  withWriteLock(file, () => writeRun(file, run));
}

/** Serialize the read/refresh/write sequence as well as ordinary saves. */
function withWriteLock<T>(file: string, write: () => T): T {
  const release = acquireWriteLock(file);
  try {
    return write();
  } finally {
    release();
  }
}

const writeLockWait = new Int32Array(new SharedArrayBuffer(4));
const WRITE_LOCK_TIMEOUT_MS = 5_000;

function acquireWriteLock(file: string): () => void {
  mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.write-lock`;
  const own = formatIdentity(selfIdentity());
  const deadline = Date.now() + WRITE_LOCK_TIMEOUT_MS;
  for (;;) {
    if (tryWriteLock(lock, own)) return () => releaseWriteLock(lock, own);
    const body = readWriteLockBody(lock);
    if (body === undefined) continue;
    if (body === "unreadable")
      throw new LeanStateError(`cannot write ${file}: write lock is unreadable`);
    const holder = parseIdentity(body);
    if (holder === undefined)
      throw new LeanStateError(`cannot write ${file}: write lock is unreadable`);
    if (judgeOwner(holder, selfIdentity()) === "dead") {
      stealWriteLock(lock, body);
      if (Date.now() >= deadline)
        throw new LeanStateError(`cannot write ${file}: write lock is still held`);
      Atomics.wait(writeLockWait, 0, 0, 1);
      continue;
    }
    if (Date.now() >= deadline)
      throw new LeanStateError(`cannot write ${file}: write lock is still held`);
    Atomics.wait(writeLockWait, 0, 0, 1);
  }
}

function tryWriteLock(lock: string, own: string): boolean {
  const tmp = `${lock}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, own, "utf8");
    try {
      linkSync(tmp, lock);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw err;
    }
  } finally {
    rmSync(tmp, { force: true });
  }
}

function readWriteLockBody(lock: string): string | "unreadable" | undefined {
  try {
    const body = readFileSync(lock, "utf8").trim();
    return body === "" ? "unreadable" : body;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    return "unreadable";
  }
}

/**
 * Claim a dead writer's lock with a fixed hard link, then remove only that
 * inode. The fixed claim elects one stealer; unlike rename-by-path, it cannot
 * move a replacement lock installed by another writer.
 */
export function stealWriteLock(lock: string, expected: string): void {
  const claim = `${lock}.steal-claim`;
  let claimed = false;
  try {
    linkSync(lock, claim);
    claimed = true;
    let body: string | undefined;
    try {
      body = readFileSync(claim, "utf8").trim();
    } catch {
      return;
    }
    if (body !== expected.trim()) return;
    const lockStat = statSync(lock);
    const claimStat = statSync(claim);
    if (lockStat.dev !== claimStat.dev || lockStat.ino !== claimStat.ino) return;
    if (readFileSync(lock, "utf8").trim() !== expected.trim()) return;
    rmSync(lock);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EEXIST") return;
    throw err;
  } finally {
    if (claimed) rmSync(claim, { force: true });
  }
}

/** Release only the lock inode this writer claimed, never a replacement's lock. */
function releaseWriteLock(lock: string, own: string): void {
  const claimed = `${lock}.release-${process.pid}-${randomUUID()}`;
  try {
    renameSync(lock, claimed);
  } catch {
    return;
  }
  let current: string | undefined;
  try {
    current = readFileSync(claimed, "utf8").trim();
  } catch {
    current = undefined;
  }
  if (current === own.trim()) {
    rmSync(claimed, { force: true });
    return;
  }
  try {
    if (current !== undefined) linkSync(claimed, lock);
    rmSync(claimed, { force: true });
  } catch {
    /* a competing writer kept the path; the stale claim is inert */
  }
}

function writeRun(file: string, run: LeanRun): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(run, null, 2)}\n`, "utf8");
    renameSync(tmp, file);
  } catch (err) {
    // Only ever our own file, at a path we generated, and `renameSync` either
    // fully replaced the target or did not run — so removing it cannot destroy
    // durable state.
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* the tmp file is left behind; the caller already has the real error */
    }
    throw err;
  }
}
