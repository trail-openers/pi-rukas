/**
 * work-driver-git — shared git helpers for /work driver steps.
 *
 * Leaf module — no dependency on any work-driver-<step>.ts handler.
 * Placed here (not in a step handler) because work-driver-commit.ts
 * already imports runSingleDispatch from work-driver-merged.ts, so
 * putting shared helpers in a step handler would create a merge →
 * verify → merged cycle.
 */

import { execp } from "./exec.ts";
// #1387 — the mainline lookup lives in the neutral leaf `mainline.ts` so the
// review ledger path does not import this module for it. Re-exported so callers
// resolve the symbols from this module.
export { type MainlineResult, detectMainline, resolveMainline } from "./mainline.ts";

/**
 * VerifyExecFn — the shell executor signature used by the outcome-
 * verification gate and mechanized git helpers. Takes a command string
 * (NOT an arg array) because the existing exec-based callers format
 * shell commands directly.
 *
 * SECURITY NOTE: any extension accepting dynamic branch or repo names must
 * NOT interpolate them raw into the shell string. Prefer execFile-style arg
 * arrays (`opts.argv`), as the restore path (#1093) does throughout, with refs
 * validated by restoreRefProblem. JSON.stringify is NOT a safe substitute: it
 * leaves `$` and backtick live inside the double quotes that /bin/sh expands.
 */
export type VerifyExecFn = (
  cmd: string,
  opts?: {
    cwd?: string;
    timeout?: number;
    maxBuffer?: number;
    shell?: string;
    // #1005 — argv form: when present, `cmd` is the executable and `argv`
    // its arguments, run via execFile (no shell re-parse). The coupling
    // merge's rule-3 grep uses this so planner-controlled paths arrive
    // verbatim.
    argv?: string[];
    // #2799 — the develop verify gate and the product-smoke gate ask for a
    // chatty project run to be drained past `maxBuffer` rather than killed for
    // it. Declared here because `execp` satisfies this signature (asserted
    // below); a shell executor that honours `maxBuffer` honours this with it.
    drainOverflow?: boolean;
    // #1095 / #1414 r3 — kill the whole process group on timeout or overflow.
    // Declared here because `execp` satisfies this signature (asserted below)
    // and every executor that honours `argv` routes through the same shared
    // executor, which implements it. Without it a caller cannot ASK for a
    // group kill: the checkpoint's typecheck needs one, because `bun x tsc`
    // spawns a `tsc` grandchild that a plain timeout leaves compiling.
    killGroup?: boolean;
    // Cooperative cancellation without a process-group kill.
    cooperativeSignal?: AbortSignal;
    // The child's environment. The shell form of the verify executor scrubs
    // driver knobs from it (verifyChildEnv); absent, the ambient env.
    env?: NodeJS.ProcessEnv;
  },
) => Promise<{ stdout: string; stderr?: string }>;

// Compile-time seam check: the shared executor must satisfy VerifyExecFn, so an
// argv-aware executor can never be swapped for one that silently drops `argv`.
void (execp satisfies VerifyExecFn);
