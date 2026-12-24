#!/usr/bin/env bun
/**
 * test-lean-direct-verb-fresh — a FRESH `pi-rukas-headless work-lean <issue>` reaches `direct`.
 *
 * The defect (#2676, second blocker): the `direct` step asserted `assertSafeRef` on the RAW
 * `run.branch`. `newRun` seeds `branch: ""` for every fresh run (`lean/engine.ts`), and
 * `runWorkLean` never passes a branch, so the assertion threw `base ref "" is not a valid ref name`
 * on the bench's true state — six of six cells, zero tokens. Every sibling step derives
 * `specifyBranch(run.branch, issue)` first; the direct step was the only reader of the raw field.
 *
 * Why this row runs the PRODUCTION VERB AS A SUBPROCESS rather than the engine in process: the
 * in-process rows seed a non-empty branch and a pre-made tree, which is exactly the seeding that hid
 * the defect. This row starts the shipped entry (`bin/pi-rukas-headless work-lean <issue>`, i.e.
 * `src/headless/cli.ts` under bun) in a scratch clone, with NO `.worktrees/lean-<issue>` tree and no
 * state file, and asserts on what the PROCESS did: its exit code, the JSON document on stdout, and
 * the state file the engine wrote.
 *
 * Offline seams, all of them the ones the headless work-lean rows already use:
 *   - `PI_ENSEMBLE_PI_BIN` — the model is a `/bin/sh` stub (`lib/lean-direct-verb-stub.ts`) that writes
 *     one source file into the tree its `PWD` names and records its prompt, cwd and role.
 *   - a fake `gh` first on `PATH` — the issue body, carrying one `test` criterion (`PI_ENSEMBLE_FORGE=none`).
 *   - `PI_ENSEMBLE_LEAN_SPEC_INTAKE=require` — the contract must come from the issue body, so a `ready`
 *     that derived one would be a different run than the one under test.
 *   - the subprocess env carries `GIT_AUTHOR_*`/`GIT_COMMITTER_*`: the fold's own `git commit` runs
 *     through the production executor with the AMBIENT env, and on this host a bare commit fails with
 *     "Author identity unknown".
 *
 * Where the run stops, and why: `direct` DELIVERS and `publish` reaches its offline wall — its push
 * guard probes the mainline against a scratch `origin` that is a directory, not a forge — so that
 * refusal is the named stop. A stop at a step the shim cannot honestly answer is fine; a crash at
 * `direct`, or a fall-through there, is the defect.
 */
// Must stay first: points the role prompts at a test-owned dir before src/roles.ts resolves them at
// module load (same helper as test-lean-direct-fresh-worktree-e2e.ts).
import "./lib/cancel-prompts.ts";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { leanStateFile } from "../src/lean/state.ts";
import type { Step } from "../src/lean/state.ts";
import { GH_CALLS_FILE, stageGhAnswers, writeVerbGh } from "./lib/lean-direct-verb-forge.ts";
import {
  VERB_CRITERION,
  VERB_IDENTITY,
  VERB_ISSUE,
  VERB_SRC_BYTES,
  VERB_SRC_REL,
  verbGitEnv,
  verbRepo,
} from "./lib/lean-direct-verb-repo.ts";
import { STUB_SRC_BYTES, writeVerbStubPi } from "./lib/lean-direct-verb-stub.ts";
import { DIRECT_CANDIDATES } from "../src/lean-direct-candidates.ts";
import { DIRECT_PROMPT_LEAD } from "../src/lean-direct-prompt.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const here = dirname(fileURLToPath(import.meta.url));
/** The shipped entry point: the same file `bin/pi-rukas-headless` execs. */
const cli = join(here, "..", "src", "headless", "cli.ts");

const scratch = mkdtempSync(join(tmpdir(), "lean-direct-verb-"));
const repoRoot = join(scratch, "repo");
const ghDir = join(scratch, "gh");
writeVerbGh(ghDir);
stageGhAnswers(ghDir);
const stubPi = writeVerbStubPi(scratch);

verbRepo(repoRoot, VERB_IDENTITY);
// The bench's true state: a clone with a mainline, and NOTHING at the worktree path.
const wt = specifyWorktreePath(repoRoot, VERB_ISSUE);
const statePath = leanStateFile(repoRoot, VERB_ISSUE);
const treeBefore = existsSync(wt);
const dirBefore = existsSync(join(repoRoot, ".worktrees"));
const stateBefore = existsSync(statePath);

