/**
 * The names the processes of the "no smoke test may move a tracked source file" canary (#2808) must
 * agree on: the canary, the probe under test, and the seam that refuses the companion's `statSync`.
 *
 * One file owns the names because the mechanism IS names. A guard that reads an env variable nobody
 * sets refuses nothing and reports a clean tree — a green canary over the defect it exists to catch.
 * That is the only way this can fail silently, so the names have one writer, as #2787's
 * refuse-and-record shims do.
 */

import { createHash } from "node:crypto";

/** The tracked file the old probe renamed — what the case's own assertions are about. */
export const WATCHED_COMPANION = "extension/src/child-guards.ts";

/** The registered symbol the seam stamps on the `statSync` it installed, named here so the seam, the
 *  probe and the canary ask about one marker. The canary reads it back off the builtin through its own
 *  `createRequire` — a private symbol would be unreadable from another interpreter, and a plain
 *  property name would be satisfiable by anything that set the same name. */
export const SEAM_MARKER = "pi-rukas.lean-tracked-src-guard.trampoline";

/** The blob of a file's bytes, hashed the way git hashes a blob, so it compares to `git hash-object`. */
export function blobOf(bytes: Uint8Array): string {
  return createHash("sha1")
    .update(`blob ${String(bytes.byteLength)}\0`)
    .update(bytes)
    .digest("hex");
}
