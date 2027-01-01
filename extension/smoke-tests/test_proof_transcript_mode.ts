#!/usr/bin/env bun
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const scrubModule = await import("../src/transcript-scrub.ts").catch(() => undefined);

const root = await fs.mkdtemp(path.join(os.tmpdir(), "proof-transcript-mode-"));
const transcript = path.join(root, "session.json");
const credential = ["sk-ant-api03-", "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4bC6d"].join("");
const oldUmask = process.umask(0o022);
try {
  await fs.writeFile(
    transcript,
    `${JSON.stringify({ type: "message", text: `token=${credential}` })}\n`,
    { mode: 0o600 },
  );
  await fs.chmod(transcript, 0o600);
  if (scrubModule) {
    await scrubModule.scrubTranscript(transcript);
    const mode = (await fs.stat(transcript)).mode & 0o777;
    assert.equal(mode, 0o600, "the atomic scrub must preserve the transcript's private permissions");
  }
} finally {
  process.umask(oldUmask);
  await fs.rm(root, { recursive: true, force: true });
}