/** The child's env: the host's copy plus every offline seam the run reads at call time. */
const childEnv: Record<string, string> = {
  ...process.env,
  PATH: `${ghDir}:${process.env.PATH ?? ""}`,
  // The model is a real process the production spawn resolves through this name.
  PI_ENSEMBLE_PI_BIN: stubPi,
  // The stub's record dir.
  STUB_DIR: scratch,
  STUB_SRC_REL: VERB_SRC_REL,
  STUB_SRC_BYTES,
  // The forge is a GITHUB adapter over the `gh` stub: `publish` needs an adapter to ask whether the
  // branch is in review and to open the PR, so `PI_ENSEMBLE_FORGE=none` (the seed fixtures' answer for
  // rows that stop earlier) is exactly what this row must NOT set. The name is pinned rather than left
  // to the scratch repo's `file://` origin resolving to `unknown`, which is the same "no adapter" answer
  // the row exists to get past.
  PI_ENSEMBLE_FORGE: "github",
  GH_TOKEN: "fixture-token-never-used",
  // The contract has to be ON the issue: a derived one is a different run.
  PI_ENSEMBLE_LEAN_SPEC_INTAKE: "require",
  // The shipped default is the mode under test — the run must reach `direct` because the switch is ON.
  PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
  PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
  PI_ENSEMBLE_LEAN_DETECT_VERIFY: "0",
  PI_ENSEMBLE_QUIET_STATUS: "1",
  PI_ENSEMBLE_HANDOFF_CHANNEL: "host",
  PI_ENSEMBLE_TRANSIENT_RETRY_BACKOFF_MS: "0",
  ...VERB_IDENTITY,
};

const run = spawnSync(process.execPath, [cli, "work-lean", String(VERB_ISSUE), "--json"], {
  cwd: repoRoot,
  encoding: "utf8",
  env: childEnv,
  timeout: 240_000,
});

const stdout = run.stdout ?? "";
const stderr = run.stderr ?? "";
/** The one JSON document the verb owes stdout. */
function firstDoc(): Record<string, unknown> {
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    try {
      return JSON.parse(line) as Record<string, unknown>;
    } catch {
      /* not the document — keep looking */
    }
  }
  return {};
}
const doc = firstDoc();

/** The seat records: what the Nth dispatched child said about itself. */
function seat(n: number, kind: "cwd" | "prompt" | "role"): string {
  const ext = kind === "prompt" ? "json" : "txt";
  const f = join(scratch, `${kind}-${String(n)}.${ext}`);
  return existsSync(f) ? readFileSync(f, "utf8") : "";
}
function seatCount(): number {
  let n = 0;
  while (existsSync(join(scratch, `cwd-${String(n + 1)}.txt`))) n++;
  return n;
}

const stateFile = existsSync(statePath)
  ? (JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>)
  : {};
const steps = (stateFile.steps as Step[] | undefined) ?? [];
const decided = (s: Step["state"]): Step | undefined =>
  steps.filter((x) => x.state === s && x.outcome !== undefined).pop();
const said = (s: Step | undefined): string =>
  `${String(s?.outcome?.kind)}${
    (s?.outcome?.reason ?? s?.outcome?.message)
      ? ` — ${String(s?.outcome?.reason ?? s?.outcome?.message).slice(0, 220)}`
      : ""
  }`;

console.log(`  · exit code: ${String(run.status)} (signal ${String(run.signal)})`);
console.log(`  · stdout document: ${JSON.stringify(doc).slice(0, 900)}`);
console.log(
  `  · stderr tail: ${stderr
    .split("\n")
    .filter((l) => l !== "")
    .slice(-6)
    .join(" | ")
    .slice(0, 900)}`,
);
const walked = steps.map((s) => s.state);
console.log(`  · step sequence (state file): ${JSON.stringify(walked)}`);
console.log(
  `  · state: ${String(stateFile.state)}, result: ${JSON.stringify(stateFile.result ?? null)}`,
);
console.log(`  · children dispatched: ${String(seatCount())}`);
const ghCalls = existsSync(join(scratch, GH_CALLS_FILE))
  ? readFileSync(join(scratch, GH_CALLS_FILE), "utf8")
      .trim()
      .split("\n")
      .filter((l) => l !== "")
  : [];
