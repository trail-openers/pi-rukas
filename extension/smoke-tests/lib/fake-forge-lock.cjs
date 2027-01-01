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

const ownerIsAlive = (owner) => {
  const pid = Number(owner.split(":", 1)[0]);
  return Number.isInteger(pid) && pid > 0 && alive(pid);
};

/**
 * Move a path aside and remove it only if it is still the expected owner. If a replacement won the
 * path, put it back with a hard link rather than overwriting a client that acquired the path meanwhile.
 */
const moveOwned = (path, expected) => {
  const moved = `${path}.moved-${process.pid}-${randomUUID()}`;
  try {
    fs.renameSync(path, moved);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return false;
    throw e;
  }
  let ino;
  let token;
  try {
    ino = fs.statSync(moved).ino;
    token = fs.readFileSync(moved, "utf8");
  } catch {}
  if (ino === expected.ino && token === expected.token) {
    discard(moved);
    return true;
  }
  try {
    fs.linkSync(moved, path);
    discard(moved);
  } catch (e) {
    // Another owner won the path. Keep the moved replacement instead of deleting it.
    if (e.code !== "EEXIST" && e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
  }
  return false;
};

/** Serialize canonical-lock operations with a reusable guard slot. */
const acquireGuard = (lock) => {
  const slot = `${lock}.guard-0`;
  for (;;) {
    let owner;
    let ownerIno;
    try {
      ownerIno = fs.statSync(slot).ino;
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
        continue;
      }
    }
    if (owner !== "released" && ownerIsAlive(owner)) {
      pause();
      continue;
    }
    if (!moveOwned(slot, { ino: ownerIno, token: owner })) pause();
  }
};

const releaseGuard = (guard) => moveOwned(guard.slot, guard);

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
    if (owner === "" || ownerIno === undefined || ownerIsAlive(owner)) return;
    // The operation guard excludes every other client's acquisition and release.
    moveOwned(lock, { ino: ownerIno, token: owner });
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
    moveOwned(held.lock, held);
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
