#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { citedPaths } from "../src/headless/ask.ts";
import { askSessionDir, readAskSession, writeAskSession } from "../src/headless/ask-session.ts";

const root = await mkdtemp(path.join(os.tmpdir(), "ask-session-"));
const sessions = path.join(root, "sessions");
await mkdir(sessions);
const id = "11111111-1111-4111-8111-111111111111";
const session = {
  v: 1 as const,
  id,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  turn: 0,
  transcriptPath: path.join(sessions, `${id}.child.json`),
  turns: [],
};
try {
  await writeAskSession(sessions, session);
  assert.equal((await readAskSession(sessions, id))?.turn, 0);
  assert.equal(await readAskSession(sessions, "../outside"), "missing");
  await assert.rejects(
    writeAskSession(sessions, { ...session, id: "../outside" }),
    /invalid ask session id/,
  );
  assert.equal(await readFile(path.join(root, "outside.json"), "utf8").catch(() => ""), "");

  const outside = path.join(root, "outside-transcript.json");
  await writeFile(outside, "outside\n");
  await symlink(outside, path.join(sessions, `${id}.child.json`));
  assert.equal(await readAskSession(sessions, id), "corrupt");
  const linkedId = "33333333-3333-4333-8333-333333333333";
  const outsideRecord = path.join(root, "outside-record.json");
  await writeFile(
    outsideRecord,
    JSON.stringify({ ...session, id: linkedId, transcriptPath: path.join(sessions, `${linkedId}.child.json`) }),
  );
  await symlink(outsideRecord, path.join(sessions, `${linkedId}.json`));
  assert.equal(await readAskSession(sessions, linkedId), "corrupt");
  await assert.rejects(writeAskSession(sessions, session), /escapes the session directory/);
  assert.equal(await readFile(outside, "utf8"), "outside\n");

  const otherId = "22222222-2222-4222-8222-222222222222";
  const other = { ...session, id: otherId, transcriptPath: path.join(sessions, `${otherId}.child.json`) };
  const outsideWrite = path.join(root, "outside-write");
  await writeFile(outsideWrite, "unchanged\n");
  await symlink(outsideWrite, path.join(sessions, `${otherId}.json.${process.pid}.tmp`));
  await writeAskSession(sessions, other);
  assert.equal(await readFile(outsideWrite, "utf8"), "unchanged\n");

  assert.deepEqual(citedPaths("Use `git status` and `src/example.ts`.", root), ["src/example.ts"]);
  assert.deepEqual(
    citedPaths("Answer\n\n## Cited paths\n\n- `src/example.ts`\n- `README.md`", root),
    ["src/example.ts", "README.md"],
  );
  assert.deepEqual(
    citedPaths("No citation", root, [{ arguments: { path: "src/from-tool.ts" } }]),
    ["src/from-tool.ts"],
  );

  const repo = path.join(root, "repo");
  const previous = process.env.PI_ENSEMBLE_PLAN_SESSION_DIR;
  process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = path.join(repo, "inside-sessions");
  assert.equal(await askSessionDir(repo), undefined, "an in-checkout session override is refused");
  if (previous === undefined) delete process.env.PI_ENSEMBLE_PLAN_SESSION_DIR;
  else process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = previous;
} finally {
  await rm(root, { recursive: true, force: true });
}
console.log("ask session policy: all groups passed");
