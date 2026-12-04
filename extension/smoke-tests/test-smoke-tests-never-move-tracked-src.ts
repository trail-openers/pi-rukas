#!/usr/bin/env bun
/**
 * No smoke test moves, renames or rewrites a tracked file under `extension/src/` (#2808).
 *
 * `lib/lean-continuation-preflight-probe.ts` hid the guard companion by renaming the real
 * `src/child-guards.ts` aside for the duration of one `statSync`, and renaming it back afterwards. Two
 * failures follow from that shape, and neither is a flake an operator can trust away:
 *
 *   (1) the loop runs several test files at once, so any file that reads the companion during that
 *       window fails with ENOENT — which files overlap is a property of the shard order, so adding an
 *       unrelated test file makes the failure appear and disappear;
 *   (2) a probe killed between the two moves leaves the working copy broken until someone notices.
 *
 * A canary that reads the tree AFTER the probe has restored what it moved says nothing about either:
 * the window is the thing that must be caught, and so is the kill. So the observation is taken INSIDE
 * the window, by the `mv` the probe itself runs.
 *
 * `lib/lean-tracked-src-guard.ts` puts a `mv` of our own ahead of the real one on PATH. It refuses any
 * move out of `extension/src` — reporting the exit 1 and the stderr `mv` gives a file that is not
 * there, which is what makes the refusal a real one the probe must survive — and at that instant, where
 * the moving probe would have had the file gone, it records what the tree looked like: existence, the
 * first entries with their blob digests, and `git status` in git's own words. The canary reads that
 * witness back. A probe that never moved anything has a clean witness and a refusal; the moving probe
 * has a witness taken a moment too late to hide anything, and a tree that was empty for everyone else.
 *
 * Offline: no model, no token, no `pi` dispatch.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CHILD_GUARDS_PATH } from "../src/child-guards.ts";
import {
  GUARD_REFUSAL_TAG,
  GUARD_WATCHED_DIR,
  WATCHED_COMPANION,
  type GuardRecord,
  type MidRunWitness,
  blobOf,
  parseWitness,
} from "./lib/lean-tracked-src-guard-paths.ts";
import {
  type GuardStage,
  createTrackedSourceGuard,
} from "./lib/lean-tracked-src-guard.ts";

const SELF = "test-smoke-tests-never-move-tracked-src.ts";
let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${SELF}: ${msg}`);
    failed += 1;
  }
}

const REPO = join(import.meta.dirname, "..", "..");
const PROBE = join(import.meta.dirname, "lib", "lean-continuation-preflight-probe.ts");
const CHILD_GUARDS = join(REPO, WATCHED_COMPANION);

/** The companion's committed blob — the thing the probe must never be able to change. */
const committed = spawnSync("git", ["hash-object", WATCHED_COMPANION], {
  cwd: REPO,
  encoding: "utf8",
});
const committedBlob = committed.status === 0 ? committed.stdout.trim() : `unreadable:${committed.status}`;

/** `git status --porcelain` over the watched tree: empty while every tracked file is where the commit left it. */
function porcelain(): { out: string; status: number } {
  const r = spawnSync("git", ["status", "--porcelain", "--", WATCHED_COMPANION], {
    cwd: REPO,
    encoding: "utf8",
  });
  return { out: r.stdout.trim(), status: r.status };
}

/** The companion's live bytes, hashed the way `git hash-object` hashes them. */
function liveBlob(): string {
  try {
    return blobOf(readFileSync(CHILD_GUARDS));
  } catch (err) {
    return `unreadable(${(err as NodeJS.ErrnoException).code ?? String(err)})`;
  }
}

/** One probe run, guarded by the `mv` shim, with the probe's own stdout/stderr kept for the rows. */
type ProbeRun = {
  /** The probe's single JSON answer, or null when it printed no such line. */
  report: Record<string, unknown> | null;
  /** What the shim recorded: the `mv`s the probe ran, and the tree at each refusal. */
  records: GuardRecord[];
  /** Every witness the shim took, in order. */
  witnesses: MidRunWitness[];
  /** The probe's stdout and stderr, for the row that reads the refusal line back. */
  stdout: string;
  stderr: string;
  /** The signal that ended the probe, when a kill row ended it. */
  signal: string | null;
  /** True when the probe exited on its own. */
  exitedCleanly: boolean;
};

