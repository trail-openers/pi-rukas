#!/usr/bin/env bun
/** Offline transcript redaction: no child is spawned. */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scrubTranscript } from "../src/transcript-scrub.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

function leaksKey(text: string, key: string, window = 12): boolean {
  for (let i = 0; i + window <= key.length; i++) {
    if (text.includes(key.slice(i, i + window))) return true;
  }
  return false;
}

async function captureStderr(body: () => Promise<void>): Promise<string> {
  const write = process.stderr.write.bind(process.stderr);
  let captured = "";
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    captured += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    await body();
  } finally {
    process.stderr.write = write;
  }
  return captured;
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), "pi-transcript-scrub-"));
const credential = ["sk", "-", "transcript", "1234567890abcdef"].join("");
const safe = JSON.stringify({
  type: "message",
  message: { role: "assistant", content: [{ type: "text", text: credential }] },
});
const clean = JSON.stringify({ type: "session", value: "clean" });
const unsafe = JSON.stringify({ token: ["abcdefghijkl", "mn"].join("") });

try {
  const file = path.join(root, "transcript.json");
  await fs.writeFile(file, `${safe}\n${clean}\n`);
  await fs.chmod(file, 0o600);
  const modeBefore = (await fs.stat(file)).mode & 0o777;
  await scrubTranscript(file);
  const scrubbed = await fs.readFile(file, "utf8");
  assert(((await fs.stat(file)).mode & 0o777) === modeBefore, "a rewrite preserves the transcript permissions");
  assert(!leaksKey(scrubbed, credential), "a runtime-built credential has no 12-character window left");
  assert(scrubbed.includes("[REDACTED]"), "the credential is replaced by the existing redaction marker");
  assert(
    scrubbed.split("\n").filter((line) => line.trim()).every((line) => {
      try {
        JSON.parse(line);
        return true;
      } catch {
        return false;
      }
    }),
    "every scrubbed JSONL record still parses",
  );

  const cleanFile = path.join(root, "clean.json");
  const cleanBytes = `${clean}\n`;
  await fs.writeFile(cleanFile, cleanBytes);
  const old = new Date(Date.now() - 10_000);
  await fs.utimes(cleanFile, old, old);
  const before = await fs.stat(cleanFile);
  await scrubTranscript(cleanFile);
  const after = await fs.stat(cleanFile);
  assert((await fs.readFile(cleanFile, "utf8")) === cleanBytes, "a clean transcript keeps identical bytes");
  assert(after.mtimeMs === before.mtimeMs, "a clean transcript is not rewritten");

  const unsafeFile = path.join(root, "unsafe.json");
  await fs.writeFile(unsafeFile, `${unsafe}\n${safe}\n`);
  const warnings = await captureStderr(() => scrubTranscript(unsafeFile));
  const unsafeLines = (await fs.readFile(unsafeFile, "utf8")).split("\n");
  assert(unsafeLines[0] === unsafe, "a redaction that would break JSON keeps the original line");
  assert(!leaksKey(unsafeLines[1] ?? "", credential), "other lines are still scrubbed");
  assert(
    unsafeLines.filter((line) => line.trim()).every((line) => {
      try {
        JSON.parse(line);
        return true;
      } catch {
        return false;
      }
    }),
    "retained and scrubbed lines all remain valid JSON",
  );
  assert(
    warnings.includes("WARN") && warnings.includes("kept 1 line(s)"),
    "unsafe lines are counted with a warning",
  );

  const emptyFile = path.join(root, "empty.json");
  await fs.writeFile(emptyFile, "");
  await scrubTranscript(emptyFile);
  assert((await fs.stat(emptyFile)).size === 0, "an empty read never truncates the transcript");

  const failureName = `${"x".repeat(230)}.json`;
  const failureFile = path.join(root, failureName);
  const failureBytes = `${safe}\n`;
  await fs.writeFile(failureFile, failureBytes);
  const failureWarnings = await captureStderr(() => scrubTranscript(failureFile));
  assert((await fs.readFile(failureFile, "utf8")) === failureBytes, "a scrub failure leaves the original byte-identical");
  assert(
    (await fs.readdir(root)).filter((name) => name.endsWith(".tmp")).length === 0,
    "a scrub failure leaves no temporary file behind",
  );
  assert(failureWarnings.includes("WARN"), "a scrub failure emits a warning");

  const missing = path.join(root, "missing.json");
  const missingTrace = await captureStderr(async () => {
    const previous = process.env.PI_ENSEMBLE_DEBUG;
    process.env.PI_ENSEMBLE_DEBUG = "1";
    try {
      await scrubTranscript(missing);
    } finally {
      if (previous === undefined) delete process.env.PI_ENSEMBLE_DEBUG;
      else process.env.PI_ENSEMBLE_DEBUG = previous;
    }
  });
  assert(missingTrace.includes("missing.json"), "a vanished transcript is skipped with a trace");
} finally {
  await fs.rm(root, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);
