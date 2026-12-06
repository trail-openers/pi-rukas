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
 * the window is the thing that must be caught, and so is the kill. So the observation is taken from
 * inside the window — at the instant the probe reaches for the tracked file — through the same seam the
 * fixed probe uses to avoid the move in the first place.
 *
 * `lib/lean-tracked-src-guard-path.ts` answers one `statSync` with the ENOENT the OS would have
 * returned, and records what the tree looked like at that instant: existence, the entries with their
 * blob digests, and `git status` in git's own words. The rows below read that witness back, assert the
 * companion was present and byte-identical to the commit at the moment the probe believed it gone, and
 * then kill the probe at that same instant to ask the question only a kill can answer — what the
 * working copy looks like when a probe dies mid-flight. Row 4 is the static half: the probe is forbidden
 * the calls that move or remove a file, so the next contributor is told as well as tested.
 *
 * Offline: no model, no token, no `pi` dispatch.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PATH_GUARD_LOG_ENV,
  type PathWitness,
  installUnstatablePath,
} from "./lib/lean-tracked-src-guard-path.ts";
import { SEAM_MARKER, WATCHED_COMPANION, blobOf } from "./lib/lean-tracked-src-guard-paths.ts";

/** How long the kill arm waits for the seam's first refusal before giving up and killing anyway. */
const KILL_DEADLINE_MS = 20_000;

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
/** The watched subtree: the gate is the whole directory, not the one file the case happens to name. */
const WATCHED_DIR = join(REPO, "extension", "src");

/** The companion's committed blob — the thing the probe must never be able to change. */
const committed = spawnSync("git", ["hash-object", WATCHED_COMPANION], {
  cwd: REPO,
  encoding: "utf8",
});
const committedBlob =
  committed.status === 0 ? committed.stdout.trim() : `unreadable:${String(committed.status)}`;

