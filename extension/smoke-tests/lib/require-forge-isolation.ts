/**
 * Issue #2787 — the gate a test that spawns the real headless CLI runs behind.
 *
 * `test-headless-supervised-child.ts` starts `bun src/headless/cli.ts work N`
 * and, until this file existed, did it unconditionally. A direct
 * `bun smoke-tests/test-headless-supervised-child.ts` from a shell therefore
 * ran real `/work` cycles against the repository this checkout was cloned
 * from, and its handoff step posted comments on real, public issues — twice,
 * both times by a developer who meant only to "check it works". Nothing about
 * the run needed the real forge, and nothing in the test could see that it was
 * being reached.
 *
 * `lib/verify-forge-isolation.sh` (the loop's half) is the boundary: a refusing
 * `gh`/`glab` on PATH, empty config dirs, no tokens. But it is the boundary only
 * for a child the LOOP started. So this module asks the loop for a signed
 * statement that it armed that boundary — `VERIFY_LOOP_FORGE_ISOLATED=1`, which
 * the isolation half exports only after its shim self-checks passed — and a test
 * that cannot see it stops before it spawns anything. The import of this module
 * is therefore the whole of what a CLI-spawning test must do: there is no
 * option to pass and no argument to forget.
 *
 * Why the marker is not a credential an absent-minded test can mint: it is
 * exported by the isolation half AFTER the shims have been generated, chmod-ed
 * and exercised (`--version` answered, `api user` refused). A loop whose shims
 * could not be verified exports nothing, and every guarded test then refuses to
 * run rather than running unguarded. "Silence is never a pass" points the other
 * way here: the absence of the marker is the failure, and it fails in the
 * direction of the blast radius — a public post.
 *
 * The two ways out, both deliberate:
 *   - the loop, which is how this suite is run by CI, by `.pi/verify-cmd`, and
 *     by any developer following AGENTS.md §1;
 *   - `PI_ENSEMBLE_ALLOW_FORGE_UNISOLATED=1`, which exists so a maintainer can
 *     prove the refusal fires. It is spelled so no one types it by accident and
 *     it is LOUD when set — a refusal that cannot be forced is a claim, and a
 *     gate nobody has seen fail is a gate nobody has.
 *
 * `export const` rather than a function: the gate is a boolean the importing
 * test reads once, and a function invites a call site that ignores the answer.
 */

/** The marker the verify loop's forge-isolation half exports into every test child. */
export const FORGE_ISOLATED_ENV = "VERIFY_LOOP_FORGE_ISOLATED";

/** The maintainer-only acknowledgement that lets a guarded test run without the loop. */
export const UNISOLATED_ACK_ENV = "PI_ENSEMBLE_ALLOW_FORGE_UNISOLATED";

/**
 * True when this process was started by the verify loop with its forge boundary
 * armed — or when the operator explicitly acknowledged that it was not.
 */
export function forgeIsolated(): boolean {
  return (
    process.env[FORGE_ISOLATED_ENV] === "1" || process.env[UNISOLATED_ACK_ENV] === "1"
  );
}

/**
 * Refuse to run, in this process, unless the forge boundary is armed.
 *
 * One line naming the reason, then `process.exit(2)` — before the caller has
 * spawned anything, created a temp dir, or read a repository. `2` because the
 * loop reports a non-zero code as a failure, and a refusal must be a failure:
 * a test that declines to touch the forge and exits 0 is indistinguishable from
 * one that ran and passed, which is the exact shape that let the original
 * comment-posting runs look green.
 */
export function requireForgeIsolation(testName: string): void {
  if (forgeIsolated()) {
    if (process.env[UNISOLATED_ACK_ENV] === "1") {
      process.stderr.write(
        `NOTE: ${testName} is running WITHOUT the verify loop's forge isolation, on ${UNISOLATED_ACK_ENV}=1.\n`,
      );
    }
    return;
  }
  process.stderr.write(
    `REFUSED ${testName}: it spawns the real headless CLI, and this process has no forge isolation ` +
      `(${FORGE_ISOLATED_ENV} is not "1"). Run it through the loop — ` +
      `bash smoke-tests/lib/verify-loop.sh smoke-tests/${testName} — never directly: a direct run ` +
      `executes a real /work cycle against this checkout's remote and its handoff step posts on real ` +
      `issues (#2787). A maintainer proving the refusal needs ${UNISOLATED_ACK_ENV}=1.\n`,
  );
  process.exit(2);
}
