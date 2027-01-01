#!/usr/bin/env bun
/** The headless lean restart contract: discard under a live-holder check and
 * recover the attention label without changing the engine's other entries. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Forge } from "../src/forge.ts";
import { HEADLESS_FEATURES, buildCapabilities } from "../src/headless/capabilities.ts";
import { USAGE, runWorkLeanVerb } from "../src/headless/work-lean.ts";
import type { VerbContext } from "../src/headless/verb.ts";
import { runLean } from "../src/lean/engine.ts";
import { acquireLock } from "../src/lean/lock.ts";
import { EXIT_CODES, OUTCOME_KINDS } from "../src/lean/machine.ts";
import {
  TERMINAL_STATES,
  type LeanState,
  leanLockFile,
  leanStateFile,
  saveRun,
} from "../src/lean/state.ts";
import { HANDOFF_LABEL } from "../src/work-driver-handoff-post.ts";
import { makeAssert } from "./headless-verb-harness.ts";
import { fakeRun, step } from "./lib/work-lean-verb-fixture.ts";

const { assert, state } = makeAssert();
const oldForge = process.env.PI_ENSEMBLE_FORGE;
const oldChannel = process.env.PI_ENSEMBLE_HANDOFF_CHANNEL;
process.env.PI_ENSEMBLE_FORGE = "none";
delete process.env.PI_ENSEMBLE_HANDOFF_CHANNEL;

function root(): string {
  return mkdtempSync(path.join(tmpdir(), "lean-restart-state-"));
}
function ctx(repoRoot: string): VerbContext {
  return { repoRoot, host: { sendUserMessage: () => {} } as never };
}
function outcome(state: LeanState, code: number, steps: ReturnType<typeof step>[] = []) {
  return { summary: `work-lean #7: ${state}`, result: fakeRun({ state, code, steps }) };
}
function issue(doc: Record<string, unknown> | undefined): Record<string, unknown> {
  return ((doc?.issues as Record<string, unknown>[] | undefined) ?? [])[0] ?? {};
}
function remove(root: string): void {
  rmSync(root, { recursive: true, force: true });
}
function fakeForge(
  labels: string[],
  removeError?: Error,
): { forge: Forge; removals: () => number; reads: () => number } {
  let removals = 0;
  let reads = 0;
  const forge = {
    issueView: async () => {
      reads++;
      return { labels: labels.map((name) => ({ name })) };
    },
    labelRemove: async () => {
      removals++;
      if (removeError !== undefined) throw removeError;
    },
  } as unknown as Forge;
  return { forge, removals: () => removals, reads: () => reads };
}

// Every terminal ending, including the two ready-step outcomes, starts the
// injected run with both the old record and its lock gone.
for (const [name, st, code, steps] of [
  ["landed", "landed", 0, []],
  ["handed-back", "handed-back", 10, []],
  ["not-ready", "not-ready", 11, []],
  ["setup", "handed-back", 10, [step("ready", { kind: "setup", reason: "setup" })]],
  [
    "no-spec",
    "not-ready",
    11,
    [step("ready", { kind: "no-spec", failedRules: ["missing"] }), step("decline", { kind: "done" })],
  ],
] as const) {
  const repo = root();
  saveRun(repo, fakeRun({ state: st, code, steps }).run);
  let cleanDuringRun = false;
  const out = await runWorkLeanVerb(["7", "--restart"], ctx(repo), async () => {
    cleanDuringRun =
      !existsSync(leanStateFile(repo, 7)) && !existsSync(leanLockFile(repo, 7));
    return outcome(st, code, steps);
  });
  assert(
    cleanDuringRun && !existsSync(leanStateFile(repo, 7)) && !existsSync(leanLockFile(repo, 7)),
    `${name}: restart removes the record and <issue>.json.lock before the replacement run`,
  );
  assert(out.exitCode === code, `${name}: restart keeps the run's exit code`);
  remove(repo);
}

// A valid unfinished record keeps the existing resume/refusal contract.
{
  const repo = root();
  saveRun(repo, fakeRun({ state: "ready", code: 10 }).run);
  let ran = false;
  const out = await runWorkLeanVerb(["7", "--restart"], ctx(repo), async () => {
    ran = true;
    return outcome("handed-back", 10);
  });
  assert(
    out.exitCode === 40 && !ran && existsSync(leanStateFile(repo, 7)),
    "a valid unfinished record is refused without being discarded",
  );
  remove(repo);
}

// A retired record is stale too: restart does not require the current schema to read it.
{
  const repo = root();
  mkdirSync(path.dirname(leanStateFile(repo, 7)), { recursive: true });
  writeFileSync(
    leanStateFile(repo, 7),
    JSON.stringify({
      schema: 1,
      issue: 7,
      version: "old",
      models: {},
      baseSha: "",
      branch: "",
      state: "specify",
      counters: { buildAttempts: 0, reviewDone: false, draft: false },
      steps: [],
    }),
  );
  const out = await runWorkLeanVerb(["7", "--restart"], ctx(repo), async () =>
    outcome("handed-back", 10),
  );
  assert(
    out.exitCode === 10 && !existsSync(leanStateFile(repo, 7)) && !existsSync(leanLockFile(repo, 7)),
    "restart discards a retired record that the current loader refuses",
  );
  remove(repo);
}

// A live holder refuses before either file or the label is touched.
{
  const repo = root();
  saveRun(repo, fakeRun({ state: "handed-back", code: 10 }).run);
  const release = acquireLock(repo, 7);
  const holder = readFileSync(leanLockFile(repo, 7), "utf8").trim();
  const { forge, removals, reads } = fakeForge([HANDOFF_LABEL]);
  let ran = false;
  const out = await runWorkLeanVerb(
    ["7", "--restart"],
    ctx(repo),
    async () => {
      ran = true;
      return outcome("handed-back", 10);
    },
    undefined,
    undefined,
    forge,
  );
  const message = (out.doc?.error as { message?: string } | undefined)?.message ?? "";
  assert(
    out.exitCode === 40 && message.includes(holder) && ran === false,
    `a live holder is named in the exit-40 refusal and the run is not started (${message})`,
  );
  assert(
    existsSync(leanStateFile(repo, 7)) && existsSync(leanLockFile(repo, 7)),
    "a live-holder refusal removes neither the state nor the lock",
  );
  assert(reads() === 0 && removals() === 0, "a live-holder refusal does not touch the label");
  release();
  remove(repo);
}

// A labelled issue with no state file is a successful recovery, and the
// per-issue result reports the label operation without reusing labelApplied.
{
  const repo = root();
  const { forge, removals } = fakeForge([HANDOFF_LABEL]);
  const out = await runWorkLeanVerb(
    ["7", "--restart"],
    ctx(repo),
    async () => outcome("handed-back", 10),
    undefined,
    undefined,
    forge,
  );
  const row = issue(out.doc);
  assert(
    removals() === 1 && row.labelCleared === true && row.labelApplied === undefined,
    `missing state plus an attention label clears the label and reports labelCleared (removals=${removals()})`,
  );
  assert(
    !existsSync(leanStateFile(repo, 7)) && !existsSync(leanLockFile(repo, 7)),
    "the missing-state recovery still leaves no state or lock",
  );
  remove(repo);
}

// A failed removal is disclosed and does not prevent the clean rerun.
{
  const repo = root();
  const { forge } = fakeForge([HANDOFF_LABEL], new Error("label removal failed"));
  const out = await runWorkLeanVerb(
    ["7", "--restart"],
    ctx(repo),
    async () => outcome("handed-back", 10),
    undefined,
    undefined,
    forge,
  );
  const row = issue(out.doc);
  assert(
    row.labelCleared === false && String(row.labelClearedReason).includes("label removal failed"),
    `a failed label removal reports labelCleared false and its reason (${JSON.stringify(row)})`,
  );
  assert(out.exitCode === 10, "a best-effort label failure does not stop the restart");
  remove(repo);
}

// No label, no field; the host channel does not even read the forge.
{
  const repo = root();
  const { forge, removals } = fakeForge([]);
  const out = await runWorkLeanVerb(
    ["7", "--restart"],
    ctx(repo),
    async () => outcome("handed-back", 10),
    undefined,
    undefined,
    forge,
  );
  const row = issue(out.doc);
  assert(
    removals() === 0 && !Object.hasOwn(row, "labelCleared") && !Object.hasOwn(row, "labelClearedReason"),
    "an issue without the attention label has neither labelCleared key",
  );
  remove(repo);
}
{
  const repo = root();
  process.env.PI_ENSEMBLE_HANDOFF_CHANNEL = "host";
  const { forge, removals, reads } = fakeForge([HANDOFF_LABEL]);
  const out = await runWorkLeanVerb(
    ["7", "--restart"],
    ctx(repo),
    async () => outcome("handed-back", 10),
    undefined,
    undefined,
    forge,
  );
  const row = issue(out.doc);
  assert(
    reads() === 0 &&
      removals() === 0 &&
      !Object.hasOwn(row, "labelCleared") &&
      !Object.hasOwn(row, "labelClearedReason"),
    "the host channel never reads or clears the attention label",
  );
  delete process.env.PI_ENSEMBLE_HANDOFF_CHANNEL;
  remove(repo);
}

// The real engine acquires its own lock and starts a fresh run after the verb's cleanup.
{
  const repo = root();
  saveRun(repo, fakeRun({ state: "handed-back", code: 10 }).run);
  const out = await runWorkLeanVerb(["7", "--restart"], ctx(repo), async (repoRoot, issue) => {
    const result = await runLean({
      repoRoot,
      issue,
      handlers: { ready: async () => ({ kind: "setup", reason: "setup" }) },
      seed: { version: "restart-test", baseSha: "", branch: "" },
    });
    return { summary: `work-lean #${issue}: ${result.state}`, result };
  });
  assert(
    out.exitCode === 10 && existsSync(leanStateFile(repo, 7)) && !existsSync(leanLockFile(repo, 7)),
    "the real engine starts clean and leaves only its new record after restart",
  );
  remove(repo);
}

// Argument and capability contracts, including literal terminal-state sets.
{
  let ran = false;
  const noIssue = root();
  const out = await runWorkLeanVerb(["--restart"], ctx(noIssue), async () => {
    ran = true;
    return outcome("landed", 0);
  });
  assert(
    out.exitCode === 40 && (out.doc?.error as { code?: string })?.code === "bad-arguments" && !ran,
    "--restart without an issue is bad arguments and removes nothing",
  );
  remove(noIssue);
  let seen: { restart?: boolean; timeoutMs?: number } | undefined;
  const composedRoot = root();
  const composed = await runWorkLeanVerb(
    ["7", "--restart", "--spec-intake", "require", "--timeout", "2"],
    ctx(composedRoot),
    async (_repo, _issue, opts) => {
      seen = opts;
      return outcome("landed", 0);
    },
  );
  assert(
    composed.exitCode === 0 && seen?.restart === true && seen.timeoutMs === 120_000,
    "--restart composes with --spec-intake and --timeout",
  );
  remove(composedRoot);
  assert(
    USAGE.includes("--restart"),
    "the lean verb usage string lists --restart",
  );
  const cliSource = readFileSync(
    path.resolve(import.meta.dirname, "..", "src", "headless", "cli.ts"),
    "utf8",
  );
  assert(cliSource.includes("[--restart]"), "the headless CLI usage strings list --restart");
  assert(
    HEADLESS_FEATURES.leanRestartClearsAttention === true &&
      buildCapabilities().features.leanRestartClearsAttention === true,
    "leanRestartClearsAttention is published in capabilities",
  );
  assert(
    JSON.stringify(Object.keys(EXIT_CODES).sort()) ===
      JSON.stringify(["handed-back", "landed", "not-ready"].sort()) &&
      JSON.stringify([...TERMINAL_STATES].sort()) ===
        JSON.stringify(["handed-back", "landed", "not-ready"].sort()),
    "LeanState terminal values and EXIT_CODES keys retain their literal sets",
  );
  const allStates = [...Object.keys(OUTCOME_KINDS), ...TERMINAL_STATES].sort();
  const expectedStates = [
    "ready",
    "direct",
    "publish",
    "review",
    "ci",
    "land",
    "handback",
    "decline",
    "not-ready",
    "landed",
    "handed-back",
  ].sort();
  assert(
    JSON.stringify(allStates) === JSON.stringify(expectedStates),
    "the complete LeanState set retains its literal values",
  );
  const caps = buildCapabilities();
  assert(
    caps.verbs.work.flags.includes("--restart") &&
      caps.verbs["work-lean"].flags.includes("--restart") &&
      caps.verbs.work.flags.includes("--spec-intake") &&
      caps.verbs.work.flags.includes("--timeout"),
    "both lean verbs publish restart beside spec-intake and timeout",
  );
}

// The host-facing documentation carries the same result and recovery rules.
{
  const docs = path.resolve(import.meta.dirname, "..", "..", "docs");
  const headless = readFileSync(path.join(docs, "headless.md"), "utf8");
  const lean = readFileSync(path.join(docs, "lean.md"), "utf8");
  const troubleshooting = readFileSync(path.join(docs, "troubleshooting.md"), "utf8");
  assert(
    headless.includes("`issues[].labelCleared`") &&
      headless.includes("| `features.leanRestartClearsAttention` |") &&
      headless.includes("Lean never clears it on the host channel; classic clears it on every channel.") &&
      headless.includes("labelClearedReason"),
    "docs/headless.md documents labelCleared and its discovery feature",
  );
  assert(
    !headless.includes("<issue>.lock") &&
      !lean.includes("<issue>.lock") &&
      !troubleshooting.includes("<issue>.lock"),
    "the lock path is <issue>.json.lock throughout the lean docs",
  );
  const manualRemovals = troubleshooting
    .split("\n")
    .filter((line) => line.includes("lean-state") && /\b(?:remove|delete)\b/i.test(line));
  assert(
    manualRemovals.every((line) => line.includes("--restart")) &&
      !headless.includes("needs the run's `.pi/lean-state"),
    "every troubleshooting lean-state removal names --restart",
  );
}

if (oldForge === undefined) delete process.env.PI_ENSEMBLE_FORGE;
else process.env.PI_ENSEMBLE_FORGE = oldForge;
if (oldChannel === undefined) delete process.env.PI_ENSEMBLE_HANDOFF_CHANNEL;
else process.env.PI_ENSEMBLE_HANDOFF_CHANNEL = oldChannel;
process.exit(state.exit);
