#!/usr/bin/env bun
/**
 * lean/land — the hold over a change set nobody could read.
 *
 * `landHold` (`lean-land-grant.ts`) asks one seam, `deps.changedPaths`, for both halves of its verdict:
 * the paths this PR's own commits touch, and the mainline those paths were compared with. The seam is
 * `mergeDeclaredGateFileChanges`, and it answers `{ ok: false, unreadable }` for a refused fetch, a
 * mainline nobody can name, a missing merge-base and an OID git will not name. The PR's rule is that a
 * change to root `AGENTS.md` / `CLAUDE.md`, to a protected path, or a PR that does not merge this
 * repository's branch into the mainline goes to a person EVEN WITH A GRANT, so every one of those answers
 * has to hold the landing. An empty change set is not "nothing protected changed": it is "nothing was seen",
 * and on a granted merge the difference between those two sentences is whether an unreadable diff merges.
 * `merge-protected-paths.ts` states the same rule for the seam's other two callers (the driver's `merged`
 * step and the merge guard), which both park on `ok: false`; this file is the third caller's half of it.
 *
 * The rows drive the production `landOutcome` (`lean/land.ts`) — the order the hold sits in, and whether
 * the merge call is reached, are part of what is pinned. `landGrant`'s `protectedPaths` is fed straight to
 * `landHold` by production code, so a configured glob is a row rather than a unit test of the predicate.
 *
 *   (a) `{ ok: false, unreadable }` -> held; no merge call, and the sentence says the paths could not be read
 *   (b) an unreadable read is not the missing-target sentence (so (a) cannot be satisfied by the target check)
 *   (c) `{ ok: true, mainline: "other" }` -> held on the target
 *   (d) `{ ok: true, paths: ["AGENTS.md"] }` -> held with a grant
 *   (e) a built-in gate file, a symlinked doctrine target, and a configured protected path -> held
 *   (f) `{ ok: true, paths: [] }` -> lands: the change set was read, and it names nothing held
 *
 * The empty change set in (f) is the row that keeps (a) honest: an unreadable read must not reach the
 * merge by the same door an ordinary change set does.
 */

import type { HandlerCtx } from "../src/lean/engine.ts";
import { landOutcome } from "../src/lean/land.ts";
import type { LandDeps, MergeCall } from "../src/lean/land-deps.ts";
import type { ProtectedMergeRead } from "../src/merge-protected-paths.ts";
import type { MergeEvidence } from "../src/work-driver-merge-evidence.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ciLandLog, ROOTS } from "./lib/lean-ci-land-fixture.ts";
import { LEAN_FIXTURE_AUTHOR } from "./lib/lean-gh-payloads.ts";
import { rmSync } from "node:fs";

const { assert, failures } = makeAssert();

function evidence(over: Partial<MergeEvidence> = {}): MergeEvidence {
  return {
    ok: true,
    failing: [],
    inconclusive: [],
    author: LEAN_FIXTURE_AUTHOR,
    baseBranch: "main",
    crossRepository: false,
    ...over,
  };
}

/** Land a granted, reviewed, green run whose ONLY variable is what the change-set seam answers. */
async function landWith(
  read: ProtectedMergeRead,
  protectedPaths: readonly string[] = [],
): Promise<{ kind?: string; why: string; calls: MergeCall[] }> {
  const f = ciLandLog(9, {});
  const calls: MergeCall[] = [];
  const deps: LandDeps = {
    evidence: async () => evidence({ headOid: f.head, mergeStateStatus: "CLEAN" }),
    blocked: () => Promise.reject(new Error("this case is not BLOCKED")),
    openPr: async () => 42,
    paused: async () => ({ paused: false, why: "no open merge-paused issue" }),
    merge: async (_repo, call) => {
      calls.push(call);
    },
    stateAfter: async () => "MERGED",
    mergeCommitAfter: async () => "d".repeat(40),
    prAssociationAfter: async () => 9,
    issueState: async () => "CLOSED",
    closeIssue: async () => {},
    toDraft: async () => {},
    // The grant is `autoMerge: true` on every row: a judge call would be a fault of the case.
    judge: () => () => Promise.reject(new Error("this case asks no policy judge")),
    loadConfig: async () => ({ autoMerge: true, protectedPaths }),
    checkAuthor: async () => ({ ok: true }),
    changedPaths: async () => read,
  };
  const outcome = await landOutcome(f.ctx as HandlerCtx, deps);
  return { kind: outcome?.kind, why: outcome?.reason ?? "", calls };
}

