import assert from "node:assert/strict";
import {
  restoreStdout,
  takeOverStdout,
} from "../node_modules/@earendil-works/pi-coding-agent/dist/core/output-guard.js";

const originalStdoutWrite = process.stdout.write;
const originalStderrWrite = process.stderr.write;
let stdoutText = "";
let stderrText = "";

process.stdout.write = ((chunk: unknown) => {
  stdoutText += String(chunk);
  return true;
}) as typeof process.stdout.write;
process.stderr.write = ((chunk: unknown) => {
  stderrText += String(chunk);
  return true;
}) as typeof process.stderr.write;

try {
  let emit: ((entry: { tool: string; fingerprint: string; count: number; command: string }) => void) | undefined;
  try {
    ({ emitRefusalLoopSignal: emit } = await import("../src/refusal-loop-signal.ts"));
  } catch {
    assert.fail("refusal-loop signal module is unavailable");
  }
  takeOverStdout();
  emit?.({
    tool: "bash",
    fingerprint: "rpc-fingerprint",
    count: 5,
    command: "gh pr merge 5 --squash",
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(stdoutText, /pi-rukas-refusal-loop/, "RPC children must emit refusal signals on the raw stdout protocol channel");
  assert.doesNotMatch(stderrText, /pi-rukas-refusal-loop/, "the refusal signal must not be redirected to stderr");
} finally {
  restoreStdout();
  process.stdout.write = originalStdoutWrite;
  process.stderr.write = originalStderrWrite;
}

console.log("RPC refusal signal stays on stdout");