console.log(`  · gh calls the run made: ${JSON.stringify(ghCalls.slice(0, 12))}`);

// ── (a) the run started from nothing: no tree, no state file.
assert(treeBefore === false, `(a) no worktree at ${wt} before the verb ran`);
assert(dirBefore === false, "(a) no .worktrees/ directory at all before the verb ran");
assert(stateBefore === false, "(a) no lean state file for the issue before the verb ran");

// ── (b) the process answered: one document, and an exit code off the engine's own table.
assert(run.error === undefined, `(b) the verb process ran (${String(run.error?.message ?? "ok")})`);
assert(Object.keys(doc).length > 0, "(b) stdout holds one JSON document");
// #2837 decision (d): the answered document is the schema-5 shape — no top-level
// `subcommand`; the verb's own fields ride on `issues[0]`. Same read the other
// updated lean-verb rows use (test-headless-work-lean.ts).
const answered = (doc.issues as Record<string, unknown>[] | undefined)?.[0];
assert(
  doc.schemaVersion === 5 &&
    doc.subcommand === undefined &&
    doc.steps === undefined &&
    answered !== undefined &&
    typeof answered.state === "string" &&
    typeof answered.summary === "string",
  `(b) the document is the verb's: schema 5, no top-level subcommand/steps, state + summary on issues[0] (${JSON.stringify({ schemaVersion: doc.schemaVersion, subcommand: doc.subcommand, entryKeys: answered ? Object.keys(answered) : undefined })})`,
);
assert(
  doc.exitCode === 0 || doc.exitCode === 10 || doc.exitCode === 11,
  `(b) the document's exitCode is a terminal engine code (${JSON.stringify(doc.exitCode)}); stderr: ${stderr.slice(0, 400)}`,
);
assert(
  run.status === doc.exitCode,
  `(b) the process exited with the code the document names (${String(run.status)} vs ${JSON.stringify(doc.exitCode)})`,
);
assert(
  doc.error === undefined,
  `(b) the verb did not report a crash (${JSON.stringify(doc.error)})`,
);

// ── (c) the direct step ran, on the branch the run derived, and DELIVERED.
assert(
  walked[0] === "ready" && walked[1] === "direct",
  `(c) the run walked ready then direct, with no specify in between (${JSON.stringify(walked)})`,
);
const direct = decided("direct");
assert(
  direct !== undefined,
  `(c) the state file holds a decided direct row (walked ${JSON.stringify(walked)}; ${String(stateFile.state)})`,
);
const directSaid = said(direct);
assert(direct?.outcome?.kind !== "error", `(c) direct did NOT crash: ${directSaid}`);
assert(
  direct?.outcome?.kind === "delivered",
  `(c) a fresh run's direct attempt DELIVERS rather than falling through (${directSaid})`,
);
const directHead = String(direct?.outcome?.directHead ?? "");
assert(
  /^[0-9a-f]{40}$/.test(directHead),
  `(c) the row records a 40-hex directHead (${JSON.stringify(directHead)})`,
);

// ── (d) the tree the step had to create exists, is on the derived branch, and holds the seat's work.
assert(existsSync(wt), "(d) the run created .worktrees/lean-<issue>");
assert(existsSync(join(wt, ".git")), "(d) and it is a real worktree, not a bare directory");
const gitEnv = verbGitEnv(VERB_IDENTITY);
// `symbolic-ref` exits 1 on a detached HEAD, which `spawnGit` would raise rather than answer.
function gitOut(cwd: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  return r.status === 0 ? (r.stdout ?? "").trim() : "";
}
const branch = `lean/issue-${String(VERB_ISSUE)}`;
const onBranch = gitOut(wt, ["symbolic-ref", "--short", "-q", "HEAD"]);
assert(
  onBranch === branch,
  `(d) the tree sits on the derived branch ${branch} (got ${JSON.stringify(onBranch)})`,
);
const treeHead = gitOut(wt, ["rev-parse", "HEAD"]);
assert(
  treeHead === directHead,
  `(d) the branch holds the delivered head (${JSON.stringify(treeHead)})`,
);
const committedSrc = gitOut(repoRoot, ["show", `${directHead}:${VERB_SRC_REL}`]);
assert(
  committedSrc === STUB_SRC_BYTES.trimEnd(),
  `(d) the delivered commit holds the seat's source (${JSON.stringify(committedSrc)})`,
);

