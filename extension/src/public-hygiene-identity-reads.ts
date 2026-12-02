/**
 * public-hygiene-identity-reads — the argv of the identity question, and what git's
 * answers mean (#2763 AC2).
 *
 * `public-hygiene-identity.ts` decides WHICH commits and paths to excuse and drives the
 * reads. This module holds the two things that decision is made of and that a test wants
 * to read on its own: the exact argv of each read, and the parse that turns git's
 * `--numstat` text into the set of paths with added lines. Both are separated from the
 * driver because each is where a silent widening would live — a missing `--no-renames`
 * turns a rename into an excuse, and a numstat row accepted on the wrong column turns a
 * changed path into an unchanged one.
 */
import type { CommitOid } from "./public-hygiene-identity.ts";
import {
  COMMIT_PEEL,
  IDENTITY_DIFF_SUBCOMMAND,
  IDENTITY_TIP_SUBCOMMAND,
  NAME_ONLY_FLAG,
  NO_RENAMES_FLAG,
  NUMSTAT_FLAG,
  PATH_SEPARATOR,
  QUIET_FLAG,
  REMOTE_HEAD,
  VERIFY_FLAG,
} from "./public-hygiene-identity.ts";

/** The argv that names the differing paths: step 1 of the identity question. */
export function treeDiffArgv(tip: string, commit: CommitOid): string[] {
  return [IDENTITY_DIFF_SUBCOMMAND, NO_RENAMES_FLAG, NAME_ONLY_FLAG, tip, commit, PATH_SEPARATOR];
}

/** The argv that counts added lines per path: step 2, asked only of a commit that differs. */
export function numstatArgv(tip: string, commit: CommitOid): string[] {
  return [IDENTITY_DIFF_SUBCOMMAND, NO_RENAMES_FLAG, NUMSTAT_FLAG, tip, commit, PATH_SEPARATOR];
}

/**
 * The argv that resolves the destination's tip.
 *
 * `rev-parse --verify --quiet <ref>^{commit}` is the shape the scan's own source
 * resolution uses — see `git-oid-read.ts` for why NO terminator flag is passed to
 * `rev-parse`, and why the caller refuses a ref beginning with `-` instead of handing it
 * to git. The peel asks for a commit rather than a tag object, and `--quiet` makes an
 * absent ref an empty answer rather than an error, which is what lets the caller tell "no
 * tip" from "the read broke".
 */
export function tipArgv(remote: string, branch: string): string[] {
  const ref =
    branch === "" ? `refs/remotes/${remote}/${REMOTE_HEAD}` : `refs/remotes/${remote}/${branch}`;
  return [IDENTITY_TIP_SUBCOMMAND, VERIFY_FLAG, QUIET_FLAG, `${ref}${COMMIT_PEEL}`];
}

/** Did the tip read print an object id and nothing else? */
export function isObjectId(stdout: string): boolean {
  return /^[0-9a-f]{40,64}$/.test(stdout.trim());
}

/** Did the numstat read print at least one row of the shape git prints? */
export function printedNumstatRows(stdout: string): boolean {
  return numstatRows(stdout).length > 0;
}

/** A numstat count: a line count, or `-` for a path git treats as binary. */
const NUMSTAT_COUNT = /^(?:\d+|-)$/;

/** The `--numstat` rows, as `[added, deleted, path]` triples. */
export function numstatRows(stdout: string): [string, string, string][] {
  const rows: [string, string, string][] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const parts = trimmed.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0] ?? "";
    const deleted = parts[1] ?? "";
    const path = parts.slice(2).join("\t");
    if (path === "") continue;
    if (!NUMSTAT_COUNT.test(added) || !NUMSTAT_COUNT.test(deleted)) continue;
    rows.push([added, deleted, path]);
  }
  return rows;
}

/**
 * The paths whose numstat row carries ADDED lines.
 *
 * `0` added means the destination's content at this path is what this commit holds: the
 * patch's `+` lines for it are re-emitted text. A binary row (`-`) is a path whose content
 * changed, and content git will not count is content this scan cannot prove identical — so
 * it counts as added. `undefined` says the read printed nothing git was asked to print,
 * which is a doubt rather than an answer of "nothing was added".
 */
export function pathsWithAddedLines(stdout: string): Set<string> | undefined {
  const rows = numstatRows(stdout);
  if (rows.length === 0) return undefined;
  const added = new Set<string>();
  for (const [count, , path] of rows) {
    if (count === "0") continue;
    added.add(path);
  }
  return added;
}

/** Whole lines, trimmed, no blanks. */
export function splitRows(out: string): string[] {
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}
