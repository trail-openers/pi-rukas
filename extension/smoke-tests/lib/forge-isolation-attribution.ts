/**
 * Issue #2787 — the rig for the ATTRIBUTION and DEGRADED-GATE cases of the
 * forge-isolation canary.
 *
 * The gate fails a test whose shim refused a forge call. ATTRIBUTION is the half CI
 * proved broken: the loop kept ONE violation log for the whole run and the replay
 * read-then-truncated it after each job, so four shards each failed on their FIRST
 * test with a byte count that test never produced and the real offender was
 * truncated away. Proving "a count belongs to the job that wrote it" needs two jobs
 * that genuinely OVERLAP — which needs a fixture that blocks after its own call and
 * a driver that releases it only once the call is on record. That machinery is rig,
 * not judgement, so it lives here and the canary judges, the way
 * `forge-isolation-marker-rig.ts` split the marker case.
 *
 * The second thing this rig exists for: the run's violation logs have to survive the
 * run. `verify-loop.sh` keeps them in its own 0700 per-run directory and its EXIT
 * trap removes that directory before this process can look, so a case that read
 * `$RUN_DIR/<n>.forgecalls` by name would be reading a path that no longer exists —
 * and "no such file" is exactly the shape of "this test called nothing", which is
 * not an answer any case may accept. So the driver passes `FORGE_JOB_LOG_DIR`: an
 * absolute scratch directory for this run's per-job logs. The override moves the
 * records, it never merges them, so a case run through the override still exercises
 * one-log-per-job.
 *
 * Nothing here asserts.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  CLEAN_FIXTURE,
  ISOLATION,
  POOL,
  RECORDS,
  SCRIPT,
  baseEnvironment,
  fixture,
  mutate,
  root,
} from "./forge-isolation-harness.ts";

/**
 * A stale sentinel would let the caller run straight past its wait and serialise the
 * pair — the shape in which a shared log still attributes correctly. An attribution
 * case that forgot to clear them would be green for the wrong reason.
 */
export function resetCallerSync(): void {
  for (const f of [callerSyncFiles.ready, callerSyncFiles.go]) rmSync(f, { force: true });
}

/** Files the blocking caller synchronises on, so the driver can create the go-ahead. */
export const callerSyncFiles = {
  ready: path.join(root, "caller-ready"),
  go: path.join(root, "caller-go"),
};

export interface ViolationLog {
  /** The job index this log belongs to, read from its NAME — not inferred from which
   * job finished first, which is the inference that went wrong in CI. */
  index: number;
  name: string;
  bytes: number;
  text: string;
}

/**
 * Runs [caller, clean] through `loop` with the two jobs overlapping, and returns the
 * finished run plus the violation logs it left, keyed by job index.
 *
 * The handshake is the whole case: the go-ahead file is created only AFTER the
 * caller's READY sentinel exists, so the caller's forge call is already on record
 * while the innocent job is charged for it. Skip it and the pair may run
 * sequentially, where a shared log attributes correctly and the case proves nothing.
 * The wait is bounded, so a loop that never started the caller fails the case rather
 * than hanging the canary.
 */