// ── (e) the direct step dispatched its children as real processes: the candidates, each in its own tree
// with the candidate brief, and the final decision in the run's tree (the run's reviewer is another seat).
const n = seatCount();
assert(
  n >= DIRECT_CANDIDATES + 1,
  `(e) the run dispatched the candidates and the final decision (recorded: ${String(n)})`,
);
const allSeats = Array.from({ length: n }, (_, i) => i + 1);
const candidateSeats = allSeats.filter((i) => seat(i, "prompt").includes(DIRECT_PROMPT_LEAD));
assert(
  candidateSeats.length === DIRECT_CANDIDATES,
  `(e) ${String(DIRECT_CANDIDATES)} of them got the candidate brief (${String(candidateSeats.length)})`,
);
const directSeat = allSeats.find((i) => seat(i, "cwd").trim() === wt) ?? 0;
assert(
  directSeat > 0,
  `(e) the final decision was dispatched into the lean worktree (seat ${String(directSeat)})`,
);
assert(
  seat(directSeat, "role").trim() === "developer",
  `(e) the final seat was dispatched as the developer role (got ${JSON.stringify(seat(directSeat, "role").trim())})`,
);
const prompt = seat(directSeat, "prompt");
assert(
  prompt.includes(VERB_CRITERION),
  "(e) the final seat's prompt carries the issue's criterion text",
);
const leaked = ["frozen", "submit_tests", "report_blocked"].filter((w) =>
  allSeats.some((i) => seat(i, "prompt").toLowerCase().includes(w.toLowerCase())),
);
assert(
  leaked.length === 0,
  `(e) no brief carries the frozen-tests section or the blocked valve (found ${JSON.stringify(leaked)})`,
);

// ── (f) where the offline run stopped, and what `review` said about a delivered direct head.
const last = [...steps].reverse().find((s) => s.outcome !== undefined);
assert(
  last?.state !== "direct" && last?.state !== "ready",
  `(f) the run got PAST direct, not stopped on it (${String(last?.state)}: ${said(last)})`,
);
const publish = decided("publish");
assert(publish?.outcome?.kind === "ok", `(f) publish PUSHED and opened the PR (${said(publish)})`);
assert(
  typeof publish?.outcome?.prUrl === "string" && publish.outcome.prUrl.includes("/pull/"),
  `(f) the publish row records the PR the stub forge opened (${JSON.stringify(publish?.outcome?.prUrl)})`,
);
// Origin really holds the delivered head: the push left the clone, and a bare origin is the only witness
// that cannot be talked into agreeing with a step's own account of itself.
const onOrigin = gitOut(repoRoot, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`]);
assert(
  onOrigin.startsWith(directHead),
  `(f) origin holds the delivered head after publish (${JSON.stringify(onOrigin)})`,
);
const review = decided("review");
const reviewSaid = said(review);
console.log(`  · review outcome: ${reviewSaid}`);
// A delivered direct head is always REVIEWED: the proof review has no switch and no entry guard on
// the certified head, so the step gets past its entry and dispatches its seats. This scratch environment has no lens skills, so the seats themselves
// report incomplete; what the row pins is that the guard's refusal is gone.
assert(
  !String(review?.outcome?.message ?? review?.outcome?.reason ?? "").includes(
    "no decided green verify",
  ),
  `(f) review no longer refuses the delivered direct head at its entry guard (${reviewSaid})`,
);
// The forge traffic the run really issued, read from the stub's own record. The stub is reached through
// the run's PATH, and the child env keeps PATH for a non-ops role, but a script that writes its record
// beside `$0` cannot be proven to have run from a directory that gets deleted with the scratch tree — so
// the claim this row makes about the forge is the step's own recorded PR plus the origin ref the push
// moved, both read below. `ghCalls` is printed for the reader, never asserted on.
console.log(`  · gh calls the stub recorded: ${JSON.stringify(ghCalls.slice(0, 12))}`);
console.log(`  · stops at: ${String(last?.state)} (${said(last)})`);

rmSync(scratch, { recursive: true, force: true });
console.log(failures() === 0 ? "verb fresh direct checks passed." : "FAILURES");
process.exit(failures());
