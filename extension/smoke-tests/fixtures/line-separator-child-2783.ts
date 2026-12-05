#!/usr/bin/env bun
/**
 * The stub child behind `test-spawn-inflight-line-separators-2783.ts` (#2783).
 *
 * It is NOT a `pi` and is never given a prompt: the thing under test is what reads THIS child's
 * stdout, so all this process has to do is print JSONL event lines of its own choosing and then
 * stay alive until the pump's owner closes stdin — the same shape Pi's rpc mode gives the parent
 * (keep the read end open, shut down on its end). No model, no network, no forge.
 *
 * Its one job is to put the separators on the pipe RAW. `JSON.stringify` leaves U+2028, U+2029 and
 * U+0085 unescaped inside a string value, so the bytes below are exactly the bytes a `pi` child
 * writes when a file it read contained them — which is the case bun's `readline` splits in two. The
 * lines arrive as the JSON array in `argv[1]` (a file, not an argument, so a padding row can hand
 * over a megabyte without `E2BIG`), and the fixture writes them with an explicit `\n` of its own so
 * what the pump reads is this process's own stdout and nothing else.
 */

import { readFileSync } from "node:fs";

const payloadFile = process.argv[2];
if (!payloadFile) {
  process.stderr.write("line-separator-child: no payload file on argv\n");
  process.exit(2);
}

let lines: string[];
try {
  lines = JSON.parse(readFileSync(payloadFile, "utf8")) as string[];
} catch {
  process.stderr.write("line-separator-child: payload file is not a JSON array\n");
  process.exit(2);
}

for (const line of lines) process.stdout.write(`${line}\n`);

// A `pi` in rpc mode waits for the next command on stdin and shuts down when that read end closes.
// The stub does the same, so the pump's close is what ends this child rather than the case's
// wall-clock bound — a spawn that "succeeded" because a timer fired is not a spawn that read the
// line.
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
process.stdin.on("close", () => process.exit(0));