export async function attributionRun(
  loop: string = SCRIPT,
  env?: Record<string, string>,
): Promise<{ status: number | null; stdout: string; stderr: string; logs: ViolationLog[] }> {
  resetCallerSync();
  const logDir = mkdtempSync(path.join(root, "joblogs-"));
  const child = spawn("bash", [loop, CALLER_THEN_BLOCK_FIXTURE, CLEAN_FIXTURE], {
    cwd: path.join(import.meta.dirname, ".."),
    env: { ...(env ?? attributionEnv()), FORGE_JOB_LOG_DIR: logDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => {
    stdout += String(d);
  });
  child.stderr.on("data", (d) => {
    stderr += String(d);
  });
  const done = new Promise<number | null>((resolve) => {
    child.on("close", (code) => resolve(code));
  });
  const deadline = Date.now() + 90_000;
  while (!existsSync(callerSyncFiles.ready) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  if (existsSync(callerSyncFiles.ready)) writeFileSync(callerSyncFiles.go, "");
  const status = await done;
  const logs = readJobLogs(logDir);
  resetCallerSync();
  rmSync(logDir, { recursive: true, force: true });
  return { status, stdout, stderr, logs };
}

/**
 * The pool width the attribution cases run at: exactly the two fixtures, so they are
 * admitted together. Left at the shipped default the pool would still take two, but
 * naming it is what stops the overlap becoming an accident of host load.
 */
export function attributionEnv(jobs = 2): Record<string, string> {
  return { ...baseEnvironment(), PI_ENSEMBLE_VERIFY_TEST_JOBS: String(jobs) };
}

/**
 * The per-job logs one run left, by job index. An index with no file is absent from
 * the result entirely — the shape `forge_violations_for` keeps for the loop itself,
 * and the reason "this job called nothing" stays distinguishable from "nothing was
 * recorded for this job".
 */
export function readJobLogs(dir: string): ViolationLog[] {
  const out: ViolationLog[] = [];
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    // No directory at all is the same answer as no logs: an empty list, which the
    // caller reports as absent records. mkdirSync is for the run that created the
    // directory and wrote nothing into it.
    mkdirSync(dir, { recursive: true });
    return out;
  }
  for (const e of entries) {
    const m = e.match(/\.(0|[1-9][0-9]*)\.violations$/);
    if (!m) continue;
    const full = path.join(dir, e);
    let text = "";
    try {
      text = readFileSync(full, "utf8");
    } catch {
      // Unreadable is NOT zero: a record that cannot be read is an ABSENT record, and
      // the caller has to be able to tell the two apart.
      continue;
    }
    out.push({ index: Number(m[1]), name: full, bytes: Buffer.byteLength(text), text });
  }
  return out.sort((a, b) => a.index - b.index);
}

// ───────────────────────────────────────────────────────────── the fixtures
//
// Rig, not cases: each performs the one action a case is about. Moved out of
// `forge-isolation-harness.ts` with the cases that use them, for the §12 line cap.

/**
 * The shape that posted handoff comments on public issues of this repository: a test
 * child that calls `gh api user` through child_process — and then BLOCKS until the
 * driver releases it (bounded).
 *
 * Attribution can only be proven by a run in which the offender's bytes are still in
 * the log when a DIFFERENT job is charged for them. Two sequential fixtures cannot
 * show that, so the offender has to stay alive after its own call. The wait is
 * bounded so a loop that never creates the go-ahead file fails rather than hanging
 * the canary.
 */
export const CALLER_THEN_BLOCK_FIXTURE = fixture(
  "calls-then-blocks",
  [
    'import { spawnSync } from "node:child_process";',
    'import { existsSync, writeFileSync } from "node:fs";',
    `const READY = ${JSON.stringify(path.join(root, "caller-ready"))};`,
    `const GO = ${JSON.stringify(path.join(root, "caller-go"))};`,
    'const r = spawnSync("gh", ["api", "user"], { encoding: "utf8" });',
    "writeFileSync(READY, String(r.status));",
    "const deadline = Date.now() + 60_000;",
    "while (!existsSync(GO) && Date.now() < deadline) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }",
    "console.log('BLOCKED_CALLED=' + r.status);",
    "",
  ].join("\n"),
);

// ─────────────────────────────────────────────────────────────── the mutants

/**
 * Every library half `verify-loop.sh` (and its children) dot-sources by NAME,
 * resolved through `dirname BASH_SOURCE`. A mutated half has to be run from a
 * directory holding all of them under their real names, or the loop dies at the
 * source line with "No such file or directory" and the case reports a run with no
 * output — the shape that reads as a passing mutant. Same reason `isoRunner` exists
 * in the harness for the isolation half.
 *
 * `verify-forge-records.sh` is on the list because the isolation half dot-sources
 * it: a copy that omitted it would leave the loop reporting "no test touched a
 * forge" through its own hard name check, which is a loud stop rather than a silent
 * pass, but still not the mutant under test.
 */
const LOOP_HALVES = [
  "verify-loop.sh",
  "verify-git-env.sh",
  "verify-cleanup.sh",
  "verify-forge-isolation.sh",
  "verify-forge-records.sh",
  "verify-kill.sh",
  "verify-pool.sh",
  "verify-timing.sh",
  "verify-timing-ceiling.sh",
  "verify-tree.sh",
  "verify-cgroup.sh",
  "verify-report.sh",
  "verify-report-file.sh",
];

/**
 * A directory carrying a copy of every library half, with the named half replaced by
 * `mutant`. Returns the file to run. The copies are siblings of each other, which is
 * the only arrangement under which `dirname BASH_SOURCE` resolves.
 */
export function halfCopyDir(mutant: string, mutantName: string): { dir: string; run: string } {
  const dir = mkdtempSync(path.join(root, "halfcopy-"));
  const libDir = path.dirname(SCRIPT);
  for (const half of LOOP_HALVES) {
    const from = path.join(libDir, half);
    writeFileSync(path.join(dir, half), readFileSync(from, "utf8"), { mode: 0o755 });
  }
  const run = path.join(dir, mutantName);
  writeFileSync(run, readFileSync(mutant, "utf8"), { mode: 0o755 });
  return { dir, run };
}

/**
 * The shared-log mutant: the recorder reads ONE log for the whole run instead of the
 * job's own. That is the shape that made four CI shards each fail on their first test
 * with a byte count that test never produced.
 *
 * Three sites have to move together, because a mutant that changed only the recorder
 * would report zero for everyone — a passing mutant, and a case that was green for
 * the wrong reason. The record half owns the naming and the counting; the pool owns
 * the export. So the mutation is spread across the two files the mechanism lives in,
 * and the case using it asserts the innocent concurrent job gets named.
 */
export function sharedLogMutant(): { dir: string; run: string } {
  mutate(
    RECORDS,
    [
      // One name for every job index...
      [
        `  printf '%s/%s.%s.violations' "$_forge_log_dir" "$FORGE_JOB_LOG_PREFIX" "$idx"`,
        `  printf '%s/%s.shared.violations' "$_forge_log_dir" "$FORGE_JOB_LOG_PREFIX"`,
      ],
      // ...and the recorder pointed at the run's single log, which is the seam the
      // shipped function already consults. A per-job clear is left in place: it would
      // otherwise hide the mutation from the very next job.
      [
        '  local idx="$1" run_dir="$2" log="$3" size=0',
        '  local idx="$1" run_dir="$2" log="$_forge_shared_log" size=0',
      ],
    ],
    "shared-log",
  );
  const pool = mutate(
    POOL,
    [
      // Every job exports the FIRST job's log name, so every shim appends there.
      [
        '      export FORGE_VIOLATION_LOG="${JOB_VLOG[$i]}"',
        '      export FORGE_VIOLATION_LOG="${JOB_VLOG[0]}"',
      ],
    ],
    "shared-log-pool",
  );
  // The pool runs as `verify-pool.sh`: the loop dot-sources that name, so the mutant
  // has to carry it. The mutated record half sits beside it under its own name.
  return halfCopyDir(pool, "verify-pool.sh");
}

/**
 * The degraded-gate mutant: the PATH prefix line deleted. Everything the gate
 * allocates still exists and nothing is armed — the shape that let a whole offline
 * suite pass with a real, logged-in `gh` in front of it. The case that uses it
 * asserts the RUN fails, not merely warns.
 */
export function degradedMutant(): { dir: string; run: string } {
  const iso = mutate(
    ISOLATION,
    [
      [
        '    export PATH="$_forge_shim_dir:$PATH"',
        "    : # MUTANT: gate degraded, the PATH prefix was never armed",
      ],
    ],
    "degraded",
  );
  // The loop itself is copied too, so the run is the shipped loop against a degraded
  // gate — nothing about the verdict half of the mechanism is under test here.
  return halfCopyDir(iso, "verify-forge-isolation.sh");
}
