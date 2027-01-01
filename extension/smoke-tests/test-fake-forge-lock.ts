#!/usr/bin/env bun
/**
 * The fake forge lock must not delete a replacement owner's lock while clearing a dead one. It must also
 * treat EPERM from kill(pid, 0) as a live owner: another user's process has not ended.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withForge } from "./lib/fake-forge-lock.cjs";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const DEAD_PID = 4294967200;
const dir = mkdtempSync(path.join(tmpdir(), "fake-forge-lock-"));
const lockModule = path.join(import.meta.dirname, "lib/fake-forge-lock.cjs");
const children: ReturnType<typeof spawn>[] = [];
const wait = (ms: number) => Bun.sleep(ms);
const waitFor = async (predicate: () => boolean, message: string) => {
  const end = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error(message);
    await wait(10);
  }
};
const exited = (child: ReturnType<typeof spawn>) =>
  child.exitCode !== null || child.signalCode !== null;
const start = (source: string, args: string[]) => {
  const script = path.join(dir, `client-${children.length}.cjs`);
  fs.writeFileSync(script, source);
  const child = spawn(process.execPath, [script, ...args], { stdio: "ignore" });
  children.push(child);
  return child;
};
const client = (body: string) => `
  const fs = require("node:fs");
  const { withForge } = require(${JSON.stringify(lockModule)});
  ${body}
`;
const state = (name: string) => {
  const at = path.join(dir, name);
  fs.mkdirSync(at);
  const file = path.join(at, "state.json");
  fs.writeFileSync(file, JSON.stringify({ writer: "before" }));
  fs.writeFileSync(`${file}.lock`, String(DEAD_PID));
  return file;
};
const readState = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as { writer: string };

try {
  // AC1: a replacement cannot acquire while the stale owner is being inspected and cleaned up.
  const file = state("replacement");
  const lock = `${file}.lock`;
  const aRead = path.join(dir, "a-read");
  const allowA = path.join(dir, "allow-a");
  const bEntered = path.join(dir, "b-entered");
  const bGuard = path.join(dir, "b-guard");
  const allowB = path.join(dir, "allow-b");
  const a = start(
    client(`
      const [file, readMarker, allowMarker] = process.argv.slice(2);
      const lock = file + ".lock";
      const originalRead = fs.readFileSync;
      let paused = false;
      fs.readFileSync = (target, options) => {
        const value = originalRead.call(fs, target, options);
        if (target === lock && !paused) {
          paused = true;
          fs.writeFileSync(readMarker, "");
          while (!fs.existsSync(allowMarker))
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }
        return value;
      };
      withForge(file, () => fs.writeFileSync(file, JSON.stringify({ writer: "A" })));
    `),
    [file, aRead, allowA],
  );
  await waitFor(() => fs.existsSync(aRead), "the stale-owner read was not reached");
  const b = start(
    client(`
      const [file, enteredMarker, guardMarker, allowMarker] = process.argv.slice(2);
      const lock = file + ".lock";
      const originalRead = fs.readFileSync;
      fs.readFileSync = (target, options) => {
        const value = originalRead.call(fs, target, options);
        if (String(target).startsWith(lock + ".guard-")) fs.writeFileSync(guardMarker, "");
        return value;
      };
      withForge(file, () => {
        fs.writeFileSync(file, JSON.stringify({ writer: "B" }));
        fs.writeFileSync(enteredMarker, "");
        while (!fs.existsSync(allowMarker))
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      });
    `),
    [file, bEntered, bGuard, allowB],
  );
  await waitFor(
    () => fs.existsSync(bEntered) || fs.existsSync(bGuard),
    "the replacement did not reach a lock decision",
  );
  const acquiredDuringCleanup = fs.existsSync(bEntered);
  fs.writeFileSync(allowA, "");
  fs.writeFileSync(allowB, "");
  await waitFor(() => exited(a) && exited(b), "the replacement clients did not finish");
  assert(!acquiredDuringCleanup, "AC1: a replacement cannot acquire during stale cleanup");
  assert(readState(file).writer === "B", "AC1: the replacement client's state change is kept");
  assert(!fs.existsSync(lock), "AC1: both clients release their locks");

  // AC2: EPERM means the recorded process exists but belongs to another user.
  const epermFile = state("eperm");
  const epermLock = `${epermFile}.lock`;
  const eperm = start(
    client(`
      const [file, deadPid] = process.argv.slice(2);
      const originalKill = process.kill;
      process.kill = (pid, signal) => {
        if (pid === Number(deadPid) && signal === 0)
          throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
        return originalKill(pid, signal);
      };
      withForge(file, () => fs.writeFileSync(file, JSON.stringify({ writer: "unexpected" })));
    `),
    [epermFile, String(DEAD_PID)],
  );
  await wait(150);
  const epermRunning = !exited(eperm);
  const epermOwner = fs.existsSync(epermLock) ? fs.readFileSync(epermLock, "utf8") : "missing";
  assert(epermRunning, "AC2: an EPERM owner keeps the client waiting");
  assert(epermOwner === String(DEAD_PID), "AC2: EPERM does not classify the owner as stale");
  assert(readState(epermFile).writer === "before", "AC2: an EPERM owner cannot edit the state");
  eperm.kill("SIGKILL");
  await waitFor(() => exited(eperm), "the EPERM client did not stop");

  // A genuinely ended owner is still cleared, so the fix does not turn stale locks into a permanent wait.
  const staleFile = state("stale");
  let edited = false;
  withForge(staleFile, () => {
    edited = true;
  });
  assert(edited && !fs.existsSync(`${staleFile}.lock`), "a confirmed ended owner's lock is still removed");

  // Release checks the inode and owner token, so it cannot remove a replacement's lock.
  const releaseFile = state("release");
  const releaseLock = `${releaseFile}.lock`;
  const originalStatSync = fs.statSync;
  let heldIno: number | undefined;
  let replacementIno: number | undefined;
  try {
    withForge(releaseFile, () => {
      heldIno = fs.statSync(releaseLock).ino;
      fs.rmSync(releaseLock);
      fs.writeFileSync(releaseLock, String(process.pid));
      replacementIno = fs.statSync(releaseLock).ino;
      // Force the inode collision that can otherwise make a replacement look like the old owner.
      fs.statSync = ((target: fs.PathLike) => {
        const result = originalStatSync(target);
        if (target === releaseLock && heldIno !== undefined && typeof result.ino === "number")
          result.ino = heldIno;
        return result;
      }) as typeof fs.statSync;
    });
  } finally {
    fs.statSync = originalStatSync;
  }
  assert(
    replacementIno !== undefined && fs.statSync(releaseLock).ino === replacementIno,
    "release removes only the lock owned by the client",
  );
} finally {
  for (const child of children)
    if (!exited(child)) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
}

process.exit(failures());
