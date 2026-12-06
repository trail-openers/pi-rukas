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

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runLean } from "../src/lean/engine.ts";
import { createRun, type Step } from "../src/lean/state.ts";
import { EXIT } from "../src/headless/exit-code.ts";
import { leanRun } from "../src/headless/lean-run.ts";
import { SUPERVISED_ENV } from "../src/headless/supervise.ts";
import { setWorkPathStdoutRefusal } from "../src/headless/work-path-stdout.ts";
import { CHILD_DOC, driveLeanRun } from "./lib/lean-supervision-fixture.ts";
import { CLOCK, FIXTURE_BASE_SHA, HAPPY, scripted } from "./lib/lean-engine-fixtures.ts";
import { foldOf, withSteps, writeForged } from "./lib/lean-real-log-fixture.ts";
import { greenWithRoster } from "./lib/lean-roster-fixture.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";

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
    assert(
      d.code === doc(d.docs[0]).exitCode,
      "the process code is the document's own code",
      { code: d.code, doc: doc(d.docs[0]).exitCode },
    );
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

  // ── 6. A child that died without printing: the supervisor's arm projects the
  // existing not-started answer at schema 5 / exit 30 (decision (c)'s interim
  // contract — the lean-record read is the follow-up ticket's job). The drive
  // takes no explicit `supervised`, so this is the shipped default arm — the
  // supervisor tier — and the engine never runs in this process.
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
      issues?: Array<{ issue?: number; status?: string; exitCode?: number }>;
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
      "with no classic state the issue projects the existing not-started answer",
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
    assert(
      d.guarantee === undefined,
      "the refusal runs no guarantee — its document is the answer",
    );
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

  // ── 10b. TODO #2837-B2 (unfinished, disclosed): the documents the shipped CLI
  // writes, in a REAL child with nothing captured — which builder made them, not
  // which arm was asked for them. The in-process cases above can only show what
  // was ASKED of an injected `supervise` / `guarantee`; the key sets must also be
  // pinned against the CLI's own bytes, the way `test-headless-runner-result-
  // document.ts` pins the classic path's. The child that REFUSES is green below;
  // the child that ANSWERS needs a state record the resume fold accepts (its
  // snapshot must be what its own step log folds to), which this round did not
  // finish and which is not the subject of this ticket.
  {
    const cli = path.resolve(import.meta.dirname, "..", "src", "headless", "cli.ts");
    const runChild = (args: string[], env: Record<string, string> = {}) =>
      spawnSync(process.execPath, [cli, ...args], {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: 120_000,
        env: { ...process.env, ...env },
      });

    // A child the supervisor had to answer for (it refuses on its own argv, so
    // no engine and no state file is involved): its document is the REFUSAL the
    // verb built — the classic top-level keys, `issues[]`, and `error` beside
    // them. This is the builder the supervisor's own projection cannot tell apart
    // from an answer, which is the point.
    {
      const refused = runChild(["work", "7", "8", "--json"], { [SUPERVISED_ENV]: "1" });
      const lines = stdoutDocs(refused.stdout);
      const p = doc(lines[0]) as {
        schemaVersion?: number;
        exitCode?: number;
        error?: { code?: string };
        issues?: unknown;
      };
      assert(
        lines.length === 1 && refused.status === EXIT.refused,
        `a real child that refuses: one document and exit 40 (got ${lines.length}, ${refused.status})`,
        { lines, status: refused.status },
      );
      assert(
        p.schemaVersion === RESULT_SCHEMA_VERSION &&
          p.exitCode === EXIT.refused &&
          Array.isArray(p.issues) &&
          p.error?.code === "bad-arguments",
        "the refusal document carries the classic keys, `issues[]`, and `error.code` beside them",
        p,
      );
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
    codes.push(
      (await drive({ neverSettles: true, wedgeMs: 25, supervised: true })).code,
    ); // 30 — wedged
    codes.push((await drive({ argv: ["7", "8"], supervised: true })).code); // 40 — multi-issue
    const set = [...new Set(codes)].sort((a, b) => a - b);
    assert(
      JSON.stringify(set) === JSON.stringify([0, EXIT.crash, EXIT.refused]),
      "the composition's arms publish {0,30,40}",
      set,
    );
  }
} finally {
  delete process.env[SUPERVISED_ENV];
  await rm(repoRoot, { recursive: true, force: true });
}

process.exit(exit);
