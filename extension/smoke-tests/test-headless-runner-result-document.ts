/**
 * #1863 M3 — the runner cannot exit 0 without a result document.
 *
 * The field evidence (verified by the PM against the real transcript):
 *
 *   pi-rukas-headless: #1863 not-started (exit 30)
 *   error: crash — the runner process exited 0 without a result
 *   FAILED (exit=30)
 *
 * `main()` in `headless/cli.ts` wrote its document in exactly two places: the
 * `--json` branch after `await runHeadless(...)`, and the `.catch` for a
 * rejected `main()`. A `main()` that NEVER SETTLED — the driver parked on the
 * child's `exit` event, whose only ref'd backing (the child's own libuv process
 * handle) had been released, with every timer around it `unref()`d — drained the
 * loop and the process exited 0 with an EMPTY stdout. `resultDocument` was dead
 * code on that path, and `formatResultDocument`/`withResultGuarantee` are the
 * replacement.
 *
 * Two properties are pinned, and they are different properties:
 *
 *   1. STRUCTURE — exactly one document, and a wedge that is reported rather
 *      than a silent exit. A real process cannot be made to leave `main()`
 *      unsettled on command, so this drives the guarantee with a never-settling
 *      `work()` — the same shape the driver had — and asserts on the projection
 *      it produces from a state file placed under a scratch repo root.
 *   2. END-TO-END — a real `bun cli.ts work` process always leaves stdout
 *      non-empty and never reports success on a run that produced nothing.
 *      That is the shape the host actually sees, and only a real process
 *      settles the argument "the process exited before the printing code ran".
 */

import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatResultDocument,
  wedgedRun,
  withResultGuarantee,
} from "../src/headless/ensure-result.ts";
import { EXIT } from "../src/headless/exit-code.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";
import { initialState } from "../src/workflow-state.ts";
import { type LeanRun, createRun } from "../src/lean/state.ts";
import { leanAnswerDocument, leanRefusalDocument } from "../src/headless/work-answer.ts";
import { runWorkClassicVerb } from "../src/headless/work-classic-verb.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = join(here, "..", "src", "headless", "cli.ts");
// Drives `main()` in-process and then attempts a second stdout write; the
// stdout-ownership case spawns this instead of the CLI (see its header).
const latchFixture = join(here, "lib", "headless-stdout-latch-fixture.ts");
const tmpRoot = await mkdtemp(join(tmpdir(), "pi-1863-runner-"));
// Every real run fails the issue-body fetch (no remote) and ends in a handoff.
// What is pinned here is the document the run ends with, so the runs neither
// sleep the jittered retry backoff nor hand the body to a live LLM ops child
// that would post to a forge: the host channel keeps the handoff in-process
// and puts its body in the result document. The CLI children inherit both.
process.env.PI_ENSEMBLE_TRANSIENT_RETRY_BACKOFF_MS = "0";
process.env.PI_ENSEMBLE_HANDOFF_CHANNEL = "host";

/** Run the real CLI and collect stdout/stderr/exit without a shell. */
async function runCli(
  args: string[],
  env: Record<string, string>,
  cwd: string,
  entry: string = cliPath,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd,
      env: { ...process.env, ...env },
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
    child.on("exit", (code) => resolve({ stdout, stderr, code }));
    // A run that outlives this bound is the other half of the bug: it did not
    // exit at all. Kill the whole group so no orphan is left behind.
    setTimeout(() => {
      try {
        process.kill(-child.pid as number, "SIGKILL");
      } catch {
        /* gone */
      }
      child.kill("SIGKILL");
    }, 90_000).unref();
  });
}

const docs = (s: string) =>
  s
    .trim()
    .split("\n")
    .filter((l) => l.trim().length > 0);

