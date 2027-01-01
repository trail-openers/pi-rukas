#!/usr/bin/env bun
/** Offline coverage for the post-exit JSONL transcript scrub. */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scrubTranscript } from "../src/transcript-scrub.ts";
import { leaksKey } from "./lib/decision-fixtures.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

async function captureWarnings(body: () => Promise<void>): Promise<string> {
  const original = process.stderr.write;
  let output = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    output += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    await body();
  } finally {
    process.stderr.write = original;
  }
  return output;
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), "pi-transcript-scrub-"));
// Build the credential at runtime: the test source must not itself contain the
// complete value whose every sliding window is checked after the scrub.
const credential = ["sk-ant-api03-", "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4bC6d"].join("");

try {
  const transcript = path.join(root, "transcript.json");
  const rows = [
    JSON.stringify({ type: "message", text: `token=${credential}` }),
    JSON.stringify({ type: "session", safe: true }),
  ];
  await fs.writeFile(transcript, `${rows.join("\n")}\n`);
  await scrubTranscript(transcript);
  const scrubbed = await fs.readFile(transcript, "utf8");
  assert(!leaksKey(scrubbed, credential), "no 12-character window of the credential survives");
  assert(scrubbed.includes("[REDACTED]"), "the real redactor replaced the credential");
  for (const line of scrubbed.trim().split("\n")) {
    JSON.parse(line);
  }
  assert(true, "every scrubbed JSONL line still parses");
  assert((await fs.readdir(root)).length === 1, "the atomic rename leaves no temp sibling");

  const clean = path.join(root, "clean.json");
  const cleanBytes = `${JSON.stringify({ type: "session", safe: true })}\n`;
  await fs.writeFile(clean, cleanBytes);
  const before = await fs.stat(clean);
  await scrubTranscript(clean);
  const after = await fs.stat(clean);
  assert((await fs.readFile(clean, "utf8")) === cleanBytes, "a clean transcript keeps its bytes");
  assert(after.mtimeMs === before.mtimeMs && after.ino === before.ino, "a clean transcript is not rewritten");

  const empty = path.join(root, "empty.json");
  await fs.writeFile(empty, "");
  await scrubTranscript(empty);
  assert((await fs.readFile(empty, "utf8")) === "", "an empty transcript is not truncated or replaced");
  await scrubTranscript(path.join(root, "missing.json"));
  assert(true, "a vanished transcript is skipped without throwing");

  const unsafe = JSON.stringify({ password: "abcdefghijklmn", safe: true });
  const safe = JSON.stringify({ text: `token=${credential}` });
  const fallback = path.join(root, "fallback.json");
  await fs.writeFile(fallback, `${unsafe}\n${safe}\n`);
  const warnings = await captureWarnings(() => scrubTranscript(fallback));
  const fallbackBytes = await fs.readFile(fallback, "utf8");
  assert(fallbackBytes.split("\n")[0] === unsafe, "a line whose redaction breaks JSON keeps its original bytes");
  assert(!leaksKey(fallbackBytes, credential), "other lines are still scrubbed when one line is kept");
  assert(warnings.includes("WARN") && warnings.includes("kept"), "the kept-line fallback emits traceWarn");
  for (const line of fallbackBytes.trim().split("\n")) JSON.parse(line);
  assert(true, "the per-line fallback preserves JSONL parseability");

  const failure = path.join(root, "failure.json");
  await fs.mkdir(failure);
  const failureWarnings = await captureWarnings(() => scrubTranscript(failure));
  assert(failureWarnings.includes("WARN"), "a scrub read failure emits traceWarn");
  assert((await fs.stat(failure)).isDirectory(), "a scrub failure leaves the original path in place");
  assert(!(await fs.readdir(root)).some((name) => name.includes(".tmp")), "a failed scrub leaves no temp file");

  const renameFailure = path.join(root, "rename-failure.json");
  const renameFailureBytes = `${JSON.stringify({ text: `token=${credential}` })}\n`;
  await fs.writeFile(renameFailure, renameFailureBytes);
  const originalRename = fs.rename;
  fs.rename = (async () => {
    throw new Error("injected rename failure");
  }) as typeof fs.rename;
  try {
    const renameWarnings = await captureWarnings(() => scrubTranscript(renameFailure));
    assert(renameWarnings.includes("WARN"), "a rename failure emits traceWarn");
    assert(
      (await fs.readFile(renameFailure, "utf8")) === renameFailureBytes,
      "a failed rename leaves the original bytes intact",
    );
    assert(
      !(await fs.readdir(root)).some((name) => name.includes(".tmp")),
      "a failed rename leaves no temp file",
    );
  } finally {
    fs.rename = originalRename;
  }

  // A non-root uid can exercise the temp-file creation failure directly. The
  // directory case above still covers the read-failure path when tests run as root.
  if (typeof process.getuid === "function" && process.getuid() !== 0) {
    const locked = path.join(root, "locked");
    const denied = path.join(locked, "denied.json");
    await fs.mkdir(locked);
    const deniedBytes = `${JSON.stringify({ text: `token=${credential}` })}\n`;
    await fs.writeFile(denied, deniedBytes);
    await fs.chmod(locked, 0o500);
    try {
      const writeWarnings = await captureWarnings(() => scrubTranscript(denied));
      assert(writeWarnings.includes("WARN"), "a temp-file write failure emits traceWarn");
      assert((await fs.readFile(denied, "utf8")) === deniedBytes, "a failed write leaves the original bytes intact");
      assert((await fs.readdir(locked)).length === 1, "a failed write leaves no temp file");
    } finally {
      await fs.chmod(locked, 0o755);
    }
  }
} finally {
  await fs.rm(root, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);
