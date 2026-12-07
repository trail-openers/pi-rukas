#!/usr/bin/env bun
/**
 * #2837 decision (c) — the lean `work` verbs run through main's supervised
 * composition: `superviseWork` → `withResultGuarantee` → `workPathStdout`.
 *
 * Before this ticket `work` meant the classic driver and carried that
 * composition; when `work` became lean the verbs went back through
 * `runSubcommand` with no supervisor and no guarantee, which put the empty-
 * stdout symptom #1591 and #1863 were filed for right back on the lean path.
 * Observed RED before the wrap, on the shipped code and the same injected
 * engine (the scratch drive in `tmp/2837/red-a.txt`): a run whose engine threw
 * produced `docs=0, code=0` — an empty stdout and a success code, which is the
 * field shape the supervisor used to answer with `crash — the runner process
 * exited 0 without a result`. It is now one document and exit 30 (case 3).
 *
 * Every case is in-process through an injected seam — no `cli.ts` is ever
 * spawned. `leanRun`'s `supervise` / `guarantee` / `run` parameters are the
 * injection points, the way `classicRun`'s `command` / `write` / `wedgeMs` are
 * for the classic tier; the rig is `lib/lean-supervision-fixture.ts`.
 *
 *   1. the shipped default (env unset): the SUPERVISOR arm, whose re-spawn is
 *      THIS CLI with the SAME verb name (not the classic one);
 *   2. `PI_ENSEMBLE_HEADLESS_SUPERVISED=1`: in-process — no re-spawn, and the
 *      guarantee's lean arm is the lean engine entry;
 *   3-5. an engine that throws, one that never settles, and a run that puts
 *      stray bytes on the stream: exactly ONE JSON document and one exit code;
 *   6. the crash projection for a lean run with no classic state is the existing
 *      not-started answer at schemaVersion 5, exit 30 — the decision's interim
 *      contract until the lean-record projection ticket lands;
 *   7-9. the refusals (multi-issue, unknown flag, bad `--timeout`) still print
 *      their own document at exit 40 and reach neither tier nor the engine.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXIT } from "../src/headless/exit-code.ts";
import { leanRun } from "../src/headless/lean-run.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";
import { SUPERVISED_ENV } from "../src/headless/supervise.ts";
import { setWorkPathStdoutRefusal } from "../src/headless/work-path-stdout.ts";
import { runLean } from "../src/lean/engine.ts";
import { LeanLockError } from "../src/lean/lock.ts";
import { type LeanState, type Step, createRun } from "../src/lean/state.ts";
import { leanLockFile } from "../src/lean/state-store.ts";
import { CLOCK, FIXTURE_BASE_SHA, HAPPY, scripted } from "./lib/lean-engine-fixtures.ts";
import { foldOf, withSteps, writeForged } from "./lib/lean-real-log-fixture.ts";
import { CHILD_DOC, driveLeanRun } from "./lib/lean-supervision-fixture.ts";

let exit = 0;
function assert(cond: boolean, msg: string, extra?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${extra === undefined ? "" : ` (got ${JSON.stringify(extra)})`}`);
    exit = 1;
  }
}

const repoRoot = await mkdtemp(path.join(tmpdir(), "lean-supervision-"));
const bun = process.execPath;
const drive = (opts = {}) => driveLeanRun(repoRoot, opts);
/** The JSON document lines on a real child's stdout — what a host would parse. */
const stdoutDocs = (out: string | undefined): string[] =>
  (out ?? "").split("\n").filter((l) => l.trim().startsWith("{"));

const doc = (line: string | undefined): Record<string, unknown> =>
  JSON.parse(line ?? "{}") as Record<string, unknown>;

/**
 * Write a lean record that reached a terminal state, as the engine's own `saveRun`
 * would have left it.
 *
 * `driveRun` cannot produce these on command — it drives to whatever the table says
 * and only `landed` is the HAPPY script's ending — and the terminal record this case
 * needs is the bytes a run that finished but never printed leaves behind. It is built
 * with `createRun` (the engine's own constructor) and one decided step per visit, so
 * the record is one `loadRun` accepts rather than a fixture's guess about the shape.
 */