/** `git status --porcelain` over one path: empty while it sits exactly where the commit left it. */
function porcelain(path: string): { out: string; status: number | null } {
  const r = spawnSync("git", ["status", "--porcelain", "--", path], {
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

/** True once the probe has touched its `ready` file — its way of saying it sits at the refusal. */
function probeIsAtRefusal(stopOn: string): boolean {
  return existsSync(`${stopOn}.ready`);
}

/** Releases a probe still waiting at the refusal, so a backstop kill never waits out its own deadline. */
function releaseProbe(stopOn: string): void {
  try {
    writeFileSync(stopOn, "release\n");
  } catch {
    /* the probe's own deadline releases it */
  }
}

/** One probe run: its own answer, the witness the seam took, and how it ended. */
type ProbeRun = {
  report: Record<string, unknown> | null;
  witness: PathWitness | null;
  refusals: number;
  /** What the probe itself reported about the seam: whether the trampoline was the builtin's `statSync`
   *  when the run ended. Read through the handle in the child, so a seam that no-oped cannot report a pass. */
  seamInstalled: boolean | undefined;
  stdout: string;
  stderr: string;
  signal: string | null;
};

/**
 * Run the probe, watching the tree through the seam it installs.
 *
 * `killAtWitness` has the probe block on a barrier file once the seam has recorded its witness, then
 * SIGKILLs it there — before its `finally` can run, which is the only way to ask "what if it died here?".
 * The moving probe had exactly one such instant and it is the instant the working copy was broken; a probe
 * that never moves anything has no such instant at any point in its life, which is what the rows on the
 * killed run then say. The stop is offered through the barrier rather than raced: the probe answers in a
 * fifth of a second, so a poll-then-kill would mostly catch a probe that had already finished, and a row
 * that passes on whoever won the race is not a row.
 *
 * The kill arm goes through `spawn` and not `spawnSync`: a synchronous spawn blocks this process for the
 * probe's whole life, so a poll of the log could only ever run after the probe was already gone.
 */
async function runProbe(opts: { killAtWitness?: boolean } = {}): Promise<ProbeRun> {
  const dir = mkdtempSync(join(tmpdir(), "never-move-probe-"));
  const logFile = join(dir, "guard.jsonl");
  writeFileSync(logFile, "");
  const savedLog = process.env[PATH_GUARD_LOG_ENV];
  process.env[PATH_GUARD_LOG_ENV] = logFile;
  const readLog = (): string => {
    try {
      return readFileSync(logFile, "utf8");
    } catch {
      return "";
    }
  };
  /** Refusals the seam logged for the companion specifically: a line naming another path (or carrying
   *  no path at all) is not evidence this case provoked anything. */
  const refusalCount = (): number =>
    readLog()
      .split("\n")
      .filter((l) => l !== "")
      .filter((l) => {
        try {
          const record = JSON.parse(l) as { refusedPath?: unknown };
          return record.refusedPath === CHILD_GUARDS;
        } catch {
          return false;
        }
      }).length;
  const firstWitness = (): PathWitness | null => {
    const line = readLog()
      .split("\n")
      .find((l) => l !== "");
    if (line === undefined) return null;
    try {
      const record = JSON.parse(line) as { midRunJson?: string };
      if (record.midRunJson === undefined) return null;
      const parsed = JSON.parse(record.midRunJson) as Record<string, unknown>;
      if (
        typeof parsed.watched !== "string" ||
        typeof parsed.present !== "boolean" ||
        typeof parsed.entries !== "string" ||
        typeof parsed.porcelain !== "string" ||
        typeof parsed.porcelainStatus !== "number"
      ) {
        return null;
      }
      return {
        watched: parsed.watched,
        present: parsed.present,
        entries: parsed.entries,
        porcelain: parsed.porcelain,
        porcelainStatus: parsed.porcelainStatus,
      };
    } catch {
      return null;
    }
  };

  // The barrier the kill arm stops the probe on, and the release that keeps a blocked probe from waiting
  // out its own deadline. A backstop kill on top of that: a probe that never exits is a hung test, and a
  // hung test is the failure class this file is about, so it bounds its own child.
  const stopBar = join(dir, "stop");
  const childEnv: Record<string, string | undefined> = { ...process.env };
  if (opts.killAtWitness === true) childEnv.PI_ENSEMBLE_PREFLIGHT_PROBE_STOP_ON = stopBar;
  const child = spawn(process.execPath, [PROBE, CHILD_GUARDS], { env: childEnv });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (d: Buffer) => {
    stdout += d.toString("utf8");
  });
  child.stderr?.on("data", (d: Buffer) => {
    stderr += d.toString("utf8");
  });
  let signal: string | null = null;
  const settled = new Promise<void>((resolve) => {
    child.on("exit", (_code, sig) => {
      signal = sig ?? null;
      resolve();
    });
    child.on("error", () => resolve());
  });
  const backstop = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    if (opts.killAtWitness === true) releaseProbe(stopBar);
  }, 30_000);

  // The refusal the kill arm stops the probe on is the probe's own: `ready` only goes up once the seam
  // has logged a refusal OF THE COMPANION, so the barrier and the kill both wait on the evidence read
  // back through the log handle rather than on 'the log has something in it'.
  const atRefusal = () => probeIsAtRefusal(stopBar) && refusalCount() > 0;

  if (opts.killAtWitness === true) {
    const deadline = Date.now() + KILL_DEADLINE_MS;
    // The probe raises its `ready` file only after the seam has written its witness, so this poll catches
    // it at the refusal — the instant the moving probe had the tracked file gone — rather than after it.
    // SIGKILL is not catchable and the probe's stdout never reaches the pipe.
    while (Date.now() < deadline && !atRefusal()) {
      await new Promise((r) => setTimeout(r, 5));
    }
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }

  await settled;
  clearTimeout(backstop);
  if (savedLog === undefined) delete process.env[PATH_GUARD_LOG_ENV];
  else process.env[PATH_GUARD_LOG_ENV] = savedLog;
  // Read the log AFTER the child is reaped but BEFORE the temp dir is anyone's to clean: the killed run's
  // rows ask whether the probe reached the refusal at all, and that answer lives only in the seam's log.
  const refusals = refusalCount();
  const atInstant = opts.killAtWitness !== true || (signal === "SIGKILL" && refusals > 0);
  const witness = atInstant ? firstWitness() : null;
  let report: Record<string, unknown> | null = null;
  try {
    report = JSON.parse(stdout.trim()) as Record<string, unknown>;
  } catch {
    /* left null — the rows name the arm that printed no answer */
  }
  return {
    report,
    witness,
    refusals,
    seamInstalled: typeof report?.seamInstalled === "boolean" ? report.seamInstalled : undefined,
    stdout,
    stderr,
    signal,
  };
}

