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
 * classic record: where `.pi/work-state/` holds a DIRECTORY at the record's name,
 * `readState` meets EISDIR rather than ENOENT, throws, and EISDIR is not an
 * absence code — the projection files the issue as "a classic record exists",
 * handing it to the both-records arm, which answers crashed/30 as well. Only a
 * repository with no work-state directory at all lets that arm's own answer be
 * observed.
 *
 * Absence is decided by errno on the classic side too, and the 304/305/306 rows
 * pin the other half of #2836: `readState` swallows ENOENT itself and this module
 * reads ENOTDIR (a parent that turned out to be a regular file) as absence — the
 * same pair `loadRun` applies to the lean record. 304 is one unreadable lean
 * record under a classic path whose parent is a regular file (ENOTDIR — no classic
 * record, so the unreadable-LEAN arm answers); 305 is the same lean bytes under a
 * record name that is a directory (EISDIR — a classic record exists, so the
 * collision arm answers); 306 is the control that keeps 304 honest: a classic
 * record whose read SUCCEEDS in a repo with no lean side at all, which the
 * classic arm must still project. A classic record has no terminal status to
 * report while it reads `running`, so the row pins the three fields only the
 * classic arm writes — `driver: "classic"`, the classic `stateFile`, and the
 * ABSENCE of the lean arm's `failure`.
 *
 * The 4848/4849/4850 rows then pin the same three classic shapes through the
 * function the runner's own wedge arm calls (`projectFromStateFiles`, which
 * `wedgedRun` delegates to), with a byte-for-byte check that the wedge document's
 * `issues[]` ARE that function's output for the same repo and issues — so the
 * asymmetry above can never be quietly changed on one call site while the other
 * keeps the old answer.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectFromStateFiles, wedgedRun } from "../src/headless/ensure-result.ts";
