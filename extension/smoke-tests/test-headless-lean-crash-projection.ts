#!/usr/bin/env bun
/**
 * #2836 — the supervisor's crash projection is per ENGINE.
 *
 * `test-headless-supervise.ts` owns "did the child answer, and with what code";
 * this file owns the one thing #2836 changed about the answer: which record the
 * projection reads. The classic driver persists in `.pi/work-state/`, the lean
 * engine in `.pi/lean-state/`, so a supervisor that read only the classic
 * directory could answer `not-started` for a lean cycle that had opened its PR —
 * a confident wrong answer about a run it never read.
 *
 * Each issue decides its own engine from the records on disk, and only the arm
 * with NEITHER record asks the caller which verb it was running (that is the
 * `engine` option, and it decides only the state file a person is pointed at).
 * Every case reads the answer the real `superviseWork` wrote for a child that
 * aborted natively — the same arm #1591 was filed for — so the document's bytes
 * are the shipped projection's own. The aborting child is a Bun crash-report
 * path that costs about 1.1 s to walk, so the file kills ONE and reads both
 * engines' answers from it (`lib/dying-child.ts`); the projection underneath is
 * the shipped code and costs single-digit milliseconds.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXIT } from "../src/headless/exit-code.ts";
import { initialState } from "../src/workflow-state-update.ts";
import { writeStateSync } from "../src/workflow-state.ts";
import type { WorkState } from "../src/workflow-state.ts";
import { dyingChild } from "./lib/dying-child.ts";
import { nonTerminalLeanRecord, terminalLeanRecord } from "./lib/lean-record-fixture-records.ts";

let exit = 0;
function assert(cond: boolean, msg: string, actual?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${actual !== undefined ? ` (got ${JSON.stringify(actual)})` : ""}`);
    exit = 1;
  }
}

interface Projected {
  issue: number;
  status?: string;
  exitCode?: number;
  driver?: string;
  stateFile?: string;
  failure?: { kind?: string; message?: string };
}

/**
 * The shipped supervisor's answer for one engine, keyed by issue.
 *
 * The child aborts natively rather than being signalled: that is the field shape
 * #1591 was filed for, and it is the only arm that reaches the projection at
 * all. `dyingChild` spawns it once for the file and replays what the shipped
 * supervisor observed, so the code and document every case reads here are the
 * ones `superviseWork` wrote for that one real death.
 */
async function project(
  root: string,
  engine: "classic" | "lean",
  issues: number[],
): Promise<Map<number, Projected>> {
  const seen = await dyingChild({ repoRoot: root, issues, engine });
  // The projection a case reads must be the projection of THAT case's request:
  // the death is replayed across the file, the request never is. Asserting the
  // tier's own argument (not the rig's `opts`) is what makes a stale or shared
  // replay visible — an arm that answered from an earlier case's repo, issues or
  // engine fails here even while its bytes stay plausible.
  assert(
    seen.request.repoRoot === root &&
      seen.request.engine === engine &&
      seen.request.json === true &&
      seen.request.issues.length === issues.length &&
      seen.request.issues.every((n: number, i: number) => n === issues[i]),
    `[${engine}] the supervisor was asked about this case's repo, issues and engine`,
    seen.request,
  );
  const request = seen.request;
  assert(
    request.command.length > 1 && request.command[2] === "process.abort()",
    `[${engine}] the crash arm's child is the aborting child, not a child that exits normally (${request.command.join(" ")})`,
    request.command,
  );
  // The file's one real spawn is a fact the suite asserts, not one it trusts:
  // `spawned` and the crash message travel together out of the rig, so a rig that
  // reported `spawned: false` everywhere (or fabricated the first death) would
  // otherwise leave this file green while "did a real child die by SIGABRT" is
  // checked nowhere. The witness at the end of the file reads these.
  if (seen.spawned) {
    sawAbortingChild = true;
    realChildMessage = seen.thisMessage;
  }
  // The child's death is a death by SIGNAL: a child that merely exited, or whose
  // death was replayed rather than caused, is not the arm this projection exists
  // for. Asserted per call so the claim travels with the answer it describes.
  assert(
    /SIGABRT|SIGTERM|SIGKILL|died with/.test(seen.thisMessage),
    `[${engine}] the death the projection is built on is a death by signal (${seen.thisMessage})`,
    seen.thisMessage,
  );
  assert(
    seen.code === EXIT.crash && seen.doc.exitCode === EXIT.crash,
    `[${engine}] a dead child's projection exits 30 in both tiers`,
    { code: seen.code, doc: seen.doc },
  );
  assert(
    seen.lines.length === 1,
    `[${engine}] the dead child's answer is exactly one document`,
    seen.lines,
  );
  const doc = seen.doc as { issues?: Projected[] };
  return new Map((doc.issues ?? []).map((r) => [r.issue, r]));
}