// ── 1. WHILE THE PROBE RUNS, THE TRACKED SOURCE IS STILL THERE ────────────────
{
  const run = await runProbe();
  assert(
    run.refusals > 0,
    `the probe reached for the tracked companion through the seam, so the rows below are not vacuous (refusals ${String(run.refusals)})`,
  );
  assert(
    run.witness !== null,
    "the seam took a witness of the tree at the instant the probe believed the file was gone",
  );
  assert(
    run.witness?.present === true,
    `while the probe ran, ${WATCHED_COMPANION} was still there (${JSON.stringify(run.witness)?.slice(0, 160)})`,
  );
  assert(
    run.witness?.entries.includes(`child-guards.ts:${committedBlob}`) === true,
    `and the companion's bytes at that instant were the committed bytes, not a rewrite (${run.witness?.entries.slice(0, 120)}…)`,
  );
  assert(
    run.witness?.porcelain === "" && run.witness?.porcelainStatus === 0,
    `and the watched tree was clean in git's own words, mid-run (${JSON.stringify(run.witness)?.slice(0, 160)})`,
  );
  assert(
    run.seamInstalled === true,
    `the seam landed on the builtin's own statSync rather than a copy of it, so the refusals above are the fault and not a no-op (${JSON.stringify(run.report)})`,
  );
  assert(
    run.report?.crashed === false,
    `the probe ran to completion on the refusal alone, because the file was never actually gone (${JSON.stringify(run.report)})`,
  );
  assert(
    run.report?.preflightNamed === true,
    `and it still proved the thing it exists to prove: a missing guard companion is a NAMED failure (${JSON.stringify(run.report)})`,
  );
  assert(
    run.report?.spawned === false &&
      run.report?.ok === false &&
      run.report?.reason === "spawn-failed",
    `and the refusal spawned nothing and handed the step a failure, not a silently-continued wave (${JSON.stringify(run.report)})`,
  );
}

// ── 2. A KILLED PROBE LEAVES NOTHING BEHIND ───────────────────────────────────
{
  const run = await runProbe({ killAtWitness: true });
  const after = porcelain(WATCHED_COMPANION);
  assert(
    run.signal === "SIGKILL" && run.refusals > 0,
    `the kill landed on the probe at the instant it reached for the tracked file, rather than the probe outrunning it (signal ${String(run.signal)}, refusals ${String(run.refusals)})`,
  );
  assert(
    after.status === 0 && after.out === "",
    `and after that kill the working copy is clean for the companion — git sees the committed file where the commit put it (got ${JSON.stringify(after)})`,
  );
  assert(
    liveBlob() === committedBlob,
    `and the kill left the companion's bytes byte-identical to the committed blob (got ${liveBlob()})`,
  );
  assert(
    existsSync(CHILD_GUARDS),
    "and the companion is a file on disk after the kill, not a rename waiting for a `finally` that never ran",
  );
  const wholeTree = spawnSync("git", ["status", "--porcelain", "--", "extension/src"], {
    cwd: REPO,
    encoding: "utf8",
  });
  assert(
    wholeTree.status === 0 && wholeTree.stdout.trim() === "",
    `and the whole watched subtree is clean after a mid-flight kill (${wholeTree.stdout.slice(0, 200)})`,
  );
}

