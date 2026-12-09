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
  // ── 6. the TOCTOU: the judgement is re-checked before anything is deleted ─
  // A live run takes the lock after the sweep judged it dead. Whatever the sweep
  // does with its OWN claim, it must never remove what is at the lock path now,
  // because that file is a live run's and no judgement covers it. The shape this
  // case kills is judge-then-delete: judge the bytes, then `unlink` the path, so
  // a lock that appeared in between is gone — the exact incident that made a
  // swept lock the reason a live run lost its issue.
  put(deadBody);
  assert(judgeLock(repo, 7).state === "stale", "6: judged stale first");
  const judged = readFileSync(lock, "utf8").trim();
  const racerMoved = `${lock}.stale-by-another-stealer`;
  renameSync(lock, racerMoved); // a competing stealer claims the corpse's inode
  put(judged); // the same bytes back at the path — a path-read still "matches"
  clearStaleLock(repo, 7);
  // The file the sweep claimed for itself is the ONE file it may remove, and it
  // may remove it only because its bytes are the ones it judged. Here the sweep
  // never even had the corpse's inode — a competitor holds it — so the sweep
  // removes NOTHING and every byte on disk is still readable. That is the whole
  // of "steal only what you judged": the judgement is re-checked against the
  // bytes of the thing being deleted, at the moment of deletion, and not carried
  // over from an earlier read of a path another process can write at any time.
  let racerStillThere = false;
  try {
    racerStillThere = readFileSync(racerMoved, "utf8").trim() === judged;
  } catch {
    racerStillThere = false;
  }
  let pathStillThere = false;
  try {
    pathStillThere = readFileSync(lock, "utf8").trim() === judged;
  } catch {
    pathStillThere = false;
  }
  // The competitor holds the corpse's inode and left the corpse's OWN bytes at
  // the path, so the sweep has a legitimate claim on exactly one of the two and
  // on nothing else. Which one it removes is its own business (rename-then-unlink
  // makes either outcome safe); what it must never do is reach past the bytes it
  // judged — the next case pins that, with a live lock at the path.
  // The discriminator is HOW MANY bytes disappeared, and which. The live case
  // below is the one that tells an implementation with the re-read from one
  // without: here both copies carry the judged bytes, so any single removal is
  // legitimate, and the assertion is only that the sweep never removed BOTH
  // (which is what an unclaimed delete by path does when it aims at the path).
  assert(
    racerStillThere !== pathStillThere,
    "6: the sweep removed the judged bytes and only those — exactly one copy gone",
  );
  // WHICH copy is the claim's. The sweep's claim is the file its own `rename`
  // produced; the competitor's file is not the sweep's to touch. An
  // implementation that deletes what the PATH held rather than what it CLAIMED
  // removes the competitor's copy and leaves its own — so the competitor's bytes
  // must still be readable and the path must be the emptied one.
  assert(
    racerStillThere && !pathStillThere,
    "6: the sweep deleted only the file IT claimed, not the competitor's",
  );
  // ── 6b. the live lock the re-read exists to save ────────────────────
  // The incident in its plainest shape, and the case that tells an
  // implementation with the re-read from one without it. The sweep judges the
  // corpse stale; in the window between that judgement and its own `rename`, a
  // LIVE run takes the path. The sweep's rename then moves the live run's file —
  // a different inode, carrying different bytes — and the only thing that can
  // stop the delete is comparing the claimed file's bytes against the bytes that
  // were judged. An implementation that trusts the earlier judgement of the PATH
  // unlinks the live run's lock here, and the run loses its issue while still
  // running: the exact failure that made a swept lock the reason a live run
  // could not be killed, nor restarted, nor accounted for.
  //
  // `clearStaleLock` is synchronous, so no timer can land in that window; the
  // race is opened through the seam's own `afterJudge` hook, which the sweep
  // calls at the point a competitor would — after it read the bytes, before it
  // claimed the inode.
  rmSync(lock, { force: true });
  rmSync(racerMoved, { force: true });
  put(deadBody); // the corpse the sweep will judge
  clearStaleLock(repo, 7, (f) => {
    // The live run wins the path at the instant a competitor would win it.
    rmSync(f, { force: true });
    writeFileSync(f, aliveBody, "utf8");
  });
  let liveReadable = false;
  try {
    liveReadable = readFileSync(lock, "utf8").trim() === aliveBody;
  } catch {
    liveReadable = false;
  }
  assert(
    liveReadable,
    "6b: a lock a live run took between the judge and the steal SURVIVES the sweep",
  );
  // And a corpse the sweep genuinely judges, alone at the path, IS removable:
  // the refusal above is about the bytes, not an amnesty for stale locks.
  rmSync(lock, { force: true });
  rmSync(racerMoved, { force: true });
  put(judged);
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
