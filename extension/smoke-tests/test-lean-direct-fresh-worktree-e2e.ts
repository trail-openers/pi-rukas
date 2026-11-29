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
 * token, no network. The direct step's own deps come from the production `directDeps`.
 *
 * Where it stops, and why: `direct` delivers, `publish` pushes the head to the scratch origin and
 * opens its PR against the `gh` shim, and the next step is `review`. `review`'s six-lens pass is the
 * first thing needing more than the shim honestly answers (six reviewer children, a ledger write, a
 * reporter extension), so that pass, the gate's reviewer round, and the fixer are supplied at the
 * seams `ReviewDeps` declares for tests — see `lib/lean-direct-e2e-review.ts`. Nothing below `review`
 * runs. A stop there is the honest end of an offline drive; a fall-through at `direct` is not.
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
import { directStamps } from "../src/lean-direct-wiring.ts";
import { specifyBranch, specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { spawnGit } from "./lib/lean-direct-git.ts";
import { fakeGhDir, originRepo, withStubForge } from "./lib/lean-seed-fixtures.ts";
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
};

const scratch = mkdtempSync(join(tmpdir(), "lean-direct-e2e-"));
/** Where the seat's own file landed, and where it was told to work — read before cleanup. */
let seatWriteProbe = "";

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
    verify: { fast: "true", test: "sh {file}", testDir: E2E_TEST_DIR, testGlob: E2E_TEST_GLOB },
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
        // The stub's own record dir, and what its direct seat writes.
        STUB_DIR: scratch,
        STUB_SRC_REL: E2E_SRC_REL,
        STUB_SRC_BYTES: E2E_SRC_BYTES,
        // The tree the seat writes into. The spawn hands a child its own per-spawn temp root as
        // TMPDIR, so the seat cannot resolve a relative path against the worktree it was given.
        STUB_WT: wt,
      },
      async () =>
        withStubForge(fakeGhDir(SPEC_BODY), async () => {
          // The production start path, call for call as `runWorkLean` makes it.
          const seed = await leanSeed(repoRoot);
          assert(seed.baseSha !== "", `(seed) the scratch origin resolved a base sha (${seed.baseSha})`);
          const handlers = handlersFor(repoRoot, ISSUE, { headless: true }, seed);
          if (process.env.E2E_FOLD_TRACE === "1") {
            const mod = await import("../src/lean-direct-handler.ts");
            const orig = (mod as unknown as Record<string, unknown>).directDeps as (
              ...a: unknown[]
            ) => Record<string, unknown>;
            (mod as unknown as Record<string, unknown>).directDeps = (...a: unknown[]) => {
              const d = orig(...a) as Record<string, unknown>;
              const inner = d.exec as (c: string, o?: Record<string, unknown>) => Promise<unknown>;
              d.exec = async (c: string, o?: Record<string, unknown>) => {
                const r = await inner(c, o);
                const argv = ((o?.argv as string[]) ?? []).join(" ");
                if (argv.includes("commit") || argv.includes("add"))
                  console.log(`  · fold git: ${c} ${argv} -> ${JSON.stringify(r).slice(0, 120)}`);
                return r;
              };
              return d;
            };
          }
          // ONE substitution: `review`, at the seams its own deps declare. Everything else in the
          // table, the direct step's `directDeps` included, is what the command built.
          if (process.env.E2E_HEADS === "1") {
            const orig = handlers.direct as NonNullable<typeof handlers.direct>;
            handlers.direct = async (ctx) => {
              console.log("  · heads before direct: wt=" + spawnGit(wt, "rev-parse", "HEAD"));
              const o = await orig(ctx);
              console.log("  · direct outcome: " + JSON.stringify(o).slice(0, 300));
              return o;
            };
          }
          handlers.review = e2eReviewHandler();
          assert(
            handlers.direct !== undefined && handlers.ready !== undefined && handlers.publish !== undefined,
            "(start) the production table carries ready, direct and publish",
          );

          const seatSpy = process.env.E2E_SEAT === "1";
          const productionDispatch = (handlers as unknown as Record<string, unknown>).direct;
          void productionDispatch;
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
              ...directStamps(),
            },
          });
          code = result.code;
          runState = result.state;
          steps = result.run.steps ?? [];
          recordedBranch = String(result.run.branch ?? BRANCH);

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
    s?.outcome?.reason ?? s?.outcome?.message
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

