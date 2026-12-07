#!/usr/bin/env bun
/**
 * #2836 — the crash a lean run leaves behind is read from the LEAN record.
 *
 * `test-headless-lean-supervision.ts` owns the composition's routing; this file
 * owns the one question #2836 changed: when a lean run dies, which record does the
 * projection read, and what does it answer? Before this ticket both tiers read
 * `.pi/work-state/` only, so every lean crash answered `not-started` — a confident
 * wrong answer about a run whose own record said it had been working.
 *
 * What makes these cases worth their weight is that none of them hand-writes the
 * state the tiers read. The kill case drives the REAL `runLean` until the process
 * dies inside a step (`driveUntilKilled`), so the record on disk is the write-ahead
 * a kill leaves; `loadRun` (`lean/state-store.ts`) is the gate every reader passes
 * through and it refuses a record whose `steps` do not match the fold of its own
 * `counters` — a hand-made record is a record no drive could have written, so the
 * terminal arms go through `seedTerminalLeanRecord`, which builds them with the
 * engine's own `createRun`. The tiers are the real `superviseWork` and the real
 * `withResultGuarantee`; the arithmetic over both state directories, per engine, is
 * `test-headless-lean-crash-projection.ts`.
 *
 *   1. the run's own engine killed mid-step: ONE document, exit 30,
 *      `failure.kind: "crashed"`, `issues[0].driver: "lean"`;
 *   2. an unreadable record — garbage JSON, and a record the validator refuses —
 *      the same crash with nothing thrown: a record is never evidence of no run;
 *   3. each terminal record (`landed` / `handed-back` / `not-ready`) answers with
 *      its OWN code, not the crash code;
 *   4. the guarantee's wedge tier, in the lean composition: one document at 30,
 *      the record's code with `driver: "lean"`, and the no-record arm naming the
 *      LEAN path because the lean composition stated its engine;
 *   5. the verb's own refusal (exit 40) survives the guarantee: a crash code would
 *      tell a host to retry a run that was refused for its arguments.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXIT } from "../src/headless/exit-code.ts";
import { SUPERVISED_ENV } from "../src/headless/supervise.ts";
import { LeanLockError } from "../src/lean/lock.ts";
import type { LeanState } from "../src/lean/state.ts";
import { seedTerminalLeanRecord } from "./lib/lean-record-fixture-records.ts";
import { driveLeanRun } from "./lib/lean-supervision-fixture.ts";

let exit = 0;
function assert(cond: boolean, msg: string, extra?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${extra === undefined ? "" : ` (got ${JSON.stringify(extra)})`}`);
    exit = 1;
  }
}

const repoRoot = await mkdtemp(path.join(tmpdir(), "lean-record-crash-"));
const drive = (opts = {}) => driveLeanRun(repoRoot, opts);
const doc = (line: string | undefined): Record<string, unknown> =>
  JSON.parse(line ?? "{}") as Record<string, unknown>;

interface Projected {
  issue?: number;
  status?: string;
  exitCode?: number;
  driver?: string;
  stateFile?: string;
  failure?: { kind?: string; message?: string };
}

try {
  // ── 12. AC1/AC2 (#2836): the run's OWN engine is killed in the middle of a
  // step, through the real `runLean` and the real `withResultGuarantee`. The
  // record the engine wrote is a write-ahead with no outcome and no terminal
  // stamp, the guarantee's run never answers, and the host reads exactly ONE
  // document: exit 30, `failure.kind: "crashed"`, and `issues[0].driver: "lean"`
  // because the projection read the lean record rather than missing a classic one.
  {
    process.env[SUPERVISED_ENV] = "1";
    const d = await drive({ killedAt: "direct", wedgeMs: 200, supervised: true });
    assert(
      d.docs.length === 1,
      `a run killed mid-step writes exactly one result document (${d.docs.length})`,
      d.docs,
    );
    assert(d.code === EXIT.crash, `the killed run exits 30 (got ${d.code})`, d.code);
    const p = doc(d.docs[0]) as {
      schemaVersion?: number;
      exitCode?: number;
      error?: { code?: string };
      issues?: Array<{
        issue?: number;
        status?: string;
        exitCode?: number;
        driver?: string;
        stateFile?: string;
        failure?: { kind?: string; message?: string };
      }>;
    };
    const entry = p.issues?.[0];
    assert(
      p.exitCode === EXIT.crash && entry?.exitCode === EXIT.crash,
      "the document and its issue entry both carry 30",
      { doc: p.exitCode, entry: entry?.exitCode },
    );
    assert(
      entry?.failure?.kind === "crashed",
      `failure.kind is crashed, read from the lean record (${JSON.stringify(entry?.failure)})`,
      entry,
    );
    assert(
      entry?.driver === "lean",
      "the entry says which engine ran: lean, because the lean record is what was read",
      entry,
    );
    assert(
      entry?.stateFile?.endsWith(path.join(".pi", "lean-state", "7.json")) === true,
      "the projection names the lean record it read",
      entry,
    );
    assert(
      d.ranEngine && d.directCalls > 0,
      "the real engine drove to the killed step (the record is one the engine wrote)",
      { ranEngine: d.ranEngine, directCalls: d.directCalls },
    );
    // The killed drive cannot clean up after itself — a dead process runs no
    // `finally` — so the fixture drops the lock the dead pid held. Without this the
    // drop is unobservable: replace it with a no-op and this case still reads the
    // record it wants, while every later drive of the same issue inherits a lock
    // whose owner this process can only judge dead (this host's own pid, which stole
    // it), so the leftover silently poisons whichever case runs next.
    assert(
      d.heldLock === false,
      "the lock the killed drive held is gone once the case read the record",
      d.heldLock,
    );
    delete process.env[SUPERVISED_ENV];
  }

  // ── 13. AC3 (#2836): an unreadable lean record answers the same crash, and
  // nothing throws out of the guarantee. Garbage JSON and a record the validator
  // refuses are separate cases: both are "a record exists", neither is "no run".
  for (const [label, bytes] of [
    ["garbage JSON", "{ not valid json"],
    ["a schema violation", JSON.stringify({ schema: 1, issue: 13 })],
  ] as const) {
    const issue = 13;
    await mkdir(path.join(repoRoot, ".pi", "lean-state"), { recursive: true });
    await writeFile(path.join(repoRoot, ".pi", "lean-state", `${issue}.json`), bytes, "utf8");
    process.env[SUPERVISED_ENV] = "1";
    let threw: unknown;
    let d: Awaited<ReturnType<typeof drive>> | undefined;
    try {
      d = await drive({
        argv: [String(issue), "--json"],
        wedgeMs: 200,
        wedged: true,
        supervised: true,
      });
    } catch (err) {
      threw = err;
    }
    assert(
      threw === undefined,
      `an unreadable lean record (${label}) throws nothing out of the guarantee`,
      String(threw),
    );
    assert(
      d?.docs.length === 1 && d.code === EXIT.crash,
      `an unreadable lean record (${label}) still leaves one document at exit 30`,
      { docs: d?.docs, code: d?.code },
    );
    const p = doc(d?.docs[0]) as {
      exitCode?: number;
      issues?: Array<{
        issue?: number;
        status?: string;
        exitCode?: number;
        driver?: string;
        failure?: { kind?: string };
      }>;
    };
    const entry = p.issues?.[0];
    assert(
      entry?.failure?.kind === "crashed" &&
        entry.exitCode === EXIT.crash &&
        entry.driver === "lean",
      `the ${label} record is projected crashed/30 with driver lean, never not-started`,
      entry,
    );
    await rm(path.join(repoRoot, ".pi", "lean-state", `${issue}.json`), { force: true });
    delete process.env[SUPERVISED_ENV];
  }

  // ── 14. AC4 (#2836): a lean record that reached a terminal state answers with
  // its OWN code, not the crash code. The wedge arm is what reads these — the run
  // died after terminalizing but before printing — and each state keeps the code
  // `exitCodeFor` stamps for it.
  {
    process.env[SUPERVISED_ENV] = "1";
    const arms: Array<[LeanState, number, string]> = [
      ["landed", EXIT.merged, "14"],
      ["handed-back", EXIT.handoff, "15"],
      ["not-ready", EXIT.clarification, "16"],
    ];
    for (const [state, code, issueText] of arms) {
      const issue = Number(issueText);
      await seedTerminalLeanRecord(repoRoot, issue, state, code);
      const d = await drive({
        argv: [String(issue), "--json"],
        wedgeMs: 200,
        wedged: true,
        supervised: true,
      });
      const p = doc(d.docs[0]) as {
        exitCode?: number;
        issues?: Array<{ issue?: number; status?: string; exitCode?: number; driver?: string }>;
      };
      const entry = p.issues?.[0];
      assert(
        d.docs.length === 1 &&
          entry?.exitCode === code &&
          entry.driver === "lean" &&
          entry.issue === issue,
        `a terminal ${state} record projects its own code ${code} with driver lean`,
        { docs: d.docs, entry },
      );
      await rm(path.join(repoRoot, ".pi", "lean-state", `${issue}.json`), { force: true });
    }
    delete process.env[SUPERVISED_ENV];
  }

  // ── 14b. AC5 (#2836): the guarantee's WEDGE tier answers a driver that never
  // settles with the same per-engine projection — one document at 30, `driver:
  // "lean"` and the record's own code for a terminal lean record, and the
  // not-started answer naming the LEAN path for the issue with neither record.
  // `test-headless-lean-crash-projection.ts` pins the wedge tier's projection
  // arithmetically over a seeded set; this is the shipped tier inside the lean
  // composition, where the wedge document's top-level shape is what a host reads.
  {
    process.env[SUPERVISED_ENV] = "1";
    await mkdir(path.join(repoRoot, ".pi", "lean-state"), { recursive: true });
    await seedTerminalLeanRecord(repoRoot, 17, "handed-back", EXIT.handoff);
    const d = await drive({ argv: ["17", "--json"], wedgeMs: 200, wedged: true, supervised: true });
    const p = doc(d.docs[0]) as {
      exitCode?: number;
      error?: { code?: string };
      issues?: Array<{ issue?: number; exitCode?: number; driver?: string; status?: string }>;
    };
    assert(
      d.docs.length === 1 && d.code === EXIT.crash && p.error?.code === "driver-wedged",
      "the wedge tier answers the lean composition with one document at 30",
      { docs: d.docs, code: d.code, error: p.error },
    );
    assert(
      p.issues?.[0]?.driver === "lean" && p.issues[0].exitCode === EXIT.handoff,
      "the wedge's lean entry says lean and keeps the record's own code",
      p.issues?.[0],
    );
    const d2 = await drive({
      argv: ["18", "--json"],
      wedgeMs: 200,
      wedged: true,
      supervised: true,
    });
    const p2 = doc(d2.docs[0]) as {
      issues?: Array<{ issue?: number; status?: string; driver?: string; stateFile?: string }>;
    };
    const missing = p2.issues?.[0];
    assert(
      missing?.issue === 18 &&
        missing.status === "not-started" &&
        missing.driver === undefined &&
        missing.stateFile?.endsWith(path.join(".pi", "lean-state", "18.json")) === true,
      "with neither record the wedge names the LEAN path, because the lean composition stated its engine",
      missing,
    );
    await rm(path.join(repoRoot, ".pi", "lean-state", "17.json"), { force: true });
    delete process.env[SUPERVISED_ENV];
  }

  // ── 15. AC7 (#2836): the verb's own refusal (exit 40) is not overwritten with
  // crash/30 by either tier. A held lock is the refusal the ENGINE raises (a live
  // run owns the issue), so it reaches the guarantee rather than being judged with
  // the argv before any tier starts — and the guarantee's byte rule is what lets it
  // through with its own code.
  //
  // The refusal is injected rather than produced by a lock file on disk: the real
  // `runLean` steals a lock whose owner the liveness judge can prove dead and calls
  // a live one its own, so there is no file that makes the engine refuse without
  // also being the driver's own pid. `test-headless-work-lean-lock.ts` pins that
  // `LeanLockError` is the whole refusal test; here the question is only what the
  // guarantee does with a document the verb already printed at 40.
  {
    process.env[SUPERVISED_ENV] = "1";
    const d = await drive({
      wedgeMs: 200,
      supervised: true,
      throws: new LeanLockError("run already in progress (host 1 2 3) for issue 7"),
    });
    const p = doc(d.docs[0]) as { exitCode?: number; error?: { code?: string } };
    assert(
      d.docs.length === 1 && d.code === EXIT.refused && p.exitCode === EXIT.refused,
      `a lean lock refusal keeps exit 40 through the guarantee (got ${d.code})`,
      { code: d.code, docs: d.docs },
    );
    assert(
      p.error?.code === "refused",
      `the refusal is still a refusal, not a crash (${JSON.stringify(p.error)})`,
      p.error,
    );
    assert(
      !d.out.includes('"crash"'),
      "no crash classification reached the host for a refused start",
      d.out,
    );
    delete process.env[SUPERVISED_ENV];
  }
} finally {
  delete process.env[SUPERVISED_ENV];
  await rm(repoRoot, { recursive: true, force: true });
}

process.exit(exit);
