/**
 * lib/fake-forge-lock — one fake forge client at a time holds the state file.
 *
 * The handback posts its comment and sets its label at the same time. Two clients that each read, change
 * and write the whole state drop one another's change. The lock file names its owner's pid and a unique
 * token, so a client that was killed while it held the lock does not block the next one. A state directory
 * that is gone ends the client: nothing here waits for ever. The case's own edits between runs take the lock too: a run
 * may leave a client running past its end, and one that read before an edit must not write over it.
 */
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");

const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
const discard = (path) => {
  try {
    fs.rmSync(path, { force: true });
  } catch {}
};

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM means the process exists but belongs to another user; an invalid pid is not a live owner.
    return e.code !== "ESRCH" && e.code !== "ERR_INVALID_ARG_TYPE";
  }
};

/**
 * Serialize canonical-lock operations with append-only guard slots. A slot is published by a hard link,
 * so its owner is complete when it becomes visible. Dead slots are skipped rather than removed: removing
 * one by name could remove a replacement just as removing the canonical lock could.
 */
const acquireGuard = (lock) => {
  for (let index = 0; ; index++) {
    const slot = `${lock}.guard-${index}`;
    let owner;
    try {
      owner = fs.readFileSync(slot, "utf8");
    } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
      const token = `${process.pid}:${randomUUID()}`;
      const mine = `${slot}.${process.pid}.${randomUUID()}`;
      fs.writeFileSync(mine, token);
      try {
        fs.linkSync(mine, slot);
        const ino = fs.statSync(mine).ino;
        discard(mine);
        return { slot, ino, token };
      } catch (e) {
        discard(mine);
        if (e.code !== "EEXIST") throw e;
        index = -1;
        continue;
      }
    }
    if (owner === "released") continue;
    const pid = Number(owner.split(":", 1)[0]);
    if (Number.isInteger(pid) && pid > 0 && !alive(pid)) continue;
    index = -1;
    pause();
  }
};

const releaseGuard = (guard) => {
  const released = `${guard.slot}.released-${process.pid}-${randomUUID()}`;
  try {
    if (fs.statSync(guard.slot).ino !== guard.ino) return;
    if (fs.readFileSync(guard.slot, "utf8") !== guard.token) return;
    // Replace the slot with a tombstone; never make its path available for a new owner.
    fs.writeFileSync(released, "released");
    fs.renameSync(released, guard.slot);
  } catch (e) {
    if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
  } finally {
    discard(released);
  }
};

/** Try to take the canonical lock while the caller holds its operation guard. */
const tryTake = (lock, mine) => {
  for (;;) {
    try {
      fs.linkSync(mine, lock);
      return { lock, ino: fs.statSync(mine).ino };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    let owner = "";
    let ownerIno;
    try {
      ownerIno = fs.statSync(lock).ino;
      owner = fs.readFileSync(lock, "utf8");
    } catch {}
    if (owner === "" || ownerIno === undefined || alive(Number(owner.split(":", 1)[0]))) return;
    try {
      if (fs.statSync(lock).ino !== ownerIno || fs.readFileSync(lock, "utf8") !== owner) continue;
    } catch (e) {
      if (e.code === "ENOENT" || e.code === "ENOTDIR") return;
      throw e;
    }
    // The operation guard excludes every other client's acquisition and release.
    fs.rmSync(lock, { force: true });
  }
};

/** Take the lock and return its path and inode; the caller releases it. */
const take = (file) => {
  const lock = `${file}.lock`;
  const mine = `${lock}.${process.pid}.${randomUUID()}`;
  const token = `${process.pid}:${randomUUID()}`;
  fs.writeFileSync(mine, token);
  try {
    for (;;) {
      const guard = acquireGuard(lock);
      let held;
      try {
        held = tryTake(lock, mine);
      } finally {
        releaseGuard(guard);
      }
      if (held) return { ...held, token };
      pause();
    }
  } finally {
    discard(mine);
  }
};

const release = (held) => {
  const guard = acquireGuard(held.lock);
  try {
    try {
      if (
        fs.statSync(held.lock).ino === held.ino &&
        fs.readFileSync(held.lock, "utf8") === held.token
      )
        fs.rmSync(held.lock, { force: true });
    } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
    }
  } finally {
    releaseGuard(guard);
  }
};

/** A client holds the state until it exits. */
exports.holdForge = (file) => {
  const held = take(file);
  process.on("exit", () => release(held));
};

/** The case edits the state under the same lock, so a client that read before the edit cannot write over it. */
exports.withForge = (file, edit) => {
  const held = take(file);
  try {
    return edit();
  } finally {
    release(held);
  }
};

/** Replace the state in one step: a case reads it without the lock while a client may still be running. */
exports.saveForge = (file, state) => {
  const next = `${file}.${process.pid}.next`;
  fs.writeFileSync(next, JSON.stringify(state));
  fs.renameSync(next, file);
};