// ── 3. THE SEAM HIDES ONE PATH AND NOTHING ELSE ──────────────────────────────
// A seam that hid everything would make row 1 read clean for the wrong reason: the module under test
// stats its own temp prompt and its own transcript around the preflight, and a seam that refused those
// would be judged on a failure the issue does not describe.
//
// The arm runs in a CHILD, not here: bun binds a module's `node:fs` calls when that module is evaluated,
// and this file has already imported `node:fs` for its own assertions, so a seam armed in this process
// would be arming a binding nothing here reads — it would report "hides the path" as a failure and, worse,
// could report the opposite for the wrong reason. A fresh interpreter is the only honest place to ask.
{
  const dir = mkdtempSync(join(tmpdir(), "seam-specific-"));
  const kept = join(dir, "kept.txt");
  writeFileSync(kept, "kept\n");
  const log = join(dir, "guard.jsonl");
  writeFileSync(log, "");
  const arm = join(dir, "arm.ts");
  // The marker question is asked the way the canary will ask it of the probe: through its own
  // `createRequire` of the builtin, which is the object the seam writes onto. `Symbol.for` reaches the
  // one registered symbol the names module owns — a private symbol would be unreadable from here.
  writeFileSync(
    arm,
    `import { createRequire } from "node:module";
import { installUnstatablePath } from ${JSON.stringify(join(import.meta.dirname, "lib", "lean-tracked-src-guard-path.ts"))};
const marker = ${JSON.stringify(SEAM_MARKER)};
const hasMarker = () => Object.prototype.hasOwnProperty.call(createRequire(import.meta.url)("node:fs").statSync, Symbol.for(marker));
const beforeInstall = hasMarker();
const target = ${JSON.stringify(CHILD_GUARDS)};
const kept = ${JSON.stringify(kept)};
const handle = installUnstatablePath({ target, witnessDir: ${JSON.stringify(WATCHED_DIR)}, repo: ${JSON.stringify(REPO)} });
const installedOnBuiltin = hasMarker();
const { statSync, existsSync } = await import("node:fs");
let hidden = false;
try { statSync(target); } catch { hidden = true; }
let others = false;
try { others = statSync(kept).isFile() && existsSync(kept); } catch { others = false; }
const onDisk = existsSync(target);
const witness = handle.witness();
handle.dispose();
let again = false;
try { statSync(target); again = true; } catch { again = false; }
process.stdout.write(JSON.stringify({ beforeInstall, installedOnBuiltin, hidden, others, onDisk, again, entries: witness?.entries ?? "" }));
`,
  );
  const armed = spawnSync(process.execPath, [arm], { cwd: REPO, encoding: "utf8" });
  let view: {
    beforeInstall?: boolean;
    installedOnBuiltin?: boolean;
    hidden?: boolean;
    others?: boolean;
    onDisk?: boolean;
    again?: boolean;
    entries?: string;
  } = {};
  try {
    view = JSON.parse(armed.stdout.trim()) as typeof view;
  } catch {
    /* left as {} — the rows below name the arm that answered nothing */
  }

  assert(
    view.beforeInstall === false,
    `the builtin's statSync carries no seam marker before the install (${armed.stderr.slice(0, 120)})`,
  );
  assert(
    view.installedOnBuiltin === true,
    "and the install landed on the builtin's own statSync before anything else bound it — a seam that patched a copy hides nothing and would pass every row below for the wrong reason",
  );
  assert(
    view.hidden === true,
    `the seam hides the one path it was given (${armed.stderr.slice(0, 120)})`,
  );
  assert(view.others === true, "and leaves every other stat in the process working");
  assert(view.onDisk === true, "while the hidden file sits on disk the whole time");
  assert(
    view.entries?.includes(`child-guards.ts:${committedBlob}`) === true,
    `and its witness carries the companion's committed blob, so the witness is a witness and not a guess (${view.entries?.slice(0, 120)}…)`,
  );
  assert(
    view.again === true,
    "and `dispose` stops hiding the path: a seam that stayed armed would hide a later test's companion",
  );
}

// ── 4. THE PROBE CARRIES NO FILE-MOVING CALL ─────────────────────────────────
// Rows 1–3 are behavioural, so they cannot tell the next contributor what the probe may not contain,
// and the same defect is one `renameSync` away. This is the static half: the probe is forbidden the
// calls that move or remove a file, and required to reach the fault through the seam.
{
  const source = readFileSync(PROBE, "utf8");
  // One pattern, not five substring includes: a quoting difference (`spawnSync('mv', …)`) is precisely how
  // the moving shape would come back through a list of literals.
  const moving =
    /renameSync|unlinkSync|rmSync|['"]mv['"]|\bmv\s|Bun\.spawn|spawnSync\(\s*['"](?:sh|bash|mv|cp|rm)['"]/.exec(
      source,
    );
  assert(
    moving === null,
    `the probe contains no file-moving call — the companion is hidden by refusing a stat, never by moving a file (${String(moving?.[0])})`,
  );
  assert(
    /from "\.\/lean-tracked-src-guard-path\.ts"/.test(source),
    "and it imports the seam module by name, so the two files cannot drift apart silently",
  );
}

console.log(failed === 0 ? `\n${SELF}: ok` : `\n${SELF}: FAILED (${String(failed)})`);
process.exit(failed === 0 ? 0 : 1);
