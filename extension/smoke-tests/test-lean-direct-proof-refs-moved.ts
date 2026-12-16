/**
 * smoke-tests/test-lean-direct-proof-refs-moved — the dependent-ref classification itself, over a
 * hand-built snapshot (`refsMoved`/`dependentRefKeys` in `lean-direct-proof-review-tree.ts`).
 *
 * The step's rows (guards, re-ask, fix, witness, certificate) pin the rule behaviourally; this file
 * pins the classification every one of those exits routes through: which keys count, which sentence
 * a move takes, and that a key the snapshot could not read is a move — fail-closed, never a pass.
 */
import { dependentRefKeys, refsMoved } from "../src/lean-direct-proof-review-tree.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const BRANCH = "lean/issue-7";
const sha = (c: string): string => c.repeat(40);
const base = (): Map<string, string> =>
  new Map<string, string>([
    [`local refs/heads/${BRANCH}`, sha("a")],
    [`local refs/remotes/origin/${BRANCH}`, sha("a")],
    [`origin refs/heads/${BRANCH}`, sha("a")],
    ["local refs/heads/main", sha("b")],
    ["origin refs/heads/main", sha("b")],
    ["local refs/stash", sha("c")],
    ["worktree HEAD", sha("d")],
    ["local refs/heads/main~0", sha("e")],
  ]);
const moved = (
  mutate: (m: Map<string, string>) => void,
  exclude: readonly string[] = [],
): string | undefined => {
  const before = base();
  const after = base();
  mutate(after);
  return refsMoved(before, after, BRANCH, dependentRefKeys(BRANCH, exclude));
};

// (M1) a ref outside the dependent set — a sibling lane's branch, a tag, a remote-tracking ref, an
// unrelated remote branch, even a key that vanishes — moves no verdict.
for (const [tag, key] of [
  ["a sibling lane's branch", "local refs/heads/other-lane"],
  ["a tag", "local refs/tags/v9.9.9"],
  ["a remote-tracking ref", "local refs/remotes/origin/other"],
  ["an unrelated remote branch", "origin refs/heads/other-lane"],
  ["a vanished unrelated key", "local refs/heads/main~0"],
] as const) {
  assert(
    moved((m) => (key === "local refs/heads/main~0" ? m.delete(key) : m.set(key, sha("f")))) ===
      undefined,
    `(M1) ${tag} moving is not incomplete`,
  );
}

// (M2) every dependent key's move is incomplete and NAMES the key; the head's keys keep their own
// sentence, the rest the ref-moved sentence (AC5's distinctness).
for (const [key, head] of [
  [`local refs/heads/${BRANCH}`, true],
  [`local refs/remotes/origin/${BRANCH}`, true],
  [`origin refs/heads/${BRANCH}`, true],
  ["worktree HEAD", true],
  ["local refs/heads/main", false],
  ["origin refs/heads/main", false],
  ["local refs/stash", false],
] as const) {
  const why = moved((m) => m.set(key, sha("f")));
  assert(
    why !== undefined &&
      why.includes(key) &&
      new RegExp(`^${head ? "the head moved" : "a ref of the run repo moved"} \\(`).test(why),
    `(M2) a moved ${key} is incomplete with its own sentence (${why})`,
  );
}

// (M3) fail-closed: a watched key the snapshot could not read (`?`, gitQuiet's refusal marker) is a
// move, never a pass; and a key absent from both snapshots — the usual missing `refs/stash` — is
// not.
{
  const unreadable = moved((m) => m.set("local refs/heads/main", "?"));
  assert(unreadable !== undefined && unreadable.includes("local refs/heads/main"), "(M3) ? is a move");
  const gone = moved((m) => m.delete("local refs/stash"));
  assert(
    gone !== undefined && gone.includes("local refs/stash"),
    `(M3) a watched key that vanished between reads is a move (${gone})`,
  );
  const bothAbsent = refsMoved(base(), base(), BRANCH);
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
    dependentRefKeys(BRANCH).has(`origin refs/heads/${BRANCH}`) &&
      !dependentRefKeys(BRANCH, ["worktree HEAD"]).has("worktree HEAD"),
    "(M4) the key set is the dependent set named in the docs",
  );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-refs-moved");