/**
 * Run the probe under the `mv` guard.
 *
 * `killAfter` makes the harness SIGKILL the probe the instant the guard log shows the event named —
 * before the probe's `finally` can run, which is the only way to ask "what if it died here?". `null`
 * lets it finish.
 *
 * The kill arm goes through `spawn` and not `spawnSync`: a synchronous spawn blocks this process for the
 * probe's whole life, so a poll of the guard log could only ever run after the probe was already gone,
 * and a kill issued there lands on nothing. The watcher polls the same log the guard writes, which is
 * how it catches the probe between its two moves rather than after them.
 */
async function runProbe(opts: { killAfter?: "mv" | "preflight" }): Promise<ProbeRun> {
  const stage: GuardStage = createTrackedSourceGuard({
    watchedDir: GUARD_WATCHED_DIR,
    repo: REPO,
    label: "never-move-probe",
  });
  const env = { ...process.env, ...stage.env };
  let stdout = "";
  let stderr = "";
  let signal: string | null = null;
  let status: number | null = null;
  let records: GuardRecord[] = [];
  const child = spawn(process.execPath, [PROBE, CHILD_GUARDS], { env });
  child.stdout?.on("data", (d: Buffer) => {
    stdout += d.toString("utf8");
  });
  child.stderr?.on("data", (d: Buffer) => {
    stderr += d.toString("utf8");
  });
  const settled = new Promise<void>((resolve) => {
    child.on("exit", (code, sig) => {
      status = code;
      signal = sig ?? null;
      resolve();
    });
    child.on("error", () => resolve());
  });
  // The backstop the loop's own watchdog would otherwise provide: a probe that never exits is a hung
  // test, and a hung test is the failure mode #2808 is about, so this file bounds its own child.
  const backstop = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }, 30_000);

  if (opts.killAfter !== undefined) {
    // Deliberately a race with the probe's own `finally`: the poll is what catches the moving probe
    // while the tracked file is gone, which is the instant the working copy is broken.
    const deadline = Date.now() + 20_000;
    const wanted: (r: GuardRecord) => boolean =
      opts.killAfter === "mv"
        ? (r) => r.mv?.refused === true
        : (r) => stderr.includes("child-guards extension unavailable");
    while (Date.now() < deadline) {
      records = stage.records();
      if (records.some(wanted) || wanted({ mv: { argv: [], refused: false, status: null, stderr } })) {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  await settled;
  clearTimeout(backstop);
  if (records.length === 0) records = stage.records();

  const report = (() => {
    try {
      return JSON.parse(stdout.trim()) as Record<string, unknown>;
    } catch {
      return null;
    }
  })();
  const witnesses = records
    .map((r) => parseWitness(r))
    .filter((w): w is MidRunWitness => w !== null);
  stage.dispose();
  return {
    report,
    records,
    witnesses,
    stdout,
    stderr,
    signal,
    exitedCleanly: signal === null && status === 0,
  };
}

// ── 1. WHILE THE PROBE RUNS, THE TRACKED SOURCE IS STILL THERE ────────────────
{
  const run = await runProbe({});
  const witness = run.witnesses[0];

  assert(
    run.records.some((r) => r.mv?.refused === true),
    `the guard saw the probe reach for a tracked source file, so the rows below are not vacuous (${JSON.stringify(run.records.map((r) => r.mv?.argv)).slice(0, 240)})`,
  );
  assert(
    witness !== undefined,
    "the guard took a witness of the tree at the instant of the refusal — the window the probe would have emptied",
  );
  assert(
    witness?.present === true,
    `while the probe ran, ${WATCHED_COMPANION} was still there (${JSON.stringify(witness)?.slice(0, 160)})`,
  );
  assert(
    witness !== undefined && witness.entries.includes(`child-guards.ts:${committedBlob}`),
    `and the tracked companion's bytes in that instant were the committed bytes, not a rewrite (${witness?.entries.slice(0, 160)})`,
  );
  assert(
    witness?.porcelain === "" && witness?.porcelainStatus === 0,
    `and the tree was clean for that path in git's own words, mid-run (${JSON.stringify(witness)?.slice(0, 160)})`,
  );
  assert(
    run.stdout.includes(GUARD_REFUSAL_TAG),
    `the refusal reached the probe as a real failure it had to answer, not a silent no-op (${run.stderr.slice(0, 160)})`,
  );
  assert(
    run.report?.crashed === false,
    `the probe still ran to completion on the refusal alone, because the file was never actually gone (${JSON.stringify(run.report)})`,
  );
  assert(
    run.report?.preflightNamed === true,
    `and it still proved the thing it exists to prove: a missing guard companion is a NAMED failure (${JSON.stringify(run.report)})`,
  );
  assert(
    run.report?.spawned === false && run.report?.ok === false && run.report?.reason === "spawn-failed",
    `and the refusal spawned nothing and handed the step a failure, not a silently-continued wave (${JSON.stringify(run.report)})`,
  );
}

// ── 2. A KILLED PROBE LEAVES NOTHING BEHIND ───────────────────────────────────
// The kill lands on the instant the probe touches the tracked file, which for the moving probe is the
// window in which the file is gone. A probe that never moves anything has no such window at any point
// in its life, and that is what these two rows say in the only way a kill can say it.
for (const [label, trigger] of [
  ["the first `mv`", "mv"] as const,
  ["the preflight call", "preflight"] as const,
]) {
  const run = await runProbe({ killAfter: trigger });
  const after = porcelain();
  assert(
    run.signal === "SIGKILL",
    `the kill on ${label} landed on the probe while it was still inside the window, rather than the probe outrunning the trigger (signal ${String(run.signal)}, report ${JSON.stringify(run.report)})`,
  );
  assert(
    after.status === 0 && after.out === "",
    `and after a kill at ${label} the working copy is clean for that path — git sees the committed file where the commit put it (got ${JSON.stringify(after)})`,
  );
  assert(
    liveBlob() === committedBlob,
    `and a kill at ${label} left the companion's bytes byte-identical to the committed blob (got ${liveBlob()})`,
  );
  assert(
    existsSync(CHILD_GUARDS),
    `and the companion is a file on disk after a kill at ${label}, not a rename waiting to be undone`,
  );
}

// ── 3. THE GUARD IS SPECIFIC ──────────────────────────────────────────────────
// A guard that refused everything would make row 1 pass for the wrong reason: the probe's own temp
// cleanup must still run, or the probe is being judged on a failure the issue does not describe.
{
  const stage = createTrackedSourceGuard({ watchedDir: GUARD_WATCHED_DIR, repo: REPO, label: "specific" });
  const saved = { ...process.env };
  for (const [k, v] of Object.entries(stage.env)) process.env[k] = v;
  const a = join(stage.dir, "a.txt");
  const b = join(stage.dir, "b.txt");
  writeScratch(a);
  const moved = spawnSync("mv", [a, b], { stdio: "ignore" });
  assert(
    moved.status === 0 && !existsSync(a) && existsSync(b),
    `the guard leaves an ordinary move outside the watched tree alone (exit ${String(moved.status)})`,
  );
  assert(
    stage.records().every((r) => r.mv?.refused === false),
    "and it recorded that move as allowed, so a refusal row cannot be counting the wrong line",
  );
  for (const k of Object.keys(stage.env)) if (saved[k] === undefined) delete process.env[k];
  stage.dispose();
}

// ── 4. THE WHOLE TREE IS STILL THE TREE ───────────────────────────────────────
// Rows 1–2 read one file through the guard's own record. This reads everything git tracks under
// `extension/src`, which is the only account of what a tracked file is and is not subject to the probe's
// or the guard's claims.
{
  const status = spawnSync("git", ["status", "--porcelain", "--", "extension/src"], {
    cwd: REPO,
    encoding: "utf8",
  });
  assert(
    status.status === 0 && status.stdout.trim() === "",
    `extension/src is clean after this canary ran — no probe left a tracked source file moved, written or untracked (${status.stdout.slice(0, 240)})`,
  );
}

console.log(failed === 0 ? `\n${SELF}: ok` : `\n${SELF}: FAILED (${String(failed)})`);
process.exit(failed === 0 ? 0 : 1);

function writeScratch(file: string): void {
  const { writeFileSync } = require("node:fs") as typeof import("node:fs");
  writeFileSync(file, "a\n");
}