/** Held for a person: refused, the forge never asked to merge, and the sentence says why. */
function held(where: string, got: { kind?: string; why: string; calls: MergeCall[] }, why: RegExp): void {
  assert(got.kind === "refused", `${where}: refused (${got.kind} ${got.why})`);
  assert(
    got.calls.length === 0,
    `${where}: the merge was never attempted — a person merges it (${got.calls.length})`,
  );
  assert(why.test(got.why), `${where}: the refusal names the reason (${got.why})`);
}

// ── (a) the seam could not read the change set ─────────────────────────────
for (const unreadable of [
  "git fetch of origin/lean/issue-9 origin/main failed: network unreachable",
  "no merge-base between the head and the base (\"\")",
  "the head OID is not an object id: \"not-a-oid\"",
  "cannot resolve the mainline branch (could not resolve mainline branch: both probes failed)",
]) {
  const got = await landWith({ ok: false, unreadable });
  held(`unreadable ${JSON.stringify(unreadable.slice(0, 40))}`, got, /could not be read/);
  assert(
    got.why.includes(unreadable.slice(0, 20)),
    `and the hold quotes the read's own words (${got.why})`,
  );
}

// ── (b) that hold is the change-set refusal, not the target check ──────────
// The target check is asked with `read.mainline`, which a failed read does not have. If it were asked
// anyway, every row above would be refused for "the forge named no target branch" and (a) would be green on
// a hold that never looked at the change set at all.
{
  const got = await landWith({ ok: false, unreadable: "the fetch was refused" });
  assert(
    !/no target branch|not known|another repository/.test(got.why),
    `(b) the sentence is not a target refusal (${got.why})`,
  );
}

// ── (c) the paths were read, over a branch this PR does not merge into ─────
{
  const got = await landWith({ ok: true, paths: ["src/a.ts"], mainline: "other" });
  held("mainline other", got, /a person merges this PR/);
  assert(
    /it targets main, and this run's mainline is other/.test(got.why),
    `(c) naming both branches (${got.why})`,
  );
}

// ── (d) the rules themselves ───────────────────────────────────────────────
for (const [name, path] of [
  ["root AGENTS.md", "AGENTS.md"],
  ["root CLAUDE.md", "CLAUDE.md"],
  ["root agents.md, in lower case", "agents.md"],
  // A path under a protected directory that only the directory rule can catch.
  [".github/workflows/ci.yml", ".github/workflows/ci.yml"],
  [".pi/verify-cmd", ".pi/verify-cmd"],
  ["agents.json", "agents.json"],
  // A rename out of a protected directory counts on BOTH sides: the destination is ordinary and the
  // source is what holds the merge.
  ["a rename out of .github", ".github/workflows/ci.yml"],
] as [string, string][]) {
  const read: ProtectedMergeRead =
    name === "a rename out of .github"
      ? { ok: true, paths: ["src/moved.yml", path], mainline: "main" }
      : { ok: true, paths: [path], mainline: "main" };
  const got = await landWith(read);
  held(`(d) ${name}`, got, /a person merges a change to/);
  assert(
    got.why.includes(path),
    `(d) ${name}: the sentence names ${path} (${got.why})`,
  );
}

// ── (d2) an ordinary path over the mainline is the one row that must land ──
// (and the row the link arm is checked against: with no root document linked at the base, a file the
//  link target would otherwise have named is ordinary — `test-lean-land-target-linked.ts` drives the link
//  arms over a real repo.)
{
  const got = await landWith({ ok: true, paths: ["src/a.ts", "docs/notes.md"], mainline: "main" });
  assert(
    got.kind === "merged" && got.calls.length === 1,
    `(d2) nothing held over the mainline lands (${got.kind} ${got.why})`,
  );
}

// ── (e) the project's own protected paths, through the grant's own list ────
for (const [name, glob, path] of [
  ["a directory glob", "secrets/**", "secrets/a.txt"],
  ["a basename glob", "LICENSE*", "license.md"],
  ["a directory glob, in another case", "Theme/", "theme/a.css"],
] as [string, string, string][]) {
  const got = await landWith({ ok: true, paths: [path], mainline: "main" }, [glob]);
  assert(
    got.kind === "refused" && got.calls.length === 0,
    `(e) ${name}: held, no merge (${got.kind} ${got.calls.length})`,
  );
  assert(
    /a person merges a change to/.test(got.why),
    `(e) ${name}: the sentence says a person merges it (${got.why})`,
  );
  assert(
    got.why.includes(path),
    `(e) ${name}: it names the path the glob caught (${got.why})`,
  );
}

// ── (f) a change set that was read, and names nothing held ─────────────────
{
  const got = await landWith({ ok: true, paths: [], mainline: "main" });
  assert(
    got.kind === "merged" && got.calls.length === 1,
    `(f) an empty READ change set lands: the read answered, and nothing it named is held (${got.kind} ${got.why})`,
  );
}

for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
process.exit(failures());
