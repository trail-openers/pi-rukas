/** Shared scratch and temporary-file helpers for the verify-loop timing harness.
 * Split from verify-loop-timing-harness.ts so the arm and duration-override seam
 * can be added without putting that file over the repository's 500-line cap. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

/** The harness' own failures (a fixture it could not write) are fatal to a case
 * rather than counted: a case that cannot build its input has not tested anything,
 * and reporting it as a green run is the worse answer. */
export function harnessFatal(msg: string): never {
  console.error(`✗ HARNESS: ${msg}`);
  process.exit(1);
}

/** Allocate a unique scratch directory in one non-racing step. The suite runs
 * tests in parallel, so `mkdtempSync`'s random suffix alone is not enough to make
 * a retried allocation safe across sibling processes. */
export function mkdtempDirSync(prefix: string): string {
  let n = 0;
  while (n++ < 64) {
    const p = `${prefix}${Math.random().toString(36).slice(2, 10)}`;
    try {
      mkdirSync(p, { recursive: false, mode: 0o700 });
      return p;
    } catch {
      /* taken by a sibling run; try another name */
    }
  }
  harnessFatal(`could not allocate a scratch dir from ${prefix}`);
  return `${prefix}unreachable`;
}

/**
 * Write a temporary allow-list naming the given `file` keys (paths relative to
 * `extension/`, the key the loop matches on — R4) and return the value to hand the
 * loop as `TIMING_ALLOWLIST`.
 *
 * The list is a temp file rather than an edit to the committed one: the suite runs
 * tests in parallel, so a mutation with a `finally` is a race another test could
 * read, and a killed process would leave the shipped exemptions changed. The loop
 * reads its path from the environment for exactly this reason.
 */
export function writeAllowlist(
  entries: { file: string; seconds: number }[],
  baselineCount?: number,
): string {
  const dir = mkdtempDirSync(path.join(tmpdir(), "pi-ens-allowlist-"));
  const p = path.join(dir, "timing-allowlist.json");
  try {
    writeFileSync(
      p,
      JSON.stringify(
        baselineCount === undefined ? { entries } : { baseline_count: baselineCount, entries },
        null,
        2,
      ),
    );
  } catch (e) {
    harnessFatal(`could not write a temporary allow-list at ${p}: ${String(e)}`);
  }
  return p;
}

/** Remove a temporary allow-list dir from `writeAllowlist`. */
export function removeAllowlist(p: string): void {
  try {
    rmSync(path.dirname(p), { recursive: true, force: true });
  } catch {
    /* a leftover temp dir is reaped with TMPDIR */
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The optional per-spawn duration hook. Each entry is keyed by the exact fixture
 * path passed to the loop and contains seconds, not milliseconds. The recorder
 * calls this function only when the harness supplied it through BASH_ENV. */
export function durationHook(durations: Record<string, number> | undefined): string {
  if (durations === undefined) return "";
  let hook = `verify_timing_test_duration_override() {
  case "$1" in
`;
  for (const [file, seconds] of Object.entries(durations)) {
    if (!Number.isInteger(seconds) || seconds < 0) {
      harnessFatal(`duration override for ${file} must be a non-negative integer, got ${seconds}`);
    }
    hook += `    ${shellQuote(file)}) printf '%s\\n' '${seconds}' ;;\n`;
  }
  hook += `    *) return 1 ;;
  esac
}
`;
  return hook;
}
