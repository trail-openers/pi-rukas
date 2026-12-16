/**
 * smoke-tests/test-lean-direct-proof-refs-moved — the dependent-ref classification itself, over a
 * hand-built snapshot (`refsMoved`/`dependentRefKeys` in `lean-direct-proof-review-tree.ts`).
 *
 * The step's rows (guards, re-ask, fix, witness, certificate) pin the rule behaviourally; this file
 * pins the classification every one of those exits routes through: which keys count (the run's
 * recorded base, not the literal main), which sentence a move takes and what it lists, that the
 * fixer's set comes from the module, and that a key the snapshot could not read is a move —
 * fail-closed, never a pass.
 */
import {
  dependentRefKeys,
  fixerDependentRefKeys,
  refsMoved,
  runFixerDependentRefKeys,
} from "../src/lean-direct-proof-review-tree.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const BRANCH = "lean/issue-7";
const BASE = "feature/stacked";
const sha = (c: string): string => c.repeat(40);
/** The snapshot of a run whose recorded base is `baseRef` (`main` for a default run). */
const snapshot = (baseRef: string): Map<string, string> =>
  new Map<string, string>([
    [`local refs/heads/${BRANCH}`, sha("a")],
    [`local refs/remotes/origin/${BRANCH}`, sha("a")],
    [`origin refs/heads/${BRANCH}`, sha("a")],
    [`local refs/heads/${baseRef}`, sha("b")],
    [`origin refs/heads/${baseRef}`, sha("b")],
    [`local refs/remotes/origin/${baseRef}`, sha("b")],
    ["local refs/stash", sha("c")],
    ["worktree HEAD", sha("d")],
    [`local refs/heads/${baseRef}~0`, sha("e")],
  ]);
const base = snapshot("main");
const moved = (
  mutate: (m: Map<string, string>) => void,
  exclude: readonly string[] = [],
  baseRef = "main",
): string | undefined => {
  const before = snapshot(baseRef);
  const after = snapshot(baseRef);
  mutate(after);
  return refsMoved(
    before,
    after,
    BRANCH,
    dependentRefKeys(BRANCH, baseRef, exclude.length === 0 ? undefined : exclude),
  );
};

// (M1) a ref outside the dependent set — a sibling lane's branch, a tag, a remote-tracking ref, an
// unrelated remote branch, even a key that vanishes — moves no verdict.
for (const [tag, key] of [
  ["a sibling lane's branch", "local refs/heads/other-lane"],
  ["a tag", "local refs/tags/v9.9.9"],
  ["a remote-tracking ref", "local refs/remotes/origin/other"],
  ["an unrelated remote branch", "origin refs/heads/other-lane"],
  ["a vanished unrelated key", "local refs/heads/main~0"],
  ["the base's remote-tracking ref", `local refs/remotes/origin/${BASE}`],
] as const) {
  assert(
    moved((m) => (key === "local refs/heads/main~0" ? m.delete(key) : m.set(key, sha("f")))) ===
      undefined,
    `(M1) ${tag} moving is not incomplete`,
  );
}

// (M2) every dependent key's move is incomplete and NAMES the key; the head's keys keep their own
// sentence, the rest the ref-moved sentence (AC5's distinctness). The base's remote-tracking ref
// is watched only when it is the branch's own tracking ref — for the base of a stacked run it is.
for (const [key, head, baseRef] of [
  [`local refs/heads/${BRANCH}`, true, "main"],
  [`local refs/remotes/origin/${BRANCH}`, true, "main"],
  [`origin refs/heads/${BRANCH}`, true, "main"],
  ["worktree HEAD", true, "main"],
  ["local refs/heads/main", false, "main"],
  ["origin refs/heads/main", false, "main"],
  [`local refs/remotes/origin/${BASE}`, false, BASE],
  ["local refs/stash", false, "main"],
] as const) {
  const why = moved((m) => m.set(key, sha("f")), [], baseRef);
  assert(
    why !== undefined &&
      why.includes(key) &&
      new RegExp(`^${head ? "the head moved" : "a ref of the run repo moved"} \\(`).test(why),
    `(M2) a moved ${key} is incomplete with its own sentence (${why})`,
  );
}

// (M3) fail-closed: a watched key the snapshot could not read (`?`, gitQuiet's refusal marker) is a
// move, never a pass — except the base's remote-tracking ref, which a clone may simply not fetch:
// the snapshot reads remote-tracking refs only where it holds them (no `?` invented for a ref the
// clone lacks), so a moved or unreadable tracked base ref is a move all the same.
{
  const unreadable = moved((m) => m.set("local refs/heads/main", "?"));
  assert(unreadable !== undefined && unreadable.includes("local refs/heads/main"), "(M3) ? is a move");
  const trackedUnreadable = moved((m) => m.set(`local refs/remotes/origin/${BASE}`, "?"), [], BASE);
  assert(
    trackedUnreadable !== undefined && trackedUnreadable.includes(`local refs/remotes/origin/${BASE}`),
    `(M3) an unreadable base remote-tracking ref is a move, fail-closed (${trackedUnreadable})`,
  );
  const trackedNowUnreadable = (
    (): string | undefined => {
      const before = snapshot(BASE);
      const after = snapshot(BASE);
      after.set(`local refs/remotes/origin/${BASE}`, "?");
      // `before` read it; `after` cannot: a move, fail-closed.
      return refsMoved(before, after, BRANCH, dependentRefKeys(BRANCH, BASE));
    }
  )();
  assert(
    trackedNowUnreadable !== undefined,
    `(M3) a base remote-tracking ref that became unreadable is a move (${trackedNowUnreadable})`,
  );
  const gone = moved((m) => m.delete("local refs/stash"));
  assert(
    gone !== undefined && gone.includes("local refs/stash"),
    `(M3) a watched key that vanished between reads is a move (${gone})`,
  );
  const bothAbsent = refsMoved(base, new Map(base), BRANCH, dependentRefKeys(BRANCH));
  assert(bothAbsent === undefined, "(M3) two identical clean snapshots are no move");
}

