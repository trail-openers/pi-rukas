/**
 * The "a record exists but cannot be read" arms, and the legacy-record refusal,
 * pinned at the projection itself.
 *
 * The composition-level cases in the sibling suites can only show what a host
 * reads, and a host reads the SAME bytes for an unreadable lean record and for
 * no lean record at all (`not-started`/30, lean state file) — which is the
 * answer a silent ignore would give. So the divergence is observable only one
 * level down: the projection's own per-issue answer, where an unreadable LEAN
 * record is `crashed`/30 with `driver: "lean"` and an absent one is not. These
 * assertions are the asymmetry as a contract: an edit that collapses either
 * unreadable shape into the no-record answer fails here even though no
 * host-visible document would change.
 *
 * The same module answers the operator's upgrade question: a legacy
 * `.pi/work-state/<issue>.json` for the issue — readable, garbage, a directory
 * at the record's name, or under a parent that is a regular file — is never
 * projected as a verdict. `ENOENT`/`ENOTDIR` are the absence codes; every other
 * read failure counts as a record that exists, and the loud refusal is the safe
 * answer for bytes nobody can interpret. A legacy file for ANOTHER issue is
 * ignored, which is the row that keeps the refusal per-issue rather than
 * repo-wide.
 *
 * The 4848/4849 rows then pin the same shapes through the function the runner's
 * own wedge arm calls (`projectFromStateFiles`, which `wedgedRun` delegates
 * to), with a byte-for-byte check that the wedge document's `issues[]` ARE that
 * function's output for the same repo and issues — so the asymmetry above can
 * never be quietly changed on one call site while the other keeps the old
 * answer.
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

/** The lean record shape a fresh run sits in, as bytes. */
function leanRecordBytes(issue: number): string {
  return JSON.stringify({
    schema: 1,
    issue,
    version: "0.0.0-test",
    models: {},
    baseSha: "",
    branch: `feature/issue-${issue}-x`,
    state: "ready",
    counters: { buildAttempts: 0, reviewDone: false, draft: false },
    steps: [],
  });
}

