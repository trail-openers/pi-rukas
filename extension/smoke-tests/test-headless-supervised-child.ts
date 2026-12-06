#!/usr/bin/env bun
/**
 * #1866 — the SUPERVISED runner child runs `main()`, and both tiers answer.
 *
 * #2837 — THE RUNS ARE `work-classic`. The supervisor tier, the wedge projection
 * and the text-mode stream this file pins belong to the classic composition
 * (`classic-run.ts`), which reads `.pi/work-state/`. `work` means the lean engine
 * now, so the verb under test is the bridge verb that kept that composition; what
 * the tiers do with a document is unchanged.
 *
 * #2787 — THE RUN IS HERMETIC, AND THIS FILE CANNOT ESCAPE IT. Two developers
 * on that issue ran this file from their own shells — outside the verify loop —
 * and the run reached the real forge and posted handoff comments on public
 * issues of this repository. So this file now imports `requireForgeIsolation`
 * ABOVE its other imports: without the loop's isolation marker this process
 * exits 2 at the first line of code, before a temp dir, before a spawn, before
 * anything. The rest of the hermetic construction is below `run()` and is not
 * optional either: the child's `PI_ENSEMBLE_FORGE` is `none`, the cwd is a temp
 * git repo of its own with no remote and no `.pi/forge`, and the verify loop's
 * refusing `gh`/`glab` shim fronts PATH. Three independent reasons a run has no
 * forge to reach, and no invented flag or environment variable among them — each
 * mechanism below is read in the production source it names.
 *
 * `cli.ts` used to gate its entry block on
 * `process.env[SUPERVISED_ENV] !== "1"`. The supervisor re-spawns that same file
 * with `SUPERVISED_ENV=1` as the process that OWNS the run, so the child never
 * called `main()`: it exited 0 with an empty stdout, and the supervisor could
 * only project `crash — the runner process exited 0 without a result` for every
 * run from v0.14.30 through v0.14.40.
 *
 * The second defect lives one tier down and is visible in text mode (no
 * `--json`). `formatResultDocument(run, false)` printed a human summary and no
 * document at all, and `superviseWork` decides "did my child answer" with
 * `parseResultDocument`, which accepts ONLY a line that parses as a result
 * document carrying this build's `schemaVersion`, an `issues` array and a
 * published `exitCode`. A text-mode child therefore never answered either, and
 * a cycle that ran and returned honestly got the supervisor's `crash`/30 written
 * over its own results.
 *
 * Every existing offline test missed both because each one either (a) injects its
 * own `command:` into `superviseWork` — an inline `bun -e` script, never `cli.ts`,
 * so the entry guard is never executed — or (b) calls `main()` / a fixture entry
 * in-process, or (c) asserts only that A document exists, which the supervisor's
 * own crash projection satisfies. This test spawns the REAL `cli.ts`, which is
 * the only shape that exercises the entry guard and the real text-mode stream.
 *
 * WHY THE RUN TERMINATES, AND WHY THAT IS THE ASSERTION. The supervised child
 * reaches `main()`, and the driver's entry gate `refuseAttentionLabelled`
 * (work-driver-state-guards.ts:40) cannot read the `needs-human-attention`
 * label: with no forge, `checkAttentionLabel` returns `checked: false`
 * (work-driver-attention.ts:125) and issues no `gh` call, so the cycle takes the
 * no-forge path and stops at the step boundary the headless runner enforces
 * (src/headless/run.ts:230 `planGroups` → `groupIssues`, the fork of #1579's
 * hang). So the shape asserted below is ONE document — from the runner, never
 * the supervisor's crash projection — with the issue in it, an exit code the
 * process agrees with, and in text mode the `pi-rukas-headless: #N` summary
 * ahead of it. A run that printed nothing and exited 0 is the #1866 symptom and
 * fails.
 *
 * The run cannot reach a forge by CONSTRUCTION, and this file states how rather
 * than trusting one guard: `PI_ENSEMBLE_FORGE=none` in the child (the exact-value
 * short-circuit, src/forge-off.ts:33) makes every driver forge resolver —
 * `resolveCycleForge` (src/work-driver-forge-ctx.ts:90), the handoff's
 * `handoffForge` (src/work-driver-handoff-forge.ts:11) and the attention gate's
 * `attentionForge` (src/work-driver-attention.ts:43) — return `undefined`, and
 * `deliverHandoff` posts nothing without a forge
 * (src/work-driver-handoff-deliver.ts:105). On top of that the temp repo has no
 * remote and no `.pi/forge`, so detection lands on `unknown` even if the env
 * read were bypassed, and the verify loop's refusing `gh`/`glab` shim
 * (lib/verify-forge-isolation.sh) answers any call that got past both.
 *
 * WHY THE RESULT MUST NOT DEPEND ON `dist/`. The verdict below is read from the
 * document only; it never reads `dist/prompts/` (which `src/roles.ts:7` resolves
 * at import time) and never dispatches a specialist, which is the only path that
 * reads those files. The traced difference behind the issue's 53 s versus
 * 300–420 s is recorded here rather than in a new doc: with `dist/` built, the
 * real `dispatchCore` reaches `spawnSpecialist` (`src/spawn.ts:112`,
 * `await fs.readFile(role.promptFile, "utf8")`), reads the built role prompt and
 * starts a real Pi child, which then has to be spawned, run and torn down
 * against the loop's 300 s watchdog; with `dist/` absent that same read rejects
 * and the step fails in seconds. So a run that can dispatch is a run that can
 * reach a forge — which is why the three no-forge reasons above are the design
 * and not an accident. This test's own assertions, though, read the document
 * alone: they hold whether or not `dist/` exists.
 */

