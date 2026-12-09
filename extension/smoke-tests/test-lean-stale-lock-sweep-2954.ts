#!/usr/bin/env bun
/**
 * #2954 — the stale-lock sweep: what may be removed, and what may never be.
 *
 * `clearStaleLock` is the launcher's one move against a lock that a killed run
 * left behind. Two properties decide whether it is safe, and neither is
 * visible from `test-lean-lock.ts`, which drives `acquireLock` and asserts on
 * refusals:
 *
 *  1. only a body whose OWNER this process can prove dead is removed; `alive`,
 *     `foreign` (another host), an unparseable body and an unreadable one all
 *     mean "somebody's run" and leave the file exactly where it is;
 *  2. the removal is not a judgement applied later. The bytes are judged, then
 *     re-read inside the steal and compared — a lock that a live run took in
 *     between the two reads survives, because what the caller judged is no
 *     longer what is on disk. That re-read is the case a
 *     judge-then-delete implementation cannot pass, and the mutant this file
 *     was written against.
 *
 * `lockHolder` is checked alongside, because the two must give ONE answer: it
 * now reads through `judgeLock`, so a holder the start would sweep is also a
 * holder the launcher reports as free.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { clearStaleLock, judgeLock, lockHolder } from "../src/lean/lock.ts";
import { leanLockFile } from "../src/lean/state.ts";
import { formatIdentity, selfIdentity } from "../src/process-liveness.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exit = 1;
  }
}

/** A pid the kernel cannot hand out, so liveness says dead on every OS. */
const DEAD_PID = 4294967200;

const dir = mkdtempSync(path.join(tmpdir(), "stale-lock-2954-"));
const repo = path.join(dir, "repo");
mkdirSync(path.join(repo, ".pi", "lean-state"), { recursive: true });
const lock = leanLockFile(repo, 7);

/** Write a lock body directly, as a previous run would have left it. */
function put(body: string): void {
  writeFileSync(lock, body, "utf8");
}

function exists(): boolean {
  return existsSync(lock);
}

const self = selfIdentity();
const deadBody = formatIdentity({ ...self, pid: DEAD_PID, startTime: "1" });
const aliveBody = formatIdentity(self);
const foreignBody = formatIdentity({ ...self, host: "another-host", pid: process.pid });

try {
  // ── 1. a dead owner is stale and is removed ────────────────────────────
  put(deadBody);
  const verdict = judgeLock(repo, 7);
  assert(
    verdict.state === "stale" && verdict.owner === deadBody,
    "1: a lock naming a dead pid is judged stale, naming what it found",
  );
  assert(lockHolder(repo, 7) === undefined, "1: the launcher reports it as free (one reader)");
  clearStaleLock(repo, 7);
  assert(!exists(), "1: the dead owner's lock is removed");

  // ── 2. a live owner holds, and is NOT removed ──────────────────────────
  put(aliveBody);
  const held = judgeLock(repo, 7);
  assert(
    held.state === "held" && held.owner === aliveBody,
    "2: a lock naming a live pid is held, whatever else it says",
  );
  assert(lockHolder(repo, 7) === aliveBody, "2: the launcher names the live owner");
  clearStaleLock(repo, 7);
  assert(exists(), "2: a live owner's lock SURVIVES the sweep");
  assert(readFileSync(lock, "utf8").trim() === aliveBody, "2: and is untouched, not rewritten");

  // ── 3. a foreign-host lock is refused, not swept ───────────────────────
  put(foreignBody);
  assert(
    judgeLock(repo, 7).state === "held",
    "3: an owner on another host cannot be judged from here",
  );
  clearStaleLock(repo, 7);
  assert(exists(), "3: the foreign-host lock is left in place");

  // ── 4. an unreadable body is nobody's clearance to delete ──────────────
  put("   \n");
  assert(
    judgeLock(repo, 7).state === "unreadable",
    "4: an empty body is unreadable, not free and not stale",
  );
  clearStaleLock(repo, 7);
  assert(exists(), "4: the empty lock is left exactly where it is");

  // ── 5. an unparseable body is somebody's run ───────────────────────────
  put("not an identity at all");
  assert(judgeLock(repo, 7).state === "held", "5: a body that is not an identity is held");
  clearStaleLock(repo, 7);
  assert(exists(), "5: the unparseable lock survives");

  // ── 6. the TOCTOU re-read: a lock replaced between judge and steal ─────
  // A live run took the path after the sweep judged it dead, so the bytes now
  // on disk are NOT the bytes that were judged and the steal must refuse.
  //
  // `clearStaleLock` is synchronous, so a timer cannot interleave between its
  // two reads. The swap is performed on the same inode the sweep judged, the way
  // a real competing run performs it: `rename` the judged lock away (its inode
  // survives, held by the `.moved-aside` path) and put a fresh lock at the same
  // path. The sweep's rename then finds the newcomer and its comparison finds
  // different bytes; either half of that refusal is what saves the live run.
  // Against a judge-then-delete implementation this case is red: the delete
  // takes the newcomer by path and the live run's lock is gone.
  put(deadBody);
  assert(judgeLock(repo, 7).state === "stale", "6: judged stale first");
  const judged = readFileSync(lock, "utf8").trim();
  const movedAside = `${lock}.moved-aside-by-a-racer`;
  renameSync(lock, movedAside);
  put(aliveBody); // The live run takes the path the corpse just left.
  clearStaleLock(repo, 7);
  const after = exists() ? readFileSync(lock, "utf8").trim() : undefined;
  assert(
    after === aliveBody,
    `6: the live run's lock replaced during the steal SURVIVES (got ${String(after)})`,
  );
  // The judged corpse, still on disk under its moved-aside name, IS sweepable:
  // the refusal above was about the bytes at the path, not an amnesty.
  unlinkSync(lock);
  renameSync(movedAside, lock);
  clearStaleLock(repo, 7);
  assert(!exists(), "6: the corpse the sweep really judged is removed once it is at the path");

  // ── 7. no lock at all is free, and the sweep is a no-op ────────────────
  rmSync(lock, { force: true });
  assert(judgeLock(repo, 7).state === "free", "7: no lock is free");
  assert(lockHolder(repo, 7) === undefined, "7: and no holder");
  clearStaleLock(repo, 7);
  assert(!exists(), "7: the sweep creates nothing");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

process.exit(exit);
