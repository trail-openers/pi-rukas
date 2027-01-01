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
import { assert, exit } from "./lib/assert-rig.ts";
import { HERE, mkdtempDirSync, writeGenerated, GENERATED } from "./lib/verify-loop-timing-harness.ts";

const FIXTURES = path.join(HERE, "fixtures", "verify-loop");
const SCRATCH = mkdtempDirSync(path.join(tmpdir(), "pi-2719-ac3-"));

/** Every generated name this FILE writes carries this tag, and the pool runs test files
 * in parallel. A sibling case that wrote one of the shared `GENERATED` names between this
 * process's write and its arm child's exit would otherwise be counted as a leak this arm
 * caused — and a fixed scratch name is a file two tests plant, judge and delete over each
 * other. The tag is the one criterion that is safe to match on when cleaning up: a name
 * this file owns and nothing else writes. The names still satisfy the loop's own
 * acceptance rules (`generated-timing-` prefix, `.ts`) — see AC6 for what those pin. */
const TAG = `${process.pid}-2719ac3`;
const NAMES = {
  locked: `generated-timing-locked-${TAG}.ts`,
  arm: `generated-timing-arm-${TAG}.ts`,
};

function generated(): string[] {
  return readdirSync(FIXTURES).filter((f) => f.startsWith("generated-timing-"));
}

/** What this file judges: the directory with the names another pool job owns set aside.
 * The timing tests write and sweep their own fixtures while the pool runs this file, so a
 * "the sweep left nothing" row that counted their in-flight files would be a judgement
 * about a job this file has nothing to do with — and a name carrying one of this
 * concern's own scratch tags is what an earlier arm of THIS file left. Neither is
 * evidence about the arm under test. A name carrying neither is an unattributed leftover
 * and still reddens the row, which is what the ticket is about. */
function judged(): string[] {
  const ownedByConcern = /-2719ac[123](?:-|\.ts$)/;
  return generated().filter((f) => {
    // This process's own names stay in the judgement even when the tag ends at `.ts`.
    // Only a different process's tagged name is set aside.
    if (f.includes(TAG)) return true;
    return !ownedByConcern.test(f) && !HARNESS_NAMES.has(f);
  });
}

/** The names the timing harness owns — the set the concurrent timing tests are writing
 * and sweeping while this file asks the directory whether it is clean. */
const HARNESS_NAMES = new Set<string>([
  GENERATED.slow6,
  GENERATED.slow2,
  GENERATED.slow1,
  GENERATED.channelsSlow,
  ...GENERATED.many,
  ...GENERATED.tie,
  ...GENERATED.channelsMany,
  GENERATED.halfFast,
  GENERATED.halfSlow,
  GENERATED.additiveSlow,
  ...GENERATED.readMany,
  GENERATED.listSlow,
]);

