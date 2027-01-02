#!/usr/bin/env bun
/**
 * #1591 — a headless `work` run's result survives a runner that dies.
 *
 *   - A child that writes its result: passed through unchanged, with its code.
 *   - A child that aborts natively without a result (what Bun does when a
 *     container hits `pids.max`): the supervisor still writes one `--json`
 *     document, `error.code: "crash"`, exit 30, each issue projected from its
 *     state file (`not-started` without one).
 *   - Without `--json`, the summary line and the error line.
 *   - SIGTERM reaches the child, which keeps its own exit code.
 *   - cli.ts runs `main()` on the argv test alone and routes `work` through
 *     the supervisor.
 *
 * Which bytes of a text-mode stream the host reads (the prose whitelist and the
 * byte-exact document line) are `test-headless-supervise-prose.ts`; the pins that
 * the sibling suites and the shared `lib/dying-child.ts` rig still hold their
 * shape are `test-headless-supervise-rig-guards.ts`.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type RunOutcome, formatResultDocument } from "../src/headless/ensure-result.ts";
import { EXIT } from "../src/headless/exit-code.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";
import {
  ERROR_PREFIX,
  SUMMARY_PREFIX,
  SUPERVISED_ENV,
  parseResultDocument,
  parseResultLine,
  proseLinesBefore,
  superviseWork,
} from "../src/headless/supervise.ts";
import { nonTerminalLeanRecord } from "./lib/lean-record-fixture-records.ts";

let exit = 0;
function assert(cond: boolean, msg: string, actual?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${actual !== undefined ? ` (got ${JSON.stringify(actual)})` : ""}`);
    exit = 1;
  }
}

const repoRoot = mkdtempSync(path.join(os.tmpdir(), "headless-supervise-"));
const bun = process.execPath;
/** The result-document lines on a stream — the host's JSON contract. */
const docs = (out: string): string[] =>
  out.split("\n").filter((l) => l.trim().startsWith("{") && l.includes('"schemaVersion"'));
