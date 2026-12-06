/**
 * work-driver-merge-evidence-pr-reads — the field readers behind the GitHub merge
 * evidence gate, split from `work-driver-merge-evidence.ts` along the seam the
 * gatherer already has: the gatherer decides what a merge verdict IS and refuses
 * on it, this module decides WHAT THE FORGE ACTUALLY ANSWERED for each field of
 * the PR row.
 *
 * Two rules hold for every reader here, and they are the reason the readers are
 * not inlined into the gatherer:
 *
 *   - **Never coerce an absence into a value.** A field the CLI did not answer
 *     (a null author, a missing key, a non-string) comes back `undefined`, so
 *     the gate can refuse on it. Coercing it to `""` or `"unknown"` would let
 *     the merge-author allowlist compare against a name nobody has, and let an
 *     unreadable head look like an unverified one.
 *   - **Name what was seen, not just that nothing was.** A refusal the operator
 *     can act on says what the forge returned: an abbreviated OID is a different
 *     fault from an absent one, and the fields are spread onto every return so a
 *     refusal still reports what the read saw.
 *
 * The verdict sets (`graded`, `failing`, `pending`, `inconclusive`) stay with
 * the gatherer: they are the verdict, not a read.
 */

import { isFullCommitSha } from "./review-head-sha.ts";

/**
 * #1533 — the full 40-char commit OID the CLI reports for the PR head, or
 * `undefined`. Deliberately NOT `isFullCommitSha` here: this function keeps the
 * raw value so the caller can name what it got when the shape is wrong (an
 * abbreviated OID, a branch name) instead of reporting a bare absence.
 */
export function readOid(value: unknown): string | undefined {
  return typeof value === "string" && /^[0-9a-fA-F]{7,40}$/.test(value) ? value : undefined;
}

/**
 * The PR's author login as `gh` reported it: `author.login` on GitHub. Anything
 * the CLI did not answer (a null author, a missing field, a non-string) is
 * `undefined` — the gate refuses on it, so the shape is not coerced to a name.
 */
export function readAuthor(value: unknown): string | undefined {
  const login = (value as { login?: unknown } | null | undefined)?.login;
  return typeof login === "string" && login.trim().length > 0 ? login.trim() : undefined;
}

/** The head fields, spread onto every return so a refusal still reports what it saw. */
export function headFields(headOid?: string, headOidError?: string) {
  return {
    ...(headOid ? { headOid } : {}),
    ...(headOidError ? { headOidError } : {}),
  };
}

/**
 * The author fields, spread the same way as the head's (#2181): a refusal still
 * reports what the read saw, and an absent login carries the reason it was absent.
 */
export function authorFields(author?: string, authorError?: string) {
  return {
    ...(author ? { author } : {}),
    ...(authorError ? { authorError } : {}),
  };
}
