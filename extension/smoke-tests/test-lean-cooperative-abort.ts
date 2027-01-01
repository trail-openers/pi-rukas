#!/usr/bin/env bun
/** Lean's cooperative abort reaches a real child without signalling its group. */
import "./lib/cancel-prompts.ts";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import { execp } from "../src/exec.ts";
import { spawnSpecialist } from "../src/spawn.ts";

let failures = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    failures++;
  }
}

const dir = mkdtempSync(path.join(tmpdir(), "lean-cooperative-abort-"));
const leaderFile = path.join(dir, "leader.pid");
const grandchildFile = path.join(dir, "grandchild.pid");
const abortFile = path.join(dir, "abort.seen");
const fakePi = path.join(dir, "pi");
writeFileSync(
  fakePi,
  `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo 0.0.0
  exit 0
fi
echo $$ > ${leaderFile}
( sleep 30 >/dev/null 2>&1 ) &
echo $! > ${grandchildFile}
while IFS= read -r line; do
  case "$line" in
    *abort*)
      echo yes > ${abortFile}
      exit 0
      ;;
  esac
done
exit 0
`,
);
chmodSync(fakePi, 0o755);

const savedPath = process.env.PATH;
const savedAllow = process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN;
const savedPiBin = process.env.PI_ENSEMBLE_PI_BIN;
process.env.PATH = `${dir}:${savedPath ?? ""}`;
process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";
process.env.PI_ENSEMBLE_PI_BIN = fakePi;
const originalKill = process.kill;
const groupSignals: number[] = [];
process.kill = ((pid: number, signal?: NodeJS.Signals) => {
  if (pid < 0) groupSignals.push(pid);
  return originalKill(pid, signal);
}) as typeof process.kill;

const readPid = (file: string): number | undefined => {
  if (!existsSync(file)) return undefined;
  const pid = Number(readFileSync(file, "utf8").trim());
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
};
const cleanupPid = (file: string): void => {
  const pid = readPid(file);
  if (pid === undefined) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
};

try {
  const controller = new AbortController();
  let child: ChildProcess | undefined;
  const running = spawnSpecialist(
    { role: "explore", prompt: "hold this turn open" },
    {
      cooperativeSignal: controller.signal,
      processGroup: true,
      timeoutMs: 5_000,
      onStdin: (_stdin, handle) => {
        child = handle;
      },
    },
  );
  const deadline = Date.now() + 2_000;
  while (!existsSync(leaderFile) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert(existsSync(leaderFile) && child?.pid !== undefined, "the real child is running");
  controller.abort("signal");
  await running;
  assert(existsSync(abortFile), "the child receives the cooperative RPC abort");
  assert(groupSignals.length === 0, "no negative-PID process-group signal is issued");
} finally {
  process.kill = originalKill;
  cleanupPid(grandchildFile);
  cleanupPid(leaderFile);
  rmSync(dir, { recursive: true, force: true });
  if (savedPath === undefined) Reflect.deleteProperty(process.env, "PATH");
  else process.env.PATH = savedPath;
  if (savedAllow === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_ALLOW_LIVE_SPAWN");
  else process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = savedAllow;
  if (savedPiBin === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_PI_BIN");
  else process.env.PI_ENSEMBLE_PI_BIN = savedPiBin;
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-cooperative-exec-"));
  const grandchildFile = path.join(dir, "grandchild.pid");
  const controller = new AbortController();
  const originalKill = process.kill;
  const groupSignals: number[] = [];
  process.kill = ((pid: number, signal?: NodeJS.Signals) => {
    if (pid < 0) groupSignals.push(pid);
    return originalKill(pid, signal);
  }) as typeof process.kill;
  try {
    const running = execp("sh", {
      argv: [
        "-c",
        `( sleep 30 >/dev/null 2>&1 ) & echo $! > ${grandchildFile}; wait`,
      ],
      cooperativeSignal: controller.signal,
      killGroup: true,
    });
    const deadline = Date.now() + 2_000;
    while (!existsSync(grandchildFile) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert(existsSync(grandchildFile), "the executor child and its grandchild are running");
    controller.abort("signal");
    await running.then(
      () => undefined,
      () => undefined,
    );
    assert(groupSignals.length === 0, "executor abort issues no process-group signal");
  } finally {
    process.kill = originalKill;
    cleanupPid(grandchildFile);
    rmSync(dir, { recursive: true, force: true });
  }
}

process.exit(failures === 0 ? 0 : 1);