async function seedTerminalLeanRecord(
  repoRoot: string,
  issue: number,
  state: LeanState,
  code: number,
): Promise<void> {
  const base = createRun({
    issue,
    version: "test",
    models: {},
    baseSha: FIXTURE_BASE_SHA,
    branch: `feature/issue-${issue}`,
  });
  const run = {
    ...base,
    state,
    counters: { ...base.counters, buildAttempts: 1 },
    steps: [
      { key: `${issue}:ready:0`, state: "ready" as const, startedAt: CLOCK, endedAt: CLOCK + 1, outcome: { kind: "ok" as const } },
    ],
    result: { code, reason: `seeded ${state}` },
  };
  await mkdir(path.join(repoRoot, ".pi", "lean-state"), { recursive: true });
  await writeFile(
    path.join(repoRoot, ".pi", "lean-state", `${issue}.json`),
    JSON.stringify(run, null, 2),
    "utf8",
  );
}

try {
  // ── 0. The composition is the lean verbs' OWN: any other verb is an error,
  // never a silently unsupervised run. (A roster that drifts from the table in
  // cli.ts fails here rather than shipping `plan` without its supervisor.)
  {
    let threw: unknown;
    try {
      await leanRun({
        verb: "plan",
        argv: ["x", "--dry-run"],
        repoRoot,
        ctx: { repoRoot, host: { sendUserMessage: () => {}, emit: () => {} } },
      });
    } catch (err) {
      threw = err;
    }
    assert(
      threw !== undefined && String(threw).includes("plan"),
      "a verb the lean composition was not built for is an error, not an unsupervised run",
      String(threw),
    );
  }

  // ── 1. The shipped default: no env set, so the supervisor arm runs, and the
  // child it spawns is THIS CLI with the SAME verb name.
  {
    delete process.env[SUPERVISED_ENV];
    const d = await drive();
    assert(d.supervise !== undefined, "with SUPERVISED_ENV unset the supervisor arm is taken");
    assert(
      d.guarantee === undefined,
      "the parent tier runs no guarantee of its own — the child owns the run",
    );
    assert(
      d.supervise?.command[0] === bun && d.supervise?.command[1] === process.argv[1],
      "the re-spawn is this CLI's own entry point",
      d.supervise?.command,
    );
    assert(
      d.supervise?.command[2] === "work",
      "the supervisor re-spawns the SAME verb name (not work-classic)",
      d.supervise?.command,
    );
    assert(
      JSON.stringify(d.supervise?.command.slice(3)) === JSON.stringify(["7", "--json"]),
      "the verb's own argv is carried to the child verbatim",
      d.supervise?.command,
    );
    assert(
      d.supervise?.json === true &&
        JSON.stringify(d.supervise?.issues) === JSON.stringify([7]) &&
        d.supervise?.repoRoot === repoRoot,
      "the supervisor is told this run's repo, issues and mode",
      d.supervise,
    );
    assert(
      d.code === EXIT.merged && d.docs.length === 1 && d.docs[0] === CHILD_DOC,
      "a child that answered is forwarded — one document, the child's own bytes",
      { code: d.code, docs: d.docs },
    );
    assert(!d.ranEngine, "the parent tier runs no engine — the child does", d.ranEngine);
  }

  // ── 1b. `work-lean`, the identical second key, re-spawns itself too.
  {
    const d = await drive({ verb: "work-lean" });
    assert(
      d.supervise?.command[2] === "work-lean",
      "work-lean re-spawns work-lean, not work and not work-classic",
      d.supervise?.command,
    );
  }

  // ── 2. SUPERVISED_ENV=1 means "already the supervised child": in-process, no
  // re-spawn, and the guarantee's lean arm is the lean engine entry.
  {
    process.env[SUPERVISED_ENV] = "1";
    const d = await drive();
    assert(d.supervise === undefined, "=1 takes no supervisor tier — no re-spawn");
    assert(d.guarantee !== undefined, "=1 runs the result guarantee in this process");
    assert(
      d.guarantee?.json === true &&
        JSON.stringify(d.guarantee?.issues) === JSON.stringify([7]) &&
        d.guarantee?.repoRoot === repoRoot,
      "the guarantee is told this run's repo, issues and json mode",
      d.guarantee,
    );
    assert(d.ranEngine, "=1 reached the engine in this process");
    const run = await d.guarantee?.work();
    assert(
      run?.exitCode === EXIT.merged,
      "the guarantee's lean arm called the lean engine and kept its code",
      run,
    );
    assert(
      d.docs.length === 1 && d.code === EXIT.merged,
      "one document on the host's stream, the engine's own code",
      { docs: d.docs, code: d.code },
    );
    assert(
      String(d.docs[0]).includes('"driver":"lean"') &&
        JSON.stringify(Object.keys(doc(d.docs[0])).filter((k) => k !== "resources")) ===
          JSON.stringify(["schemaVersion", "buildCommit", "buildVersion", "exitCode", "issues"]),
      "the document the verb printed is the lean answered document (decision (d) keys)",
      d.docs[0],
    );
    assert(
      run?.results.length === 0,
      "a lean run that answered owns its document: the guarantee gets no results to print",
      run?.results,
    );
    delete process.env[SUPERVISED_ENV];
  }

  // ── 3. An engine that THROWS still leaves exactly one document and one code —
  // the case this ticket exists for (see the header for its red baseline).
  {
    process.env[SUPERVISED_ENV] = "1";
    const d = await drive({ throws: new Error("git exploded") });
    assert(
      d.docs.length === 1 && d.code === EXIT.crash,
      "a throwing engine: one document and exit 30, never an empty stdout",
      { docs: d.docs.length, code: d.code },
    );
    assert(
      (doc(d.docs[0]).error as { code?: string } | undefined)?.code === "crash",
      `the crash is named (${JSON.stringify(doc(d.docs[0]).error)})`,
    );
    assert(d.code === doc(d.docs[0]).exitCode, "the process code is the document's own code", {
      code: d.code,
      doc: doc(d.docs[0]).exitCode,
    });
    delete process.env[SUPERVISED_ENV];
  }

  // ── 3b. A malformed outcome from the engine is a crash, not an empty stream.
  {
    process.env[SUPERVISED_ENV] = "1";
    const d = await drive({ malformed: true });
    assert(
      d.docs.length === 1 && d.code === EXIT.crash,
      "a malformed engine outcome: one document and exit 30",
      { docs: d.docs.length, code: d.code },
    );
    delete process.env[SUPERVISED_ENV];
  }

  // ── 4. An engine that NEVER SETTLES (the wedge shape) still answers once.
  {
    process.env[SUPERVISED_ENV] = "1";
    const started = Date.now();
    const d = await drive({ neverSettles: true, wedgeMs: 25 });
    const waited = Date.now() - started;
    assert(
      waited < 5_000 && d.docs.length === 1 && d.code === EXIT.crash,
      "an engine that never settles: the wedge backstop writes one document and exits 30",
      { waited, docs: d.docs.length, code: d.code },
    );
    assert(
      (doc(d.docs[0]).error as { code?: string } | undefined)?.code === "driver-wedged",
      "the wedge names the driver as what stopped",
      doc(d.docs[0]).error,
    );
    delete process.env[SUPERVISED_ENV];
  }

  // ── 5. A run whose engine put stray bytes on the stream: the host still reads
  // exactly one document, and the bytes never reach it.
  {
    process.env[SUPERVISED_ENV] = "1";
    const d = await drive({ stray: true });
    assert(
      d.docs.length === 1 && d.code === EXIT.merged,
      "stray bytes from a run cost the host no document and add none",
      { docs: d.docs, code: d.code },
    );
    assert(
      String(d.docs[0]).includes('"driver":"lean"') && !d.docs[0]?.includes("vomited"),
      "the one document is the run's answer, not the stray bytes",
      d.docs[0],
    );
    assert(
      d.strayed.includes("vomited"),
      "the stray bytes went somewhere other than the host's stream (the capture's job)",
      d.strayed,
    );
    delete process.env[SUPERVISED_ENV];
  }

  // ── 6. A child that died without printing, through the REAL `superviseWork`:
  // one document, exit 30, and the issue read from the records on disk. With no
  // record of either engine the answer is the published `not-started` at 30, with
  // no `driver` key, and its `stateFile` names the LEAN path because the lean
  // composition said which engine it runs (#2836 decision (2)).
  {
    const d = await drive({ childDies: true });
    assert(
      d.docs.length === 1 && d.code === EXIT.crash,
      "a supervised lean run that dies silently still leaves one document and exit 30",
      { docs: d.docs, code: d.code },
    );
    const p = doc(d.docs[0]) as {
      schemaVersion?: number;
      exitCode?: number;
      error?: { code?: string };
      issues?: Array<{
        issue?: number;
        status?: string;
        exitCode?: number;
        driver?: string;
        stateFile?: string;
      }>;
    };
    assert(
      p.schemaVersion === 5 && p.exitCode === EXIT.crash,
      "the crash projection carries schemaVersion 5 and exit 30",
      p,
    );
    assert(
      p.error?.code === "crash",
      `the projection names the crash (${JSON.stringify(p.error)})`,
    );
    const entry = p.issues?.[0];
    assert(
      entry?.issue === 7 && entry.status === "not-started" && entry.exitCode === EXIT.crash,
      "with no record of either engine the issue projects the published not-started answer",
      entry,
    );
    assert(
      entry?.driver === undefined,
      "the no-record arm claims no engine: no driver key",
      entry,
    );
    assert(
      entry?.stateFile?.endsWith(path.join(".pi", "lean-state", "7.json")) === true,
      "the lean verb's no-record arm names the lean state file, not the classic one",
      entry,
    );
  }

  // ── 7. The multi-issue refusal: its own document at exit 40, naming the
  // classic verb — and neither tier nor the engine.
  {
    delete process.env[SUPERVISED_ENV];
    const d = await drive({ argv: ["7", "8", "--json"] });
    assert(
      d.supervise === undefined,
      "the multi-issue refusal never reaches the supervisor tier",
      d.supervise,
    );
    assert(d.guarantee === undefined, "the refusal runs no guarantee — its document is the answer");
    assert(!d.ranEngine, "the refusal runs no engine");
    assert(
      d.code === EXIT.refused && d.docs.length === 1,
      `refusal: exit 40 with exactly one document (got ${d.code} / ${d.docs.length})`,
      { code: d.code, docs: d.docs },
    );
    const p = doc(d.docs[0]) as {
      schemaVersion?: number;
      exitCode?: number;
      issues?: unknown[];
      error?: { code?: string; message?: string };
    };
    assert(
      p.error?.code === "bad-arguments" && p.error.message?.includes("work-classic") === true,
      "the refusal names work-classic as the verb that takes several issues",
      p.error,
    );
    assert(
      p.schemaVersion === 5 && p.exitCode === EXIT.refused && Array.isArray(p.issues),
      "the refusal document carries schemaVersion 5, its own exitCode and issues[]",
      p,
    );
  }

  // ── 8. A flag the lean verb does not publish is refused the same way.
  {
    const d = await drive({ argv: ["7", "--restart", "--json"] });
    assert(
      d.code === EXIT.refused && d.docs.length === 1,
      `an unknown flag on the lean verb: exit 40 with one document (got ${d.code} / ${d.docs.length})`,
      { code: d.code, docs: d.docs },
    );
    assert(
      d.supervise === undefined && d.guarantee === undefined && !d.ranEngine,
      "a bad-arguments refusal reaches neither tier nor the engine",
    );
    assert(String(d.docs[0]).includes("bad-arguments"), "the refusal says bad-arguments");
  }

  // ── 9. A bad --timeout is a refusal, not a supervisor crash.
  {
    const d = await drive({ argv: ["7", "--timeout", "0"] });
    assert(
      d.code === EXIT.refused && d.docs.length === 1 && d.supervise === undefined,
      `--timeout 0: exit 40 with one document and no supervisor (got ${d.code} / ${d.docs.length})`,
      { code: d.code, docs: d.docs },
    );
  }

  // ── 10. The document goes through the work-path latch: the one-document
  // property is the same writer that guards the classic path.
  {
    const refusals: string[] = [];
    const prev = setWorkPathStdoutRefusal((m) => refusals.push(m));
    try {
      const d = await drive({ supervised: true });
      assert(
        d.docs.length === 1 && refusals.length === 0,
        `an answered run's document is the first and only latch write (${d.docs.length} docs, ${refusals.length} refusals)`,
      );
    } finally {
      setWorkPathStdoutRefusal(prev);
    }
  }

  // ── 11. The arms of the lean composition, by exit code. 10 and 11 are the
  // engine's own codes — `test-headless-work-lean.ts` pins each state→code pair
  // and `test-headless-work-verb-roster.ts` pins the published set.
  {
    const codes: number[] = [];
    codes.push((await drive({ supervised: true })).code); // 0 — landed
    codes.push((await drive({ childDies: true })).code); // 30 — died without printing
    codes.push((await drive({ throws: new Error("boom"), supervised: true })).code); // 30 — threw
    codes.push((await drive({ neverSettles: true, wedgeMs: 25, supervised: true })).code); // 30 — wedged
    codes.push((await drive({ argv: ["7", "8"], supervised: true })).code); // 40 — multi-issue
    const set = [...new Set(codes)].sort((a, b) => a - b);
    assert(
      JSON.stringify(set) === JSON.stringify([0, EXIT.crash, EXIT.refused]),
      "the composition's arms publish {0,30,40}",
      set,
    );
  }

  // ── 12. AC1/AC2 (#2836): the run's OWN engine is killed in the middle of a
  // step, through the real `runLean` and the real `withResultGuarantee`. The
  // record the engine wrote is a write-ahead with no outcome and no terminal
  // stamp, the guarantee's run never answers, and the host reads exactly ONE
  // document: exit 30, `failure.kind: "crashed"`, and `issues[0].driver: "lean"`
  // because the projection read the lean record rather than missing a classic one.
  {
    process.env[SUPERVISED_ENV] = "1";
    const d = await drive({ killedAt: "direct", wedgeMs: 200, supervised: true });
    assert(
      d.docs.length === 1,
      `a run killed mid-step writes exactly one result document (${d.docs.length})`,
      d.docs,
    );
    assert(d.code === EXIT.crash, `the killed run exits 30 (got ${d.code})`, d.code);
    const p = doc(d.docs[0]) as {
      schemaVersion?: number;
      exitCode?: number;
      error?: { code?: string };
      issues?: Array<{
        issue?: number;
        status?: string;
        exitCode?: number;
        driver?: string;
        stateFile?: string;
        failure?: { kind?: string; message?: string };
      }>;
    };
    const entry = p.issues?.[0];
    assert(
      p.exitCode === EXIT.crash && entry?.exitCode === EXIT.crash,
      "the document and its issue entry both carry 30",
      { doc: p.exitCode, entry: entry?.exitCode },
    );
    assert(
      entry?.failure?.kind === "crashed",
      `failure.kind is crashed, read from the lean record (${JSON.stringify(entry?.failure)})`,
      entry,
    );
    assert(
      entry?.driver === "lean",
      "the entry says which engine ran: lean, because the lean record is what was read",
      entry,
    );
    assert(
      entry?.stateFile?.endsWith(path.join(".pi", "lean-state", "7.json")) === true,
      "the projection names the lean record it read",
      entry,
    );
    assert(
      d.ranEngine && d.directCalls > 0,
      "the real engine drove to the killed step (the record is one the engine wrote)",
      { ranEngine: d.ranEngine, directCalls: d.directCalls },
    );
    delete process.env[SUPERVISED_ENV];
  }

  // ── 13. AC3 (#2836): an unreadable lean record answers the same crash, and
  // nothing throws out of the guarantee. Garbage JSON and a record the validator
  // refuses are separate cases: both are "a record exists", neither is "no run".
  for (const [label, bytes] of [
    ["garbage JSON", "{ not valid json"],
    ["a schema violation", JSON.stringify({ schema: 1, issue: 13 })],
  ] as const) {
    const issue = 13;
    await mkdir(path.join(repoRoot, ".pi", "lean-state"), { recursive: true });
    await writeFile(path.join(repoRoot, ".pi", "lean-state", `${issue}.json`), bytes, "utf8");
    process.env[SUPERVISED_ENV] = "1";
    let threw: unknown;
    let d: Awaited<ReturnType<typeof drive>> | undefined;
    try {
      d = await drive({ argv: [String(issue), "--json"], wedgeMs: 200, wedged: true, supervised: true });
    } catch (err) {
      threw = err;
    }
    assert(
      threw === undefined,
      `an unreadable lean record (${label}) throws nothing out of the guarantee`,
      String(threw),
    );
    assert(
      d?.docs.length === 1 && d.code === EXIT.crash,
      `an unreadable lean record (${label}) still leaves one document at exit 30`,
      { docs: d?.docs, code: d?.code },
    );
    const p = doc(d?.docs[0]) as {
      exitCode?: number;
      issues?: Array<{
        issue?: number;
        status?: string;
        exitCode?: number;
        driver?: string;
        failure?: { kind?: string };
      }>;
    };
    const entry = p.issues?.[0];
    assert(
      entry?.failure?.kind === "crashed" &&
        entry.exitCode === EXIT.crash &&
        entry.driver === "lean",
      `the ${label} record is projected crashed/30 with driver lean, never not-started`,
      entry,
    );
    await rm(path.join(repoRoot, ".pi", "lean-state", `${issue}.json`), { force: true });
    delete process.env[SUPERVISED_ENV];
  }

  // ── 14. AC4 (#2836): a lean record that reached a terminal state answers with
  // its OWN code, not the crash code. The wedge arm is what reads these — the run
  // died after terminalizing but before printing — and each state keeps the code
  // `exitCodeFor` stamps for it.
  {
    process.env[SUPERVISED_ENV] = "1";
    const arms: Array<[LeanState, number, string]> = [
      ["landed", EXIT.merged, "14"],
      ["handed-back", EXIT.handoff, "15"],
      ["not-ready", EXIT.clarification, "16"],
    ];
    for (const [state, code, issueText] of arms) {
      const issue = Number(issueText);
      await seedTerminalLeanRecord(repoRoot, issue, state, code);
      const d = await drive({ argv: [String(issue), "--json"], wedgeMs: 200, wedged: true, supervised: true });
      const p = doc(d.docs[0]) as {
        exitCode?: number;
        issues?: Array<{ issue?: number; status?: string; exitCode?: number; driver?: string }>;
      };
      const entry = p.issues?.[0];
      assert(
        d.docs.length === 1 &&
          entry?.exitCode === code &&
          entry.driver === "lean" &&
          entry.issue === issue,
      `a terminal ${state} record projects its own code ${code} with driver lean`,
        { docs: d.docs, entry },
      );
      await rm(path.join(repoRoot, ".pi", "lean-state", `${issue}.json`), { force: true });
    }
    delete process.env[SUPERVISED_ENV];
  }

  // ── 15. AC7 (#2836): the verb's own refusal (exit 40) is not overwritten with
  // crash/30 by either tier. A held lock is the refusal the ENGINE raises (a live
  // run owns the issue), so it reaches the guarantee rather than being judged with
  // the argv before any tier starts — and the guarantee's byte rule is what lets it
  // through with its own code.
  //
  // The refusal is injected rather than produced by a lock file on disk: the real
  // `runLean` steals a lock whose owner the liveness judge can prove dead and calls
  // a live one its own, so there is no file that makes the engine refuse without
  // also being the driver's own pid. `test-headless-work-lean-lock.ts` pins that
  // `LeanLockError` is the whole refusal test; here the question is only what the
  // guarantee does with a document the verb already printed at 40.
  {
    process.env[SUPERVISED_ENV] = "1";
    const d = await drive({
      wedgeMs: 200,
      supervised: true,
      throws: new LeanLockError("run already in progress (host 1 2 3) for issue 7"),
    });
    const p = doc(d.docs[0]) as { exitCode?: number; error?: { code?: string } };
    assert(
      d.docs.length === 1 && d.code === EXIT.refused && p.exitCode === EXIT.refused,
      `a lean lock refusal keeps exit 40 through the guarantee (got ${d.code})`,
      { code: d.code, docs: d.docs },
    );
    assert(
      p.error?.code === "refused",
      `the refusal is still a refusal, not a crash (${JSON.stringify(p.error)})`,
      p.error,
    );
    assert(
      !d.out.includes('"crash"'),
      "no crash classification reached the host for a refused start",
      d.out,
    );
    delete process.env[SUPERVISED_ENV];
  }
} finally {
  delete process.env[SUPERVISED_ENV];
  await rm(repoRoot, { recursive: true, force: true });
}

process.exit(exit);
