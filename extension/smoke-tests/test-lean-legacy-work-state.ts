#!/usr/bin/env bun
/**
 * The upgrade path from a deleted engine: a lean run on an issue whose legacy
 * `.pi/work-state/<issue>.json` is still on disk REFUSES, and a legacy file for
 * ANOTHER issue is ignored.
 *
 * Nothing alive resumes a classic record, so a silent resume would hand the
 * host a verdict no engine wrote, and a silent ignore would let the same
 * number carry two records with two answers. The refusal names the file to
 * remove and the lean call form, and nothing else.
 *
 * Rows:
 *   - the refusal arm, reached through the real `runWorkLean` (the seat the
 *     slash command and both agent tools share), pinned BEFORE any record is
 *     written — a refusal that wrote a lean record would answer the collision
 *     differently on the next start;
 *   - the refusal's message: it names the classic file and the `/work <issue>`
 *     form, and names no other command;
 *   - the headless verb answers the same refusal at 40, with its text and file;
 *   - a legacy file for a DIFFERENT issue is ignored: issue 2002 starts while
 *     `.pi/work-state/2001.json` sits on disk;
 *   - the projection's collision arm is that refusal: with a legacy record the
 *     issue answers crashed/30 naming the classic file to remove, and a legacy
 *     record for another issue never touches this issue's projection.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXIT } from "../src/headless/exit-code.ts";
import { projectIssueFromRecords } from "../src/headless/lean-crash-projection.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import { runWorkLean } from "../src/lean/command.ts";
import { runVerb } from "./headless-verb-harness.ts";

let exit = 0;
function assert(cond: boolean, msg: string, actual?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${actual !== undefined ? ` (got ${JSON.stringify(actual)})` : ""}`);
    exit = 1;
  }
}

/**
 * A legacy classic record copied from the committed fixture, re-numbered.
 *
 * The upgrade behaviour is pinned against the REAL bytes the deleted driver
 * wrote — the committed `claimant-1421-running-live.json` — not a hand-written
 * stand-in that could drift from the schema nobody runs any more. `@…`
 * placeholders are inert to the projection, which reads only existence; the
 * issue field is rewritten so the file under `<issue>.json` describes that
 * issue, the way the driver left it.
 */
function seedLegacy(root: string, issue: number): string {
  const dir = path.join(root, ".pi", "work-state");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${issue}.json`);
  const fixture = JSON.parse(
    readFileSync(
      path.join(import.meta.dirname, "fixtures", "work-state", "claimant-1421-running-live.json"),
      "utf8",
    ),
  ) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...fixture, issue }));
  return file;
}

const repo = mkdtempSync(path.join(os.tmpdir(), "lean-legacy-work-state-"));
try {
  // ── The refusal arm through the run entry.
  {
    const issue = 2001;
    const file = seedLegacy(repo, issue);
    const { summary, result } = await runWorkLean(repo, issue);
    assert(
      result.code === EXIT.refused,
      `a lean run on an issue with a legacy classic record refuses at ${EXIT.refused} (got ${result.code})`,
      { code: result.code, state: result.state },
    );
    assert(
      !existsSync(path.join(repo, ".pi", "lean-state", `${issue}.json`)),
      "the refusal writes NO lean record — the legacy file is never adopted or resumed",
    );
    assert(existsSync(file), "the refusal removes nothing: the operator decides what to delete");
    const reason = result.run.result?.reason ?? "";
    assert(
      reason.includes(file),
      `the refusal names the legacy file to remove (${JSON.stringify(file)})`,
      reason,
    );
    assert(reason.includes(`/work ${issue}`), "the refusal names the lean call form", reason);
    assert(
      summary.includes(file),
      "the summary line carries the same refusal — the host reads the one line",
      summary,
    );
    // The record the refusal wrote (a terminal `handed-back`) still loads and
    // still says the same thing, so a second start cannot drift into a resume.
    const again = await runWorkLean(repo, issue);
    assert(
      again.result.code === EXIT.refused && (again.result.run.result?.reason ?? "").includes(file),
      "a second start answers the same refusal, never a resume of the legacy record",
      again.result.code,
    );
  }

  // ── The headless verb reports the refusal, rather than rejecting its outcome.
  {
    const issue = 2005;
    const file = seedLegacy(repo, issue);
    const r = await runVerb("work-lean", [String(issue)], repo, (argv, ctx) =>
      runWorkLeanVerb(argv, ctx),
    );
    const error = r.doc.error as { code?: string; message?: string } | undefined;
    assert(r.code === EXIT.refused, `the headless verb exits with the refusal (${r.code})`, r.doc);
    assert(
      error?.code === "refused",
      `the headless verb carries the refusal (${String(error?.code)})`,
      r.doc,
    );
    assert(
      error?.message?.includes(path.relative(repo, file)) === true,
      "the headless refusal names the legacy file",
      error?.message,
    );
    assert(
      r.violations.length === 0,
      `the headless output contract holds (${r.violations.join("; ")})`,
    );
  }

  // ── A legacy file for ANOTHER issue is ignored.
  {
    const other = 2002;
    const running = 2003;
    seedLegacy(repo, other);
    const { result } = await runWorkLean(repo, running);
    assert(
      result.code !== EXIT.refused && result.code !== EXIT.crash,
      `a legacy record for issue ${other} never refuses a run on issue ${running} (code ${result.code})`,
      { code: result.code, reason: result.run.result?.reason },
    );
    const reason = result.run.result?.reason ?? "";
    assert(
      !reason.includes(`${other}.json`),
      "the run's own reason never names the other issue's legacy file",
      reason,
    );
  }

  // ── The projection's collision arm is the refusal.
  {
    const colliding = 2004;
    const file = seedLegacy(repo, colliding);
    mkdirSync(path.join(repo, ".pi", "lean-state"), { recursive: true });
    const leanFile = path.join(repo, ".pi", "lean-state", `${colliding}.json`);
    // A live, non-terminal lean record: before the refusal arm existed, the
    // collision answered with a crash that told the operator to pick a side.
    writeFileSync(
      leanFile,
      JSON.stringify({
        schema: 1,
        issue: colliding,
        version: "0.0.0-test",
        models: {},
        baseSha: "",
        branch: `feature/issue-${colliding}-x`,
        state: "ready",
        counters: { buildAttempts: 0, reviewDone: false, draft: false },
        steps: [],
      }),
    );
    const both = await projectIssueFromRecords(repo, colliding);
    assert(
      both.entry.failure?.kind === "crashed" &&
        both.entry.exitCode === EXIT.crash &&
        (both.entry.failure.message ?? "").includes(file) &&
        (both.entry.failure.message ?? "").includes("/work"),
      "a legacy record beside a lean record answers crashed/30 naming the classic file to remove",
      both.entry.failure,
    );
    const untouched = await projectIssueFromRecords(repo, 2007);
    assert(
      untouched.entry.status === "not-started" &&
        untouched.entry.failure === undefined &&
        untouched.stateFile === path.join(repo, ".pi", "lean-state", "2007.json"),
      "an issue no legacy file describes answers its own no-record row, naming the lean path — the refusal never spreads past its own issue",
      untouched,
    );
    // The projection's answer for the colliding issue never names the lean
    // call as a command to run for free — it is the refusal's words, with the
    // file named first.
    assert(
      (both.entry.failure?.message ?? "").indexOf(file) <
        (both.entry.failure?.message ?? "").indexOf("/work"),
      "the message names the file before it names the call to re-run",
      both.entry.failure,
    );
  }
} finally {
  rmSync(repo, { recursive: true, force: true });
}

process.exit(exit);
