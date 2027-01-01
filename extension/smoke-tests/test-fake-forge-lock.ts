#!/usr/bin/env bun
/**
 * The fake forge lock must not delete a replacement owner's lock while clearing a dead one. It must also
 * treat EPERM from kill(pid, 0) as a live owner: another user's process has not ended.
 */
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withForge } from "./lib/fake-forge-lock.cjs";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const DEAD_PID = 4294967200;
const dir = mkdtempSync(path.join(tmpdir(), "fake-forge-lock-"));
const file = path.join(dir, "state.json");
const lock = `${file}.lock`;
const originalRead = fs.readFileSync;
const originalLink = fs.linkSync;
const originalRename = fs.renameSync;
const originalKill = process.kill;

try {
  // AC1: the stale owner is read, then a live replacement takes the path before cleanup.
  fs.writeFileSync(file, JSON.stringify({ owner: "before" }));
  fs.writeFileSync(lock, String(DEAD_PID));
  let replaced = false;
  fs.readFileSync = ((target: string, options: string) => {
    if (target === lock && !replaced) {
      const owner = originalRead(target, options) as string;
      replaced = true;
      fs.unlinkSync(lock);
      fs.writeFileSync(lock, String(process.pid));
      fs.writeFileSync(file, JSON.stringify({ owner: "replacement" }));
      return owner;
    }
    return originalRead(target, options);
  }) as typeof fs.readFileSync;
  let links = 0;
  fs.linkSync = ((from: string, to: string) => {
    links++;
    if (links > 1 && from === `${lock}.${process.pid}` && fs.existsSync(lock))
      throw Object.assign(new Error("replacement still holds the lock"), { code: "STOP" });
    return originalLink(from, to);
  }) as typeof fs.linkSync;
  let stopped = false;
  try {
    withForge(file, () => fs.writeFileSync(file, JSON.stringify({ owner: "stale-client" })));
  } catch (error) {
    stopped = (error as NodeJS.ErrnoException).code === "STOP";
  }
  const replacementOwner = fs.existsSync(lock) ? fs.readFileSync(lock, "utf8") : "missing";
  const replacementState = JSON.parse(fs.readFileSync(file, "utf8")) as { owner: string };
  assert(stopped && replaced, "AC1: the replacement window was exercised");
  assert(replacementOwner === String(process.pid), "AC1: the replacement client's lock survives");
  assert(
    replacementState.owner === "replacement",
    "AC1: the replacement client's state change is kept",
  );
  fs.readFileSync = originalRead;
  fs.linkSync = originalLink;

  // AC2: EPERM means the recorded process exists but belongs to another user.
  fs.rmSync(lock, { force: true });
  fs.writeFileSync(file, JSON.stringify({ owner: "before" }));
  fs.writeFileSync(lock, String(DEAD_PID));
  let probes = 0;
  process.kill = ((pid: number, signal?: number) => {
    if (pid === DEAD_PID && signal === 0) {
      probes++;
      throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
    }
    return originalKill(pid, signal);
  }) as typeof process.kill;
  links = 0;
  fs.linkSync = ((from: string, to: string) => {
    links++;
    if (links === 2 && fs.existsSync(lock))
      throw Object.assign(new Error("owner still holds the lock"), { code: "STOP" });
    return originalLink(from, to);
  }) as typeof fs.linkSync;
  stopped = false;
  try {
    withForge(file, () => fs.writeFileSync(file, JSON.stringify({ owner: "stale-client" })));
  } catch (error) {
    stopped = (error as NodeJS.ErrnoException).code === "STOP";
  }
  const epermOwner = fs.existsSync(lock) ? fs.readFileSync(lock, "utf8") : "missing";
  const epermState = JSON.parse(fs.readFileSync(file, "utf8")) as { owner: string };
  assert(stopped && probes === 1, "AC2: the EPERM probe was exercised");
  assert(epermOwner === String(DEAD_PID), "AC2: EPERM does not classify the owner as stale");
  assert(epermState.owner === "before", "AC2: the lock is not removed for an EPERM owner");

  // A genuinely ended owner is still cleared, so the fix does not turn stale locks into a permanent wait.
  fs.linkSync = originalLink;
  process.kill = originalKill;
  fs.rmSync(lock, { force: true });
  fs.writeFileSync(lock, String(DEAD_PID));
  let edited = false;
  withForge(file, () => {
    edited = true;
  });
  assert(edited && !fs.existsSync(lock), "a confirmed ended owner's lock is still removed");

  // AC1: a third client may take the path while a replacement is being put back. Restoring with
  // rename would overwrite that third client's lock; a hard-link restore must not replace it.
  fs.rmSync(lock, { force: true });
  fs.writeFileSync(lock, String(DEAD_PID));
  let moved = "";
  let otherIno: number | undefined;
  const injectOther = () => {
    if (otherIno === undefined) {
      fs.writeFileSync(lock, String(process.pid));
      otherIno = fs.statSync(lock).ino;
    }
  };
  fs.renameSync = ((from: string, to: string) => {
    if (from === lock && moved === "") {
      fs.unlinkSync(lock);
      fs.writeFileSync(lock, String(process.pid));
      const result = originalRename(from, to);
      moved = to;
      return result;
    }
    if (from === moved && to === lock) injectOther();
    return originalRename(from, to);
  }) as typeof fs.renameSync;
  links = 0;
  fs.linkSync = ((from: string, to: string) => {
    if (from === moved && to === lock) injectOther();
    links++;
    if (links > 1 && from === `${lock}.${process.pid}` && fs.existsSync(lock))
      throw Object.assign(new Error("other owner still holds the lock"), { code: "STOP" });
    return originalLink(from, to);
  }) as typeof fs.linkSync;
  stopped = false;
  try {
    withForge(file, () => fs.writeFileSync(file, JSON.stringify({ owner: "stale-client" })));
  } catch (error) {
    stopped = (error as NodeJS.ErrnoException).code === "STOP";
  }
  fs.renameSync = originalRename;
  fs.linkSync = originalLink;
  assert(stopped && otherIno !== undefined, "AC1: the restoration window was exercised");
  assert(
    otherIno !== undefined && fs.statSync(lock).ino === otherIno,
    "AC1: restoring a replacement cannot overwrite another client's lock",
  );
} finally {
  fs.readFileSync = originalRead;
  fs.linkSync = originalLink;
  fs.renameSync = originalRename;
  process.kill = originalKill;
  rmSync(dir, { recursive: true, force: true });
}

process.exit(failures());