try {
  // ── 1. STRUCTURE: a driver that never settles still writes exactly one
  // document, exits 30, and names what stopped.
  {
    const repo = await mkdtemp(join(tmpRoot, "wedge-"));
    const captured: string[] = [];
    const code = await withResultGuarantee({
      json: true,
      repoRoot: repo,
      issues: [1863],
      write: (s) => captured.push(s),
      // THE FIELD SHAPE: the driver never answers. Nothing here simulates a
      // crash — the process is alive and simply has no result to give.
      work: () => new Promise(() => undefined),
      wedgeMs: 50,
    });
    const lines = docs(captured.join(""));
    assert(
      captured.length === 1 && lines.length === 1,
      `a run whose driver NEVER settles still writes exactly one result document (got ${captured.length} write(s) / ${lines.length} line(s) — the bug wrote zero)`,
    );
    assert(
      code === EXIT.crash,
      `a wedged run exits 30, the honest code for a driver that never answered (got ${code})`,
    );
    const doc = JSON.parse(lines[0] as string) as {
      exitCode?: number;
      error?: { code?: string; message?: string };
      issues?: Array<{ issue: number; status: string }>;
    };
    assert(
      doc.error?.code === "driver-wedged",
      `the wedge names the driver as what stopped, never a bare 'exited 0 without a result' (error=${JSON.stringify(doc.error)})`,
    );
    assert(
      doc.exitCode === EXIT.crash && code === doc.exitCode,
      `the document's exitCode and the process exit code agree (${doc.exitCode} vs ${code})`,
    );
    assert(
      Array.isArray(doc.issues) && doc.issues.some((i) => i.issue === 1863),
      `the wedged run still projects the issue it was asked about, from its state file (issues=${JSON.stringify(doc.issues?.map((i) => [i.issue, i.status]))})`,
    );
  }

  // ── 2. A run that DOES settle writes exactly one document and keeps its code.
  {
    const repo = await mkdtemp(join(tmpRoot, "ok-"));
    const captured: string[] = [];
    const code = await withResultGuarantee({
      json: true,
      repoRoot: repo,
      issues: [7],
      write: (s) => captured.push(s),
      work: async () => ({ exitCode: EXIT.merged, results: [], error: undefined }),
      wedgeMs: 5_000,
    });
    assert(
      docs(captured.join("")).length === 1 && code === EXIT.merged,
      `a settled run writes exactly one document and keeps its own exit code (${docs(captured.join("")).length} doc, exit ${code})`,
    );
    const doc = JSON.parse(docs(captured.join(""))[0] as string) as { error?: unknown };
    assert(
      doc.error === undefined,
      `a settled run is not reported as wedged (error=${JSON.stringify(doc.error)})`,
    );
  }

  // ── 3. The wedge projection distinguishes "no state file" from a real state.
  {
    const repo = await mkdtemp(join(tmpRoot, "state-"));
    await mkdir(join(repo, ".pi", "work-state"), { recursive: true });
    const state = initialState(1863);
    state.pipelineState.status = "handoff";
    await writeFile(
      join(repo, ".pi", "work-state", "1863.json"),
      JSON.stringify({ ...state, eventLog: [] }),
    );
    const run = await wedgedRun(repo, [1863, 4242], "test");
    const handoff = run.results.find((r) => r.issue === 1863);
    const missing = run.results.find((r) => r.issue === 4242);
    assert(
      handoff?.status !== "not-started",
      `an issue whose state file is readable is projected from it (status=${handoff?.status}; a handoff state must not read not-started)`,
    );
    assert(
      missing?.status === "not-started" && missing.exitCode === EXIT.crash,
      `an issue with NO state file is reported not-started at exit 30 — a wedge never claims success (status=${missing?.status} exit=${missing?.exitCode})`,
    );
    assert(run.exitCode === EXIT.crash, `the wedge run's overall code is 30 (got ${run.exitCode})`);
    assert(
      formatResultDocument(run, false).includes("driver-wedged"),
      "the non-json form names the wedge too — hosts read both",
    );
  }

  /** A lean record that reached a terminal state, in the shape `loadRun` accepts. */
  const leanRecord = (issue: number, state: LeanRun["state"], code: number): LeanRun => ({
    ...createRun({
      issue,
      version: "test",
      models: {},
      baseSha: "0123456789abcdef0123456789abcdef01234567",
      branch: `feature/issue-${issue}`,
    }),
    state,
    steps: [
      {
        key: `${issue}:ready:0`,
        state: "ready",
        startedAt: 1,
        endedAt: 2,
        outcome: { kind: "ok" },
      },
    ],
    result: { code, reason: `seeded ${state}` },
  });

  // ── 3b. The same wedge arm, per ENGINE (#2836 AC5). The projection is no longer
  // the classic driver's alone: whichever record exists for an issue decides the
  // engine, and `driver` is how the host sees which one was read. A lean record and
  // a classic record for the SAME issue is a crash naming both paths — the
  // projection never picks one silently.
  {
    const repo = await mkdtemp(join(tmpRoot, "state-engines-"));
    await mkdir(join(repo, ".pi", "work-state"), { recursive: true });
    await mkdir(join(repo, ".pi", "lean-state"), { recursive: true });
    const classic = initialState(100);
    classic.pipelineState.status = "handoff";
    await writeFile(
      join(repo, ".pi", "work-state", "100.json"),
      JSON.stringify({ ...classic, eventLog: [] }),
    );
    await writeFile(
      join(repo, ".pi", "lean-state", "101.json"),
      JSON.stringify(leanRecord(101, "handed-back", 10)),
    );
    // Both engines wrote this issue number.
    await writeFile(join(repo, ".pi", "work-state", "102.json"), JSON.stringify(initialState(102)));
    await writeFile(
      join(repo, ".pi", "lean-state", "102.json"),
      JSON.stringify(leanRecord(102, "handed-back", 10)),
    );
    for (const engine of ["classic", "lean"] as const) {
      const run = await wedgedRun(repo, [100, 101, 102, 103], "per-engine", engine);
      const byIssue = new Map(run.results.map((r) => [r.issue, r]));
      assert(
        byIssue.get(100)?.driver === "classic",
        `the wedge's ${engine} arm reads the classic record as classic (driver=${byIssue.get(100)?.driver})`,
      );
      assert(
        byIssue.get(101)?.driver === "lean",
        `the wedge's ${engine} arm reads the lean record as lean (driver=${byIssue.get(101)?.driver})`,
      );
      assert(
        byIssue.get(101)?.exitCode === EXIT.handoff,
        `a terminal lean record keeps its own code in the ${engine} arm (exit=${byIssue.get(101)?.exitCode})`,
      );
      const both = byIssue.get(102);
      assert(
        both?.exitCode === EXIT.crash && both.failure?.kind === "crashed",
        `both records for one issue is crashed/30, never a silent pick (${JSON.stringify([both?.status, both?.exitCode, both?.failure?.kind])})`,
      );
      const missing = byIssue.get(103);
      assert(
        missing?.status === "not-started" &&
          missing.exitCode === EXIT.crash &&
          missing.driver === undefined,
        `the ${engine} arm's no-record issue is not-started/30 with no driver key`,
        missing,
      );
      assert(
        missing?.stateFile?.endsWith(join(".pi", engine === "lean" ? "lean-state" : "work-state", "103.json")) === true,
        `the ${engine} arm's no-record issue names the ${engine} state file (stateFile=${missing?.stateFile})`,
      );
      assert(
        both?.stateFile !== undefined &&
          run.results.some((r) => r.issue === 102) &&
          (byIssue.get(102)?.failure?.message ?? "").includes("work-state") &&
          (byIssue.get(102)?.failure?.message ?? "").includes("lean-state"),
        `the both-records crash names BOTH paths so a person can see the collision`,
        byIssue.get(102)?.failure,
      );
    }
  }

  // ── 4. END-TO-END: a real `bun cli.ts work-classic` process never exits 0
  // silently. #2837 — `work` means lean now, and the classic runner is what this
  // case has always exercised: its document is projected from `.pi/work-state/`,
  // which is the projection under test.
  {
    const repo = await mkdtemp(join(tmpRoot, "e2e-"));
    const out = await runCli(
      ["work-classic", "1863", "--json"],
      { PI_ENSEMBLE_HEADLESS: "1" },
      repo,
    );
    const lines = docs(out.stdout);
    assert(
      out.code !== 0 || lines.length > 0,
      `a real runner NEVER exits 0 with an empty stdout — the field symptom (exit=${out.code}, stdout lines=${lines.length}, stderr=${JSON.stringify(out.stderr.slice(0, 80))})`,
    );
    assert(
      lines.length >= 1,
      `the real runner printed its result document (got ${lines.length} line(s))`,
    );
    if (lines.length >= 1) {
      let parsed: { exitCode?: number; issues?: unknown[]; error?: { code?: string } } | undefined;
      try {
        parsed = JSON.parse(lines[0] as string);
      } catch {
        parsed = undefined;
      }
      assert(
        parsed !== undefined && Array.isArray(parsed.issues) && typeof parsed.exitCode === "number",
        "the real document is a parseable result document with the per-issue array and a numeric exitCode",
      );
      assert(
        parsed?.exitCode === out.code,
        `the real process exits with the code its document declares (doc ${parsed?.exitCode} vs process ${out.code})`,
      );
      // #1866 — "a document exists" was never enough: the SUPERVISOR writes a
      // document too, so the whole crash projection satisfied this gate while the
      // runner underneath printed nothing. A crash projection is now a FAILURE,
      // not a pass — this is the assertion that would have caught the regression.
      assert(
        parsed?.error?.code !== "crash",
        `the real runner's document is its OWN result, not the supervisor's crash projection (error=${JSON.stringify(parsed?.error)})`,
      );
      assert(
        out.code !== 0 || parsed?.error === undefined,
        `a real run that exits 0 does not also report an error (error=${JSON.stringify(parsed?.error)})`,
      );
    }
  }

  // ── 5. STDOUT OWNERSHIP: only the runner's result writer may write stdout.
  // A second document — from a late wedge racing a healthy run, or from any
  // code path that found `process.stdout.write` itself — would leave the host
  // reading one line and discarding the other, and which one wins depends on
  // the reader. The writer is a latch: the first document is the document, and
  // a later call is refused (#1863 round 1, HIGH/security).
  {
    const repo = await mkdtemp(join(tmpRoot, "latch-"));
    // THE CONTROL first: without the second attempt the stream carries exactly
    // one line, so the case below cannot pass because the run printed nothing.
    const alone = await runCli(
      ["work-classic", "1863", "--json"],
      {},
      repo,
      latchFixture,
    );
    assert(
      docs(alone.stdout).length === 1,
      `the harness's own run prints one stdout line (got ${docs(alone.stdout).length}) — the control for the latch case`,
    );
    const out = await runCli(
      ["work-classic", "1863", "--json", "--extra-stdout"],
      {},
      repo,
      latchFixture,
    );
    const lines = docs(out.stdout);
    assert(
      lines.length === 1,
      `a SECOND stdout write attempt by the supervisor reaches no document (got ${lines.length} line(s))`,
    );
    assert(
      !out.stdout.includes("SECOND"),
      `the refused document never reaches the host (${JSON.stringify(out.stdout.slice(0, 120))})`,
    );
    assert(
      lines.length === 1 && JSON.parse(lines[0] as string)?.exitCode === out.code,
      "the one line the host reads is the runner's document, and its code is the process code",
    );
    assert(
      out.stderr.includes("refused a second stdout result document"),
      `the refusal is traced rather than silent (stderr tail ${JSON.stringify(out.stderr.slice(-160))})`,
    );
  }

  // ── 6. #2837 decision (d) — the top-level key set of the document a lean run
  // ANSWERS with, and nothing else. The wedge and supervisor-crash documents
  // (arms 1-3 above, and `ensure-result.ts` / `supervise.ts`) keep today's shape
  // INCLUDING the top-level `error`; the PM resolution scopes this exact set to
  // the answered arm, which is why the builder below is the only thing here that
  // has to produce it.
  {
    const answered = leanAnswerDocument({
      exitCode: EXIT.handoff,
      issues: [
        {
          issue: 2837,
          status: "handoff",
          stateFile: ".pi/lean-state/2837.json",
          exitCode: EXIT.handoff,
          durationMs: 12,
          steps: [],
          resumable: false,
          driver: "lean",
          usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0, turns: 0, toolCalls: 0, toolErrors: 0, byRole: {} },
          gates: { verify: [] },
          branch: "feature/issue-2837-work-means-lean",
          prState: "ready",
        },
      ],
      state: "handed-back",
      summary: "work-lean #2837: handed-back (exit 10) — contract not met",
    });
    const keys = Object.keys(answered).filter((k) => k !== "resources");
    assert(
      JSON.stringify(keys) ===
        JSON.stringify(["schemaVersion", "buildCommit", "buildVersion", "exitCode", "issues"]),
      `the answered document's top-level keys are exactly the classic builder's (${keys.join(", ")})`,
    );
    assert(
      answered.schemaVersion === 5 && answered.exitCode === EXIT.handoff,
      `schemaVersion is 5 and the document carries the top-level exitCode (${answered.schemaVersion}/${answered.exitCode}) — the bench reads 5`,
    );
    const entry = (answered.issues as Record<string, unknown>[])[0] as Record<string, unknown>;
    assert(
      entry.driver === "lean" &&
        entry.state === "handed-back" &&
        typeof entry.summary === "string" &&
        typeof entry.branch === "string" &&
        entry.usage !== undefined &&
        entry.gates !== undefined,
      "the issue entry carries driver \"lean\", the moved state and summary, and keeps branch / usage / gates",
    );
    // `prNumber` is CONDITIONAL in the projection (`leanIssueResult` writes it only
    // when a publish step recorded one), so the two halves are asserted through one
    // entry that carries one: the builder's contract is "the projection's own
    // fields, plus the moved `state` / `summary`", so it cannot be proven from a
    // fixture the projection would never print (an entry with no `prNumber` proves
    // only that nothing is ADDED). The shipped bytes are pinned beside it so a
    // builder that spread a fixed literal instead of the entry goes red too.
    const withPr = leanAnswerDocument({
      exitCode: 0,
      issues: [
        {
          issue: 2837,
          prNumber: 2840,
          branch: "b",
          driver: "lean",
          usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, byRole: { developer: { input: 1 } } },
        },
      ],
      state: "landed",
      summary: "s",
    });
    const withPrEntry = (withPr.issues as Record<string, unknown>[])[0] ?? {};
    assert(
      withPrEntry.prNumber === 2840 &&
        withPrEntry.branch === "b" &&
        withPrEntry.driver === "lean" &&
        withPrEntry.issue === 2837,
      `issues[] keeps the projection's own fields beside the moved state and summary (got ${JSON.stringify(withPrEntry)})`,
    );
    assert(
      (withPrEntry.usage as Record<string, unknown> | undefined)?.byRole !== undefined,
      "issues[].usage keeps byRole",
    );
    // An empty `issues[]` stays empty. The array's entries are the run's own
    // projection, so a builder that filled it from nothing would tell a host an
    // engine answered when none did — the same lie the crash projection would
    // print as an outcome. This is the shape of the promise, not a path the verb
    // takes: `leanIssueResult` always builds exactly one entry for a run that ran.
    const empty = leanAnswerDocument({
      exitCode: EXIT.handoff,
      issues: [],
      state: "handed-back",
      summary: "nothing ran",
    });
    assert(
      Array.isArray(empty.issues) && empty.issues.length === 0,
      `an answered document with no projected issue carries issues [], not an invented entry (got ${JSON.stringify(empty.issues)})`,
    );
    // A run that recorded a PR keeps it: `prNumber` is conditional on the
    // projection, so this half is asserted against the shipped fixture bytes.
    const shipped = readFileSync(
      join(here, "..", "src", "headless", "work-answer.ts"),
      "utf8",
    );
    assert(
      shipped.includes("[{ ...entry, state: answer.state, summary: answer.summary }]"),
      "the answered document keeps the projection's own fields (a prNumber a run recorded survives the move)",
    );
    assert(
      !/\bsubcommand:/m.test(shipped) && !/^\s*steps:/m.test(shipped),
      "work-answer.ts prints no top-level subcommand or steps key",
    );
  }

  // ── 7. The classic bridge's bad-argv refusal keeps the SHARED shape, and the
  // lean verb's multi-issue refusal keeps this ticket's. The two differ on
  // purpose and the difference is a contract a host reads: `runWorkClassicVerb`
  // answers a bad argv with `error` alone at the process's 40 (the shape every
  // subcommand has always used, and the one `work-classic`'s contract is), while
  // the lean refusal of a run it was asked to make stamps `schemaVersion` 5 with
  // `issues: []`. Nothing parses either document except by `error.code`, which
  // both carry — so neither is changed here, and each is pinned so a silent
  // change of one shape is caught rather than read as a schema by a host.
  {
    const classicBad = await runWorkClassicVerb(["not-an-issue"], {
      repoRoot: tmpRoot,
      host: { sendUserMessage: () => undefined, emit: () => undefined },
    });
    assert(
      classicBad.exitCode === EXIT.refused &&
        JSON.stringify(Object.keys(classicBad.doc ?? {})) === JSON.stringify(["error"]) &&
        (classicBad.doc as { error?: { code?: string } }).error?.code === "bad-arguments",
      `the bridge's bad-argv document is the shared refusal: error alone at exit 40 (got ${JSON.stringify(classicBad)})`,
    );
    const leanRefusal = leanRefusalDocument("work runs one issue; 2 were given");
    assert(
      leanRefusal.exitCode === EXIT.refused &&
        leanRefusal.doc.schemaVersion === RESULT_SCHEMA_VERSION &&
        Array.isArray(leanRefusal.doc.issues) &&
        (leanRefusal.doc.issues as unknown[]).length === 0,
      `the lean multi-issue refusal stamps schemaVersion ${RESULT_SCHEMA_VERSION} with issues [] (got ${JSON.stringify(Object.keys(leanRefusal.doc))})`,
    );
  }

  console.log("OK: #1863 the runner always emits exactly one result document");
} finally {
  await rm(tmpRoot, { recursive: true, force: true });
}

process.exit(exit);
