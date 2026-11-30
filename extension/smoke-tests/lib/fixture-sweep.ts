/**
 * fixture-sweep — the OWNERSHIP half of the generated timing fixtures.
 *
 * `verify-loop-timing-harness.ts` writes fixtures into
 * `smoke-tests/fixtures/verify-loop/`, a TRACKED directory with no ignore entry, and
 * its caller-facing cleanup (`removeGenerated`) swallows its own failure. A case that
 * never reaches that call — a throw between the write and the `finally`, or
 * `harnessFatal` exiting from inside `writeGenerated` itself — therefore abandoned its
 * input in the repository. Nothing swept the directory out of band either, so the
 * leftovers were invisible until someone committed them.
 *
 * So the harness OWNS what it wrote: every path `writeGenerated` creates is recorded
 * here, and this module removes the record when the process ends.
 *
 * THE ROUTES, stated honestly. The hooks are `exit` plus `once` `SIGINT`/`SIGTERM`, so
 * a clean end, an uncaught throw, a `process.exit` from anywhere (including
 * `harnessFatal`), and the watchdog's SIGTERM all sweep. A **SIGKILL leaks** — no
 * in-process hook runs for it, and no test here claims otherwise. `lib/verify-kill.sh`
 * SIGKILLs every collected pid after its 2 s grace, so the leak route is real and the
 * backstop is the out-of-band sweep the guard test runs in a DIFFERENT process, at the
 * top of its own run: `test-AC2-fixture-sweep-out-of-band.ts` deletes the `GENERATED`
 * names by hand (never by a prefix glob) and
 * `test-AC2-fixture-sweep-default-route.ts` asks that guard for the cleanup.
 *
 * SWEEP WHAT WE WROTE, NEVER A GLOB. The directory holds 24 committed files, of which 23
 * match the `fixture-*`/`allpass-*` prefix the verify-loop tests count (`interrupt-min.sh`
 * is tracked too but matches neither prefix, so that count does not cover it), and each of
 * those tests names a subset of them. A prefix sweep would delete a sibling test's input
 * mid-run (the pool runs test files in parallel). Ownership is the only safe selector, so
 * the sweep deletes the recorded paths and nothing else.
 *
 * The list is process-local by design: a child the harness spawns writes its own
 * fixtures and reaps its own record, which is what makes the AC1 arms observable from
 * the parent.
 *
 * Lives in lib/ beside the harness for two reasons. The owner must be importable by a
 * SEPARATE process — `lib/sigterm-fixture-child-2719.ts` registers the real shipped
 * sweep, so what the SIGTERM arm proves is the route production uses rather than a copy
 * of it — and the harness is 459 lines at base against the §12 500-line cap, which the
 * sweep and its registry would not fit inside. Callers import `trackGenerated` from
 * this module directly; the harness imports it and does not re-export it.
 */
import { rmSync } from "node:fs";

/** Every path this process handed out from `writeGenerated`, in write order. */
const made: string[] = [];
let hooked = false;

/** Remove every recorded path. Never throws: it runs on `exit`.
 *
 * DRAIN FIRST (`splice(0)`) and only then delete, following
 * `lib/decision-fixtures.ts`: a loop that indexed the list while deleting left every
 * not-yet-reached path behind when one `rmSync` threw, so a single hostile fixture
 * became a leak of everything else. Draining up front makes each removal independent,
 * and each is best-effort on top of that — a file that cannot go must not change the
 * exit code, and the out-of-band sweep is the backstop for it. */
export function sweepGenerated(): void {
  for (const p of made.splice(0)) {
    try {
      rmSync(p, { force: true });
    } catch {
      /* a leftover generated fixture is re-written by the next run, and named by the
         out-of-band sweep's directory judgement */
    }
  }
}

/** The signal handlers exit explicitly, as `trackedTempDir` does: a handler that only
 * swept would leave the process running with nothing holding it, and a SIGTERM that
 * does not end the run is the pool's watchdog paying for a second grace. 130 and 143
 * are the shell-conventional 128+2 and 128+15, so the run still reads as signalled. */
const onSigterm = (): void => {
  sweepGenerated();
  process.exit(143);
};
const onSigint = (): void => {
  sweepGenerated();
  process.exit(130);
};

/** Record a path the harness just created, and install the process hooks.
 *
 * The hook is registered on the FIRST write rather than at module load because that is
 * the earliest point at which there is anything to sweep — and it is still BEFORE the
 * first write returns, which is what covers `harnessFatal`: it is called from inside
 * `writeGenerated` after a `writeFileSync` has already landed a file (a partial write,
 * or a failure on the second fixture), and it calls `process.exit(1)`, which runs the
 * `exit` hook. */
export function trackGenerated(p: string): void {
  made.push(p);
  if (!hooked) {
    hooked = true;
    process.on("exit", sweepGenerated);
    process.once("SIGINT", onSigint);
    process.once("SIGTERM", onSigterm);
  }
}
