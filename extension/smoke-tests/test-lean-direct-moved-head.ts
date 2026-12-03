/**
 * smoke-tests/test-lean-direct-moved-head — what the handback says once the head is not the direct head (#2676).
 *
 * A real repo, a real proof review and fix loop and the real handback, only the children stubbed:
 *  - (U) an unmoved head is told as before: the direct gate's green at it;
 *  - (M) after an accepted fix round from X to Y the handback never claims the green at X for the shipped
 *    head: it gives the loop's own reading of Y and names X as the direct step's head alone;
 *  - (T) the same when the step throws after the round, and (P) when it starts on a head already past X;
 *  - (W) an ordinary fix wave's head has no reading, and no reading is claimed for it;
 *  - (O) with `PI_ENSEMBLE_LEAN_DIRECT_CERTIFY=0` no gate reading is quoted;
 *  - (F) with origin unreadable the recorded head is the moved one, not the direct head;
 *  - (L) the record loads back, and a garbage one, or one on another step, is refused;
 *  - (A) the acceptance table still speaks of the direct head as it did.
 */
import { directGreenAt } from "../src/lean-certified-head.ts";
import { directReviewCause, directUnverifiedReason } from "../src/lean-direct-review-switch.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { runLean } from "../src/lean/engine.ts";
import { handbackHeads } from "../src/lean/handback-heads.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { acceptanceComment } from "../src/lean/review-acceptance.ts";
import { reviewOutcome } from "../src/lean/review.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { type LeanRun, type Outcome, type Step, loadRun } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { ADD, B_FINDING, ON, children } from "./lib/lean-direct-proof-fix-fixture.ts";
import { SUBTRACT_CHECK, direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { BRANCH, cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const body = `Make add() add.\n\n${renderPiSpec({
  problem: "add() adds",
  criteria: [{ id: "AC1", text: "adds", verify: "test" }],
  size: "S",
})}\n`;

/** The whole run around a review of a delivered direct head; the handback's comment and the saved run. */
async function whole(c: { fix: boolean; throws?: boolean; ahead?: boolean }) {
  let posted = "";
  let run: LeanRun | undefined;
  const r = await direct(
    children(
      reviewer(
        c.fix ? { "proof-checks/b.sh": SUBTRACT_CHECK } : {},
        [...(c.fix ? [B_FINDING] : []), "REVIEW: DONE"].join("\n"),
      ),
      [
        (wt) => {
          put(wt, "feature.ts", ADD);
          return "fixed";
        },
      ],
    ),
    undefined,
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
    ON,
    async (ctx, deps) => {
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
            const oc = await reviewOutcome(h, deps);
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

{
  const { x, y, posted } = await whole({ fix: false });
  assert(x === y && posted.includes(directGreenAt(x)), `(U) the direct green is told (${posted})`);
}
for (const [tag, c, reading] of [
  ["M", { fix: true }, true],
  ["T", { fix: true, throws: true }, true],
  ["P", { fix: false, ahead: true }, false],
] as const) {
  const { x, y, posted, steps } = await whole(c);
  assert(x !== y && posted.includes(`Shipped head: \`${y}\` (NOT verified)`), `(${tag}) Y ships`);
  assert(
    !posted.includes("direct gate green at") && !posted.includes("approved the direct head"),
    `(${tag}) no green at X, and no verdict about X, is told of the shipped head (${posted})`,
  );
  assert(
    posted.includes(`after the direct step's head \`${short(x)}\``),
    `(${tag}) X is named as the direct step's head (${posted})`,
  );
  assert(
    posted.includes(
      reading
        ? `the fix loop's own gate read \`${short(y)}\` as green`
        : `no gate of this run read \`${short(y)}\``,
    ),
    `(${tag}) what is true of Y is said (${posted})`,
  );
  if (tag !== "M") continue;
  assert(
    acceptanceComment(steps, body, x).includes(directGreenAt(x)) &&
      !acceptanceComment(steps, body, y).includes("direct gate green at"),
    "(A) the table speaks of the direct head alone",
  );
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
  const waved = log({
    kind: "fixed",
    review: { rounds: [], waves: [{ wave: "fix", head: Y }] },
  });
  for (const [what, steps, named] of [
    ["with its head", waved, `no gate of this run read \`${short(Y)}\``],
    ["without one", log({ kind: "fixed" }), "no gate of this run read it"],
  ] as const) {
    const cause = directReviewCause(steps) ?? "";
    assert(
      !cause.includes("green at") && cause.includes(named),
      `(W) a wave recorded ${what} has no reading (${cause})`,
    );
  }
  assert(handbackHeads(waved).fallbackHead === Y, "(W) the wave's head is the one to record");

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
