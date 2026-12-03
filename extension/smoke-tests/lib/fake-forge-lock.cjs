/**
 * lib/fake-forge-lock — one fake forge client at a time holds the state file.
 *
 * The handback posts its comment and sets its label at the same time. Two clients that each read, change
 * and write the whole state drop one another's change. The lock file names its owner's pid, so a client
 * that was killed while it held the lock does not block the next one. A state directory that is gone
 * ends the client: nothing here waits for ever.
 */
const fs = require("node:fs");

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

exports.holdForge = (file) => {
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
    try {
      owner = fs.readFileSync(lock, "utf8");
    } catch {}
    if (owner !== "" && !alive(Number(owner))) fs.rmSync(lock, { force: true });
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
  fs.rmSync(mine, { force: true });
  process.on("exit", () => fs.rmSync(lock, { force: true }));
};