// Regression: a terminal-tag name owned by THIS process is evidence, not a sibling's
// scratch. In particular, NAMES.arm ends in `-2719ac3.ts`, not `-2719ac3-`.
{
  const p = writeGenerated(NAMES.arm, 10);
  assert(
    judged().includes(NAMES.arm),
    `AC3 regression: this process's own terminal-tag leftover remains visible to the directory judgement (${NAMES.arm})`,
  );
  rmSync(p, { force: true });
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
  const name = NAMES.locked;
  const p = writeGenerated(name, 10);
  const locked = makeImmutable(p);
  if (!locked) {
    // A skip must be distinguishable from a pass, and it must reach the reader who
    // decides whether the run was adequate. `assert()` prints `✓` for truthy, so a
    // "this arm did not run" row written through it is read as a pass by the eye and by
    // the pool's filter: `lib/verify-report.sh` keeps `✗`-anchored lines in the digest and
    // in the #827 tail, so a `✓` row reaches neither and an unjudged host would be
    // indistinguishable from a passing one. It goes to stderr with the `✗` anchor the
    // reporter keeps — a WARN row in shape (the arm is not being failed on a host that
    // cannot support it, which would punish the runner for its kernel), visible where a
    // verdict is read. What WAS judged is said, so the row is a report and not a shrug.
    console.error(
      `✗ AC3 WARN: this host's \`chattr +i\` did not take, so the swallowed-EPERM arm was NOT judged — the two directory-judged arms below ran and nothing else in this file covers that route. Run this file on a host with CAP_LINUX_IMMUTABLE (chattr needs it) to see the ${name} row go red on a deletion that \`removeGenerated\` swallows.`,
    );
  } else {
    try {
      // Through the harness' own verb, in a child, exactly as a case's `finally` calls
      // it. The child reports that the call RETURNED — which is all a caller can see.
      const r = spawnSync(
        "bun",
        [
          "-e",
          `
        const H = await import(${JSON.stringify(path.join(HERE, "lib", "verify-loop-timing-harness.ts"))});
        H.removeGenerated(${JSON.stringify(p)});
        console.log("returned");
      `,
        ],
        { cwd: HERE, encoding: "utf8", timeout: 60_000 },
      );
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
      try {
        rmSync(p, { force: true });
      } catch {
        /* left for the guard test's out-of-band sweep, which is AC2's own subject */
      }
    }
  }
}

// ---- 3. Whatever the arms and the swallowed-failure demo left, this file removes before
// it returns: a test must not dirty the tree it is judging. Matched on the `-2719ac3-`
// tag every name above carries, so nothing this file did not create can be reached — the
// committed fixtures and a sibling test's own inputs are outside the match.
for (const f of readdirSync(FIXTURES)) {
  if (f.startsWith("generated-timing-") && f.includes(TAG)) {
    try {
      rmSync(path.join(FIXTURES, f), { force: true });
    } catch {
      /* named by the assertion below if it survives */
    }
  }
}
{
  const owned = judged();
  assert(
    owned.length === 0,
    `AC3: this file returns with its own generated-timing-* scratch removed from the directory it judges (left ${JSON.stringify(owned)})`,
  );
}

// ---- 2. Each arm is judged by the directory it leaves, never by its cleanup.
for (const arm of ["clean", "throw"] as const) {
  const name = NAMES.arm;
  const body =
    arm === "clean"
      ? `H.writeGenerated(${JSON.stringify(name)}, 10);\nprocess.exit(0);`
      : `H.writeGenerated(${JSON.stringify(name)}, 10);\nthrow new Error("mid-case throw");`;
  const file = path.join(SCRATCH, `arm-${arm}.ts`);
  writeFileSync(
    file,
    `const H = await import(${JSON.stringify(path.join(HERE, "lib", "verify-loop-timing-harness.ts"))});\n${body}\n`,
  );
  const r = spawnSync("bun", [file], { cwd: HERE, encoding: "utf8", timeout: 60_000 });
  // The arm's own witness: it really wrote the name, so the directory assertion below
  // cannot be satisfied by a case that ran nothing. Read from the child's stderr for the
  // throw arm and from the file's presence for the clean one — before this process can
  // have removed anything.
  const wrote = arm === "clean" ? r.status === 0 : (r.stderr || "").includes("mid-case throw");
  assert(
    wrote,
    `AC3 ${arm} arm: the child reached the point where its fixture existed (status ${r.status}, stderr ${JSON.stringify((r.stderr || "").slice(0, 100))})`,
  );
  assert(
    judged().length === 0,
    `AC3 ${arm} arm: the directory holds none of the GENERATED names once the process has ended (left ${JSON.stringify(judged())})`,
  );
}

// Name the file on the failing path: the smoke pool's digest tail keeps `✗`-containing
// lines (lib/verify-report.sh), so a red run is attributable to this file.
if (exit !== 0) console.log(`✗ ${import.meta.filename.replace(/^.*\//, "")}: see the ✗ rows above`);
process.exit(exit);