try {
  // The record a mid-step kill leaves, under the name the projection reads.
  mkdirSync(path.join(repoRoot, ".pi", "lean-state"), { recursive: true });
  writeFileSync(
    path.join(repoRoot, ".pi", "lean-state", "345.json"),
    JSON.stringify(nonTerminalLeanRecord(345, "develop")),
  );

  // ── a child with a result is passed through.
  // The document reaches the child as an ARGV element, never as an inline
  // literal: `bun -e <script> <arg>` puts extra args at the END of argv (index
  // 2 is undefined there), and an inline JSON literal in this file came back
  // through the supervisor rewritten by the quoting layers between here and the
  // child. Passing it through keeps the assertion about the BYTES the host
  // reads, which is the whole contract ("the result is the contract, the state
  // file is not", #1326).
  {
    let out = "";
    const doc = JSON.stringify({
      schemaVersion: RESULT_SCHEMA_VERSION,
      exitCode: 10,
      issues: [],
    });
    const code = await superviseWork({
      repoRoot,
      issues: [345],
      json: true,
      command: [
        bun,
        "-e",
        "process.stdout.write(process.argv[process.argv.length - 1] + String.fromCharCode(10)); process.exit(10)",
        doc,
      ],
      write: (s) => {
        out += s;
      },
    });
    assert(
      code === 10 && out.trim() === doc,
      "a written result passes through, with the code the document carries",
      { code, out },
    );
  }

  // ── #1863 AC5: a COMPLETE document the child printed, then a non-zero exit,
  // is forwarded verbatim with the document's own code. This is what the wedge
  // backstop (ensure-result.ts) actually does: print one `driver-wedged`
  // document whose own exitCode is 30, then exit non-zero. The supervisor's
  // first shape keyed the passthrough on "stdout was not empty" and returned
  // the CHILD's exit code, so a runner torn down before its code reached the
  // parent got the supervisor's own crash/30 written over the diagnosis the host
  // needed. The crash projection stays exactly where it was: a child that
  // printed nothing, or only garbage, gets crash/30 (the two cases below).
  {
    let out = "";
    const doc = JSON.stringify({
      schemaVersion: RESULT_SCHEMA_VERSION,
      buildCommit: null,
      buildVersion: "0.0.0-test",
      exitCode: 30,
      issues: [{ issue: 345, status: "handoff", stateFile: "/dev/null", exitCode: 30 }],
      error: { code: "driver-wedged", message: "the run produced no result (wedge)" },
    });
    const code = await superviseWork({
      repoRoot,
      issues: [345],
      json: true,
      command: [
        bun,
        "-e",
        "process.stdout.write(process.argv[process.argv.length - 1] + String.fromCharCode(10)); process.exit(3)",
        doc,
      ],
      write: (s) => {
        out += s;
      },
    });
    const parsed = JSON.parse(out.trim()) as {
      exitCode?: number;
      error?: { code?: string };
    };
    assert(
      code === 30 && parsed.exitCode === 30 && parsed.error?.code === "driver-wedged",
      "a complete result document survives the child's non-zero exit (no crash overwrite)",
      { code, out },
    );
    assert(out === `${doc}\n`, "the child's document is forwarded verbatim, not re-projected", out);
  }

  // ── #1863 AC5 the other way: output that is not a document still crashes.
  {
    let out = "";
    const code = await superviseWork({
      repoRoot,
      issues: [345],
      json: true,
      command: [
        bun,
        "-e",
        "process.stdout.write(process.argv[process.argv.length - 1]); process.exit(1)",
        "a partial line that is not a document",
      ],
      write: (s) => {
        out += s;
      },
    });
    const lines = out.trim().split("\n");
    const crash = JSON.parse(lines[0] ?? "{}");
    assert(
      code === 30 && crash.error?.code === "crash",
      "a child that printed only garbage still gets the crash projection",
      { code, out },
    );
    assert(lines.length === 1, "and the garbage is not passed through alongside it", lines.length);
  }

  // ── #1863 adversarial round: a child that PRINTS a healthy document and is
  // then killed is a crash, not the document. A process that was SIGKILLed
  // cannot vouch for what it wrote, and reporting exit 0 / `merged` for a
  // killed runner is the lie #1591 exists to prevent. The docs
  // (headless.md, troubleshooting.md) promise crash + the signal.
  {
    let out = "";
    const doc = JSON.stringify({
      schemaVersion: RESULT_SCHEMA_VERSION,
      exitCode: 0,
      issues: [{ issue: 345, status: "merged", stateFile: "/dev/null", exitCode: 0 }],
    });
    const code = await superviseWork({
      repoRoot,
      issues: [345],
      json: true,
      command: [
        bun,
        "-e",
        "process.stdout.write(process.argv[process.argv.length - 1] + String.fromCharCode(10)); process.kill(process.pid, 'SIGKILL')",
        doc,
      ],
      write: (s) => {
        out += s;
      },
    });
    const lines = out.trim().split("\n");
    const crash = JSON.parse(lines[0] ?? "{}");
    assert(
      code === 30 && crash.exitCode === 30 && crash.error?.code === "crash",
      "a child killed by a signal after printing a valid exit-0 document is a crash, not a pass",
      { code, out },
    );
    assert(
      /SIGKILL/.test(crash.error?.message ?? ""),
      "and the crash names the signal it died by",
      crash.error,
    );
    assert(
      lines.length === 1 && !(out.includes('"status":"merged"') && out.includes('"error"')),
      "the killed child's own document is not forwarded alongside the crash",
      out,
    );
  }

  // ── #1863 adversarial round: only the document LINE reaches the host, so a
  // child that printed stray bytes first still yields exactly one JSON document.
  {
    let out = "";
    const doc = JSON.stringify({ schemaVersion: RESULT_SCHEMA_VERSION, exitCode: 10, issues: [] });
    const code = await superviseWork({
      repoRoot,
      issues: [345],
      json: true,
      command: [
        bun,
        "-e",
        "process.stdout.write('warning: stray bytes' + String.fromCharCode(10) + process.argv[process.argv.length - 1] + String.fromCharCode(10)); process.exit(10)",
        doc,
      ],
      write: (s) => {
        out += s;
      },
    });
    const lines = out.trim().split("\n");
    assert(
      code === 10 && lines.length === 1 && lines[0] === JSON.stringify(JSON.parse(doc)),
      "in --json mode stray bytes ahead of the document are not forwarded — stdout carries one document",
      { code, out },
    );
  }

  // ── #1863 adversarial round: an exitCode outside the published set is not a
  // result, so the child cannot make the supervisor report a code the CLI never
  // publishes (Infinity, a float, a negative, or an unknown number).
  {
    const stray = [7, -1, 1.5, 999, "0"].map((v) => JSON.stringify(v));
    for (const raw of stray) {
      let out = "";
      const code = await superviseWork({
        repoRoot,
        issues: [345],
        json: true,
        command: [
          bun,
          "-e",
          "process.stdout.write(process.argv[process.argv.length - 1] + String.fromCharCode(10)); process.exit(0)",
          `{"schemaVersion":${RESULT_SCHEMA_VERSION},"exitCode":${raw},"issues":[]}`,
        ],
        write: (s) => {
          out += s;
        },
      });
      const doc = JSON.parse(out.trim().split("\n")[0] ?? "{}");
      assert(
        code === 30 && doc.error?.code === "crash",
        `an out-of-set exitCode ${raw} is garbage, not a result`,
        { code, out },
      );
    }
    // Every published code still passes, so the gate above is not over-tight.
    for (const published of Object.values(EXIT)) {
      const doc = JSON.stringify({
        schemaVersion: RESULT_SCHEMA_VERSION,
        exitCode: published,
        issues: [],
      });
      const parsed = parseResultDocument(`${doc}\n`);
      assert(
        parsed?.exitCode === published,
        `the published exit code ${published} is accepted`,
        parsed,
      );
    }
  }

  // ── a child that aborts without a result.
  {
    let out = "";
    const code = await superviseWork({
      repoRoot,
      issues: [345, 346],
      json: true,
      command: [bun, "-e", "process.abort()"],
      write: (s) => {
        out += s;
      },
    });
    const lines = out.trim().split("\n");
    const doc = JSON.parse(lines[0] ?? "{}");
    assert(code === 30 && doc.exitCode === 30, "an aborted runner exits 30", { code, doc });
    assert(lines.length === 1, "exactly one JSON document on stdout", lines.length);
    assert(
      doc.error?.code === "crash" && /SIGABRT/.test(doc.error?.message ?? ""),
      "error.code crash names the signal",
      doc.error,
    );
    const [a, b] = doc.issues ?? [];
    assert(
      a?.issue === 345 && a.status === "not-started" && a.exitCode === 30 &&
        a.failure?.kind === "crashed",
      "an issue with a state file is projected from it",
      a,
    );
    assert(
      b?.issue === 346 && b.status === "not-started" && b.exitCode === 30,
      "an issue with no state file is not-started",
      b,
    );
    assert(
      typeof doc.schemaVersion === "number" && doc.resources?.limits !== undefined,
      "the document carries the schema version and resources",
    );
  }

  // ── without --json.
  {
    let out = "";
    await superviseWork({
      repoRoot,
      issues: [345],
      json: false,
      command: [bun, "-e", "process.exit(3)"],
      write: (s) => {
        out += s;
      },
    });
    assert(
      out.startsWith("pi-rukas-headless: #345 not-started (exit 30)") &&
        out.includes("exited 3 without a result") &&
        docs(out).length === 0,
      "the plain summary names each issue and how the runner ended, with no document on a crash",
      out,
    );
  }

  // ── SIGTERM is forwarded to the child, which ends with its own code.
  // #1863 — the child now announces itself with a complete result document, so
  // the supervisor forwards those bytes and returns the code the document
  // carries. A bare signal exit (no document) is the crash path the block after
  // this one covers, so this case cannot tell "the child kept its code" apart
  // from "the supervisor defaulted to 30" without a document in the stream.
  {
    let out = "";
    // #2950 — the child answers with a code from the PUBLISHED set (21 left it
    // with the classic driver, and an out-of-contract code is not forwarded).
    const child = [
      "process.on('SIGTERM', () => {",
      `  process.stdout.write(JSON.stringify({ schemaVersion: ${RESULT_SCHEMA_VERSION}, exitCode: 10, issues: [] }));`,
      "  process.exit(10);",
      "});",
      "process.stdout.write('');",
      "setTimeout(() => {}, 10_000);",
    ].join("");
    const run = superviseWork({
      repoRoot,
      issues: [345],
      json: false,
      command: [bun, "-e", child],
      write: (s) => {
        out += s;
      },
    });
    await new Promise((r) => setTimeout(r, 500));
    process.kill(process.pid, "SIGTERM");
    const code = await run;
    assert(
      code === 10 && out.trim().includes('"exitCode":10'),
      "SIGTERM reaches the child, which keeps its own exit code",
      { code, out },
    );
  }

  // ── cli.ts wiring.
  {
    const cli = readFileSync(path.join(import.meta.dirname, "../src/headless/cli.ts"), "utf8");
    // bbd5fd2c removed the env exclusion from the ENTRY-POINT guard: the
    // supervised child is the process that owns the run, so it must call
    // `main()` — skipping it left stdout empty and the supervisor could only
    // project `crash` (#1866). The guard is argv-only now (`invokedDirectly`
    // tests `process.argv[1]` alone), and the re-spawn refusal inside `main()`
    // 's supervise arm is what keeps the run to one document. An assertion
    // that still looked for the deleted env test would be asserting a shape
    // this branch deliberately does not have.
    assert(
      /const invokedDirectly = process\.argv\[1\]\?\.endsWith\("cli\.ts"\) === true;/.test(cli),
      "cli.ts's direct-invocation guard is argv-only",
      cli.match(/const invokedDirectly =[^\n]*/)?.[0],
    );
    // #2837 moved the supervised composition out of `main()` into the verb's own
    // composition; #2950 deleted the classic one, so `lean-run.ts` is the only
    // supervised work composition left. The entry-point guard itself is
    // argv-only, so the composition is asserted where it now lives.
    const leanRun = readFileSync(
      path.join(import.meta.dirname, "../src/headless/lean-run.ts"),
      "utf8",
    );
    assert(
      leanRun.includes("superviseWork(") &&
        !/if \(process\.env\[SUPERVISED_ENV\] !== "1"\)/.test(leanRun),
      "no SUPERVISED_ENV exclusion anywhere near the entry-point guard",
    );
    assert(SUPERVISED_ENV === "PI_ENSEMBLE_HEADLESS_SUPERVISED", "the documented env name");
    // The rig's `spawnChild` seam stays @internal. Both shipped compositions build
    // their invocation by spreading the tier's own argument, so if either carried
    // `spawnChild` the tier would reap a child a caller chose instead of the one it
    // spawns — the property the rig exists to prove. Nothing but a test may pass it.
    const superviseSrc = readFileSync(
      path.join(import.meta.dirname, "../src/headless/supervise.ts"),
      "utf8",
    );
    assert(
      /\/\*\*\n[^]*@internal Test-only\. Starts the child[^]*\*\/\n  spawnChild\?:/.test(
        superviseSrc,
      ) &&
        !superviseSrc.slice(superviseSrc.indexOf("export async function superviseWork")).includes("process.env["),
      "spawnChild is an @internal test seam and nothing in the tier decides it from the environment",
    );
    // #2950 deleted the classic composition; `lean-run.ts` is the only shipped
    // one, and it must not reach the rig's seam either.
    assert(
      !/spawnChild/.test(
        readFileSync(path.join(import.meta.dirname, "../src/headless/lean-run.ts"), "utf8"),
      ),
      "the shipped composition passes no spawnChild — the seam is unreachable from the CLI",
    );
  }

  // ── producer ↔ consumer (#1866 lens round 2). `formatResultDocument` is the
  // only thing that writes the text-mode stream and `parseResultLine` /
  // `proseLinesBefore` are the only things that read it. Each side used to hold
  // its own copy of the two prose prefixes, so a rename on either side made the
  // supervisor drop the summary it is required to forward — or accept a line it
  // should not have. One round trip through the real producer and the real
  // consumer is what makes them one contract.
  {
    const run: RunOutcome = {
      exitCode: 10,
      results: [{ issue: 345, status: "merged", stateFile: "/dev/null", exitCode: 10 }],
      error: { code: "cap-hit", message: "stopped at a cap" },
    };
    const out = formatResultDocument(run, false);
    const lines = out.split("\n");
    const answered = parseResultLine(out);
    const found = docs(out).length;
    assert(
      lines[0] === `${SUMMARY_PREFIX} #345 merged (exit 10)` &&
        lines[1] === `${ERROR_PREFIX} cap-hit — stopped at a cap`,
      "the producer writes both prose lines with the constants the consumer reads",
      out,
    );
    assert(
      answered !== undefined &&
        proseLinesBefore(lines, answered.index) ===
          `${SUMMARY_PREFIX} #345 merged (exit 10)\n${ERROR_PREFIX} cap-hit — stopped at a cap\n` &&
        found === 1,
      "the consumer keeps both prose lines and finds exactly one document",
      { answered, forwarded: proseLinesBefore(lines, answered?.index ?? -1), found },
    );
  }
} finally {
  rmSync(repoRoot, { recursive: true, force: true });
}

process.exit(exit);