import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
// ABOVE every src import: with no isolation marker this process stops here
// (#2787). The import is the whole gate — there is no flag to pass.
import { requireForgeIsolation } from "./lib/require-forge-isolation.ts";
import { EXIT } from "../src/headless/exit-code.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";
import { SUPERVISED_ENV } from "../src/headless/supervise.ts";

requireForgeIsolation("test-headless-supervised-child.ts");

let exit = 0;
function assert(cond: boolean, msg: string, extra?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`, extra === undefined ? "" : JSON.stringify(extra));
    exit = 1;
  }
}

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = join(here, "..", "src", "headless", "cli.ts");

/** The git identity every commit of the scratch repo carries, stated literally. */
const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "headless-sup-child",
  GIT_AUTHOR_EMAIL: "headless-sup-child@invalid",
  GIT_COMMITTER_NAME: "headless-sup-child",
  GIT_COMMITTER_EMAIL: "headless-sup-child@invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

/**
 * A throwaway directory that IS its own git repository, with NO remote and no
 * `.pi/forge`.
 *
 * `resolveRepoRoot` (src/work-entry.ts:78) falls back to `process.cwd()` when
 * `git rev-parse --show-toplevel` fails — it does not refuse. Before this
 * function existed the test handed the child a plain `mkdtemp` directory, and a
 * directory under `/tmp` is not inside a repository, so the child resolved the
 * repo root to… whatever the process could reach, which is how a "temp dir" run
 * ended up pointed at a real clone. A temp dir that is a real repository of its
 * own is the answer: `--show-toplevel` succeeds, the root IS the temp dir, and
 * there is nothing above it to fall back to.
 *
 * `git init` runs with a literal, fully built `env:` — not a mutation of
 * `process.env`. On this host bun drops ambient identity variables for
 * synchronous spawns, so an identity set on the parent is invisible to the git
 * child and the init/commit fails for a reason this row did not intend.
 *
 * No `origin`, and no upstream: `detectForge` (src/forge-detect.ts:360) reads
 * `PI_ENSEMBLE_FORGE` first, then `.pi/forge`, then `origin` → `upstream` → the
 * first remote, and every failure lands on `unknown` — never a guess. With no
 * remote and no config, and with `allowProbe: false` on the driver's own
 * detection (src/work-driver-forge-ctx.ts:94), the answer is `unknown`, which
 * `resolveCycleForge` turns into `undefined` — the no-forge path. The child's
 * `PI_ENSEMBLE_FORGE=none` makes the same answer arrive one step earlier.
 */
function makeScratchRepo(dir: string): void {
  // A literal, fully built `env:` on every git spawn: bun drops `process.env`
  // mutations for synchronous spawns on this host, so an identity assigned to
  // the parent would be invisible to git and the init would fail for a reason
  // this row did not intend (the same rule the suite's other git fixtures
  // follow, e.g. lib/lean-direct-verb-repo.ts).
  const env: Record<string, string> = { ...process.env, ...GIT_IDENTITY };
  const runGit = (args: string[]): void => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
    if (r.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed in ${dir}: ${(r.stderr ?? "").trim()}`);
    }
  };
  // `-b main` so the tree is not named `master` on a host whose default branch
  // differs: the run's own branch step reads the mainline name, and a fixture
  // whose branch name depends on the machine is the #1145 failure class.
  runGit(["init", "-q", "-b", "main"]);
  // One commit, so `rev-parse HEAD` answers for the scratch repo: the headless
  // build probe (src/headless/build.ts:89) reports a commit only for a root that
  // IS its own checkout, and the document's `buildCommit` is part of what the
  // host reads.
  runGit(["commit", "-q", "--allow-empty", "-m", "base"]);
}

