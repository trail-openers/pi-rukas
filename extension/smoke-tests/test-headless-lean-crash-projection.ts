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
 * died by a signal and printed nothing — the same arm #1591 was filed for — so
 * the document's bytes are the shipped projection's own. Each case spawns its
 * own child (`lib/dying-child.ts`): a SIGKILLed child costs ~25 ms, so nothing
 * here is shared between cases and every death below is the death of the child
 * that case spawned.
 *
 * Three checks make "the answer came from this case's child, over this case's
 * records" a fact rather than a property of the rig: `seen.spawned` is the rig's
 * own observation that a real process started and died by a signal (an arm that
 * fabricated the document, let the child exit normally, or never spawned one is
 * visible there); `projectIssuesFromRecords`, called by the case on its own
 * request, is the expected `issues[]` — the rig throws if the supervisor's
 * document is anything else, so a canned document is a thrown error and not a
 * passing case; and the engine travels inside the request handed to the shipped
 * tier, where a missing option reads as `undefined` and fails an assertion that
 * demands the engine the case asked for.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXIT } from "../src/headless/exit-code.ts";
import {
  type ProjectionEngine,
  projectIssuesFromRecords,
} from "../src/headless/lean-crash-projection.ts";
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
 * The child is killed by a signal rather than exiting: that is the field shape
 * #1591 was filed for, and it is the only arm that reaches the projection at
 * all. `dyingChild` spawns a fresh child for this call, so the code and the
 * document every case reads here are the ones `superviseWork` wrote for the
 * child THIS case died.
 */
async function project(
  root: string,
  engine: ProjectionEngine,
  issues: number[],
): Promise<Map<number, Projected>> {
  // The answer this request MUST produce, computed here through the shipped
  // projection. The rig compares the bytes the supervisor wrote against it and
  // throws on any difference, so the document below cannot be a canned one, a
  // projection of another case's records, or one the rig assembled itself.
  const expected = await projectIssuesFromRecords(root, issues, engine);
  const seen = await dyingChild({ repoRoot: root, issues, engine, expected });
  // The projection a case reads must be the projection of THAT case's request.
  // Asserting the tier's own argument (not the rig's `opts`) is what makes a
  // shared or stale answer visible — an arm that answered from an earlier case's
  // repo, issues or engine fails here even while its bytes stay plausible.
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
  // The ENGINE the case asked for, read out of the request the shipped tier was
  // handed — not out of the rig's own options. An arm that dropped the option
  // reads as `undefined`, one that rewrote it reads as the other word; neither
  // passes while the case still believes it asked for `engine`.
  assert(
    seen.requestedEngine === engine && seen.request.engine === engine,
    `[${engine}] the engine this case asked for is the engine the shipped tier received`,
    { requested: seen.requestedEngine, request: seen.request.engine },
  );
  assert(
    request.command.length > 1 && request.command[2] === KILL_SELF,
    `[${engine}] the crash arm's child kills itself, not a child that exits normally (${request.command.join(" ")})`,
    request.command,
  );
  // The rig's OWN observation, independent of the supervisor's conclusion: a
  // process this call started, which died by the signal. A rig that handed back
  // a document it had synthesized — or that let the child exit 0, or that never
  // spawned one — reports `started: false` or a null signal here whatever its
  // document claims, and the message assertion above cannot cover for it.
  assert(
    seen.spawned.started && seen.spawned.signal === SIGNAL && seen.spawned.code === null,
    `[${engine}] a real child this call spawned died by ${SIGNAL} (observed ${JSON.stringify(seen.spawned)})`,
    seen.spawned,
  );
  // The child's death is a death by SIGNAL — specifically the signal the rig's
  // child sends itself, in the supervisor's own words. A child that merely
  // exited, or whose death was reported rather than caused, is not the arm this
  // projection exists for. Asserted per call so the claim travels with the answer
  // it describes, which is what makes "a real child died for THIS case" checked.
  assert(
    seen.thisMessage ===
      `the runner process died with ${SIGNAL}; each issue is projected from its state file`,
    `[${engine}] the death the projection is built on is this case's child dying by ${SIGNAL}`,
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

/** The signal the rig's child sends itself, and the argv that sends it. */
const SIGNAL = "SIGKILL";
const KILL_SELF = `process.kill(process.pid, '${SIGNAL}')`;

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
  // to change a classic run's answer by accident. Its own `dyingChild` call, so
  // the answer below is the supervisor's for THAT request, and its own child.
  {
    const issues = [204];
    const expected = await projectIssuesFromRecords(root, issues);
    const seen = await dyingChild({ repoRoot: root, issues, expected });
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

process.exit(exit);
