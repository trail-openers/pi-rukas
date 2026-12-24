#!/usr/bin/env bun
/**
 * test-lean-direct-fresh-worktree-e2e — a FRESH lean run reaches `direct` through the PRODUCTION
 * start path, dispatches a REAL child process, and DELIVERS a head.
 *
 * The defect (#2676): `directOutcome` read `.worktrees/lean-<issue>` before anything created it. The
 * machine routes `ready + ok` to `direct` past `specify`, `challenge` and `repair` — the three steps
 * that own the tree primitive — so a run that had never visited `specify` had no tree, and the step
 * handed back at exit 10 before a developer was ever dispatched.
 *
 * What the sibling suites do NOT cover, and this row does:
 *   - `test-lean-direct-fresh-worktree.ts` / `-leaf.ts` drive the step with a fixture's dispatch
 *     closure: no `spawnSpecialist`, no child process, no role prompt, no env build.
 *   - `test-lean-build-claim-env-leaf.ts` runs a real child through the real spawn, but at the BUILD
 *     seam, with the engine never started.
 *   - `test-headless-work-lean*.ts` drive the verb through an INJECTED `run`, so the engine never
 *     reaches a handler.
 *
 * Here the run starts at the production entry — `leanSeed` + `handlersFor` + `runLean`, the same
 * three calls `runWorkLean` makes, against a scratch repo with a real origin and a `gh` stub — and
 * the direct child is a REAL PROCESS: a stub `pi` selected through `PI_ENSEMBLE_PI_BIN` that writes
 * one source file into the tree its cwd names, records its prompt and cwd, and exits 0. No model, no
 * token, no network. The direct step's own deps come from the production `directDeps`: its three
 * candidates run in their own trees and its final decision in the run's tree, and each developer seat is
 * such a process.
 *
 * Where it stops, and why: `direct` DELIVERS, and `publish` — the next step — reaches its own
 * offline wall: it asks the forge whether the run's branch is already in review before it pushes, and
 * a scratch repo's origin is a directory, not a forge, so no adapter resolves and the step refuses to
 * push a head it cannot put up for review. That refusal is the named stop, and the run never reaches a
 * step needing a model, a token, or a real forge. A fall-through at `direct` is not an honest stop: it
 * is the defect.
 */