const root = mkdtempSync(path.join(os.tmpdir(), "lean-proj-unreadable-"));
// Declared outside the `try` so the `finally` can always clean it up: they are
// created inside the block, so a failure before one is made must not name a
// binding that never got one.
let leanOnlyRoot: string | undefined;
/** A repo whose `.pi/work-state` is a regular file: the legacy read gets ENOTDIR. */
let notdirRoot: string | undefined;
/** The repo the wedge-arm rows build, declared outside the `try` for the `finally`. */
let wedgeRepo: string | undefined;
try {
  mkdirSync(path.join(root, ".pi", "work-state"), { recursive: true });
  mkdirSync(path.join(root, ".pi", "lean-state"), { recursive: true });
  // 300: a garbage legacy record and no lean record — the upgrade refusal, whose
  // message must name the file even though nothing about its bytes parses.
  writeFileSync(path.join(root, ".pi", "work-state", "300.json"), "{ not valid json", "utf8");
  // 301: garbage under BOTH names — the collision answers with the same refusal.
  for (const dir of ["work-state", "lean-state"]) {
    writeFileSync(path.join(root, ".pi", dir, "301.json"), "{ not valid json", "utf8");
  }
  // 303 has NO legacy record at all. The eager `mkdirSync` above made one for
  // 300/301, and a directory at the legacy name is bytes that exist, so the
  // refusal arm would answer 303 — which reports crashed/30 as well, so deleting
  // the unreadable-LEAN-only arm entirely would change nothing here. Seeding 303
  // in its own repo is what makes its answer attributable to its own arm.
  leanOnlyRoot = mkdtempSync(path.join(os.tmpdir(), "lean-proj-unreadable-lean-"));
  mkdirSync(path.join(leanOnlyRoot, ".pi", "lean-state"), { recursive: true });
  writeFileSync(
    path.join(leanOnlyRoot, ".pi", "lean-state", "303.json"),
    "{ not valid json",
    "utf8",
  );
  // 304: one unreadable LEAN record whose legacy read gets ENOTDIR — absence, so
  // the unreadable-LEAN arm answers and the refusal arm stays silent.
  notdirRoot = mkdtempSync(path.join(os.tmpdir(), "lean-proj-notdir-"));
  mkdirSync(path.join(notdirRoot, ".pi"), { recursive: true });
  // `.pi/work-state` as a FILE: the legacy record's name lives under it, so the
  // legacy read of that name is ENOTDIR whatever the record's bytes would be.
  writeFileSync(path.join(notdirRoot, ".pi", "work-state"), "not a directory", "utf8");
  mkdirSync(path.join(notdirRoot, ".pi", "lean-state"), { recursive: true });
  writeFileSync(path.join(notdirRoot, ".pi", "lean-state", "304.json"), "{ not valid json", "utf8");
  // 305 lives in the FIRST repo, where `.pi/work-state/` is a real directory, and
  // its record NAME is a directory: the legacy read of it is EISDIR, which is not
  // an absence code — bytes exist, so the refusal arm answers. Same lean bytes as
  // 304: only the errno shape of the legacy read differs.
  mkdirSync(path.join(root, ".pi", "work-state", "305.json"));
  writeFileSync(path.join(root, ".pi", "lean-state", "305.json"), "{ not valid json", "utf8");
  // 306: a legacy file for ANOTHER issue beside a clean lean record for 307 —
  // the row that says the refusal is per issue, not per repo.
  writeFileSync(
    path.join(root, ".pi", "work-state", "306.json"),
    JSON.stringify(initialState(306)),
    "utf8",
  );
  writeFileSync(path.join(root, ".pi", "lean-state", "307.json"), leanRecordBytes(307), "utf8");

  // 302: neither record exists.
  const legacyOnly = await projectIssueFromRecords(root, 300);
  const both = await projectIssueFromRecords(root, 301);
  const neither = await projectIssueFromRecords(root, 302);
  const leanOnly = leanOnlyRoot
    ? await projectIssueFromRecords(leanOnlyRoot, 303)
    : undefined;
  const enotdirLean = notdirRoot ? await projectIssueFromRecords(notdirRoot, 304) : undefined;
  const eisdirLean = await projectIssueFromRecords(root, 305);
  const neighbour = await projectIssueFromRecords(root, 307);

  assert(
    legacyOnly.entry.failure?.kind === "crashed" &&
      legacyOnly.entry.exitCode === EXIT.crash &&
      legacyOnly.entry.driver === "lean" &&
      (legacyOnly.entry.failure.message ?? "").includes("300.json") &&
      legacyOnly.entry.stateFile === path.join(root, ".pi", "lean-state", "300.json"),
    "a legacy classic record (unreadable garbage — a failed read that is not an absence code) is refused, naming the classic file to remove and pointing the person at the lean record",
    legacyOnly,
  );
  assert(
    both.entry.failure?.kind === "crashed" &&
      both.entry.exitCode === EXIT.crash &&
      both.entry.driver === "lean" &&
      both.entry.stateFile === path.join(root, ".pi", "lean-state", "301.json"),
    "the same bytes under BOTH names answer the upgrade refusal with driver lean",
    both,
  );
  assert(
    neither.entry.status === "not-started" &&
      neither.entry.exitCode === EXIT.crash &&
      neither.entry.driver === undefined &&
      neither.entry.failure === undefined &&
      neither.stateFile === path.join(root, ".pi", "lean-state", "302.json"),
    "a genuine absence names the lean path and claims no engine and no failure",
    neither,
  );

  // The arm the sibling suites cannot reach: an unreadable lean record with NO
  // legacy record at all. It is the only shape whose answer depends on this arm
  // existing — the legacy refusal answers crashed/30 too — so this is the case
  // that fails if the arm is collapsed into the no-record answer. Its `status`
  // word is `not-started` BY DESIGN (the entry reuses the no-record shape, and
  // the same code 30 is honest for both), so what is pinned is what only this
  // arm writes: the `failure` that names the unreadable record, the `driver`
  // that names the engine, and the LEAN path as the file a person should open.
  assert(
    leanOnly?.entry.failure?.kind === "crashed" &&
      (leanOnly.entry.failure.message ?? "").includes("cannot be read") &&
      (leanOnly.entry.failure.message ?? "").includes("303.json") &&
      leanOnly.entry.exitCode === EXIT.crash &&
      leanOnly.entry.driver === "lean" &&
      leanOnly.stateFile === path.join(leanOnlyRoot ?? "", ".pi", "lean-state", "303.json"),
    "an unreadable LEAN record with no legacy file is crashed/30 with driver lean and names the unreadable file — an unreadable record is never evidence no run happened",
    leanOnly,
  );
  assert(
    enotdirLean?.entry.failure?.kind === "crashed" &&
      (enotdirLean.entry.failure.message ?? "").includes("cannot be read") &&
      !(enotdirLean.entry.failure.message ?? "").includes("legacy classic"),
    "a legacy read that gets ENOTDIR is absence: the unreadable-LEAN arm answers, not the refusal — the absence pair is honored",
    enotdirLean,
  );
  assert(
    eisdirLean.entry.failure?.kind === "crashed" &&
      eisdirLean.entry.driver === "lean" &&
      (eisdirLean.entry.failure.message ?? "").includes("legacy classic") &&
      (eisdirLean.entry.failure.message ?? "").includes("305.json"),
    "the same lean bytes under a work-state DIRECTORY are EISDIR, not absence: bytes exist and the refusal answers — the ENOTDIR rule did not widen to every failed read",
    eisdirLean,
  );
  assert(
    neighbour.entry.failure?.kind === "crashed" &&
      (neighbour.entry.failure.message ?? "").includes("ended in") &&
      !(neighbour.entry.failure.message ?? "").includes("legacy classic") &&
      !(neighbour.entry.failure.message ?? "").includes("306") &&
      neighbour.entry.stateFile === path.join(root, ".pi", "lean-state", "307.json"),
    "a legacy file for ANOTHER issue is ignored: the neighbouring record's own row answers, and the refusal never names the other issue's file",
    neighbour,
  );

  // ── The same shapes through the function the runner's OWN wedge arm projects
  // with. `ensure-result.ts`'s `projectFromStateFiles` is what `wedgedRun`
  // delegates to, so an edit that moved one call site to a different answer
  // would leave the per-issue rows above green and this row red. 4848 is a
  // record whose bytes cannot be read; 4849 is no record at all and shares
  // 4848's status and code, differing only in the message it carries — which is
  // why the byte-equality check cannot do this row's work alone; 4850 is a
  // legacy record alone, which the wedge arm must also refuse rather than
  // project as a verdict.
  {
    const wedgeRoot = mkdtempSync(path.join(os.tmpdir(), "lean-proj-wedge-"));
    wedgeRepo = wedgeRoot;
    mkdirSync(path.join(wedgeRoot, ".pi", "work-state"), { recursive: true });
    mkdirSync(path.join(wedgeRoot, ".pi", "lean-state"), { recursive: true });
    writeFileSync(path.join(wedgeRoot, ".pi", "work-state", "4848.json"), "{ not valid json");
    writeFileSync(
      path.join(wedgeRoot, ".pi", "lean-state", "4848.json"),
      "{ not valid json",
    );
    writeFileSync(path.join(wedgeRoot, ".pi", "work-state", "4850.json"), "{ not valid json");
    const by = await projectFromStateFiles(wedgeRoot, [4848, 4849, 4850]);
    const wedged = await wedgedRun(wedgeRoot, [4848, 4849, 4850], "test");
    assert(
      JSON.stringify(wedged.results) === JSON.stringify(by),
      "the wedge arm's issues[] are the shipped projection's bytes for the same repo and issues — the two call sites cannot answer differently",
      { shipped: by, wedged: wedged.results },
    );
    assert(
      by[0]?.status === "not-started" &&
        by[0]?.exitCode === EXIT.crash &&
        by[0]?.driver === "lean" &&
        (by[0]?.failure?.message ?? "").includes("4848.json"),
      "an unreadable record is refused, not answered: naming its own path at exit 30",
      by[0],
    );
    assert(
      by[1]?.status === "not-started" &&
        by[1]?.exitCode === EXIT.crash &&
        by[1]?.driver === undefined &&
        by[1]?.failure === undefined,
      "the genuine issue beside it earns not-started with no failure at all — so 4848's row is a real refusal, not an absence dressed up",
      by[1],
    );
    assert(
      by[2]?.failure?.kind === "crashed" &&
        (by[2]?.failure?.message ?? "").includes("4850.json") &&
        (by[2]?.failure?.message ?? "").includes("/work 4850"),
      "a legacy record alone is refused with the operator's fix in its message: the file to remove and the call to re-run",
      by[2],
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
  if (wedgeRepo) rmSync(wedgeRepo, { recursive: true, force: true });
}

process.exit(exit);
