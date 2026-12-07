/**
 * #2836 — the two "a record exists but cannot be read" arms, pinned at the
 * projection itself.
 *
 * The composition-level cases in the sibling suites can only show what a host
 * reads, and a host reads the SAME bytes for an unreadable classic record and
 * for no classic record at all (`not-started`/30, classic state file) — which is
 * the deliberate pre-#2836 answer the classic arm keeps. So the divergence that
 * #2836 introduced is observable only one level down: the projection's own
 * per-issue answer, where an unreadable LEAN record is `crashed`/30 with
 * `driver: "lean"` and an unreadable CLASSIC one is not. These assertions are the
 * asymmetry as a contract: an edit that collapses either unreadable shape into the
 * no-record answer fails here even though no host-visible document would change.
 *
 * The one arm that needs its own repository is the unreadable LEAN record with no
 * classic record: where `.pi/work-state/` exists as a directory, `readState` meets
 * EISDIR rather than ENOENT, throws, and the projection files the issue as "a
 * classic record exists" — handing it to the both-records arm, which answers
 * crashed/30 as well. Only a repository with no work-state directory at all lets
 * that arm's own answer be observed.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXIT } from "../src/headless/exit-code.ts";
import { projectIssueFromRecords } from "../src/headless/lean-crash-projection.ts";

let exit = 0;
function assert(cond: boolean, msg: string, actual?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${actual !== undefined ? ` (got ${JSON.stringify(actual)})` : ""}`);
    exit = 1;
  }
}

const root = mkdtempSync(path.join(os.tmpdir(), "lean-proj-unreadable-"));
// Declared outside the `try` so the `finally` can always clean it up: it is
// created inside the block, so a failure before it is made must not name a
// binding that never got one.
let leanOnlyRoot: string | undefined;
try {
  mkdirSync(path.join(root, ".pi", "work-state"), { recursive: true });
  mkdirSync(path.join(root, ".pi", "lean-state"), { recursive: true });
  // Garbage bytes: under both engines' names for 301 (the collision), under the
  // classic name only for 300 (so the classic reader is the one that throws and
  // there is nothing for the lean reader to find), and under the LEAN name only
  // for 303 — the arm whose directory must stay absent. The same unreadable bytes
  // read by the two readers answer differently — that is the asymmetry, isolated.
  writeFileSync(path.join(root, ".pi", "work-state", "300.json"), "{ not valid json", "utf8");
  for (const dir of ["work-state", "lean-state"]) {
    writeFileSync(path.join(root, ".pi", dir, "301.json"), "{ not valid json", "utf8");
  }
  // 303 has NO classic directory at all. The eager `mkdirSync` above made one for
  // 300/301, and a directory where `readState` looks is EISDIR, not ENOENT: it
  // throws, the projection files the issue as "a classic record exists", and 303
  // would be answered by the both-records arm — which reports crashed/30 as well,
  // so deleting the unreadable-LEAN-only arm entirely would change nothing here.
  // Seeding 303 in its own repo is what makes its answer attributable to its own arm.
  leanOnlyRoot = mkdtempSync(path.join(os.tmpdir(), "lean-proj-unreadable-lean-"));
  mkdirSync(path.join(leanOnlyRoot, ".pi", "lean-state"), { recursive: true });
  writeFileSync(
    path.join(leanOnlyRoot, ".pi", "lean-state", "303.json"),
    "{ not valid json",
    "utf8",
  );
  // 300: classic record unreadable, no lean record. 301: both unreadable.
  // 302: neither record exists. 303: lean record unreadable, no classic record.
  const classicOnly = await projectIssueFromRecords(root, 300, "lean");
  const bothUnreadable = await projectIssueFromRecords(root, 301, "lean");
  const neither = await projectIssueFromRecords(root, 302, "classic");
  const leanOnly = leanOnlyRoot
    ? await projectIssueFromRecords(leanOnlyRoot, 303, "classic")
    : undefined;

  assert(
    classicOnly.entry.status === "not-started" &&
      classicOnly.entry.exitCode === EXIT.crash &&
      classicOnly.entry.driver === undefined &&
      classicOnly.entry.failure === undefined &&
      classicOnly.stateFile === path.join(root, ".pi", "work-state", "300.json"),
    "an unreadable CLASSIC record keeps the classic arm's own answer: not-started/30, its own classic path, no driver, no failure",
    classicOnly,
  );
  assert(
    bothUnreadable.entry.failure?.kind === "crashed" &&
      bothUnreadable.entry.exitCode === EXIT.crash &&
      bothUnreadable.entry.driver === "lean" &&
      bothUnreadable.stateFile === path.join(root, ".pi", "lean-state", "301.json"),
    "the same unreadable bytes under BOTH engines name both paths and answer crashed/30 with driver lean",
    bothUnreadable,
  );
  assert(
    neither.entry.status === "not-started" &&
      neither.entry.exitCode === EXIT.crash &&
      neither.entry.driver === undefined &&
      neither.stateFile === path.join(root, ".pi", "work-state", "302.json"),
    "no record of either engine is the published not-started/30 answer with no driver key",
    neither,
  );
  assert(
    classicOnly.entry.status === neither.entry.status &&
      classicOnly.entry.exitCode === neither.entry.exitCode,
    "the two answers agree on status and code — the asymmetry is which record the projection read, not what the host does next",
  );
  // The arm the sibling suites cannot reach: an unreadable lean record with NO
  // classic record at all, asked for as the classic engine. It is the only shape
  // whose answer depends on this arm existing — the both-records collision answers
  // crashed/30 too — so this is the case that fails if the arm is collapsed into
  // the no-record answer. Its `status` word is `not-started` BY DESIGN (the entry
  // reuses the no-record shape, and the classic arm gives the same word for the
  // same code 30), so what is pinned is what only this arm writes: the `failure`
  // that names the unreadable record, the `driver` that names the engine, and the
  // LEAN path as the file a person should open — where the no-record arm, asked as
  // classic, would name the classic path.
  assert(
    leanOnly?.entry.failure?.kind === "crashed" &&
      (leanOnly.entry.failure.message ?? "").includes("cannot be read") &&
      (leanOnly.entry.failure.message ?? "").includes("303.json") &&
      leanOnly.entry.exitCode === EXIT.crash &&
      leanOnly.entry.driver === "lean" &&
      leanOnly.stateFile === path.join(leanOnlyRoot ?? "", ".pi", "lean-state", "303.json"),
    "an unreadable LEAN record with no classic record is crashed/30 with driver lean and names the unreadable file, even asked for as classic — an unreadable record is never evidence no run happened",
    leanOnly,
  );
  assert(
    leanOnly?.entry.driver === "lean" &&
      neither.entry.driver === undefined &&
      neither.entry.failure === undefined &&
      neither.stateFile === path.join(root, ".pi", "work-state", "302.json"),
    "a genuine absence names the classic path and claims no engine and no failure, so the two answers cannot be the same arm",
    { unreadable: leanOnly?.entry, absent: neither.entry },
  );
} finally {
  rmSync(root, { recursive: true, force: true });
  if (leanOnlyRoot) rmSync(leanOnlyRoot, { recursive: true, force: true });
}

process.exit(exit);