import { EXIT } from "../src/headless/exit-code.ts";
import { projectIssueFromRecords } from "../src/headless/lean-crash-projection.ts";
import { initialState } from "../src/workflow-state.ts";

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
/** A repo whose `.pi/work-state` is a regular file: the classic read gets ENOTDIR. */
let notdirRoot: string | undefined;
/** A repo with a readable classic record and no lean directory at all. */
let notdirReadableRoot: string | undefined;
/** The repo the wedge-arm rows build, declared outside the `try` for the `finally`. */
let wedgeRepo: string | undefined;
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
  // 300/301, and a DIRECTORY at a record's name makes `readState` meet EISDIR and
  // throw — a failed read that is not an absence code — so the projection files the
  // issue as "a classic record exists", and 303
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
  // 304/305: one unreadable LEAN record whose classic read fails two different
  // ways — ENOTDIR (absence, so the unreadable-LEAN arm answers) and EISDIR (a
  // real record, so the collision arm answers). 306: a READABLE classic record
  // with no lean side, the control that says a classic record is still read when
  // nothing about it is ENOTDIR-shaped.
  notdirRoot = mkdtempSync(path.join(os.tmpdir(), "lean-proj-notdir-"));
  mkdirSync(path.join(notdirRoot, ".pi"), { recursive: true });
  // `.pi/work-state` as a FILE: the classic record's name lives under it, so the
  // classic read of that name is ENOTDIR whatever the record's bytes would be.
  writeFileSync(path.join(notdirRoot, ".pi", "work-state"), "not a directory", "utf8");
  mkdirSync(path.join(notdirRoot, ".pi", "lean-state"), { recursive: true });
  writeFileSync(path.join(notdirRoot, ".pi", "lean-state", "304.json"), "{ not valid json", "utf8");
  // 305 lives in the FIRST repo, where `.pi/work-state/` is a real directory, and
  // its record NAME is a directory: the classic read of it is EISDIR, which is a
  // record that exists, so the collision arm answers. Same lean bytes as 304.
  mkdirSync(path.join(root, ".pi", "work-state", "305.json"));
  writeFileSync(path.join(root, ".pi", "lean-state", "305.json"), "{ not valid json", "utf8");
  notdirReadableRoot = mkdtempSync(path.join(os.tmpdir(), "lean-proj-classic-read-"));
  mkdirSync(path.join(notdirReadableRoot, ".pi", "work-state"), { recursive: true });
  writeFileSync(
    path.join(notdirReadableRoot, ".pi", "work-state", "306.json"),
    JSON.stringify({ ...initialState(306), eventLog: [] }),
    "utf8",
  );

  // 300: classic record unreadable, no lean record. 301: both unreadable.
  // 302: neither record exists. 303: lean record unreadable, no classic record.
  // 304: lean record unreadable, classic read is ENOTDIR. 305: same, classic
  // read is EISDIR. 306: a readable classic record, no lean record.
  const classicOnly = await projectIssueFromRecords(root, 300, "lean");
  const bothUnreadable = await projectIssueFromRecords(root, 301, "lean");
  const neither = await projectIssueFromRecords(root, 302, "classic");
  const leanOnly = leanOnlyRoot
    ? await projectIssueFromRecords(leanOnlyRoot, 303, "classic")
    : undefined;
  const enotdirLean = notdirRoot
    ? await projectIssueFromRecords(notdirRoot, 304, "classic")
    : undefined;
  const eisdirLean = await projectIssueFromRecords(root, 305, "classic");
  const classicOnlyEnotdirRepo = notdirReadableRoot
    ? await projectIssueFromRecords(notdirReadableRoot, 306, "classic")
    : undefined;

  assert(
    classicOnly.entry.status === "not-started" &&
      classicOnly.entry.exitCode === EXIT.crash &&
      classicOnly.entry.driver === undefined &&
      classicOnly.entry.failure === undefined &&
      classicOnly.stateFile === path.join(root, ".pi", "work-state", "300.json"),
    "an unreadable CLASSIC record (garbage JSON — a failed read that is not an absence code) keeps the classic arm's own answer: not-started/30, its own classic path, no driver, no failure",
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
  // ── ENOTDIR on the CLASSIC read is absence, the same rule `loadRun` applies to
  // the lean record. The mutant that reads any classic throw as "a record exists"
  // takes 304 into the both-records collision: same code, same driver, so only
  // the words name the arm — and a collision message always cites `work-state`.
  assert(
    enotdirLean?.entry.failure?.kind === "crashed" &&
      enotdirLean.entry.exitCode === EXIT.crash &&
      enotdirLean.entry.driver === "lean" &&
      (enotdirLean.entry.failure.message ?? "").includes("cannot be read") &&
      (enotdirLean.entry.failure.message ?? "").includes("304.json") &&
      !(enotdirLean.entry.failure.message ?? "").includes("both the classic record") &&
      enotdirLean.stateFile === path.join(notdirRoot ?? "", ".pi", "lean-state", "304.json"),
    "an ENOTDIR classic read is NO classic record: the unreadable lean record alone answers its own arm (crashed/30, driver lean, naming the lean file), never the both-records collision",
    enotdirLean,
  );
  assert(
    eisdirLean.entry.failure?.kind === "crashed" &&
      eisdirLean.entry.exitCode === EXIT.crash &&
      eisdirLean.entry.driver === "lean" &&
      (eisdirLean.entry.failure.message ?? "").includes("both the classic record") &&
      (eisdirLean.entry.failure.message ?? "").includes("work-state") &&
      (eisdirLean.entry.failure.message ?? "").includes("lean-state"),
    "the same lean bytes under a work-state DIRECTORY are EISDIR, not absence: a classic record exists and the collision names both paths — the ENOTDIR rule did not widen to every failed read",
    eisdirLean,
  );
  assert(
    classicOnlyEnotdirRepo?.entry.driver === "classic" &&
      classicOnlyEnotdirRepo.entry.failure === undefined &&
      classicOnlyEnotdirRepo.entry.exitCode === EXIT.crash &&
      classicOnlyEnotdirRepo.stateFile ===
        path.join(notdirReadableRoot ?? "", ".pi", "work-state", "306.json"),
    "a classic record whose read succeeds still takes the classic arm — driver classic, the classic path, and none of the lean arm's failure — so 304 cannot pass by every read being treated as absence",
    classicOnlyEnotdirRepo,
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

  // ── The same three classic shapes through the function the runner's OWN wedge
  // arm projects with. `ensure-result.ts`'s `projectFromStateFiles` is what
  // `wedgedRun` delegates to (#2836), so an edit that moved one call site to a
  // different answer would leave the per-issue rows above green and this row red.
  // 4848 is a record whose bytes cannot be read; 4849 is no record at all and
  // shares 4848's status and code, differing only in the path it names — which is
  // why the byte-equality check cannot do this row's work alone; 4850 is a classic
  // record that IS readable, and so projects `driver: "classic"` at its own code.
  {
    const wedgeRoot = mkdtempSync(path.join(os.tmpdir(), "lean-proj-wedge-"));
    wedgeRepo = wedgeRoot;
    mkdirSync(path.join(wedgeRoot, ".pi", "work-state"), { recursive: true });
    writeFileSync(path.join(wedgeRoot, ".pi", "work-state", "4848.json"), "{ not valid json");
    const readable = initialState(4850);
    readable.pipelineState.status = "handoff";
    writeFileSync(
      path.join(wedgeRoot, ".pi", "work-state", "4850.json"),
      JSON.stringify({ ...readable, eventLog: [] }),
    );
    const issues = [4848, 4849, 4850];
    const shipped = await projectFromStateFiles(wedgeRoot, issues);
    const wedged = await wedgedRun(wedgeRoot, issues, "test");
    assert(
      JSON.stringify(wedged.results) === JSON.stringify(shipped),
      "the wedge arm's issues[] are the shipped projection's bytes for the same repo and issues — the two call sites cannot answer differently",
      { shipped, wedged: wedged.results },
    );
    const by = new Map(shipped.map((r) => [r.issue, r]));
    assert(
      by.get(4848)?.status === "not-started" &&
        by.get(4848)?.exitCode === EXIT.crash &&
        by.get(4848)?.driver === undefined &&
        by.get(4848)?.stateFile === path.join(wedgeRoot, ".pi", "work-state", "4848.json"),
      "an unreadable CLASSIC record is still a record: the classic arm answers it, naming its OWN unreadable path at exit 30",
      by.get(4848),
    );
    assert(
      by.get(4849)?.status === "not-started" &&
        by.get(4849)?.exitCode === EXIT.crash &&
        by.get(4849)?.driver === undefined &&
        by.get(4849)?.stateFile === path.join(wedgeRoot, ".pi", "work-state", "4849.json"),
      "the genuine absence beside it earns the same words and code but names its OWN path — so 4848's row is the failed read, not an absence",
      by.get(4849),
    );
    assert(
      by.get(4850)?.driver === "classic" && by.get(4850)?.exitCode === EXIT.handoff,
      "a classic record whose bytes DO read still projects driver classic at its own code beside them",
      by.get(4850),
    );
    assert(
      wedged.exitCode === EXIT.crash,
      `the wedge run's overall code is the crash code (got ${wedged.exitCode})`,
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
  if (leanOnlyRoot) rmSync(leanOnlyRoot, { recursive: true, force: true });
  if (notdirRoot) rmSync(notdirRoot, { recursive: true, force: true });
  if (notdirReadableRoot) rmSync(notdirReadableRoot, { recursive: true, force: true });
  if (wedgeRepo) rmSync(wedgeRepo, { recursive: true, force: true });
}

process.exit(exit);