// (M4) `exclude` drops only what it names: the fixer's bracket cannot hold the run's own branch or
// the worktree's HEAD still, and everything else stays watched.
{
  const exclude = [`local refs/heads/${BRANCH}`, "worktree HEAD"];
  assert(
    moved((m) => m.set(`local refs/heads/${BRANCH}`, sha("f")), exclude) === undefined &&
      moved((m) => m.set("worktree HEAD", sha("f")), exclude) === undefined,
    "(M4) an excluded key's move is no move",
  );
  assert(
    moved((m) => m.set("local refs/heads/main", sha("f")), exclude) !== undefined,
    "(M4) the rest of the set stays watched under exclude",
  );
  assert(
    moved((m) => m.set("local refs/stash", sha("f")), exclude) !== undefined,
    "(M4) the stash stays watched under the fixer's exclude — the 'fixer ran git stash' relabel needs it",
  );
  assert(
    dependentRefKeys(BRANCH).has(`origin refs/heads/${BRANCH}`) &&
      !dependentRefKeys(BRANCH, "main", ["worktree HEAD"]).has("worktree HEAD"),
    "(M4) the key set is the dependent set named in the docs",
  );
}

// (M5) the fixer's set comes from the tree module itself, not from call-site key strings: it
// excludes exactly the run's own branch and the worktree HEAD, keeps the stash, and follows the
// run's recorded base like the full set does — by base name and through the run record.
{
  for (const f of [fixerDependentRefKeys(BRANCH, BASE), runFixerDependentRefKeys(BRANCH, { baseRef: `origin/${BASE}` })]) {
    assert(
      !f.has(`local refs/heads/${BRANCH}`) &&
        !f.has("worktree HEAD") &&
        f.has("local refs/stash") &&
        f.has(`origin refs/heads/${BRANCH}`) &&
        f.has(`local refs/heads/${BASE}`) &&
        f.has(`origin refs/heads/${BASE}`) &&
        !f.has("local refs/heads/main") &&
        !f.has("origin refs/heads/main"),
      `(M5) the fixer's set excludes only the fold's own keys over base ${BASE} (${[...f].join(", ")})`,
    );
  }
  const recordless = runFixerDependentRefKeys(BRANCH, {});
  assert(
    recordless.has("local refs/heads/main") && !recordless.has(`local refs/heads/${BRANCH}`),
    "(M5) a run record with no base ref fixes the set to main, as before",
  );
}

// (M6) the base ref: a stacked run watches its OWN base, and a different base is noise.
{
  const stacked = moved((m) => m.set(`local refs/heads/${BASE}`, sha("f")), [], BASE);
  assert(
    stacked !== undefined &&
      stacked.includes(`local refs/heads/${BASE}`) &&
      /^a ref of the run repo moved \(/.test(stacked),
    `(M6) the stacked base's local ref moving is incomplete and names it (${stacked})`,
  );
  const stackedRemote = moved((m) => m.set(`origin refs/heads/${BASE}`, sha("f")), [], BASE);
  assert(
    stackedRemote !== undefined && stackedRemote.includes(`origin refs/heads/${BASE}`),
    `(M6) the stacked base's origin ref moving is incomplete and names it (${stackedRemote})`,
  );
  const defaultIgnoresMain = moved((m) => m.set("local refs/heads/main", sha("f")), [], BASE);
  assert(
    defaultIgnoresMain === undefined,
    `(M6) main moving while the base is another branch is no move (${defaultIgnoresMain})`,
  );
  const noBaseRef = dependentRefKeys(BRANCH);
  assert(
    noBaseRef.has("local refs/heads/main") && noBaseRef.has("origin refs/heads/main"),
    "(M6) a run with no recorded base ref watches main, as before",
  );
}

// (M7) the category-scoped list: the 'head moved' sentence names ONLY the head keys, the
// ref-moved sentence only the non-head keys — never the whole changed set.
{
  const before = snapshot("main");
  const after = snapshot("main");
  after.set(`local refs/heads/${BRANCH}`, sha("f"));
  after.set("local refs/heads/main", sha("f"));
  const why = refsMoved(before, after, BRANCH, dependentRefKeys(BRANCH));
  assert(
    /^the head moved \([^)]*local refs\/heads\//.test(why ?? "") &&
      why !== undefined &&
      why.includes(`local refs/heads/${BRANCH}`) &&
      !why.includes("local refs/heads/main"),
    `(M7) the head's sentence lists only the head keys (${why})`,
  );
}

// (M8) `watched` is required: the classification never silently falls back to whole-repo equality.
{
  const arity = refsMoved.length;
  assert(arity === 4, `(M8) refsMoved takes watched as a required argument (arity ${arity})`);
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-refs-moved");