/** Run the real CLI as a real process, with a real pipe on stdout. */
function run(
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd,
      // The child's forge is off BY NAME, and the temp repo has no remote to
      // detect anyway; the loop's refusing shim is the backstop under both.
      env: { ...process.env, PI_ENSEMBLE_FORGE: "none", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b: Buffer) => {
      stdout += b.toString();
    });
    child.stderr.on("data", (b: Buffer) => {
      stderr += b.toString();
    });
    child.on("close", (code) => resolve({ stdout, stderr, code }));
    // A run that never exits is the other half of the bug: it answered nothing.
    const killer = setTimeout(() => {
      try {
        process.kill(-child.pid as number, "SIGKILL");
      } catch {
        /* gone */
      }
      child.kill("SIGKILL");
    }, 90_000);
    killer.unref?.();
  });
}

/** The result-document lines on a stream — the ones the host's contract is. */
const docs = (out: string): string[] =>
  out.split("\n").filter((l) => l.trim().startsWith("{") && l.includes('"schemaVersion"'));

type Doc = {
  schemaVersion?: number;
  exitCode?: number;
  issues?: unknown[];
  error?: { code?: string; message?: string };
};

// One temp repo for the whole file: the cases differ only in argv and env, and
// one repo means one `git init` and one teardown.
const repo = await mkdtemp(join(tmpdir(), "headless-sup-child-"));
makeScratchRepo(repo);
try {
  // ── 1. THE REGRESSION ITSELF: the supervised child reaches main().
  // Spawned exactly the way `superviseWork` spawns it — same env shape
  // (`bun cli.ts work-classic N --json`), stdout a pipe. Before Fix A it printed
  // nothing and exited 0.
  {
    const out = await run(["work-classic", "1900", "--json"], repo, { [SUPERVISED_ENV]: "1" });
    const lines = docs(out.stdout);
    assert(
      lines.length === 1,
      `the SUPERVISED child reaches main() and prints its own document (got ${lines.length} doc, exit ${out.code})`,
      { stdout: out.stdout.slice(0, 160), stderr: out.stderr.slice(0, 160) },
    );
    if (lines.length === 1) {
      const doc = JSON.parse(lines[0] as string) as Doc;
      assert(
        doc.schemaVersion === RESULT_SCHEMA_VERSION &&
          Array.isArray(doc.issues) &&
          typeof doc.exitCode === "number",
        "the child's document is a parseable result document",
        doc,
      );
      assert(
        doc.exitCode === out.code,
        `the child exits with the code it declared (doc ${doc.exitCode}, process ${out.code})`,
      );
      assert(
        doc.error?.code !== "crash",
        `the supervised child answers with its own result, not a crash projection (error=${JSON.stringify(doc.error)})`,
      );
      assert(
        Array.isArray(doc.issues) && doc.issues.length === 1,
        `the child reports the issue it was asked about (got ${JSON.stringify(doc.issues)})`,
      );
    } else {
      // The exact field symptom, stated as a failure rather than skipped over.
      assert(
        out.code !== 0,
        `an empty stdout with exit 0 is the #1866 symptom, never a pass (exit ${out.code})`,
      );
    }
  }

  // ── 2. END-TO-END through the real two-tier supervisor, --json.
  // The outer process spawns the inner one; exactly one document reaches the
  // host, and it is the RUN's, not the supervisor's crash projection.
  {
    const out = await run(["work-classic", "1901", "--json"], repo);
    const lines = docs(out.stdout);
    assert(
      lines.length === 1,
      `the two-tier host reads exactly one document (got ${lines.length})`,
      {
        stdout: out.stdout.slice(0, 160),
      },
    );
    if (lines.length === 1) {
      const doc = JSON.parse(lines[0] as string) as Doc;
      assert(
        doc.error?.code !== "crash",
        `the run is not reported as a silent runner crash (error=${JSON.stringify(doc.error)}) — a crash here means the child exited without ever reaching main()`,
        { code: out.code },
      );
      assert(
        doc.exitCode === out.code,
        `the process exits with the code the document declares (doc ${doc.exitCode}, process ${out.code})`,
      );
      assert(
        doc.exitCode !== EXIT.crash || doc.error?.code === "driver-wedged",
        `exit 30 is only reported with a reason that names what stopped (error=${JSON.stringify(doc.error)})`,
      );
    }
  }

  // ── 3. THE PROPERTY THE OLD GUARD CLAIMED TO PROTECT: one document per
  // process, so admitting the supervised child cannot re-introduce a double.
  {
    const out = await run(["work-classic", "1902", "--json"], repo, { [SUPERVISED_ENV]: "1" });
    assert(docs(out.stdout).length === 1, "one document per process — the latch still holds", {
      stdout: out.stdout.slice(0, 200),
    });
  }

  // ── 4. TEXT MODE (no --json): the supervisor must accept the child's output,
  // and must give the text-mode host the human lines with it.
  // Before Fix B the child printed a summary line and no document, so
  // `parseResultDocument` saw nothing and the supervisor wrote `crash`/30 over
  // results the runner had already produced. The fix that followed forwarded the
  // document LINE only, which made every text-mode host read a JSON blob and
  // lose the `pi-rukas-headless: #N status (exit N)` summary the docs promise:
  // the supervisor now forwards the child's non-document lines first, then the
  // one document line.
  {
    const out = await run(["work-classic", "1903"], repo);
    const lines = docs(out.stdout);
    assert(
      lines.length === 1,
      `a text-mode run still carries exactly one result document for its supervisor (got ${lines.length})`,
      { stdout: out.stdout.slice(0, 200) },
    );
    const summary = out.stdout.split("\n").findIndex((l) => l.startsWith("pi-rukas-headless: #"));
    assert(
      summary !== -1,
      "the text-mode host still reads the human summary line, not only a JSON blob",
      { stdout: out.stdout.slice(0, 200) },
    );
    assert(
      summary !== -1 && summary < out.stdout.split("\n").findIndex((l) => docs(l).length === 1),
      "the summary line comes BEFORE the document line",
      { stdout: out.stdout.slice(0, 200) },
    );
    if (lines.length === 1) {
      const doc = JSON.parse(lines[0] as string) as Doc;
      assert(
        doc.error?.code !== "crash",
        `a text-mode run is NOT reported as a crash (error=${JSON.stringify(doc.error)}) — the supervisor read "no result" in a stream that answered`,
        { code: out.code },
      );
      assert(
        doc.exitCode === out.code,
        `the text-mode process exits with the code its document declares (doc ${doc.exitCode}, process ${out.code})`,
      );
      // The prose is NOT dropped any more — the assertion above is the host-facing
      // half of it. What the supervisor must still not forward is anything the
      // child printed AFTER its document, which is what the stray-bytes rule in
      // `test-headless-supervise.ts` covers at the unit tier.
      assert(
        doc.exitCode === EXIT.crash || doc.error === undefined,
        `a text-mode run reports either its own outcome or a named reason (error=${JSON.stringify(doc.error)}, exit ${doc.exitCode})`,
      );
    }
  }

  // ── 5. TEXT MODE, supervised child tier: the child answers on its own pipe.
  {
    const out = await run(["work-classic", "1904"], repo, { [SUPERVISED_ENV]: "1" });
    assert(
      docs(out.stdout).length === 1,
      "the supervised child's text-mode stream carries its one document",
      { stdout: out.stdout.slice(0, 200) },
    );
    assert(
      out.code !== 0 || docs(out.stdout).length === 1,
      `no silent exit 0 from a text-mode supervised child (exit ${out.code})`,
    );
  }
} finally {
  await rm(repo, { recursive: true, force: true });
}

console.log("OK: #1866 the supervised runner child runs main, in both modes");
process.exit(exit);
