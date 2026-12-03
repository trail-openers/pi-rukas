/**
 * Issue #2787 — the forge-call shapes the read/write classification cases are built
 * from, and the credential names those cases strip, kept out of the case-group module
 * under the AGENTS.md §12 line cap.
 *
 * Data and one derivation, no judgement: every assertion that consumes these lives in
 * the `forge-isolation-*-cases.ts` modules, which import them by name. `watchlist` takes the
 * calling file's `assert` so the vacuity row is charged to the file that ran the probe.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ISOLATION } from "./forge-isolation-harness.ts";

/**
 * The shapes the shim must treat as READS: refused, logged as `FORGE-READ`, and NOT
 * counted against the test. Every one is a call CI showed the offline suite making
 * (run 47152802003: `gh view` 58 tests, `gh list` 23, the REST form of `gh api`
 * about 25) and every one is a call that cannot post anything.
 */
export const READ_SHAPES: string[][] = [
  ["gh", "issue", "view", "7"],
  ["gh", "pr", "view", "12", "--comments"],
  ["gh", "pr", "checks"],
  ["gh", "issue", "list", "--state", "open"],
  ["gh", "release", "list"],
  ["gh", "label", "list"],
  ["gh", "run", "list"],
  ["gh", "run", "view", "47152802003"],
  ["gh", "repo", "view"],
  ["gh", "api", "repos/o/r/issues/1"],
  ["gh", "api", "repos/o/r/pulls/3/reviews"],
  ["glab", "mr", "view", "4"],
  ["glab", "issue", "list"],
];

/**
 * The shapes the shim must keep FAILING as `FORGE-CALL`: every write the gate exists
 * to stop, every flag that can turn an otherwise-read `api` into a mutation, the two
 * paths the gate's own self-check probes, and an unknown verb nobody vouched for.
 */
export const WRITE_SHAPES: string[][] = [
  ["gh", "pr", "create", "--title", "t"],
  ["gh", "issue", "comment", "1", "--body", "x"],
  ["gh", "pr", "edit", "1", "--title", "t"],
  ["gh", "issue", "edit", "1", "--title", "t"],
  ["gh", "api", "-X", "POST", "repos/o/r/issues/1/comments"],
  ["gh", "api", "repos/o/r/issues/1/comments", "-f", "body=x"],
  ["gh", "api", "--method", "DELETE", "repos/o/r"],
  ["gh", "api", "graphql"],
  ["gh", "api", "user"],
  ["glab", "mr", "note", "4", "-m", "x"],
  ["glab", "issue", "close", "9"],
  ["gh", "frob", "thing"],
];

/** The note line the loop prints once, when any test made refused read-only calls. */
export const NOTE_PREFIX = "note: ";

/**
 * The credential names the gate claims to strip, read from the gate ITSELF: the
 * enumerated forge names plus the shapes any name must match to count. Deriving them
 * makes drift between gate and probe impossible — the probe used to carry its own
 * list, which proved only that eight names this file had chosen did not leak, not
 * that the gate's do. An empty or unparseable answer fails loudly here rather than
 * turning every credential assertion below into a vacuous one.
 */
export function watchlist(assert: (cond: boolean, msg: string) => void): string[] {
  const src = readFileSync(ISOLATION, "utf8");
  const listed = src.match(/^VERIFY_FORGE_TOKEN_VARS="([^"]*)"/m)?.[1] ?? "";
  const shapes = src.match(/^VERIFY_FORGE_TOKEN_PATTERNS="([^"]*)"/m)?.[1] ?? "";
  const names = listed.split(/\s+/).filter(Boolean);
  const shaped = shapes
    .split(/\s+/)
    .filter(Boolean)
    .map((s) => `CANARY_SENTINEL_${s}`);
  assert(
    names.length >= 6 && shaped.length >= 5,
    `could not read the credential strip list/shapes from ${path.basename(ISOLATION)} (names ${JSON.stringify(names)}, shapes ${JSON.stringify(shaped)}) — every credential assertion below would pass for free`,
  );
  return [...names, ...shaped, "CANARY_SENTINEL_CONFIG_DIR"];
}
