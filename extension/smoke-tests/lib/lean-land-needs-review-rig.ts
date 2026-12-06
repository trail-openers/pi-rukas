/** lib/lean-land-needs-review-rig — the scripted reviews, and what a held landing looks like (#2795). */
import { leanIssueResult } from "../../src/headless/work-lean-result.ts";
import type { HandlerCtx } from "../../src/lean/engine.ts";
import { reviewOutcome } from "../../src/lean/review.ts";
import type { Outcome } from "../../src/lean/state.ts";
import { makeAssert } from "./lean-engine-fixtures.ts";
import { type LandRig, walk } from "./lean-land-review-rig.ts";
import { waveDeps } from "./lean-review-bound-fixtures.ts";
import {
  blockingFinding,
  depsWith,
  fixerThatCommits,
  lensRoundFor,
  lensRoundWith,
} from "./lean-review-fixtures.ts";

export type Forge = "github" | "gitlab";
export type Review = (ctx: HandlerCtx, rig: LandRig) => Promise<Outcome>;

/** The wave's clock passes the step's minutes once the fixer has pushed: the re-review is never bought. */
export const stopped: Review = (ctx) => {
  let moved = 0;
  const t0 = ctx.now();
  const fix = fixerThatCommits("stopped");
  const deps = waveDeps(async (spec) => {
    const done = await fix(spec);
    moved = 40 * 60_000;
    return done;
  }, 30);
  return reviewOutcome({ ...ctx, now: () => t0 + moved }, deps);
};
export const clean: Review = (ctx) => reviewOutcome(ctx, depsWith({}));
/** One wave, re-reviewed clean (`left: []`) or with rows the fix itself introduced. */
export const fixed =
  (left: Parameters<typeof lensRoundFor>[2]): Review =>
  (ctx) =>
    reviewOutcome(
      ctx,
      depsWith({
        lens: async (a) =>
          a.wave === "fix"
            ? lensRoundFor(a, left.length === 0 ? "APPROVED" : "ISSUES_FOUND", left)
            : lensRoundWith("ISSUES_FOUND", [blockingFinding()]),
        dispatch: fixerThatCommits("fixed"),
      }),
    );

export const merges = (rig: LandRig): boolean => rig.forge.read().merged;

/** A held landing: nothing merged, exit 10, the PR a draft on the forge, the cause named everywhere. */
export function assertHeld(
  assert: ReturnType<typeof makeAssert>["assert"],
  label: string,
  rig: LandRig,
  r: Awaited<ReturnType<LandRig["drive"]>>,
  why: RegExp,
) {
  const f = rig.forge.read();
  assert(!f.merged, `${label}: nothing merged (${walk(r.run)})`);
  assert(r.state === "handed-back" && r.code === 10, `${label}: handed back at exit 10 (${r.state})`);
  assert(f.draft, `${label}: the forge holds the PR as a draft`);
  let kept: string;
  try {
    kept = String(rig.stored().steps.find((s) => s.state === "land")?.outcome?.draft);
  } catch (err) {
    kept = String(err);
  }
  assert(kept === "true", `${label}: the held record loads again, with its draft state (${kept})`);
  const said = f.comments.at(-1) ?? "";
  assert(why.test(said), `${label}: the comment names the cause (${said.slice(0, 260)})`);
  const doc = leanIssueResult(r.run, r.code);
  assert(
    doc.prState === "draft" && doc.cap === undefined && why.test(doc.failure?.message ?? ""),
    `${label}: the host document says draft, offers no merge cap and names the cause (${doc.prState} ${String(doc.cap)} ${doc.failure?.message})`,
  );
}
