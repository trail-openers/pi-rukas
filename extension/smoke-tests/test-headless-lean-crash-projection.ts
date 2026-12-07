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
  if (seen.spawned) {
    assert(
      /SIGABRT/.test(seen.message),
      "the file's one real aborting child died by the signal a Bun crash dies by",
      seen.message,
    );
  }
  const doc = seen.doc as { issues?: Projected[] };
  return new Map((doc.issues ?? []).map((r) => [r.issue, r]));
}

const root = mkdtempSync(path.join(os.tmpdir(), "headless-lean-crash-"));
try {
  mkdirSync(path.join(root, ".pi", "work-state"), { recursive: true });
  mkdirSync(path.join(root, ".pi", "lean-state"), { recursive: true });
  // 200: a classic record only. 201: a lean record only, terminal.
  writeStateSync(root, {
    ...initialState(200),
    pipelineState: { ...initialState(200).pipelineState, status: "handoff" },
  });
  writeFileSync(
    path.join(root, ".pi", "lean-state", "201.json"),
    JSON.stringify(terminalLeanRecord(201, "handed-back", EXIT.handoff)),
  );
  // 202: BOTH engines wrote this issue number.
  writeStateSync(root, initialState(202));
  writeFileSync(
    path.join(root, ".pi", "lean-state", "202.json"),
    JSON.stringify(terminalLeanRecord(202, "handed-back", EXIT.handoff)),
  );
  // 203: a record that exists but cannot be read is a record, not an absence.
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
        by.get(203)?.driver === "lean",
      `[${engine}] an unreadable lean record is a crash with driver lean, not not-started`,
      by.get(203),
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

process.exit(exit);