// Must stay first: points the role prompts at a test-owned dir before src/roles.ts resolves them at
// module load (same helper as test-lean-build-claim-env-leaf.ts).
import "./lib/cancel-prompts.ts";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handlersFor, leanSeed } from "../src/lean/command.ts";
import { runLean } from "../src/lean/engine.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { leanStateFile } from "../src/lean/state.ts";
import type { Step } from "../src/lean/state.ts";
import { specifyBranch, specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { headOf, spawnGit } from "./lib/lean-direct-git.ts";
import { fakeGhDir, originRepo, withStubForge } from "./lib/lean-seed-fixtures.ts";
import { DIRECT_CANDIDATES, candidateName } from "../src/lean-direct-candidates.ts";
import { DIRECT_PROMPT_LEAD } from "../src/lean-direct-prompt.ts";
import {
  writeStubPi,
  E2E_SRC_REL,
  E2E_SRC_BYTES,
  E2E_SRC_UNIMPLEMENTED,
  E2E_TEST_DIR,
  E2E_TEST_GLOB,
} from "./lib/lean-direct-e2e-stub.ts";
import { e2eReviewHandler } from "./lib/lean-direct-e2e-review.ts";
import { normaliseDirectBuild } from "../src/lean-direct-fold.ts";
import { withEnv } from "./lib/env-scope.ts";

const { assert, failures } = makeAssert();

/** Ask the fold what it made of the tree the run left, against the base commit. */
async function normaliseDirectProbe(): Promise<string> {
  const base = git(repoRoot, "rev-parse", "main");
  if (base === "" || !existsSync(wt)) return "no tree";
  try {
    const r = await normaliseDirectBuild({
      exec: async (cmd: string, o: Record<string, unknown>) => {
        const { execFile } = await import("node:child_process");
        const { promisify } = await import("node:util");
        const { onGitEnv } = await import("./lib/lean-direct-git.ts");
        const argv = (o.argv as string[]) ?? [];
        return await promisify(execFile)(cmd, argv, {
          cwd: (o.cwd as string) ?? wt,
          encoding: "utf8",
          env: onGitEnv(),
        });
      },
      wt,
      repoRoot,
      branch: BRANCH,
      headBefore: base,
      attempt: 99,
      issue: ISSUE,
      verify: { testDir: E2E_TEST_DIR, testGlob: E2E_TEST_GLOB },
    });
    const tracked = git(wt, "diff", "--name-only", "HEAD");
    const untracked = git(wt, "ls-files", "--others", "--exclude-standard");
    return JSON.stringify({
      files: r.files,
      removed: r.removed,
      deleted: r.deleted,
      reverted: r.reverted,
      tracked,
      untracked,
      exclude: existsSync(join(repoRoot, ".git", "info", "exclude"))
        ? readFileSync(join(repoRoot, ".git", "info", "exclude"), "utf8")
        : "",
    });
  } catch (err) {
    return `threw ${(err as Error).message.slice(0, 160)}`;
  }
}

/** The issue this run is started for — the issue whose defect this row proves fixed. */
const ISSUE = 2676;
/** The run's branch, derived the way the engine derives it. */
const BRANCH = specifyBranch("", ISSUE);
/** The contract the stub forge answers with: one `test` criterion. */
const SPEC_BODY = renderPiSpec({
  problem: "The retry helper gives up on the first transient failure.",
  size: "S",
  criteria: [{ id: "AC1", text: "retries a transient failure twice", verify: "test" }],
});
/** A string the criterion text must appear inside of in the child's prompt. */
const CRITERION = "retries a transient failure twice";

// The offline switches. `PI_ENSEMBLE_LEAN_DIRECT_FIRST` is left UNSET on purpose: the row must take
// the shipped default, which is the mode under test. No project roster (a suite the scratch repo does
// not ship), quiet status, no verify auto-detect. The live-spawn guard is satisfied by the stub `pi`
// being a real executable, so its documented switch is set for this file only.
const ENV: Record<string, string | undefined> = {
  PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
  PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
  PI_ENSEMBLE_LEAN_DIRECT_FIRST: undefined,
  PI_ENSEMBLE_QUIET_STATUS: "1",
  PI_ENSEMBLE_LEAN_DETECT_VERIFY: "0",
  PI_ENSEMBLE_HANDOFF_CHANNEL: "host",
  // The identity the fold's own `git commit` signs with. The step's executor is the production
  // `execp`, which hands a git child the AMBIENT env, so the row sets it here rather than per call:
  // on this host a bare commit under an isolated `HOME` fails with "Author identity unknown".
  GIT_AUTHOR_NAME: "lean-direct-e2e",
  GIT_AUTHOR_EMAIL: "lean-direct-e2e@invalid",
  GIT_COMMITTER_NAME: "lean-direct-e2e",
  GIT_COMMITTER_EMAIL: "lean-direct-e2e@invalid",
};

const scratch = mkdtempSync(join(tmpdir(), "lean-direct-e2e-"));
/** Where the seat's own file landed, and where it was told to work — read before cleanup. */
let seatWriteProbe = "";
/** The worktree's HEAD read while the run still held the env its git children ran under. */
let headDuringRun = "";

// The stub `pi`, and the record files it writes one-per-dispatch, numbered by the script itself.
const stubPi = writeStubPi(scratch);
// The seat's commit subject, supplied as a file the case owns rather than a literal in the script.
writeFileSync(join(scratch, "msg.txt"), "seat work\n", "utf8");
/** What the Nth dispatched child reported about itself. */
function seat(n: number, kind: "cwd" | "prompt" | "role"): string {
  const ext = kind === "prompt" ? "json" : "txt";
  const f = join(scratch, `${kind}-${String(n)}.${ext}`);
  return existsSync(f) ? readFileSync(f, "utf8") : "";
}
/** How many children the run dispatched. */
function seatCount(): number {
  let n = 0;
  while (existsSync(join(scratch, `cwd-${String(n + 1)}.txt`))) n++;
  return n;
}

const repository = originRepo({
  // The project's committed config at the base: tiers that cannot fail, the per-file runner the
  // direct step quotes in its brief, and the test location the fold's source-only rule reads — a file
  // outside it is source the fold keeps, a file inside it is a test the fold reverts.
  workJson: {
    version: 1,
    verify: {
      fast: "true",
      test: "sh {file}",
      // The roster is unconditional (#2657 retired its switch), so a shell runner that writes no JUnit
      // report has to name the command that does -- exactly what the run-start rule asks for.
      roster: "sh roster.sh {report}",
      testDir: E2E_TEST_DIR,
      testGlob: E2E_TEST_GLOB,
    },
  },
  // The file the seat implements exists AT the base, unimplemented: the fold diffs the tree against
  // that commit, so a seat that rewrites a tracked path is the shape the fold is built to keep.
  files: { [E2E_SRC_REL]: E2E_SRC_UNIMPLEMENTED },
});
const repoRoot = repository.repoRoot;
const wt = specifyWorktreePath(repoRoot, ISSUE);
const statePath = leanStateFile(repoRoot, ISSUE);

// The precondition every fresh row states, and the one the fix has to answer: NOTHING at the worktree
// path, and no `.worktrees/` directory at all, when the run starts.
rmSync(join(repoRoot, ".worktrees"), { recursive: true, force: true });
const treeBefore = existsSync(wt);
const dirBefore = existsSync(join(repoRoot, ".worktrees"));

let code = -1;
let runState = "";
let steps: Step[] = [];
let stateFile: Record<string, unknown> | undefined;
/** The run's branch as the record holds it, once there is one. */
let recordedBranch = BRANCH;

try {
  await withEnv(ENV, async () =>
    withEnv(
      {
        // The child binary: our stub, chosen by the production resolver.
        PI_ENSEMBLE_PI_BIN: stubPi,
        // The stub's own record dir, and what its developer seats write into their own trees.
        STUB_DIR: scratch,
        STUB_SRC_REL: E2E_SRC_REL,
        STUB_SRC_BYTES: E2E_SRC_BYTES,
      },
      async () =>
        withStubForge(fakeGhDir(SPEC_BODY), async () => {
          // The production start path, call for call as `runWorkLean` makes it.
          const seed = await leanSeed(repoRoot);
          assert(
            seed.baseSha !== "",
            `(seed) the scratch origin resolved a base sha (${seed.baseSha})`,
          );
          const handlers = handlersFor(repoRoot, ISSUE, { headless: true }, seed);
          // One substitution the offline drive cannot avoid: `review` is the step AFTER publish, and the
          // row must hold a model-shaped answer in reserve in case a future route reaches it. Every other
          // handler, the direct step's `directDeps` included, is what the command built.
          handlers.review = e2eReviewHandler();
          assert(
            handlers.direct !== undefined &&
              handlers.ready !== undefined &&
              handlers.publish !== undefined,
            "(start) the production table carries ready, direct and publish",
          );

          const result = await runLean({
            repoRoot,
            issue: ISSUE,
            handlers,
            seed: {
              version: seed.version,
              baseSha: seed.baseSha,
              // The run's own branch: the fold commits on it and `publish` pushes it. Left unset it is
              // "" and every step that reads it refuses the run as an unsafe ref name.
              branch: BRANCH,
            },
          });
          code = result.code;
          runState = result.state;
          steps = result.run.steps ?? [];
          recordedBranch = String(result.run.branch ?? BRANCH);

          headDuringRun = await headOf(wt);

          // The engine wrote its own state file; read what it put on disk, not what it returned.
          if (existsSync(statePath))
            stateFile = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
        }),
    ),
  );
} catch (err) {
  runState = `threw: ${(err as Error)?.message ?? String(err)}`;
}

const decided = (s: Step["state"]): Step | undefined =>
  steps.filter((x) => x.state === s && s !== undefined && x.outcome !== undefined).pop();
const said = (s: Step | undefined): string =>
  `${String(s?.outcome?.kind)}${
    (s?.outcome?.reason ?? s?.outcome?.message)
      ? ` — ${String(s?.outcome?.reason ?? s?.outcome?.message).slice(0, 220)}`
      : ""
  }`;
const git = (cwd: string, ...args: string[]): string => {
  try {
    return spawnGit(cwd, ...args);
  } catch {
    return "";
  }
};

// ── (a) the tree did not exist before the run and exists after it.
assert(treeBefore === false, `(a) no worktree at ${wt} before the run`);
assert(dirBefore === false, "(a) no .worktrees/ directory at all before the run");
assert(existsSync(wt), "(a) the run created .worktrees/lean-<issue>");
assert(existsSync(join(wt, ".git")), "(a) and it is a real worktree, not a bare directory");

// ── (b) the direct step dispatched its children as real processes: three candidates, each in its own
// tree with the candidate brief, then the final decision in the run's tree.
const n = seatCount();
assert(
  n === DIRECT_CANDIDATES + 1,
  `(b) the run dispatched ${String(DIRECT_CANDIDATES)} candidates and one final decision (recorded: ${String(n)})`,
);
const allSeats = Array.from({ length: n }, (_, i) => i + 1);
const candidateTrees = Array.from({ length: DIRECT_CANDIDATES }, (_, i) =>
  join(repoRoot, ".worktrees", candidateName(ISSUE, i + 1)),
);
const candidateSeats = allSeats.filter((i) => seat(i, "prompt").includes(DIRECT_PROMPT_LEAD));
assert(
  candidateSeats.length === DIRECT_CANDIDATES &&
    candidateSeats.every((i) => candidateTrees.includes(seat(i, "cwd").trim())),
  `(b) each candidate got the candidate brief, in its own candidate tree (${JSON.stringify(candidateSeats.map((i) => seat(i, "cwd").trim()))})`,
);
const directSeat = allSeats.find((i) => seat(i, "cwd").trim() === wt) ?? 0;
assert(
  directSeat > 0,
  `(b) the final decision was dispatched into the lean worktree (found seat ${String(directSeat)})`,
);
assert(
  seat(directSeat, "role").trim() === "developer",
  `(b) the final seat was dispatched as the developer role (got ${JSON.stringify(seat(directSeat, "role").trim())})`,
);
const prompt = seat(directSeat, "prompt");
assert(
  prompt.includes(CRITERION),
  "(b) the final seat's prompt carries the issue's criterion text",
);
const leaked = ["frozen", "submit_tests", "report_blocked"].filter((w) =>
  allSeats.some((i) => seat(i, "prompt").toLowerCase().includes(w.toLowerCase())),
);
assert(
  leaked.length === 0,
  `(b) no brief carries the frozen-tests section or the blocked valve (found ${JSON.stringify(leaked)})`,
);
// The fold's own account of the tree, asked BEFORE the assertions so a fall-through says which of
// its four lists the seat's file landed in. `removed[].why` is the capture reader's own verdict.
const baseCommit = git(repoRoot, "rev-parse", "main");
const foldAccount = await normaliseDirectProbe();
const branchHead = git(wt, "rev-parse", "HEAD");
const childRan = existsSync(join(scratch, `child-${String(directSeat)}.txt`))
  ? readFileSync(join(scratch, `child-${String(directSeat)}.txt`), "utf8")
  : "";
const srcInTree = existsSync(join(wt, E2E_SRC_REL))
  ? readFileSync(join(wt, E2E_SRC_REL), "utf8")
  : "";
const committedSrc = git(repoRoot, "show", `${BRANCH}:${E2E_SRC_REL}`);
seatWriteProbe = JSON.stringify({
  cwd: seat(directSeat, "cwd").trim(),
  wt,
  inTree: srcInTree,
  committed: committedSrc,
  wtEntries: existsSync(wt) ? readdirSync(wt) : [],
  foldAccount,
  childRan,
  baseCommit,
  branchHead,
  seatCommit:
    branchHead === "" ? "" : git(wt, "rev-list", "--max-count=3", branchHead).replace(/\n/g, " "),
});
assert(
  srcInTree === E2E_SRC_BYTES || committedSrc === E2E_SRC_BYTES,
  `(b) the seat's source file reached the tree or the delivered commit (tree ${JSON.stringify(srcInTree)}, commit ${JSON.stringify(committedSrc)})`,
);

// ── (c) the direct step is DELIVERED, with directHead recorded in the state file.
const direct = decided("direct");
assert(
  direct !== undefined,
  `(c) the run has a decided direct row (walked: ${JSON.stringify(steps.map((s) => s.state))}; ${runState})`,
);
assert(
  direct?.outcome?.kind === "delivered",
  `(c) a fresh run's direct attempt DELIVERS rather than crashing (${said(direct)})`,
);
const directHead = String(direct?.outcome?.directHead ?? "");
assert(
  /^[0-9a-f]{40}$/.test(directHead),
  `(c) the row records a 40-hex directHead (${JSON.stringify(directHead)})`,
);
const fileDirect = (stateFile?.steps as Step[] | undefined)
  ?.filter((s) => s.state === "direct" && s.outcome !== undefined)
  .pop();
assert(
  fileDirect?.outcome?.directHead === directHead,
  `(c) the STATE FILE holds the same directHead (${JSON.stringify(fileDirect?.outcome?.directHead)})`,
);
assert(
  // HEAD is read through the fixture's own helper — the same `git rev-parse HEAD` the leaf row
  // compares against the record — under the isolated git view the step's executor runs under.
  headDuringRun === directHead,
  `(c) the run's branch really holds that commit (${JSON.stringify(headDuringRun)}, branch ${JSON.stringify(recordedBranch)})`,
);
assert(
  directHead !== git(repoRoot, "rev-parse", "main"),
  "(c) and the delivered head is a commit ABOVE the base, not the base itself",
);

// ── (d) the step sequence, and where the offline run stops.
const walked = steps.map((s) => s.state);
assert(
  walked[0] === "ready" && walked[1] === "direct",
  `(d) the run walked ready then direct, with no specify in between (${JSON.stringify(walked)})`,
);
assert(
  walked.includes("publish"),
  `(d) a delivered head went to publish (${JSON.stringify(walked)})`,
);
// Publish is where an offline run stops: the step asks the forge whether the branch is already in
// review before it pushes, and a scratch repo's origin is a directory, not a forge — no adapter
// resolves, and the step refuses rather than pushing a head it cannot put up for review. That refusal
// is the named stop; the run never reaches a step that needs a model or a real forge.
const publish = decided("publish");
assert(
  publish?.outcome?.kind === "error" &&
    String(publish.outcome.message ?? "").includes("no forge adapter"),
  `(d) the run stopped at publish on the offline forge, not earlier (${said(publish)})`,
);
const last = [...steps].reverse().find((s) => s.outcome !== undefined);
console.log(`  · step sequence: ${walked.join(", ")}`);
console.log(`  · children dispatched: ${String(n)}`);
console.log(`  · run state: ${runState}, exit code ${String(code)}`);
console.log(`  · stops at: ${String(last?.state)} (${said(last)})`);
console.log(`  · result document: ${JSON.stringify(stateFile?.result ?? null)}`);

// ── (e) the process exit code and the result document.
assert(
  code === 0 || code === 10 || code === 11 || code === 12,
  `(e) the run exited with a code off the engine's own table (${String(code)})`,
);
assert(
  last?.state !== "direct" && last?.state !== "ready",
  `(e) the drive got PAST direct, not stopped on it (${String(last?.state)})`,
);

console.log(`  · seat write probe: ${seatWriteProbe}`);

rmSync(scratch, { recursive: true, force: true });
repository.dispose();
console.log(failures() === 0 ? "E2E fresh direct-worktree checks passed." : "FAILURES");
process.exit(failures());
