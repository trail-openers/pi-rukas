/**
 * The names the processes of the "no smoke test may move a tracked source file" canary (#2808) must
 * agree on: the canary, the probe under test, and the `mv` shim that makes the probe's own attempt
 * refuse itself.
 *
 * One file owns the names because the mechanism IS names. A guard that reads an env variable nobody
 * sets refuses nothing and reports a clean tree — a green canary over the defect it exists to catch.
 * That is the only way this can fail silently, so the names have one writer, as #2787's
 * refuse-and-record shims do.
 */

import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";

/** The repo root, from `extension/smoke-tests/lib/`. */
export const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

/** The tracked subtree nothing may leave: a directory, not a file list. */
export const GUARD_WATCHED_DIR = "extension/src";

/** The tracked file the old probe renamed — what the case's own assertions are about. */
export const WATCHED_COMPANION = "extension/src/child-guards.ts";

/** What the guard prints when it refuses, and what a canary greps a run's output for. */
export const GUARD_REFUSAL_TAG = "lean-tracked-src-guard:";

/** What the `mv` shim reads: the subtree nothing may leave, the repo it is relative to, and its log. */
export const GUARD_RULES_ENV = "PI_ENSEMBLE_TRACKED_SRC_GUARD_RULES";
export const GUARD_REPO_ENV = "PI_ENSEMBLE_TRACKED_SRC_GUARD_REPO";
export const GUARD_LOG_ENV = "PI_ENSEMBLE_TRACKED_SRC_GUARD_LOG";

/** Where one guarded run keeps its rules and its record; a caller owns the directory. */
export function guardRulesPath(dir: string): string {
  return join(dir, "tracked-src-guard.rules");
}

/** One JSON object per line: the `mv` the probe ran, whether it was refused, and the tree then. */
export function guardLogPath(dir: string): string {
  return join(dir, "tracked-src-guard.jsonl");
}

/** One line of the `mv` shim's log. */
export type GuardRecord = {
  /** The `mv` the probe ran through the shim. */
  mv?: { argv: string[]; refused: boolean; status: number | null; stderr: string };
  /** The watched tree at the instant of a refusal, as JSON — see the shim's witness. */
  midRunJson?: string;
};

/** A decoded mid-run witness: what the tree was at the instant the probe reached for it. */
export type MidRunWitness = {
  watched: string;
  present: boolean;
  /** `name:blob` for the first entries of the watched tree, bounded. */
  entries: string;
  /** `git status --porcelain` over the watched tree, whitespace-collapsed. */
  porcelain: string;
  porcelainStatus: number;
};

/** Parses a witness line; `null` when the record carried none, or the JSON was not a witness. */
export function parseWitness(record: GuardRecord): MidRunWitness | null {
  if (record.midRunJson === undefined) return null;
  try {
    const parsed = JSON.parse(record.midRunJson) as Partial<MidRunWitness>;
    if (typeof parsed.present !== "boolean" || typeof parsed.entries !== "string") return null;
    return {
      watched: parsed.watched ?? "",
      present: parsed.present,
      entries: parsed.entries,
      porcelain: parsed.porcelain ?? "",
      porcelainStatus: parsed.porcelainStatus ?? -1,
    };
  } catch {
    return null;
  }
}

/** The blob of a file's bytes, hashed the way git hashes a blob, so it compares to `git hash-object`. */
export function blobOf(bytes: Uint8Array): string {
  return createHash("sha1")
    .update(`blob ${String(bytes.byteLength)}\0`)
    .update(bytes)
    .digest("hex");
}

/** The watched path an argv names, if any: every non-flag operand resolved and tested against the dir. */
export function operandInside(
  argv: readonly string[],
  dir: string,
  cwd: string = process.cwd(),
): string | undefined {
  return argv
    .slice(1)
    .filter((operand) => !operand.startsWith("-"))
    .find((operand) => {
      const abs = isAbsolute(operand) ? operand : join(cwd, operand);
      return abs === dir || abs.startsWith(`${dir}/`);
    });
}
