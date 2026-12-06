#!/usr/bin/env bun
/**
 * Issue #2449 (epic #2424 item 3) / #2813 — the ceiling's own half is a SEPARATE source
 * file, and a run whose copied install is missing it must stop with 2 and name the file.
 * Split from test-verify-timing-ceiling-channels.ts for #2813: the three copied-lib boots
 * were a third of that file's wall clock against its timing ceiling, and the case is a
 * seam of its own — it is the only channel case that runs a COPIED lib rather than the
 * shipped one.
 *
 * What is pinned:
 *
 *   The ceiling is split into its own half so the record's file stays under the size
 *   cap, and a split is only safe while BOTH halves arrive. Nothing enforced that.
 *   `verify-pool.sh` hard-checks the five RECORD names, but not the ceiling's own, and
 *   `timing_ceiling_offenders` is the one name whose absence is silent: the loop calls
 *   it in a `while … done < <(…)` and a missing function there yields no rows, so a
 *   run with the knob ON, a file past the bound and no ceiling half printed no `CEILING:`
 *   line, named no offender and EXITED 0. The ratchet off while every knob said it was
 *   on — the one verdict a reader cannot tell apart from a run with nothing over the
 *   bound, which is worse than a crash. The cases below are the pre-fix behaviour
 *   measured (status 0), and the fix: the source now checks the two ceiling names it
 *   depends on and stops with 2 naming the file. Measured on a COPIED lib dir with the
 *   half deleted — a real broken install, and the only shape where a missing file is the
 *   whole input.
 *
 *   The copy is the files the loop actually sources, not the whole `lib/` directory:
 *   `verify-loop.sh` and every half it and its children dot-source, each resolved
 *   through `BASH_SOURCE` and so still found in the copy (`sourcedHalves` reads them out
 *   of the files, so the roster cannot drift from the tree). The rest of `lib/` is other
 *   tests' harnesses — no source reaches them, and copying them only made the case pay
 *   for files it never reads.
 *
 *   This roster is a contract with `verify-loop.sh`, not a convenience list: when the
 *   loop gains a sourced half, a copy that omits it dies at the source line with "No such
 *   file or directory" and every case below reports the wrong failure. The loop's own
 *   refusal to run without `forge_violations_for` is what turns that omission into a loud
 *   stop rather than a silently unforge-isolated run.
 *
 * Why the two broken arms need no slow fixture and the canary does. The deleted and
 * emptied arms assert the STOP: exit 2, the missing half named, and no verdict channel at
 * all. That stop happens when `verify-timing.sh` is sourced, before a single test is
 * collected, so whatever the test under it slept is not what the assertion reads — and
 * the loop still has to run its fast path to reach the source line, which is what the
 * single passing fixture here is for. The canary is the opposite arm: its claim is a
 * CEILING row, and a row only exists if a file actually sat past the bound, so it keeps
 * the 2 s fixture against a 1 s ceiling. Never sub-second — a 0.5 s fixture's `TIME` row
 * rounds down onto the bound and the arm passes on nothing.
 *
 * The canary is also the witness that this is not a broken copy script: the SAME copy,
 * with the half intact, runs the real armed loop and fails it on the clock. Without it the
 * two reds below would be consistent with a copy that never runs at all — the vacuous
 * green this suite treats as the worst answer.
 */
import { spawnSync } from "node:child_process";
import { cpSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import { sourcedHalves } from "./lib/forge-isolation-harness.ts";
import {
  GENERATED,
  LIB,
  REPO,
  ceilingLines,
  env,
  mkdtempDirSync,
  removeGenerated,
  writeGenerated,
} from "./lib/verify-loop-timing-harness.ts";

const LOOP_HALVES = sourcedHalves();
const CEILING_HALF = "verify-timing-ceiling.sh";

/** A copy of exactly the files the loop sources, with the ceiling half mutated. */
const mkCopy = (mutate: (ceil: string) => void): string => {
  const dir = mkdtempDirSync(path.join(tmpdir(), "pi-2813-half-"));
  const lib = path.join(dir, "lib");
  for (const half of LOOP_HALVES) {
    cpSync(path.join(LIB, half), path.join(lib, half));
  }
  mutate(path.join(lib, CEILING_HALF));
  return dir;
};

/** One run of the copied loop over `files`, in the armed shape this case is about: the
 * knob on, so a silent ratchet is a run that SHOULD have failed and did not. */
const runCopied = (dir: string, files: string[]) =>
  spawnSync("bash", [path.join(dir, "lib", "verify-loop.sh"), ...files], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 240_000,
    env: env({
      PI_ENSEMBLE_VERIFY_TIMING_CEILING_S: "1",
      PI_ENSEMBLE_VERIFY_TEST_JOBS: "1",
    }),
  });

// ─────────────────────────────────────────────────────────────────────────
// The two broken installs: a real copy script that produced no run at all, and
// the twin a file-exists check would sail past.
{
  const fast = writeGenerated(GENERATED.halfFast, 10);
  const broken: [string, (ceil: string) => void][] = [
    ["deleted", (ceil) => rmSync(ceil)],
    // The twin that a file-exists check would sail past: the half is THERE, it just
    // defines nothing (a truncated copy, a botched merge), so the check has to be about
    // the names, not the path.
    ["emptied", (ceil) => writeFileSync(ceil, "# defines nothing\n")],
  ];
  try {
    for (const [state, mutate] of broken) {
      const dir = mkCopy(mutate);
      try {
        const r = runCopied(dir, [fast]);
        const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
        assert(
          r.status === 2 && out.includes(CEILING_HALF) && /did not define/.test(out),
          `case 13: a copied lib whose ceiling half is ${state} stops the run with 2 and names the file (status ${r.status}, stderr ${JSON.stringify((r.stderr ?? "").slice(0, 140))})`,
        );
        // The pre-fix shape this closes: with the half missing the loop produced NO
        // verdict channel at all — no `CEILING:` line and no `FAILED:` marker — so the run
        // was green on a file sitting past its bound. Asserting the absence here pins that
        // the stop is what saved the verdict, not that the fixture happened to be fast.
        assert(
          !/CEILING:/.test(out) && !/FAILED:/.test(out),
          `case 13: the broken install produced no verdict at all — no CEILING line, no FAILED marker (status ${r.status})`,
        );
      } finally {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          /* a leftover scratch dir is reaped with TMPDIR */
        }
      }
    }
  } finally {
    removeGenerated(fast);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// The canary: the same copy, unmutated, armed, over a file that IS over the bound.
{
  // 2 s against a 1 s ceiling is 2× the bound — far enough that the whole-second clock
  // cannot round it down onto the bound, and short enough that this arm pays two seconds
  // rather than eight. The fixture is generated rather than the committed
  // `fixture-ceiling-over.ts` because the copied lib reads the shipped fixtures directory
  // and the offline suite runs test files in parallel: a name only this file writes.
  const slow = writeGenerated(GENERATED.halfSlow, 2000);
  const intact = mkCopy(() => {});
  try {
    const r = runCopied(intact, [slow]);
    assert(
      r.status === 1 && ceilingLines(r.stderr).length === 1,
      `case 13 canary: the same copied lib WITH its ceiling half armed the ratchet and failed the run (status ${r.status}, ceiling lines ${JSON.stringify(ceilingLines(r.stderr))})`,
    );
  } finally {
    removeGenerated(slow);
    try {
      rmSync(intact, { recursive: true, force: true });
    } catch {
      /* a leftover scratch dir is reaped with TMPDIR */
    }
  }
}

process.exit(exit);
