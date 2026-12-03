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
 * not an answer any case may accept. So the driver passes `--job-log-dir <dir>`: an
 * absolute scratch directory for this run's per-job logs, named on the loop's ARGV
 * and never in the environment. An environment value is inherited by every nested
 * run a fixture spawns, so the canary's own cases would share the OUTER run's
 * directory — which is how the shipped default placement under concurrency went
 * unjudged, and how a test of the outer suite had its records written somewhere it
 * never asked for. The override moves the records, it never merges them, so a case
 * run through the override still exercises one-log-per-job.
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
  scratchTag,
  sourcedHalves,
} from "./forge-isolation-harness.ts";

/**
 * A stale sentinel would let the caller run straight past its wait and serialise the
 * pair — the shape in which a shared log still attributes correctly. An attribution
 * case that forgot to clear them would be green for the wrong reason.
 */
export function resetCallerSync(): void {
  for (const f of [callerSyncFiles.ready, callerSyncFiles.go]) rmSync(f, { force: true });
}

/**
 * The files the blocking caller synchronises on, so the driver can create the go-ahead.
 *
 * Named with this process's scratch tag (pid + per-file tag) because the canary files run
 * CONCURRENTLY in one pool and every one of them imports this rig: the handshake is a pair
 * of files in the shared scratch root, so an untagged pair gave two processes one READY and
 * one GO. A sibling's `resetCallerSync()` deleted the sentinel this run was waiting on and
 * its driver released the caller for a neighbour's fixture, which serialised the pair — the
 * exact shape the handshake exists to prevent, arriving as a 90-second wait instead of an
 * overlap. The tag is what makes each process's handshake its own.
 */
