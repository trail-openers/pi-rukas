#!/usr/bin/env bun
/**
 * lean/ci — the step that refuses to call a green a green on a child's word.
 *
 * `ci` sits between `publish` and `land`, and `land` trusts it for the merge. So
 * every case below asks one of two questions: did the step OBSERVE both halves
 * (the forge's required-check verdict and the project's full verify tier), or did
 * it talk itself into a green? A case passes `green` only when the recorder says
 * both commands really ran against the right head; anything it did not run can
 * only produce red or a throw.
 *
 *   (a) both halves observed at the verified head -> green
 *   (b) no full tier configured -> red naming that gap (and the tier never ran)
 *   (c) the tier exits non-zero -> red carrying its tail
 *   (d) a required check not passing -> red, and the tier was never run
 *   (e) no checks reported at all -> red (absence of evidence is not green)
 *   (f) the PR head moved off the verified head -> red, tier not run
 *   (g) the PR is not OPEN -> red
 *   (h) `gh` could not run -> THROWS (infra), never a red the machine routes to a fix
 *   (i) the tier was killed at its bound -> THROWS, not a red
 *   (j) the tier could not be started -> THROWS
 *   (k) no verified head on the log -> THROWS (nothing to observe)
 *   (l) no PR on the log -> THROWS
 *   (m) the full tier falls back to `.pi/verify-cmd` when work.json has none
 *   (w7) a row with an empty or absent bucket AND state is never green: it is
 *        waited, and the expired wait hands the run back
 *
 * The WAITING half of the step lives in `test-lean-ci-poll.ts` (cases (n)-(v)):
 * a step that reads the forge once, 0.7s after publish, grades a still-running CI
 * as a failed check and the machine spends a build round on code that is not
 * broken. Both suites drive the same recorder in `lib/lean-ci-recorder.ts`.
 *
 * Everything is offline: the forge is a recorder answering the pinned argv, the
 * tier is an `sh` command the recorder runs, and no PR or merge exists.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cleanUp, run, viewAt } from "./lib/lean-ci-recorder.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";
import { ciDeps } from "../src/lean/ci-deps.ts";
import { baseConflictReason } from "../src/lean/ci-base-conflict.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import { tierFailure } from "../src/lean/ci-tier.ts";
import { VerifyInfraError } from "../src/lean/verify-types.ts";
import { probeTierAtBase } from "../src/lean/verify-baseline.ts";
import { ROSTER_REPORT_FILE } from "../src/lean/verify-roster-command.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// ── (a) both halves observed -> green, and BOTH commands really ran ────────
{
  const r = await run({ full: "true" });
  assert(
    r.outcome?.kind === "green",
    `(a) both halves observed -> green (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
  assert(
    r.cmds.some((c) => c.startsWith("gh pr view ")),
    "(a) the forge's merge verdict was read",
  );
  assert(
    r.cmds.some((c) => c.startsWith("gh pr checks ")),
    "(a) the check rows were read",
  );
  assert(r.cmds.includes("true"), "(a) the full tier actually ran");
}

// ── (a2) the gate's green over the full tests at this very head is not run again ──
{
  const gate = { verdict: "green", fullSatisfied: true, fullSatisfiedBy: "identical" } as const;
  const once = await run({ full: "true", gate });
  assert(
    once.outcome?.kind === "green" && once.tierRuns === 0,
    `(a2) the gate's own full run at the head stands (${JSON.stringify(once.outcome ?? once.threw?.message)})`,
  );
  const failing = await run({ full: "true", gate, checks: [{ name: "test", bucket: "fail" }] });
  assert(failing.outcome?.kind === "red", "(a2) and it excuses no failing check");
  for (const [other, how] of [
    [{ ...gate, verifiedHead: "b".repeat(40) }, "about another head"],
    [{ ...gate, fullSatisfied: false }, "without the full tests"],
    [{ ...gate, fullSatisfiedBy: "covering" }, "that ran another command"],
    [{ ...gate, verdict: "red" }, "that was red"],
  ] as const) {
    const r = await run({ full: "tier", tierExit: 3, gate: other });
    assert(
      r.outcome?.kind === "red" && (r.tierRuns ?? 0) > 0,
      `(a2) a gate ${how} does not stand in for the full tier`,
    );
  }
}

// ── (b) no full tier -> red naming the gap, and the tier never ran ─────────
{
  const r = await run({ defaultVerifyCmdRead: true });
  assert(
    r.outcome?.kind === "red",
    `(b) no full tier -> red (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
  assert(
    (r.outcome?.reason ?? "").includes("no full verify tier") && r.outcome?.ciNotRun === true,
    `(b) the red names the missing full tier (${r.outcome?.reason})`,
  );
  assert(
    (r.outcome?.reason ?? "").includes(".pi/work.json verify.full") &&
      (r.outcome?.reason ?? "").includes("verify-cmd"),
    `(b) the red names both possible full-tier sources (${r.outcome?.reason})`,
  );
  assert(
    !r.cmds.some((c) => c.startsWith("gh ")),
    "(b) a run with no full tier never reads the forge — there is no green on offer",
  );
}

// ── (c) the tier fails -> red carrying its tail ───────────────────────────
{
  const r = await run({ full: "tier", tierExit: 3 });
  assert(
    r.outcome?.kind === "red",
    `(c) a failing full tier -> red (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
  assert(
    (r.outcome?.reason ?? "").includes("boom from the full tier"),
    `(c) the red carries the tier's own output (${r.outcome?.reason})`,
  );
  assert((r.outcome?.reason ?? "").includes("exited 3"), "(c) and the exit code it failed with");
}

// ── (d) a required check not passing -> red, tier never run ───────────────
{
  const r = await run({ full: "true", checks: [{ name: "test", bucket: "fail" }] });
  assert(r.outcome?.kind === "red", `(d) a failing check -> red (${JSON.stringify(r.outcome)})`);
  assert(
    (r.outcome?.reason ?? "").includes("test") && r.outcome?.ciNotRun === undefined,
    "(d) the red names the failing check and is not marked ciNotRun",
  );
  assert(!r.cmds.includes("true"), "(d) the tier was not run over a red CI");
}

// ── (e) `skipped` is not green, and neither is an empty list ──────────────
{
  const skipped = await run({ full: "true", checks: [{ name: "build", bucket: "skipped" }] });
  assert(skipped.outcome?.kind === "red", "(e) a skipped required check is not green");
  assert((skipped.outcome?.reason ?? "").includes("build"), "(e) and the red names it");
  // gh's real answer for a PR with no checks: exit 1, nothing on stdout, the sentence on stderr.
  const none = await run({
    full: "true",
    checksThrows: [
      Object.assign(new Error("Command failed: gh pr checks"), {
        code: 1,
        stdout: "",
        stderr: "no checks reported on the 'feature/x' branch\n",
      }),
    ],
  });
  assert(
    none.outcome?.kind === "red" &&
      (none.outcome.reason ?? "").startsWith("no checks reported") &&
      none.outcome.ciNotRun === true,
    `(e) an empty board is a red that says so, not an unreadable forge (${none.outcome?.reason ?? none.threw?.message})`,
  );
}

// ── a base conflict is actionable, not an empty check board ─────────────
{
  const base = "d".repeat(40);
  const r = await run({
    full: "true",
    viewAt: (head) => viewAt(head, { mergeable: "CONFLICTING" }),
    baseHead: base,
    checks: [],
  });
  assert(
    r.outcome?.kind === "red" &&
      (r.outcome.reason ?? "").includes(`conflicts with its base at ${base}`) &&
      (r.outcome.reason ?? "").includes("restart") &&
      (r.outcome.reason ?? "").includes("new base") &&
      (r.outcome.reason ?? "").includes("without manual intervention"),
    `(conflict) the red names the base and says how to restart (${r.outcome?.reason ?? r.threw?.message})`,
  );
  assert(
    r.outcome?.ciNotRun === true && !(r.outcome?.reason ?? "").includes("no checks reported"),
    "(conflict) this is a base conflict, not the generic missing-checks refusal",
  );
  assert(r.tierRuns === 0, "(conflict) no tier runs over a PR the forge cannot merge");
  assert(
    r.cmds.some((cmd) => cmd.startsWith("gh api ") && cmd.includes("/pulls/77")),
    "(conflict) an old gh reads the restart base from the pull-request API",
  );
}

{
  const reason = `the PR conflicts with its base at ${"d".repeat(40)}; restart from the new base without manual intervention`;
  const steps = [
    { key: "7:ci:0", state: "ci", startedAt: 0, outcome: { kind: "red", reason } },
    { key: "7:review:0", state: "review", startedAt: 1, outcome: { kind: "error", message: "later error" } },
  ] as never;
  assert(
    neededFromLog(steps).includes("restart from the new base"),
    "(conflict) the handback keeps the restart instruction ahead of later route text",
  );
}

{
  const base = "d".repeat(40);
  const reason = baseConflictReason(base);
  const steps = [
    { key: "7:ci:0", state: "ci", startedAt: 0, outcome: { kind: "red", reason } },
  ] as never;
  assert(
    neededFromLog(steps).includes("restart from the new base"),
    "(conflict) the handback keeps the restart path from the actual forge verdict",
  );
}

// ── (f) the PR moved off the verified head -> red, tier not run ───────────
{
  const r = await run({
    full: "true",
    view: { state: "OPEN", mergeStateStatus: "CLEAN", headRefOid: "c".repeat(40) },
  });
  assert(
    r.outcome?.kind === "red",
    `(f) a moved head -> red (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
  assert(
    (r.outcome?.reason ?? "").includes("is not the verified head"),
    `(f) the red names both heads (${r.outcome?.reason})`,
  );
  assert(!r.cmds.includes("true"), "(f) a green about another head runs no tier over it");
}

// ── (g) the PR is not OPEN -> red ─────────────────────────────────────────
{
  // The head is the verified one and every row passes: the PR's own state is the
  // ONLY thing that can refuse this, so the case is not carried by the head or
  // row checks (it read as red before, but for the wrong reason).
  const r = await run({
    full: "true",
    viewAt: (h) => viewAt(h, { state: "MERGED" }),
    checks: [{ name: "quality-gate", bucket: "pass", state: "SUCCESS" }],
  });
  assert(
    r.outcome?.kind === "red",
    `(g) a closed PR -> red (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
  assert(
    (r.outcome?.reason ?? "").includes("not OPEN"),
    `(g) and the red is the PR's own state, not another check's (${r.outcome?.reason})`,
  );
  assert(!r.cmds.includes("true"), "(g) no tier runs on a PR that is no longer open");
}

// ── (h) `gh` did not run -> infrastructure, never a routed red ────────────
{
  const r = await run({ full: "true", clockMs: 0, ghFails: true });
  assert(
    r.threw instanceof VerifyInfraError,
    `(h) an unreadable forge THROWS (${String(r.threw?.message)})`,
  );
  assert(
    r.outcome === undefined,
    "(h) and produces no verdict the machine could route to a fix round",
  );
}

// ── (i) the tier killed at its bound -> infrastructure, not a red ─────────
{
  const killed = Object.assign(new Error("was killed"), { killed: true });
  const r = await run({ full: "true", tierFails: killed });
  assert(
    r.threw instanceof VerifyInfraError,
    `(i) a killed tier THROWS (${String(r.threw?.message)})`,
  );
}

// ── (j) the tier could not be started -> infrastructure ──────────────────
{
  const enoent = Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
  const r = await run({ full: "true", tierFails: enoent });
  assert(
    r.threw instanceof VerifyInfraError,
    `(j) an un-startable tier THROWS (${String(r.threw?.message)})`,
  );
}

// ── (k) no verified head -> nothing to observe, so it throws ─────────────
{
  const r = await run({ full: "true", noHead: true });
  assert(
    r.threw instanceof VerifyInfraError && (r.threw.message ?? "").includes("no verified head"),
    `(k) no verified head on the log THROWS (${String(r.threw?.message)})`,
  );
}

// ── (l) no PR recorded -> throws ─────────────────────────────────────────
{
  const r = await run({ full: "true", noPr: true });
  assert(
    r.threw instanceof VerifyInfraError && (r.threw.message ?? "").includes("no PR"),
    `(l) no PR on the log THROWS (${String(r.threw?.message)})`,
  );
}

// ── (m) the production reader supplies the committed fallback ────────────
{
  const r = await run({
    verifyCmd: "true",
    baseVerifyCmd: "false",
    defaultVerifyCmdRead: true,
    workJson: { version: 1, verify: { test: "true {file}" } },
  });
  assert(
    r.outcome?.kind === "green",
    `(m) ci reads .pi/verify-cmd at the verified head through production deps (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
  assert(
    r.cmds.includes("true") && !r.cmds.includes("false"),
    "(m) the HEAD command, not the base command, is the tier that runs",
  );
}

// ── (m2) a failed fallback read is infrastructure, never "no tier" ───────
{
  const r = await run({ verifyCmd: "true", verifyCmdFails: true });
  assert(
    r.threw instanceof VerifyInfraError &&
      (r.threw.message ?? "").includes("could not read .pi/verify-cmd"),
    `(m2) a failed .pi/verify-cmd read THROWS (${String(r.threw?.message ?? r.outcome)})`,
  );
  assert(r.outcome === undefined, "(m2) and produces no missing-tier verdict");
}

// ── (m3) the production git reader reports an unreadable head as infrastructure ──
{
  const r = await run({
    verifyCmd: "true",
    defaultVerifyCmdRead: true,
    verifiedHead: "0".repeat(40),
    worktreeHead: "other",
  });
  assert(
    r.threw instanceof VerifyInfraError &&
      (r.threw.message ?? "").includes("could not read .pi/verify-cmd"),
    `(m3) an unreadable head is infrastructure (${JSON.stringify(r)})`,
  );
  assert(r.outcome === undefined, "(m3) and produces no missing-tier verdict");
}

// ── (w7) a row that says nothing is not a passing row ───────────────────
{
  // A `gh pr checks` row whose `bucket` and `state` are both absent (or blank)
  // is the quietest way a check can fail to be evidence: graded passing, it
  // would be waited on by nobody and the step would merge on it; the forge's
  // `mergeStateStatus` is read after the rows, so a row of no word outranks
  // even a BLOCKED verdict. Graded `unknown` it waits — and the expired wait
  // hands the run back, which is what (q) in `test-lean-ci-poll.ts` already
  // proves is the right answer for a row nobody recognises.
  const silent = await run({
    full: "true",
    clockMs: 0,
    waitTimeoutMs: 90_000,
    // BLOCKED, not CLEAN: the rows are graded BEFORE `mergeStateStatus` is
    // consulted, so a silent row outranks even the forge's own refusal. With a
    // CLEAN verdict here the step would go red on the merge state whatever the
    // row grading says, and the case would not be about the row at all.
    viewAt: (h) => viewAt(h, { mergeStateStatus: "BLOCKED" }),
    checks: [{ name: "says-nothing" }, { name: "blank-rows", bucket: "   ", state: "" }],
  });
  assert(
    silent.threw instanceof VerifyInfraError,
    `(w7) a row with no bucket and no state is not a pass — it is waited and the wait throws (${String(silent.threw?.message)})`,
  );
  assert(
    (silent.threw?.message ?? "").includes("says-nothing") &&
      (silent.threw?.message ?? "").includes("blank-rows"),
    `(w7) and the handback names both silent rows (${String(silent.threw?.message)})`,
  );
  assert(
    silent.outcome === undefined,
    "(w7) a row that said nothing never becomes a verdict the machine routes",
  );
  assert(!silent.cmds.includes("true"), "(w7) and no tier ran on the strength of it");

  // The three words GitHub really does use for a passing row stay passing —
  // otherwise this fix would be a new way for a good PR to hang.
  for (const word of ["pass", "success", "none"]) {
    const ok = await run({ full: "true", checks: [{ name: "quality-gate", bucket: word }] });
    assert(
      ok.outcome?.kind === "green",
      `(w7) bucket "${word}" is still a pass (${JSON.stringify(ok.outcome ?? ok.threw?.message)})`,
    );
    assert(ok.cmds.includes("true"), `(w7) and "${word}" still runs the tier`);
  }
}

// ── (n) verify.full placeholders reach a REAL shell, at head and base ─────
{
  const repo = trackedTempDir("lean-ci-3193 '\"$(exit 9)`exit 9` ");
  const script = path.join(repo, "extension/smoke-tests/lib/lean-roster.sh");
  mkdirSync(path.dirname(script), { recursive: true });
  writeFileSync(
    script,
    `#!/usr/bin/env bash
set -eu
tree="$1"
report="$2"
if [ "$tree" != "$PWD" ]; then
  echo "wrong tree: $tree != $PWD" >&2
  exit 3
fi
if [ "$report" != "$tree/${ROSTER_REPORT_FILE}" ]; then
  echo "wrong report: $report" >&2
  exit 4
fi
[ -d "$tree/extension" ] || exit 5
printf '<testsuite/>\\n' >"$report"
`,
    { mode: 0o755 },
  );
  const env = gitTestEnv();
  const git = (...args: string[]): void => {
    execFileSync("git", ["-C", repo, ...args], { env, stdio: "ignore" });
  };
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git(
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-q",
    "-m",
    "base",
  );
  const baseSha = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], {
    env,
    encoding: "utf8",
  }).trim();
  const configured = "bash extension/smoke-tests/lib/lean-roster.sh {dir} {report}";
  const deps = ciDeps();
  const head = await tierFailure(deps, configured, repo, 10_000);
  assert(
    head === undefined,
    `(n) the full tier fills and quotes both placeholders (${head?.reason ?? "pass"})`,
  );
  assert(
    !existsSync(path.join(repo, ROSTER_REPORT_FILE)),
    "(n) the full tier removes its report from the tree",
  );
  for (const form of [
    `bash extension/smoke-tests/lib/lean-roster.sh "{dir}" "{report}"`,
    `bash extension/smoke-tests/lib/lean-roster.sh '{dir}' '{report}'`,
    `echo \\" && : 'a\\' && bash extension/smoke-tests/lib/lean-roster.sh {dir} "{report}"`,
  ]) {
    const quoted = await tierFailure(deps, form, repo, 10_000);
    assert(
      quoted === undefined,
      `(n) the template's own quotes hold: ${form} (${quoted?.reason ?? "pass"})`,
    );
  }
  const base = await probeTierAtBase({
    repoRoot: repo,
    baseSha,
    issue: 77,
    cmd: configured,
    timeoutMs: 10_000,
    exec: deps.exec,
  });
  assert(
    base.status === "green",
    `(n) the base probe fills placeholders for its own tree (${JSON.stringify(base)})`,
  );
}

cleanUp();
process.exit(exit);
