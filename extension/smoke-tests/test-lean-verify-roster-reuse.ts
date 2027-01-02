#!/usr/bin/env bun
/** A red full tier reuses only the roster runs that answer the same command and tree. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  buildDirectVerify,
  directVerifyProblem,
} from "../src/lean-direct-fields.ts";
import { HEADLESS_INPUTS_LEAN } from "../src/headless/inputs-lean.ts";
import type { VerifyExec, VerifyRosterConfig } from "../src/lean/verify-types.ts";
import {
  type RosterRunEvidence,
  ROSTER_REUSE_REASONS,
  makeRosterRunEvidence,
  observeRosterBase,
  reusableRosterTier,
} from "../src/lean-verify-roster-reuse.ts";
import { leanVerifyRosterReuseEnabled } from "../src/lean-verify-roster-reuse-switch.ts";
import { baselineProbeWorktreePath } from "../src/lean/verify-baseline.ts";
import { deriveSuiteTemplate, renderRosterCommand } from "../src/lean/verify-roster-command.ts";
import { withEnv } from "./lib/env-scope.ts";
import { type Answer, FAILING_ID, type Leg, gate } from "./lib/lean-direct-gate-harness.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const roster = "pytest -q --junitxml {report} {dir}";
const red: Answer = {
  code: 1,
  failing: [FAILING_ID],
  out: "FAILED tests.t::a",
};
const answers: Partial<Record<Leg, Answer>> = {
  "roster@head": red,
  "roster@base": red,
  "full@head": red,
  "full@base": red,
};
const verify = { roster, full: roster };
const reasonsOf = (value: unknown): string[] =>
  (value as { runReasons?: string[] }).runReasons ?? [];

// The panel shape: the roster already ran the same whole-tree command at both commits, and the
// base was red too. The old head re-run and base probe cannot change the direct gate's verdict.
{
  let clock = 1_700_000_000_000;
  const started = clock;
  const r = await gate(answers, {
    verify,
    now: () => clock,
    onSuite: (leg) => {
      if (leg !== "fast@head" && leg !== "fast@base") clock += 500_000;
    },
  });
  assert(
    r.verify.verdict === "green",
    `(reuse) the base-red tier keeps its verdict (${r.verify.verdict})`,
  );
  assert(
    r.runs === "roster@head roster@base fast@head",
    `(reuse) two roster suites answer the tier, not four more runs (${r.runs})`,
  );
  assert(
    clock - started === 1_000_000,
    `(fake clock) two 500 s suites cost 1000 s, not the repeated schedule (${String(clock - started)} ms)`,
  );
  const reasons = reasonsOf(r.reloaded);
  assert(
    reasons.length === 3,
    `(reuse) every reused or skipped run has a named reason (${JSON.stringify(reasons)})`,
  );
  assert(
    reasons.some((reason) => reason.includes("roster@head")) &&
      reasons.some((reason) => reason.includes("flake")) &&
      reasons.some((reason) => reason.includes("roster@base")),
    `(reuse) the reasons name the head, flake re-run and base (${JSON.stringify(reasons)})`,
  );
  const off = await withEnv({ PI_ENSEMBLE_LEAN_VERIFY_ROSTER_REUSE: "0" }, () =>
    gate(answers, { verify }),
  );
  assert(
    off.verify.verdict === r.verify.verdict &&
      JSON.stringify(off.verify.roster) === JSON.stringify(r.verify.roster) &&
      JSON.stringify(off.verify.newlyFailing) === JSON.stringify(r.verify.newlyFailing) &&
      JSON.stringify(off.verify.tierRed) === JSON.stringify(r.verify.tierRed),
    "(reuse) the four-run control keeps the verdict, red names and roster comparison",
  );
}

// The derived roster has the same identity rule when the tier is written as its template.
{
  const r = await gate(answers, {
    verify: { test: "pytest -q {file}", full: "pytest -q --junitxml={report} {dir}" },
  });
  assert(
    !r.runs.includes("full@") && reasonsOf(r.reloaded).length === 3,
    `(derived roster) the whole-tree pair answers the tier (${r.runs})`,
  );
}

// A different command is not interchangeable with the roster, even when both happen to be red.
{
  const r = await gate(answers, {
    verify: { roster, full: "pytest -q tests" },
  });
  assert(
    r.runs === "roster@head roster@base fast@head full@head full@head full@base",
    `(different command) the tier still runs at head, re-runs and probes (${r.runs})`,
  );
  assert(reasonsOf(r.reloaded).length === 0, "(different command) no reuse reason is invented");
}

// A roster that leaves the head dirty invalidates the cached head result; the old runs still happen.
{
  const r = await gate(answers, {
    verify,
    onSuite: (leg, cwd) => {
      if (leg === "roster@head") writeFileSync(path.join(cwd, "dirty-from-roster"), "x");
    },
  });
  assert(
    r.runs === "roster@head roster@base fast@head full@head full@head full@base",
    `(dirty tree) the reused head is refused and the suite runs again (${r.runs})`,
  );
  assert(reasonsOf(r.reloaded).length === 0, "(dirty tree) no reuse reason is recorded");
}

// A dirty BASE checkout is just as unsuitable as a dirty head: its result cannot answer a clean probe.
{
  const r = await gate(answers, {
    verify,
    onSuite: (leg, cwd) => {
      if (leg === "roster@base") writeFileSync(path.join(cwd, "dirty-from-base"), "x");
    },
  });
  assert(
    r.runs === "roster@head roster@base fast@head full@head full@head full@base",
    `(dirty base) the base result is refused and the old schedule runs (${r.runs})`,
  );
  assert(reasonsOf(r.reloaded).length === 0, "(dirty base) no reuse reason is recorded");
}

// A roster that passed nothing cannot stand in for the full tier, even when both sides are red.
{
  const allRed = { code: 1, failing: ["a", "b"], out: "FAILED tests.t::a" };
  const r = await gate(
    {
      "roster@head": allRed,
      "roster@base": allRed,
      "full@head": allRed,
      "full@base": allRed,
    },
    { verify },
  );
  assert(
    r.runs === "roster@head roster@base fast@head full@head full@head full@base",
    `(no passing witness) the full tier still runs (${r.runs})`,
  );
  assert(reasonsOf(r.reloaded).length === 0, "(no passing witness) no reuse reason is recorded");
}

// The switch's only off value restores the pre-reuse schedule and record.
{
  const r = await withEnv({ PI_ENSEMBLE_LEAN_VERIFY_ROSTER_REUSE: "0" }, () =>
    gate(answers, { verify }),
  );
  assert(
    r.runs === "roster@head roster@base fast@head full@head full@head full@base",
    `(off) the old four-run schedule is byte-for-byte the fallback (${r.runs})`,
  );
  assert(reasonsOf(r.reloaded).length === 0, "(off) no new record field is emitted");
}

// The evidence itself is fail-closed: a stale or incomplete pair is never promoted to a reuse.
const repoRoot = "/tmp/lean-reuse-repo";
const wt = `${repoRoot}/.worktrees/lean-7`;
const baseSha = "b".repeat(40);
const headSha = "a".repeat(40);
const head = {
  ran: true as const,
  passed: ["t::b"],
  failed: [FAILING_ID],
  exitCode: 1,
  stream: "FAILED tests.t::a",
};
const base = { ...head, stream: "FAILED tests.t::a" };
const renderedRoster = renderRosterCommand({ roster }, wt);
if ("reason" in renderedRoster) throw new Error(renderedRoster.reason);
const evidenceOpts = () => ({
  config: { roster },
  rendered: renderedRoster,
  repoRoot,
  wt,
  baseSha,
  issue: 7,
  head,
  base,
  baseProvisionedByHook: false,
  wholeBase: true,
  runBase: true,
  edited: 0,
  baseEvidence: { commit: baseSha, clean: true },
  unconfirmed: false,
});
const evidence = makeRosterRunEvidence(evidenceOpts());
if (evidence === undefined) throw new Error("the valid roster pair did not produce evidence");
for (const [name, opts] of [
  ["edited roster", { ...evidenceOpts(), edited: 1 }],
  ["a roster re-run", { ...evidenceOpts(), rerun: {} }],
  ["a hook-provisioned base", { ...evidenceOpts(), baseProvisionedByHook: true }],
  ["a narrowed base", { ...evidenceOpts(), wholeBase: false }],
  ["no base run", { ...evidenceOpts(), runBase: false }],
  ["a green base", { ...evidenceOpts(), base: { ...base, exitCode: 0 } }],
  ["a missing stream", { ...evidenceOpts(), base: { ...base, stream: undefined } }],
  ["a dirty base", { ...evidenceOpts(), baseEvidence: { commit: baseSha, clean: false } }],
  ["a different base commit", { ...evidenceOpts(), baseEvidence: { commit: headSha, clean: true } }],
  ["an unconfirmed command", { ...evidenceOpts(), unconfirmed: true }],
  ["no passing head witness", { ...evidenceOpts(), head: { ...head, passed: [] } }],
  [
    "a head failure absent at base",
    { ...evidenceOpts(), base: { ...base, failed: [], passed: [...base.passed, ...head.failed] } },
  ],
] as const) {
  assert(
    makeRosterRunEvidence(opts) === undefined,
    `(evidence mutant) ${name} is not reusable`,
  );
}

const stateExec = (
  currentHead: string,
  status: (argv?: string[]) => string,
  flags = "",
  worktrees = "",
) =>
  (async (cmd: string, opts: { argv?: string[] } = {}) => {
    if (cmd === "git" && opts.argv?.includes("rev-parse")) return { stdout: currentHead };
    if (cmd === "git" && opts.argv?.includes("status")) return { stdout: status(opts.argv) };
    if (cmd === "git" && opts.argv?.includes("ls-files")) return { stdout: flags };
    if (cmd === "git" && opts.argv?.includes("worktree") && opts.argv?.includes("list"))
      return { stdout: worktrees };
    throw new Error(`unexpected exec ${cmd}`);
  }) as unknown as VerifyExec;

// Cleanliness includes ignored files and hidden index flags, not just ordinary porcelain output.
{
  const ignored = await observeRosterBase(
    stateExec(baseSha, (argv) => (argv?.includes("--ignored") ? "!! generated" : "")),
    wt,
    baseSha,
  );
  assert(ignored.clean === false, "(clean evidence) an ignored file refuses reuse");
  const flagged = await observeRosterBase(
    stateExec(baseSha, () => "", "h tests/t.py\0"),
    wt,
    baseSha,
  );
  assert(flagged.clean === false, "(clean evidence) a hidden index flag refuses reuse");
}

const execFor = (currentHead: string, dirty = "") =>
  stateExec(currentHead, () => dirty);
const reuse = async (
  candidate: RosterRunEvidence,
  cmd = roster,
  exec = execFor(headSha),
  config: VerifyRosterConfig = { roster },
): Promise<{ ok: boolean; reasons: string[] }> => {
  const reasons: string[] = [];
  const ok = await reusableRosterTier({
    exec,
    repoRoot,
    wt,
    baseSha,
    issue: 7,
    head: headSha,
    cmd,
    config,
    evidence: candidate,
    left: () => 1000,
    reasons,
  });
  return { ok, reasons };
};

{
  const r = await reuse(evidence);
  assert(
    r.ok && r.reasons.join("|") === ROSTER_REUSE_REASONS.join("|"),
    `(identity) the proven pair reuses with all three reasons (${JSON.stringify(r)})`,
  );
  assert(
    evidence.head.stream === head.stream &&
      evidence.base.stream === base.stream &&
      evidence.baseProbe.stream === base.stream,
    "(identity) the reused evidence retains both streams and the base outcome",
  );
}

// The baseline probe has its own tree; a stale directory there must keep the old schedule.
{
  const baseline = baselineProbeWorktreePath(repoRoot, 7);
  mkdirSync(baseline, { recursive: true });
  try {
    const r = await reuse(evidence);
    assert(!r.ok && r.reasons.length === 0, "(identity) a stale baseline tree refuses reuse");
  } finally {
    rmSync(baseline, { recursive: true, force: true });
  }
}

{
  const baseline = baselineProbeWorktreePath(repoRoot, 7);
  const registered = stateExec(headSha, () => "", "", `worktree ${baseline}\n`);
  const r = await reuse(evidence, roster, registered);
  assert(!r.ok && r.reasons.length === 0, "(identity) a registered baseline tree refuses reuse");
}

// A rendered command is not the configured template: the shell tier and argv roster retarget it differently.
{
  const concrete = [renderedRoster.bin, ...renderedRoster.args].join(" ");
  const r = await reuse(evidence, concrete);
  assert(!r.ok && r.reasons.length === 0, "(identity) a concrete rendered command refuses reuse");
}

// A shell builtin is not an argv command, even when its spelling survives the plain-word check.
{
  const config = { roster: "set --junitxml {report} {dir}" };
  const rendered = renderRosterCommand(config, wt);
  if ("reason" in rendered) throw new Error(rendered.reason);
  const candidate = makeRosterRunEvidence({ ...evidenceOpts(), config, rendered });
  if (candidate === undefined) throw new Error("the shell-builtin fixture did not produce evidence");
  const r = await reuse(candidate, config.roster, execFor(headSha), config);
  assert(!r.ok && r.reasons.length === 0, "(identity) a shell builtin refuses reuse");
}

const stale: [string, RosterRunEvidence][] = [
  [
    "head command",
    { ...evidence, command: { ...evidence.command, args: [...evidence.command.args, "stale"] } },
  ],
  [
    "base command",
    { ...evidence, baseCommand: { ...evidence.baseCommand, args: [...evidence.baseCommand.args, "stale"] } },
  ],
  ["head tree", { ...evidence, headTree: "/different/tree" }],
  ["base tree", { ...evidence, baseTree: "/different/tree" }],
  ["base commit", { ...evidence, baseSha: "c".repeat(40) }],
  ["edited roster", { ...evidence, edited: 1 }],
  ["head re-run", { ...evidence, headRuns: 2 }],
  ["narrowed base", { ...evidence, wholeBase: false }],
  ["hook base", { ...evidence, baseProvisionedByHook: true }],
  [
    "green base probe",
    { ...evidence, baseProbe: { ...evidence.baseProbe, status: "green" } },
  ],
  [
    "zero base exit",
    { ...evidence, baseProbe: { ...evidence.baseProbe, exitCode: 0 } },
  ],
  ["green head", { ...evidence, head: { ...evidence.head, exitCode: 0 } }],
  [
    "non-integer head exit",
    { ...evidence, head: { ...evidence.head, exitCode: Number.NaN } },
  ],
  [
    "stale base stream",
    { ...evidence, baseProbe: { ...evidence.baseProbe, stream: "stale" } },
  ],
  ["dirty base evidence", { ...evidence, baseClean: false }],
  [
    "different head and base exit codes",
    { ...evidence, head: { ...evidence.head, exitCode: 2 } },
  ],
  [
    "a partial base failure report",
    { ...evidence, base: { ...evidence.base, failed: [...evidence.base.failed, "tests.t::b"] } },
  ],
  [
    "a one-way base stream",
    {
      ...evidence,
      head: { ...evidence.head, stream: "FAILED tests.t::a" },
      base: {
        ...evidence.base,
        failed: [...evidence.base.failed, "tests.t::b"],
        stream: "FAILED tests.t::a\nFAILED tests.t::b",
      },
      baseProbe: {
        ...evidence.baseProbe,
        stream: "FAILED tests.t::a\nFAILED tests.t::b",
      },
    },
  ],
  ["stale base commit", { ...evidence, baseCommit: headSha }],
  ["no head witness", { ...evidence, head: { ...evidence.head, passed: [] } }],
  ["unconfirmed evidence", { ...evidence, unconfirmed: true }],
  ["a new head failure", { ...evidence, base: { ...evidence.base, failed: [] } }],
  [
    "a head-only failure line",
    { ...evidence, head: { ...evidence.head, stream: "FAILED tests.t::a\nFAILED tests.t::new" } },
  ],
];
for (const [name, candidate] of stale) {
  const r = await reuse(candidate);
  assert(!r.ok && r.reasons.length === 0, `(identity mutant) ${name} still executes the suite`);
}
for (const [label, config] of [
  ["shell quotes", { roster: "pytest -q \"--junitxml={report}\" {dir}" }],
  ["an environment assignment", { roster: "FOO=1 pytest -q --junitxml {report} {dir}" }],
] as const) {
  const rendered = renderRosterCommand(config, wt);
  if ("reason" in rendered) throw new Error(rendered.reason);
  const candidate = makeRosterRunEvidence({ ...evidenceOpts(), config, rendered });
  if (candidate === undefined) throw new Error(`${label} fixture did not produce evidence`);
  const result = await reuse(
    candidate,
    [rendered.bin, ...rendered.args].join(" "),
    execFor(headSha),
    config,
  );
  assert(!result.ok && result.reasons.length === 0, `(identity) ${label} are not argv identity`);
}
{
  const actual = renderRosterCommand({ roster }, wt);
  if ("reason" in actual) throw new Error(actual.reason);
  const changedConfig = { roster: "pytest -q tests --junitxml {report} {dir}" };
  const candidate = makeRosterRunEvidence({
    ...evidenceOpts(),
    config: changedConfig,
    rendered: actual,
  });
  assert(candidate === undefined, "(identity) an edited roster command is refused at capture");
}
{
  const config = { test: "pytest -q {file}" };
  const rendered = renderRosterCommand(config, wt);
  if ("reason" in rendered) throw new Error(rendered.reason);
  const candidate = makeRosterRunEvidence({ ...evidenceOpts(), config, rendered });
  if (candidate === undefined) throw new Error("the derived-roster fixture did not produce evidence");
  const result = await reuse(candidate, deriveSuiteTemplate(config.test), execFor(headSha), config);
  assert(result.ok && result.reasons.length === 3, "(identity) a derived roster template is identical");
}
{
  const different = await reuse(evidence, "pytest -q tests");
  assert(!different.ok && different.reasons.length === 0, "(identity) a different tier command runs");
  const dirty = await reuse(evidence, roster, execFor(headSha, " M tests/t.py"));
  assert(!dirty.ok, "(identity) a dirty head tree runs the suite");
  const moved = await reuse(evidence, roster, execFor("c".repeat(40)));
  assert(!moved.ok, "(identity) a moved head runs the suite");
}

// The durable direct-gate record carries the reasons and rejects malformed rows.
{
  const old = { verdict: "green", verifiedHead: "a".repeat(40), reason: "r" } as const;
  const withReasons = { ...old, runReasons: [...ROSTER_REUSE_REASONS] };
  assert(directVerifyProblem(withReasons) === undefined, "(record) stable run reasons load");
  assert(
    buildDirectVerify(withReasons).runReasons?.join("|") === ROSTER_REUSE_REASONS.join("|"),
    "(record) the reasons survive the state-file rebuild",
  );
  for (const bad of [[], [1], [""], [" "], ["bad\nreason"], ["x".repeat(301)], Array(9).fill("reason")]) {
    assert(
      directVerifyProblem({ ...old, runReasons: bad }) !== undefined,
      `(record) malformed reasons are refused: ${JSON.stringify(bad).slice(0, 60)}`,
    );
  }
  assert(
    HEADLESS_INPUTS_LEAN.some(
      (row) => row.name === "PI_ENSEMBLE_LEAN_VERIFY_ROSTER_REUSE" && row.default === true,
    ),
    "(switch) the input is registered with its default-on value",
  );
  const inputNames = HEADLESS_INPUTS_LEAN.map((row) => row.name);
  assert(
    inputNames.join("|") === [...inputNames].sort().join("|"),
    "(switch) the lean input inventory stays sorted",
  );
}

// Only the literal string `0` disables the reader; other values retain the default-on arm.
await withEnv({ PI_ENSEMBLE_LEAN_VERIFY_ROSTER_REUSE: "0" }, async () => {
  assert(!leanVerifyRosterReuseEnabled(), "(switch) literal 0 is off");
  const r = await reuse(evidence);
  assert(!r.ok && r.reasons.length === 0, "(switch) off restores the old execution path");
});
for (const value of ["", "false", "1"]) {
  await withEnv({ PI_ENSEMBLE_LEAN_VERIFY_ROSTER_REUSE: value }, async () => {
    assert(leanVerifyRosterReuseEnabled(), `(switch) ${JSON.stringify(value)} is not off`);
  });
}

cleanupRoots();
process.exit(failures());
