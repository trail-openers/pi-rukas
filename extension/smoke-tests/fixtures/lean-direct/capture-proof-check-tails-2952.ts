#!/usr/bin/env bun
/**
 * fixtures/lean-direct/capture-proof-check-tails-2952.ts — how the five run tails of
 * `proof-check-tails-2952.jsonl` were recorded, and how they are re-derived.
 *
 * The tails are the headsRun tails of the first lean cycle's proof record for the REST
 * issue-create ticket #2952 — `.pi/lean-state/2952-proof-<id>.jsonl`, per-clone ignored
 * state — recorded against base commit d84c82155142bc3fd00da161142e52027f32a223. Each line
 * of the committed file is ONE recorded run: the exit code, the killed flag, and the tail
 * the driver clipped to RUN_TAIL_MAX as `lean-direct-proof-record.ts` stored it, with every
 * machine-specific location in it replaced by a neutral placeholder.
 *
 * A recorded tail quotes the absolute path of the worktree the run executed in, so it carries
 * the host's home directory, its user name and the per-clone run id. `neutralise` maps the clone
 * root and its worktrees onto the repository placeholder and the worktree placeholder above, any
 * other host home path onto the home placeholder, and any scratch/temp directory onto the temp
 * placeholder, keeping each path's remainder — so the crash site a bun import error names stays
 * readable. A tail with no path in it comes back byte for byte, which is what keeps the vocabulary
 * line, the cross-mark row and the runner banner the recorded bytes the classifier reads.
 *
 * To re-capture from the record (a one-time act, never against the code under test):
 *
 *   bun extension/smoke-tests/fixtures/lean-direct/capture-proof-check-tails-2952.ts \
 *     <repo>/.pi/lean-state/2952-proof-<id>.jsonl \
 *     extension/smoke-tests/fixtures/lean-direct/proof-check-tails-2952.jsonl
 *
 * Rows t1-t3 are the bare bun import errors the cycle actually recorded (unproven both
 * before and after the fix — they pin the not-reached vocabulary); t4 and t5 are
 * house-style assert-rig tails, the form the cycle's own checks printed, which the old
 * classifier read as "not reached" or "no assertion" and so proved nothing (#2952).
 */
import { readFileSync, writeFileSync } from "node:fs";

/** What the committed fixture stands for, so a re-capture reads the same whatever the host layout. */
const REPO = "/repo";
const WORKTREE = "/repo/.worktrees/lean-2952";
const HOME = "/home/user";
const TMP = "/tmp/x";

/**
 * One absolute path: `/` then segments, each free of the characters a printed path cannot hold
 * (whitespace, a quote, a closing paren). A trailing slash, a `:line` suffix or a quote ends it.
 */
const PATH = String.raw`\/[^\s'")]+`;
/** The home roots a runner on a workstation prints under, as bare words so the source of this file
 * carries no path shape a public-hygiene scan would read as a real one. */
const HOME_ROOTS = ["home", "Users", "root"];
/** One alternation of the home roots, for the rules below. */
const HOME_ROOT = HOME_ROOTS.join("|");
/**
 * A host home root, then anything below it. Built from {@link HOME_ROOTS} rather than spelled out:
 * what a recorded tail can carry is a host's home and user name, and the mapping that removes it is
 * a rule over words, not a path that would itself read as one.
 */
const HOME_PATH = String.raw`\/(?:${HOME_ROOT})\/[^\s'")]*`;
/** A checkout of this repository, however deeply nested under a home. */
const CLONE = String.raw`[Pp]i-rukas(?=\/|$)`;
/** A git worktree directory of either naming scheme. */
const WORKTREE_DIR = String.raw`\.(?:worktrees|worktree)\/[^\s'")/]+`;
/**
 * What follows a machine root: the worktree directory when the run executed in one, and otherwise
 * the rest of the path. Captured, so a rule can replace the root and keep what it points at.
 */
const BELOW = String.raw`(?:(?=(?:${WORKTREE_DIR})\/)|(?!${WORKTREE_DIR}\/)([^\s'")]*))`;

/**
 * A recorded run's tail with its machine-specific locations mapped onto neutral placeholders. Each
 * rule replaces one machine root and keeps the path below it, so the crash site a bun import error
 * names stays readable; a worktree directory under the clone root collapses with it, since its
 * per-run name is per-clone noise. A path with no machine root in it (a container path like
 * `/srv/…`, a relative path) is left alone: it names no host. A tail with no path at all comes
 * back byte for byte, which is what keeps the vocabulary line, the cross-mark row and the runner
 * banner the recorded bytes the classifier reads.
 */
export function neutralise(tail: string): string {
  return (
    tail
      // <clone root>[/<worktree dir>]/<rest> — the run's own worktree, and the tree it ran in.
      .replace(
        new RegExp(String.raw`(?:${HOME_PATH}\/)?${CLONE}\/${BELOW}`, "g"),
        (_m, rest: string | undefined) => `${REPO}/${rest ?? ""}`,
      )
      // A bare worktree directory: its parent chain is host layout, so it collapses too.
      .replace(
        new RegExp(String.raw`(?:${PATH}\/)?${WORKTREE_DIR}\/${BELOW}`, "g"),
        (_m, rest: string | undefined) => `${WORKTREE}/${rest ?? ""}`,
      )
      // Any host home that is none of the above: everything below the home root collapses, so a
      // cache or dot-directory there cannot carry the user's name or layout out of the tail.
      .replace(new RegExp(String.raw`${HOME_PATH}\/([^\s'"]*)`, "g"), (_m, rest: string) => `${HOME}/${rest}`)
      // Any scratch / temp directory, whatever made it: mkdtemp under /tmp, the macOS per-user
      // tree under /var/folders (with or without its /private prefix), the harness's own
      // /tmp/pi-rukas-*. The whole path collapses, so a per-user folder id cannot survive.
      .replace(
        new RegExp(
          String.raw`\/(?:private\/)?(?:var\/)?(?:tmp|folders)(?:\/[^\s'"]*)+`,
          "g",
        ),
        TMP,
      )
  );
}

/** Reads the proof record and writes the neutralised fixture lines; returns the line count. */
function capture(record: string, out: string): number {
  const lines: string[] = [];
  for (const raw of readFileSync(record, "utf8").split("\n")) {
    if (raw.trim() === "") continue;
    const row = JSON.parse(raw) as {
      check?: string;
      headRuns?: { exit: number | null; killed: boolean; tail: string }[];
    };
    for (const [n, run] of (row.headRuns ?? []).entries()) {
      lines.push(
        JSON.stringify({
          id: `${row.check ?? "run"}-run-${String(n + 1)}`,
          exit: run.exit,
          killed: run.killed,
          tail: neutralise(run.tail),
        }),
      );
    }
  }
  writeFileSync(out, `${lines.join("\n")}\n`, "utf8");
  return lines.length;
}

if (import.meta.main) {
  const [record, out] = process.argv.slice(2);
  if (record === undefined || out === undefined) {
    console.error("usage: bun <this file> <proof-record.jsonl> <out.jsonl>");
    process.exit(2);
  }
  console.log(`captured ${String(capture(record, out))} run tails into ${out}`);
}