export const callerSyncFiles = {
  ready: path.join(root, `caller-ready-${scratchTag()}`),
  go: path.join(root, `caller-go-${scratchTag()}`),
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
  /** Run WITHOUT the `--job-log-dir` override, so the case judges the loop's own
   * verdict under the placement the whole suite actually uses. `logs` is then
   * necessarily empty — the records went with the run dir — and a case that passed
   * this flag must judge the loop's stream, never a log. */
  noOverride = false,
  /** The pair to run, in admission order. The default is the blocking caller and a
   * clean bystander, which is what every attribution case needs; the read/write case
   * runs two plain fixtures and only wants the driver's handshake and log-dir
   * machinery, not the blocking fixture. */
  files: string[] = [CALLER_THEN_BLOCK_FIXTURE, CLEAN_FIXTURE],
): Promise<{ status: number | null; stdout: string; stderr: string; logs: ViolationLog[] }> {
  resetCallerSync();
  // The records outlive the run: the loop's own per-run dir is gone by the time this
  // process can read it, so the run is told to write its per-job logs here instead.
  const logDir = mkdtempSync(path.join(root, "joblogs-"));
  // `clean.ts` LAST: the innocent job is the one a shared log mis-charges, and the
  // pre-fix replay charged the whole shard to whichever slot was reached FIRST. With
  // the innocent job first, the pre-fix code charged IT its neighbour's bytes and
  // this case could never be red.
  const argv = noOverride ? [loop, ...files] : [loop, "--job-log-dir", logDir, ...files];
  const child = spawn("bash", argv, {
    cwd: path.join(import.meta.dirname, ".."),
    env: env ?? attributionEnv(),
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
  // The handshake is waited on only when the pair actually holds a blocking caller. The
  // read/write classification case runs two plain fixtures through this driver for the
  // log-dir machinery alone, and an unconditional wait made it pay the full 90-second
  // bound for a READY sentinel that fixture was never written to create — a slow case
  // whose delay was the rig's, not the gate's. Waiting on the pair the caller built, and
  // stopping as soon as the run has closed, keeps the bound a failure signal rather than
  // a per-case cost.
  const blocking = files.includes(CALLER_THEN_BLOCK_FIXTURE);
  const deadline = Date.now() + 90_000;
  while (blocking && !existsSync(callerSyncFiles.ready) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  if (blocking && existsSync(callerSyncFiles.ready)) writeFileSync(callerSyncFiles.go, "");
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
  return {
    ...baseEnvironment(),
    PI_ENSEMBLE_VERIFY_TEST_JOBS: String(jobs),
    // The dir the blocking fixtures' handshake files live in, stated to the run so
    // the gate knows this run's jobs are being observed and keeps their logs. Without
    // it the recorder deletes a job's log the moment it has counted it, and the case
    // that reads the log back after the run finds an empty file and concludes the job
    // called nothing — the silent pass, reconstructed by the observer's own timing.
    VERIFY_FORGE_CALLER_SYNC_DIR: root,
  };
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
    `const READY = ${JSON.stringify(callerSyncFiles.ready)};`,
    `const GO = ${JSON.stringify(callerSyncFiles.go)};`,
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
const LOOP_HALVES = sourcedHalves();

/**
 * A directory carrying a copy of every library half, with the named half replaced by
 * `mutant`. Returns the file to run. The copies are siblings of each other, which is
 * the only arrangement under which `dirname BASH_SOURCE` resolves.
 */
export function halfCopyDir(
  mutant: string,
  mutantName: string,
  extraMutants: [string, string][] = [],
): { dir: string; run: string } {
  const tmp = mkdtempSync(path.join(root, "halfcopy-"));
  // A child directory rather than the temp root itself, so the run's temp tree holds
  // exactly one `verify-loop.sh`. The attribution canary scans this scratch root for
  // the violation logs a run left behind; a second loop file in it would make the
  // fixture it launches ambiguous.
  const dir = path.join(tmp, "lib");
  mkdirSync(dir, { recursive: true });
  const libDir = path.dirname(SCRIPT);
  for (const half of LOOP_HALVES) {
    writeFileSync(path.join(dir, half), readFileSync(path.join(libDir, half), "utf8"), {
      mode: 0o755,
    });
  }
  // Last, so the mutants win: the pristine copies above are the siblings the loop
  // needs to exist at all, not the files under test. Every mutated half has to be
  // placed here explicitly — copying a pristine half and then only the primary mutant
  // silently un-mutated the secondary half, and the mutant under test reported the
  // shipped behaviour while claiming to be the pre-fix one.
  for (const [mutated, name] of extraMutants) {
    writeFileSync(path.join(dir, name), readFileSync(mutated, "utf8"), { mode: 0o755 });
  }
  const run = path.join(dir, mutantName);
  writeFileSync(run, readFileSync(mutant, "utf8"), { mode: 0o755 });
  return { dir, run };
}

/** The shipped loop, copied into `dir` so it dot-sources its siblings from there. */
export function loopIn(dir: string): string {
  const libDir = path.dirname(SCRIPT);
  const to = path.join(dir, "verify-loop.sh");
  writeFileSync(to, readFileSync(path.join(libDir, "verify-loop.sh"), "utf8"), { mode: 0o755 });
  return to;
}

/**
 * The mutant that deletes the replay's violation check, handed back as a RUNNABLE
 * loop rather than a bare file.
 *
 * The check lives in the record half (`forge_job_verdict`) — the loop sits at the
 * §12 line cap — so a mutant of the LOOP could no longer reach the line that
 * decides the verdict: it would build a copy that still fails every offender and
 * report "the mutant passes" for a file that changed nothing about the gate. So
 * this mutates the half that owns the check and returns the loop that sources it,
 * from a directory holding every library under its real name. The one changed file
 * is the one the case is about.
 */
export function noViolationCheckMutant(): { dir: string; run: string; loop: string } {
  const records = mutate(
    RECORDS,
    [
      // The indentation is the record half's own, and it is part of the anchor: an
      // under-indented anchor matches nothing and `mutate` rejects it.
      [
        '  forge_violated "$idx" "$run_dir" || return "$test_rc"',
        "  false || return 0 # MUTANT: the violation check was deleted",
      ],
    ],
    "no-violation-check",
  );
  // The mutated half must be placed AFTER the pristine siblings, or the pristine
  // `verify-forge-records.sh` is written back over it and the case judges the
  // shipped gate while calling it a mutant.
  const copy = halfCopyDir(records, "verify-forge-records.sh");
  return { ...copy, loop: loopIn(copy.dir) };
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
export function sharedLogMutant(): { dir: string; run: string; loop: string } {
  const records = mutate(
    RECORDS,
    [
      // One name for every job index...
      [
        `  printf '%s/%s.%s.violations' "$_forge_log_dir" "$FORGE_JOB_LOG_PREFIX" "$idx"`,
        `  printf '%s/%s.shared.violations' "$_forge_log_dir" "$FORGE_JOB_LOG_PREFIX"`,
      ],
      // The flag is set on a line OUTSIDE the function, at the record half's own
      // source time, so it lands in the PARENT's environment. The obvious
      // placement — inside `forge_job_log_path` — is wrong and was tried: the pool
      // names each job through `JOB_VLOG+=("$(forge_job_log_path "$n")")`, so the
      // function body runs in a command substitution and any assignment made there
      // dies with the subshell. The parent's recorder would then still count each
      // job's own (empty) file and the pre-fix shape would go unobserved: a mutant
      // that reports the shipped behaviour while claiming to be the pre-fix one is
      // the passing-mutant shape this rig exists to refuse. It also cannot be
      // inserted immediately BEFORE the function definition, because the insert then
      // lands inside the comment block that precedes it and runs never at all. The
      // anchor is the function's own first executable line, and the flag goes above
      // it on a line of its own.
      ["forge_job_log_path() {", "_forge_forces_shared=1\nforge_job_log_path() {"],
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
  // has to carry it. The mutated record half sits beside it under its OWN name — and
  // has to be handed to the copy explicitly, because `verify-forge-records.sh` is one
  // of the pristine siblings and would otherwise be written back over the mutant.
  const copy = halfCopyDir(pool, "verify-pool.sh", [[records, "verify-forge-records.sh"]]);
  return { ...copy, loop: loopIn(copy.dir) };
}

/**
 * The degraded-gate mutant: the PATH prefix line deleted. Everything the gate
 * allocates still exists and nothing is armed — the shape that let a whole offline
 * suite pass with a real, logged-in `gh` in front of it. The case that uses it
 * asserts the RUN fails, not merely warns.
 */
export function degradedMutant(): { dir: string; run: string; loop: string } {
  const iso = mutate(
    ISOLATION,
    [
      [
        '    export PATH="$_forge_shim_dir:$PATH"',
        '    : # MUTANT: gate degraded, the PATH prefix was never armed\n    VERIFY_FORGE_GATE_DEGRADED="MUTANT: shims built but never armed"',
      ],
    ],
    "degraded",
  );
  // The loop itself is copied too, so the run is the shipped loop against a degraded
  // gate — nothing about the verdict half of the mechanism is under test here.
  const copy = halfCopyDir(iso, "verify-forge-isolation.sh");
  return { ...copy, loop: loopIn(copy.dir) };
}