/** Has any `dyingChild` call in this file really spawned the aborting child? */
let sawAbortingChild = false;
/** The supervisor's words for that spawn, which is where the signal name comes from. */
let realChildMessage = "";

const root = mkdtempSync(path.join(os.tmpdir(), "headless-lean-crash-"));
try {
  // Only `.pi/lean-state/` is created up front, and `.pi/work-state/` is NOT —
  // it is made by `seedClassicStateSync` just below. Pre-creating it and seeding a
  // DIRECTORY at issue 203's record name would put the classic read at EISDIR — a
  // failed read that is not an absence code — so the projection would file 203
  // under "a classic record exists" and the lean record's unreadable bytes would
  // be swallowed by the both-records arm. That
  // arm answers crashed/30 too, so the assertions below would stay green over a
  // projection that had collapsed an unreadable lean record into the no-record
  // answer. With the directory genuinely absent, `readState` returns undefined
  // (ENOENT) and 203 reaches its own arm.
  mkdirSync(path.join(root, ".pi", "lean-state"), { recursive: true });
  // `writeStateSync` does not create its directory (it is the shutdown-path writer,
  // which assumes the tree exists), so the classic seeding goes through this.
  const seedClassicStateSync = (state: WorkState) => {
    mkdirSync(path.join(root, ".pi", "work-state"), { recursive: true });
    writeStateSync(root, state);
  };
  // 200: a classic record only. 201: a lean record only, terminal.
  seedClassicStateSync({
    ...initialState(200),
    pipelineState: { ...initialState(200).pipelineState, status: "handoff" },
  });
  writeFileSync(
    path.join(root, ".pi", "lean-state", "201.json"),
    JSON.stringify(terminalLeanRecord(201, "handed-back", EXIT.handoff)),
  );
  // 202: BOTH engines wrote this issue number.
  seedClassicStateSync(initialState(202));
  writeFileSync(
    path.join(root, ".pi", "lean-state", "202.json"),
    JSON.stringify(terminalLeanRecord(202, "handed-back", EXIT.handoff)),
  );
  // 203: a record that exists but cannot be read is a record, not an absence.
  // Deliberately the ONLY record this issue has: it is the case that pins the
  // unreadable-LEAN-without-a-classic-record arm, and it holds only while no
  // `.pi/work-state/203.json` and no work-state directory exist (see above).
  writeFileSync(path.join(root, ".pi", "lean-state", "203.json"), "{ not valid json");
  // 204: no record of either engine.
  // 205: a lean record the run never terminalized — the write-ahead a kill leaves.
  writeFileSync(
    path.join(root, ".pi", "lean-state", "205.json"),
    JSON.stringify(nonTerminalLeanRecord(205, "direct")),
  );

  for (const engine of ["classic", "lean"] as const) {
    const by = await project(root, engine, [200, 201, 202, 203, 204, 205]);
    assert(
      by.get(200)?.driver === "classic",
      `[${engine}] the classic record is projected as classic (driver=${by.get(200)?.driver})`,
    );
    assert(
      by.get(200)?.status === "handoff" && by.get(200)?.exitCode === EXIT.handoff,
      `[${engine}] a terminal classic record keeps the classic projection's own code`,
      by.get(200),
    );
    assert(
      by.get(201)?.driver === "lean" && by.get(201)?.exitCode === EXIT.handoff,
      `[${engine}] the lean record is projected as lean, with its own code (${JSON.stringify([by.get(201)?.driver, by.get(201)?.exitCode])})`,
    );
    assert(
      by.get(202)?.failure?.kind === "crashed" && by.get(202)?.exitCode === EXIT.crash,
      `[${engine}] both records for one issue is crashed/30, never a silent pick`,
      by.get(202),
    );
    assert(
      (by.get(202)?.failure?.message ?? "").includes("work-state") &&
        (by.get(202)?.failure?.message ?? "").includes("lean-state"),
      `[${engine}] the collision names BOTH state paths`,
      by.get(202)?.failure,
    );
    assert(
      by.get(203)?.failure?.kind === "crashed" &&
        by.get(203)?.exitCode === EXIT.crash &&
        by.get(203)?.driver === "lean" &&
        (by.get(203)?.failure?.message ?? "").includes("cannot be read") &&
        (by.get(203)?.failure?.message ?? "").includes("203.json"),
      `[${engine}] an unreadable lean record is a crash with driver lean, not not-started`,
      by.get(203),
    );
    // 203 has NO classic record, so it is the file's one witness for the
    // unreadable-LEAN-without-classic arm — the both-records collision answers
    // crashed/30 as well, and a schema-violating or unreadable record falls to the
    // non-terminal arm unless the message says which one answered. `cannot be read`
    // is that arm's own words; a projection that routed 203 anywhere else is caught
    // here even though the status word and the code are the same on three arms.
    assert(
      !(by.get(203)?.failure?.message ?? "").includes("both the classic record"),
      `[${engine}] 203 was answered by the unreadable-lean arm, not the collision arm`,
      by.get(203)?.failure,
    );
    assert(
      by.get(205)?.failure?.kind === "crashed" &&
        by.get(205)?.exitCode === EXIT.crash &&
        by.get(205)?.driver === "lean",
      `[${engine}] a non-terminal lean record is crashed/30 with driver lean, not not-started`,
      by.get(205),
    );
    const missing = by.get(204);
    assert(
      missing?.status === "not-started" &&
        missing.exitCode === EXIT.crash &&
        missing.driver === undefined,
      `[${engine}] no record of either engine: not-started/30 with no driver key`,
      missing,
    );
    assert(
      missing?.stateFile?.endsWith(
        path.join(".pi", engine === "lean" ? "lean-state" : "work-state", "204.json"),
      ) === true,
      `[${engine}] the no-record arm names the ${engine} state file`,
      missing,
    );
  }

  // The default: a caller that says nothing gets the classic arm's bytes, which is
  // what `work-classic` shipped before this ticket — the option must not be a way
  // to change a classic run's answer by accident. Its own `dyingChild` call, with
  // no engine stated and only the no-record issue in it, so the answer below is
  // the supervisor's for THAT request and not the classic pass above.
  {
    const seen = await dyingChild({ repoRoot: root, issues: [204] });
    const entry = (seen.doc as { issues?: Projected[] }).issues?.[0];
    // The request itself carried no engine: an arm that dropped or rewrote the
    // option here would silently project the other directory's records.
    assert(
      seen.requestedEngine === undefined,
      "a caller that states no engine asks for no engine (the rig keeps the request the supervisor got)",
      seen.requestedEngine,
    );
    assert(
      seen.code === EXIT.crash &&
        seen.doc.exitCode === EXIT.crash &&
        entry?.status === "not-started" &&
        entry.driver === undefined &&
        entry.stateFile?.endsWith(path.join(".pi", "work-state", "204.json")) === true,
      "with no engine stated the no-record answer keeps the classic path and bytes",
      entry,
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

// The closing witness for the whole file, outside every `project()` call: at
// least one call really spawned the aborting child, and the death it recorded
// names the signal a Bun crash dies by. Deleting the guard that used to wrap the
// SIGABRT assertion, or making the rig claim it never spawned, fails here.
assert(
  sawAbortingChild && /SIGABRT/.test(realChildMessage),
  "the file paid for at least one real aborting child and it died by SIGABRT",
  { sawAbortingChild, realChildMessage },
);

process.exit(exit);
