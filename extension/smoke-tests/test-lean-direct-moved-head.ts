/**
 * smoke-tests/test-lean-direct-moved-head — what the handback says once the head is not the direct head (#2676).
 *
 * A real repo, a real proof review and the real handback, only the children stubbed:
 *  - (U) an unmoved head is told as before: the direct gate's green at it;
 *  - (P) a head already past the direct one, pushed by a fix wave nobody recorded, is not told as the direct head;
 *  - (S) the reviewer pushed the branch, (D) origin moved after a done review: origin's own answer decides;
 *  - (O) with `PI_ENSEMBLE_LEAN_DIRECT_CERTIFY=0` no gate reading is quoted;
 *  - (F) with origin unreadable the recorded head is the moved one, not the direct head;
 *  - (W) and (L): on records alone, a recorded moved head says where origin is, and a garbage record is refused.
 */
import { directGreenAt } from "../src/lean-certified-head.ts";
import { directReviewCause, directUnverifiedReason } from "../src/lean-direct-review-switch.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { runLean } from "../src/lean/engine.ts";
import { handbackHeads } from "../src/lean/handback-heads.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { certifiedReview as reviewOutcome } from "../src/lean-direct-certificate-read.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { type LeanRun, type Outcome, type Step, createRun, loadRun } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { ADD, children } from "./lib/lean-direct-proof-fix-fixture.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { BRANCH, cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const body = `Make add() add.\n\n${renderPiSpec({
  problem: "add() adds",
  criteria: [{ id: "AC1", text: "adds", verify: "test" }],
  size: "S",
})}\n`;

/** Another head on origin's run branch, pushed by somebody the run did not ask. */
function pushOther(wt: string): void {
  git(wt, "commit", "-q", "--allow-empty", "-m", "chore: another head");
  git(wt, "push", "-q", "origin", `refs/heads/${BRANCH}`);
}
/** When `pushOther` runs. */
type More = "in-review" | "after-review";

/** The whole run around a review of a delivered direct head; the handback's comment and the saved run. */
async function whole(c: {
  ahead?: boolean;
  more?: More;
  /** The review saves a head before it throws. */
  saves?: boolean;
  throws?: boolean;
}) {
  let posted = "";
  let run: LeanRun | undefined;
  const review = reviewer({}, "REVIEW: DONE");
  const r = await direct(
    children(async (spec) => {
      if (c.more === "in-review")
        pushOther(String(spec.cwd).replace(/\/\.worktrees\/.*/, "/.worktrees/lean-7"));
      return review(spec);
    }, []),
    {
      fetchIssueBody: async () => body,
      loadConfig: async () => defaultConfig(),
    },
    () => {},
    (ctx) => {
      const oc = ctx.steps.find((s) => s.state === "direct")?.outcome;
      if (oc?.directHead === undefined) throw new Error("no direct head");
      oc.directVerify = { verdict: "green", verifiedHead: oc.directHead, reason: "green" };
      if (c.ahead !== true) return;
      const wt = `${ctx.repoRoot}/.worktrees/lean-7`;
      put(wt, "feature.ts", ADD);
      git(wt, "commit", "-qam", "fix: a round whose step never decided");
      git(wt, "push", "-q", "origin", `refs/heads/${BRANCH}`);
    },
    {},
    async (ctx, given) => {
      const of = (state: string) => async (): Promise<Outcome> => {
        const o = ctx.steps.find((s) => s.state === state)?.outcome;
        if (o === undefined) throw new Error(`no ${state} step`);
        return o;
      };
      await runLean({
        repoRoot: ctx.repoRoot,
        issue: 7,
        seed: { version: "test", baseSha: ctx.run.baseSha, branch: BRANCH, directFirst: true },
        now: () => 1,
        handlers: {
          ready: async () => ({ kind: "ok" }),
          direct: of("direct"),
          publish: of("publish"),
          review: async (h) => {
            const oc = await reviewOutcome(h, given);
            if (c.more === "after-review") pushOther(`${ctx.repoRoot}/.worktrees/lean-7`);
            if (c.saves === true) h.noteProgress?.({ directMoved: { head: ctx.run.baseSha } });
            if (c.throws === true) throw new Error("the step died after its round");
            return oc;
          },
          handback: (h) =>
            handbackOutcome(h, async (_r, _i, b) => {
              posted = b;
            }),
        },
      });
      run = loadRun(ctx.repoRoot, 7);
      return {};
    },
  );
  const steps = run?.steps ?? [];
  return { x: r.head, y: git(r.repoRoot, "rev-parse", `origin/${BRANCH}`), posted, steps };
}
const short = (sha: string): string => sha.slice(0, 12);

// (T) a step that saves its progress and then throws keeps what it saved on its errored outcome: the
// engine folds the saved progress into the outcome on every arm, a throw included.
{
  const { steps } = await whole({ saves: true, throws: true });
  const o = steps.find((s) => s.state === "review")?.outcome;
  assert(
    o?.kind === "error" && o.directMoved?.head !== undefined && o.directMoved.head.length === 40,
    `(T) the review's saved progress survives its throw (${o?.kind} ${JSON.stringify(o?.directMoved)})`,
  );
}