// ── (b) a child was dispatched as a real process, IN that tree, with the direct brief.
const n = seatCount();
assert(n >= 1, `(b) the run dispatched at least one child process (recorded: ${String(n)})`);
let directSeat = 0;
for (let i = 1; i <= n; i++) if (seat(i, "prompt").includes("first attempt at this issue")) directSeat = i;
assert(directSeat > 0, `(b) among them, one child got the DIRECT brief (found seat ${String(directSeat)})`);
assert(
  seat(directSeat, "cwd").trim() === wt,
  `(b) the direct seat's cwd is the lean worktree (got ${JSON.stringify(seat(directSeat, "cwd").trim())})`,
);
assert(
  seat(directSeat, "role").trim() === "developer",
  `(b) the direct seat was dispatched as the developer role (got ${JSON.stringify(seat(directSeat, "role").trim())})`,
);
const prompt = seat(directSeat, "prompt");
assert(prompt.includes(CRITERION), "(b) the seat's prompt carries the issue's criterion text");
const leaked = ["frozen", "submit_tests", "report_blocked"].filter((w) =>
  prompt.toLowerCase().includes(w.toLowerCase()),
);
assert(
  leaked.length === 0,
  `(b) the direct brief carries NO frozen-tests section and no blocked valve (found ${JSON.stringify(leaked)})`,
);
// The fold's own account of the tree, asked BEFORE the assertions so a fall-through says which of
// its four lists the seat's file landed in. `removed[].why` is the capture reader's own verdict.
const baseCommit = git(repoRoot, "rev-parse", "main");
const foldAccount = await normaliseDirectProbe();
const branchHead = git(wt, "rev-parse", "HEAD");
const childRan = existsSync(join(scratch, "child-1.txt")) ? readFileSync(join(scratch, "child-1.txt"), "utf8") : "";
const srcInTree = existsSync(join(wt, E2E_SRC_REL)) ? readFileSync(join(wt, E2E_SRC_REL), "utf8") : "";
const committedSrc = git(repoRoot, "show", `${BRANCH}:${E2E_SRC_REL}`);
seatWriteProbe = JSON.stringify({
  cwd: seat(1, "cwd").trim(),
  wt,
  inTree: srcInTree,
  committed: committedSrc,
  wtEntries: existsSync(wt) ? readdirSync(wt) : [],
  foldAccount,
  childRan,
  baseCommit,
  branchHead,
  seatCommit: branchHead === "" ? "" : git(wt, "rev-list", "--max-count=3", branchHead).replace(/\n/g, " "),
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
assert(direct?.outcome?.kind === "delivered", `(c) a fresh run's direct attempt DELIVERS rather than crashing (${said(direct)})`);
const directHead = String(direct?.outcome?.directHead ?? "");
assert(/^[0-9a-f]{40}$/.test(directHead), `(c) the row records a 40-hex directHead (${JSON.stringify(directHead)})`);
const fileDirect = (stateFile?.steps as Step[] | undefined)
  ?.filter((s) => s.state === "direct" && s.outcome !== undefined)
  .pop();
assert(
  fileDirect?.outcome?.directHead === directHead,
  `(c) the STATE FILE holds the same directHead (${JSON.stringify(fileDirect?.outcome?.directHead)})`,
);
assert(
  git(repoRoot, "rev-parse", recordedBranch) === directHead,
  `(c) the run's branch really holds that commit (${JSON.stringify(git(repoRoot, "rev-parse", recordedBranch))})`,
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
assert(walked.includes("publish"), `(d) a delivered head went to publish (${JSON.stringify(walked)})`);
assert(
  git(repoRoot, "ls-remote", "--heads", "origin", recordedBranch).split("\t")[0] === directHead,
  "(d) publish pushed the delivered head to the scratch origin",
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
