/**
 * lib/fake-forge-lock — one fake forge client at a time holds the state file.
 *
 * The handback posts its comment and sets its label at the same time. Two clients that each read, change
 * and write the whole state drop one another's change. The lock file names its owner's pid, so a client
 * that was killed while it held the lock does not block the next one. A state directory that is gone
 * ends the client: nothing here waits for ever. The case's own edits between runs take the lock too: a run
 * may leave a client running past its end, and one that read before an edit must not write over it.
 */
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM means the process exists but belongs to another user.
    return e.code === "EPERM";
  }
};

/** Claim a dead owner's lock by renaming it, so a replacement cannot be deleted by path. */
const stealStale = (lock, expected, expectedIno) => {
  const moved = `${lock}.stale-${process.pid}-${randomUUID()}`;
  try {
    fs.renameSync(lock, moved);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return;
    throw e;
  }
  let claimed;
  let claimedIno;
  try {
    claimedIno = fs.statSync(moved).ino;
    claimed = fs.readFileSync(moved, "utf8");
  } catch {}
  if (claimed !== expected || (expectedIno !== undefined && claimedIno !== expectedIno)) {
    // The rename claimed a replacement, not the owner that was judged dead. Put it back without
    // overwriting a client that won the path while the claim was being checked.
    try {
      fs.linkSync(moved, lock);
      try {
        fs.unlinkSync(moved);
      } catch {}
    } catch (e) {
      if (e.code !== "EEXIST" && e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
    }
    return;
  }
  try {
    fs.unlinkSync(moved);
  } catch {}
};

/** Take the lock and return its path; the caller releases it. */
const take = (file) => {
  const lock = `${file}.lock`;
  const mine = `${lock}.${process.pid}`;
  fs.writeFileSync(mine, String(process.pid));
  for (;;) {
    try {
      fs.linkSync(mine, lock);
      break;
    } catch (e) {
      // ENOENT: the case has removed its directory, so this client has nobody left to answer.
      if (e.code !== "EEXIST") throw e;
    }
    let owner = "";
    let ownerIno;
    try {
      ownerIno = fs.statSync(lock).ino;
      owner = fs.readFileSync(lock, "utf8");
    } catch {}
    if (owner !== "" && !alive(Number(owner))) stealStale(lock, owner, ownerIno);
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
  fs.rmSync(mine, { force: true });
  return lock;
};

/** A client holds the state until it exits. */
exports.holdForge = (file) => {
  const lock = take(file);
  process.on("exit", () => fs.rmSync(lock, { force: true }));
};

/** The case edits the state under the same lock, so a client that read before the edit cannot write over it. */
exports.withForge = (file, edit) => {
  const lock = take(file);
  try {
    return edit();
  } finally {
    fs.rmSync(lock, { force: true });
  }
};

/** Replace the state in one step: a case reads it without the lock while a client may still be running. */
exports.saveForge = (file, state) => {
  const next = `${file}.${process.pid}.next`;
  fs.writeFileSync(next, JSON.stringify(state));
  fs.renameSync(next, file);
};