{
  const { x, y, posted } = await whole({ fix: false });
  assert(x === y && posted.includes(directGreenAt(x)), `(U) the direct green is told (${posted})`);
}
for (const [tag, c] of [
  ["P", { ahead: true }],
  ["S", { more: "in-review" }],
  ["D", { more: "after-review" }],
] as const) {
  const { x, y, posted, steps } = await whole(c);
  assert(x !== y && posted.includes(`Shipped head: \`${y}\` (NOT verified)`), `(${tag}) Y ships`);
  assert(
    !posted.includes("direct gate green at") && !posted.includes("approved the direct head"),
    `(${tag}) no green at X, and no verdict about X, is told of the shipped head (${posted})`,
  );
  assert(
    posted.includes(`not the direct step's head \`${short(x)}\``),
    `(${tag}) X is named as the direct step's head (${posted})`,
  );
  assert(
    posted.includes(`no gate of this run read \`${short(y)}\``),
    `(${tag}) what is true of Y is said (${posted})`,
  );
  if (tag !== "P") continue;
  await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_CERTIFY: "0" }, async () =>
    assert(!/read `|green at/.test(directUnverifiedReason(steps)), "(O) no gate reading is quoted"),
  );
  const atReview = steps.filter((s) => s.state !== "handback");
  assert(
    handbackHeads(atReview).fallbackHead === y,
    "(F) the head to record without origin is the moved one",
  );
}

// (W) and (L), on records alone.
{
  const [X, Y] = ["a".repeat(40), "b".repeat(40)];
  const log = (outcome: Outcome): Step[] => [
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 1,
      outcome: {
        kind: "delivered",
        directHead: X,
        directVerify: { verdict: "green", verifiedHead: X, reason: "green" },
      },
    },
    { key: "7:review:0", state: "review", startedAt: 2, outcome },
  ];
  /** The handback's comment over `outcome` with origin's branch at `origin`. */
  const told = async (outcome: Outcome, origin: string | undefined): Promise<string> => {
    let posted = "";
    const steps = log(outcome);
    const run = createRun({ issue: 7, version: "t", models: {}, baseSha: X, branch: BRANCH });
    await handbackOutcome(
      { repoRoot: "/nonexistent", issue: 7, run, steps, stepKey: "7:handback:0", now: () => 1 },
      async (_r, _i, b) => {
        posted = b;
      },
      async () => origin,
    );
    return posted;
  };
  const Z = "c".repeat(40);
  const unread = `no gate of this run read \`${short(Z)}\``;
  const erred = await told({ kind: "error", message: "a lens threw" }, Z);
  assert(erred.includes(unread) && !erred.includes("green at"), `(E) Z has no reading (${erred})`);
  const moved: Outcome = { kind: "done", directMoved: { head: Y, gate: "green" } };
  const atZ = await told(moved, Z);
  assert(atZ.includes(unread) && !/as green|green at/.test(atZ), `(N) origin at Z (${atZ})`);
  const atX = await told(moved, X);
  assert(
    atX.includes(directGreenAt(X)) && !atX.includes(short(Y)),
    `(N) origin back at X is the direct head (${atX})`,
  );
  const atY = await told(moved, Y);
  assert(atY.includes(`gate read \`${short(Y)}\` as green`), `(N) origin at Y (${atY})`);

  const oc = { kind: "done", directMoved: { head: Y, gate: "green" } };
  assert(
    outcomeProblem({ ...oc }, "review") === undefined &&
      JSON.stringify(buildOutcome(JSON.parse(JSON.stringify(oc)), "review")) === JSON.stringify(oc),
    "(L) the record loads back",
  );
  for (const bad of [null, "x", [], {}, { head: "abc" }, { head: Y, gate: "pass" }])
    assert(
      outcomeProblem({ kind: "done", directMoved: bad }, "review") !== undefined,
      `(L) ${JSON.stringify(bad)} is refused`,
    );
  assert(outcomeProblem({ ...oc }, "direct") !== undefined, "(L) on another step it is refused");
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-moved-head");
