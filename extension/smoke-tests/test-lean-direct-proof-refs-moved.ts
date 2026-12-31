/**
 * smoke-tests/test-lean-direct-proof-refs-moved — the dependent-ref classification itself, over a
 * hand-built snapshot (`refsMoved`/`dependentRefKeys` in `lean-direct-proof-review-tree.ts`).
 *
 * The step's rows (guards, re-ask, fix, witness, certificate) pin the rule behaviourally; this file
 * pins the classification every one of those exits routes through: which keys count (the run's own
 * branch, its origin and tracking refs, `refs/stash` and the worktree HEAD — never the base branch),
 * which sentence a move takes and what it lists, and that the key the snapshot could not read is a
 * move — fail-closed, never a pass.
 */
import { dependentRefKeys, refsMoved } from "../src/lean-direct-proof-review-tree.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const BRANCH = "lean/issue-7";
const BASE = "feature/stacked";
const sha = (c: string): string => c.repeat(40);
/** A repo's refs: the run's own, the base branches (main and a stacked one) and a lane's stray ref. */
const snapshot = (): Map<string, string> =>
  new Map<string, string>([
    [`local refs/heads/${BRANCH}`, sha("a")],
    [`local refs/remotes/origin/${BRANCH}`, sha("a")],
    [`origin refs/heads/${BRANCH}`, sha("a")],
    ["local refs/stash", sha("c")],
    ["worktree HEAD", sha("d")],
    ["local refs/heads/main", sha("b")],
    ["origin refs/heads/main", sha("b")],
    ["local refs/remotes/origin/main", sha("b")],
    [`local refs/heads/${BASE}`, sha("b")],
    [`origin refs/heads/${BASE}`, sha("b")],
    [`local refs/remotes/origin/${BASE}`, sha("b")],
    ["local refs/heads/lane~0", sha("e")],
  ]);
const moved = (mutate: (m: Map<string, string>) => void): string | undefined => {
  const before = snapshot();
  const after = snapshot();
  mutate(after);
  return refsMoved(before, after, BRANCH, dependentRefKeys(BRANCH));
};

// (M1) a ref outside the dependent set moves no verdict: a sibling lane's branch, a tag, a remote-
// tracking ref, an unrelated remote branch, a key that vanishes, and the base branch in every shape
// (main or a stacked base, local, origin or tracking). The checks are judged at the frozen base commit.
for (const [tag, key] of [
  ["a sibling lane's branch", "local refs/heads/other-lane"],
  ["a tag", "local refs/tags/v9.9.9"],
  ["a remote-tracking ref", "local refs/remotes/origin/other"],
  ["an unrelated remote branch", "origin refs/heads/other-lane"],
  ["the base's local branch", "local refs/heads/main"],
  ["the base's origin branch", "origin refs/heads/main"],
  ["the base's remote-tracking ref", "local refs/remotes/origin/main"],
  ["a stacked base's local branch", `local refs/heads/${BASE}`],
  ["a stacked base's origin branch", `origin refs/heads/${BASE}`],
  ["a stacked base's remote-tracking ref", `local refs/remotes/origin/${BASE}`],
] as const) {
  assert(moved((m) => m.set(key, sha("f"))) === undefined, `(M1) ${tag} moving is not incomplete`);
}
assert(
  moved((m) => m.delete("local refs/heads/lane~0")) === undefined,
  "(M1) a vanished unrelated key is not incomplete",
);

// (M2) every dependent key's move is incomplete and NAMES the key; the head's keys keep their own
// sentence, the rest the ref-moved sentence (AC5's distinctness).
for (const [key, head] of [
  [`local refs/heads/${BRANCH}`, true],
  [`local refs/remotes/origin/${BRANCH}`, true],
  [`origin refs/heads/${BRANCH}`, true],
  ["worktree HEAD", true],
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
// move, never a pass; so is a watched key that vanished between the two reads.
{
  const unreadable = moved((m) => m.set("local refs/stash", "?"));
  assert(
    unreadable !== undefined && unreadable.includes("local refs/stash"),
    `(M3) ? is a move (${unreadable})`,
  );
  const trackedUnreadable = moved((m) => m.set(`local refs/remotes/origin/${BRANCH}`, "?"));
  assert(
    trackedUnreadable !== undefined &&
      trackedUnreadable.includes(`local refs/remotes/origin/${BRANCH}`),
    `(M3) an unreadable tracking ref of the branch is a move, fail-closed (${trackedUnreadable})`,
  );
  const trackedNowUnreadable = ((): string | undefined => {
    const before = snapshot();
    const after = snapshot();
    after.set(`local refs/remotes/origin/${BRANCH}`, "?");
    // `before` read it; `after` cannot: a move, fail-closed.
    return refsMoved(before, after, BRANCH, dependentRefKeys(BRANCH));
  })();
  assert(
    trackedNowUnreadable !== undefined,
    `(M3) a tracking ref that became unreadable is a move (${trackedNowUnreadable})`,
  );
  const gone = moved((m) => m.delete("local refs/stash"));
  assert(
    gone !== undefined && gone.includes("local refs/stash"),
    `(M3) a watched key that vanished between reads is a move (${gone})`,
  );
  const bothAbsent = refsMoved(snapshot(), snapshot(), BRANCH, dependentRefKeys(BRANCH));
  assert(bothAbsent === undefined, "(M3) two identical clean snapshots are no move");
}

// (M4) the 'head moved' sentence names ONLY the head keys, never the base branch that moved with
// them: the base is no watched key, so it is not in the message at all.
{
  const before = snapshot();
  const after = snapshot();
  after.set(`local refs/heads/${BRANCH}`, sha("f"));
  after.set("local refs/heads/main", sha("f"));
  const why = refsMoved(before, after, BRANCH, dependentRefKeys(BRANCH));
  assert(
    /^the head moved \([^)]*local refs\/heads\//.test(why ?? "") &&
      why !== undefined &&
      why.includes(`local refs/heads/${BRANCH}`) &&
      !why.includes("local refs/heads/main"),
    `(M4) the head's sentence lists only the head keys (${why})`,
  );
}

// (M5) `watched` is required: the classification never silently falls back to whole-repo equality.
{
  const arity = refsMoved.length;
  assert(arity === 4, `(M5) refsMoved takes watched as a required argument (arity ${arity})`);
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-refs-moved");
