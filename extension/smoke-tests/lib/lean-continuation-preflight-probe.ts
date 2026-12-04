#!/usr/bin/env bun
/**
 * The one child process the guard-companion preflight case in `test-lean-review-fixer-precommit.ts` runs.
 *
 * A missing guard companion has to be a NAMED dispatch failure rather than a resumed child with none
 * of the mode-independent guards, and the only way to assert that honestly is to make the companion
 * genuinely unresolvable while the call runs. `test-adversarial-verdict-reask-spawn-failure.ts`
 * established the shape for an unreachable fs target: the fault is provoked in a SUBPROCESS, so the
 * real `statSync` of the real path fails for the real reason — no `node:fs` mock, whose ESM namespace
 * is read-only under bun and which would report a pass for the wrong reason.
 *
 * This is that subprocess's body, and the fault is provoked by REFUSING the stat rather than by moving
 * the file (#2808). The shape here used to be `mv`: rename the tracked `src/child-guards.ts` aside,
 * make the call, then rename it back. Both of this file's symptoms came from touching a tracked file,
 * and
 * neither could be fixed by doing it more carefully — a test running beside it in the loop's job pool
 * read ENOENT for the whole window, and a probe killed between the two moves left the working copy
 * broken. `installUnstatablePath` answers the preflight's own `statSync` with the ENOENT it would have
 * got while the companion sits untouched on disk: the same proof, no shared state, and no window to be
 * killed inside. `test-smoke-tests-never-move-tracked-src.ts` keeps it that way, and its static rows
 * forbid this file the calls that move or remove a file.
 *
 * The seam is installed at the line that does it, and NOTHING under `src/` nor `node:fs` is imported
 * statically above that line — bun binds a module's `node:fs` calls when that module is evaluated, so a
 * binding taken before the seam was installed would keep calling the real `statSync` and the probe would
 * report a pass with the companion never hidden. Hence the dynamic import of the continuation module and
 * of the fs helpers below, both after the seam.
 *
 * `argv[2]` is the companion path, given rather than imported so the two processes agree on ONE path by
 * construction: the path the fault is installed on is the file the case then checks for, so the probe
 * cannot hide a path the parent never meant to hide.
 *
 * It answers one JSON line on stdout — how many children were spawned, what outcome the caller read,
 * and whether the trace carried the preflight's NAMED error — and nothing else, so the parent can tell
 * "the arm ran" from "the arm did not". The named error is read from the trace rather than from a thrown
 * exception on purpose: the module's own catch turns that throw into an outcome, and it is the outcome
 * plus the name that together say the companion was missing and said so.
 */

import { join } from "node:path";
import { installUnstatablePath } from "./lean-tracked-src-guard-path.ts";

const companion =
  process.argv[2] ?? join(import.meta.dirname, "..", "..", "src", "child-guards.ts");
// The trace is gated on this switch, and the named companion error only exists in the trace — so the
// probe turns it on for itself rather than inheriting whatever the parent test happened to run with.
process.env.PI_ENSEMBLE_DEBUG = "1";

let crashed = false;
let spawned = false;
let ok = true;
let reason: string | undefined;
let preflightNamed = false;
const unstatable = installUnstatablePath({ target: companion });
// The kill arm of `test-smoke-tests-never-move-tracked-src.ts` needs to stop this process AT the refusal,
// the way a timeout or a signal stopped the moving probe inside its window. `stopOn` names a barrier file
// the canary watches; the probe raises it once the seam has witnessed the tree and waits for the canary
// to release it. Both waits are bounded, so a canary that dies cannot hang the probe.
const stopOn = process.env.PI_ENSEMBLE_PREFLIGHT_PROBE_STOP_ON;
let stoppedAtRefusal = false;
try {
  const { mkdtempSync, writeFileSync, readFileSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  if (stopOn !== undefined && stopOn !== "") {
    // The refusal the kill arm waits for is the first `statSync` of the companion, and that call belongs
    // to the module under test — so the probe provokes it here, with the tree still intact, so the seam
    // records its witness. Then the barrier goes up, the canary takes the witness and kills, and only if
    // it does not is the seam re-armed for the call under test below. A probe the canary never reached
    // says so through `stoppedAtRefusal`, and its rows fail rather than passing on tree checks alone.
    const logFile = process.env.PI_ENSEMBLE_TRACKED_SRC_GUARD_PATH_LOG ?? "";
    const witnessed = (): boolean => {
      try {
        return readFileSync(logFile, "utf8").trim() !== "";
      } catch {
        return false;
      }
    };
    const waitUntil = async (until: number, done: () => boolean): Promise<boolean> => {
      while (Date.now() < until && !done()) {
        await new Promise((r) => setTimeout(r, 5));
      }
      return done();
    };
    // Annotated through a local alias rather than an inline `typeof import(…)`: past the line width the
    // formatter reflows a type argument into a call shape, and bun then reads the file as a syntax error.
    type Companion = typeof import("../../src/child-guards.ts");
    const guards = (await import("../../src/child-guards.ts")) as Companion;
    try {
      guards.preflightChildGuards();
    } catch {
      /* the refusal this arm exists to provoke */
    }
    if (await waitUntil(Date.now() + 10_000, witnessed)) {
      writeFileSync(`${stopOn}.ready`, "at the refusal\n");
      await waitUntil(Date.now() + 10_000, () => existsSync(stopOn));
      stoppedAtRefusal = true;
      // Re-arm for the call under test: the canary has just emptied the log to read this witness back.
      unstatable.rearm();
    }
  }
  const dir = mkdtempSync(join(tmpdir(), "lean-preflight-probe-"));
  const transcriptPath = join(dir, "fixer-session.json");
  writeFileSync(transcriptPath, '{"type":"user","message":"the fixer read this"}\n');
  // The trace is the only place the preflight's NAMED error can be seen: the module's own catch turns
  // the throw into an outcome, so an outcome alone cannot tell a named companion failure from any
  // other preparation fault. Captured on this process's stderr, and reported as one boolean.
  const written: string[] = [];
  const writeErr = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((s: string | Uint8Array) => {
    written.push(typeof s === "string" ? s : Buffer.from(s).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;
  try {
    const { spawnDeveloperContinuationChild } = (await import(
      "../../src/developer-session-continuation.ts"
    )) as typeof import("../../src/developer-session-continuation.ts");
    const out: import("../../src/developer-session-continuation.ts").ContinuationOutcome =
      await spawnDeveloperContinuationChild(
        {
          transcriptPath,
          role: "developer",
          cwd: dir,
          writeFence: { root: dir, repo: dir, scratch: dir },
          boundMs: 1_000,
          prompt: "the probe's one prompt",
        },
        {
          // A spawn here would be the defect: the preflight must fail BEFORE the child exists. The
          // parent asserts on this boolean, so a fake that started a child cannot be read as a refusal.
          spawn: (() => {
            spawned = true;
            throw new Error("the probe must never reach a spawn");
          }) as unknown as typeof import("node:child_process").spawn,
        },
      );
    ok = out.ok;
    if (!out.ok) reason = out.reason;
    preflightNamed = written.some(
      (l) => l.includes("child-guards extension unavailable at") && l.includes("run ./install.sh"),
    );
  } finally {
    process.stderr.write = writeErr;
  }
} catch (err) {
  crashed = true;
  reason = err instanceof Error ? err.message : String(err);
} finally {
  unstatable.dispose();
}

process.stdout.write(
  `${JSON.stringify({
    spawned,
    ok,
    reason,
    preflightNamed,
    crashed,
    stoppedAtRefusal,
    seamInstalled: unstatable.markerInstalled(),
  })}\n`,
);
