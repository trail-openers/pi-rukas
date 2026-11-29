#!/usr/bin/env bun
/**
 * Issue #2719 AC3 — judged on the DIRECTORY, not on the call. After each arm the
 * directory holds none of the GENERATED names, and the proof is not "the directory is
 * empty" alone: AC3's sentence is "that `removeGenerated` ran is no evidence — it
 * swallows its own failure", and the only way to show a test heard that is to make
 * `removeGenerated` the thing under test.
 *
 * So this file does two things:
 *
 *   1. It makes `removeGenerated` LIE. The names are chattr +i'd — `force: true` cannot
 *      defeat it, the unlink returns EPERM, and the harness' `try/catch` (whose comment
 *      reads "a leftover generated fixture is re-written by the next run") swallows it.
 *      The call then returns normally and the files are still on disk. A test that
 *      asserted "removeGenerated ran, so the case cleaned up" is green right here; the
 *      assertion below is red, because it asks the directory.
 *
 *   2. It runs the arms, and for each one asks the directory rather than trusting the
 *      `finally`/cleanup the case would have run.
 *
 * The immutable attribute is a per-file filesystem property, so this needs a
 * filesystem that supports it (the check-and-skip below is deliberate: a host without
 * `chattr` is not evidence about the harness, so the case is named rather than silently
 * passed).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { GENERATED, HERE, mkdtempDirSync, writeGenerated } from "./lib/verify-loop-timing-harness.ts";
import { assert, exit } from "./lib/assert-rig.ts";

const FIXTURES = path.join(HERE, "fixtures", "verify-loop");
const SCRATCH = mkdtempDirSync(path.join(tmpdir(), "pi-2719-ac3-"));

function generated(): string[] {
  return readdirSync(FIXTURES).filter((f) => f.startsWith("generated-timing-"));
}

/** Make a file immutable, or report that this host will not do it. `chattr +i` makes
 * even `rmSync(p, {force: true})` fail with EPERM, which is the state AC3 names. */
function makeImmutable(p: string): boolean {
  const r = spawnSync("chattr", ["+i", p], { encoding: "utf8" });
  return r.status === 0;
}
function clearImmutable(p: string): void {
  spawnSync("chattr", ["-i", p], { encoding: "utf8" });
}

// ---- 1. `removeGenerated` cannot be trusted as evidence, demonstrated on the seam.
{
  const name = GENERATED.many[0] as string;
  const p = writeGenerated(name, 10);
  const locked = makeImmutable(p);
  if (!locked) {
    console.log("(AC3 swallowed-failure case skipped: this host's chattr +i did not take)");
  } else {
    try {
      // Through the harness' own verb, in a child, exactly as a case's `finally` calls
      // it. The child reports that the call RETURNED — which is all a caller can see.
      const r = spawnSync("bun", ["-e", `
        const H = await import(${JSON.stringify(path.join(HERE, "lib", "verify-loop-timing-harness.ts"))});
        H.removeGenerated(${JSON.stringify(p)});
        console.log("returned");
      `], { cwd: HERE, encoding: "utf8", timeout: 60_000 });
      assert(
        r.status === 0 && (r.stdout || "").includes("returned"),
        `AC3: removeGenerated returned without error on a file it could not delete (status ${r.status}, stderr ${JSON.stringify((r.stderr || "").slice(0, 120))}) — the precondition that makes the assertion below the only real evidence`,
      );
      assert(
        !existsSync(p),
        `AC3: the directory, not the call — ${name} is absent after removeGenerated returned (still present: the swallowed EPERM AC3 says a test must not be able to mistake for cleanup)`,
      );
    } finally {
      clearImmutable(p);
      // The parent undoes what it planted. `rmSync` is imported here rather than reached
      // through `require`: bun gives an ES module no `require` binding, so the earlier
      // `require("node:fs")` in this `finally` threw and left the file in the tracked
      // directory — the very leak this ticket is about.
      try {
        rmSync(p, { force: true });
      } catch {
        /* left for the guard test's out-of-band sweep, which is AC2's own subject */
      }
    }
  }
}

// ---- 2. Each arm is judged by the directory it leaves, never by its cleanup.
for (const arm of ["clean", "throw"] as const) {
  const body =
    arm === "clean"
      ? `H.writeGenerated(${JSON.stringify(GENERATED.many[1])}, 10);\nprocess.exit(0);`
      : `H.writeGenerated(${JSON.stringify(GENERATED.many[1])}, 10);\nthrow new Error("mid-case throw");`;
  const file = path.join(SCRATCH, `arm-${arm}.ts`);
  writeFileSync(file, `const H = await import(${JSON.stringify(path.join(HERE, "lib", "verify-loop-timing-harness.ts"))});\n${body}\n`);
  const r = spawnSync("bun", [file], { cwd: HERE, encoding: "utf8", timeout: 60_000 });
  // The arm's own witness: it really wrote the name, so the directory assertion below
  // cannot be satisfied by a case that ran nothing. Read from the child's stderr for the
  // throw arm and from the file's presence for the clean one — before this process can
  // have removed anything.
  const wrote = arm === "clean" ? r.status === 0 : (r.stderr || "").includes("mid-case throw");
  assert(wrote, `AC3 ${arm} arm: the child reached the point where its fixture existed (status ${r.status}, stderr ${JSON.stringify((r.stderr || "").slice(0, 100))})`);
  assert(
    generated().length === 0,
    `AC3 ${arm} arm: the directory holds none of the GENERATED names once the process has ended (left ${JSON.stringify(generated())})`,
  );
}

// Name the file on the failing path: the smoke pool's digest tail keeps `✗`-containing
// lines (lib/verify-report.sh), so a red run is attributable to this file.
if (exit !== 0) console.log(`✗ ${import.meta.filename.replace(/^.*\//, "")}: see the ✗ rows above`);
process.exit(exit);
