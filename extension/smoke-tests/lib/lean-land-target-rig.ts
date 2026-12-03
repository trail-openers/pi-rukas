/**
 * lib/lean-land-target-rig — one landing whose PR row, repository or change is the thing that differs.
 *
 * Every landing is a real run over the production handlers and a fake forge, with the merge granted,
 * a complete review and a green CI, so the row under test is the one thing that can refuse.
 */
import { reviewOutcome } from "../../src/lean/review.ts";
import { makeAssert } from "./lean-engine-fixtures.ts";
import { type LandRig, landRig, walk } from "./lean-land-review-rig.ts";
import { BRANCH, depsWith, git } from "./lean-review-fixtures.ts";

export type Forge = "github" | "gitlab";
export type Opts = Omit<Parameters<typeof landRig>[0], "forge" | "review">;

export async function land(forge: Forge, opts: Opts, before: (rig: LandRig) => void = () => undefined) {
  const rig = await landRig({ forge, review: (ctx) => reviewOutcome(ctx, depsWith({})), ...opts });
  rig.handlers.ci = async () => ({ kind: "green", reason: "scripted" });
  before(rig);
  const r = await rig.drive({ callerMerge: "allowed" });
  const f = rig.forge.read();
  const why = r.run.steps.find((s) => s.state === "land")?.outcome?.reason ?? "";
  return { r, f, why, said: f.comments.at(-1) ?? "", head: git(rig.origin, "rev-parse", `refs/heads/${BRANCH}`) };
}

// ── the target branch and the source repository ─────────────────────────────
/** A clone whose `origin/HEAD` names `branch`, which origin has unless `gone`. */
export const mainline = (branch: string, gone = false) => (rig: LandRig) => {
  if (!gone) git(rig.repoRoot, "push", "-q", "origin", `main:${branch}`);
  git(rig.repoRoot, "symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${branch}`);
};
export const target = (forge: Forge, branch: unknown) =>
  forge === "github" ? { baseRefName: branch } : { target_branch: branch };
export const crossed = (forge: Forge) =>
  forge === "github" ? { isCrossRepository: true } : { source_project_id: 10 };
export const unknownSource = (forge: Forge) =>
  forge === "github" ? { isCrossRepository: null } : { source_project_id: null };
export const bothUnknown = (forge: Forge) =>
  forge === "github" ? { isCrossRepository: "false" } : { source_project_id: null, target_project_id: null };

export type Row = [name: string, row: (f: Forge) => Record<string, unknown>, before: ((r: LandRig) => void) | undefined, why: RegExp | undefined];

/** Drive every row on both forges, and judge each the same way. */
export async function driveRows(assert: ReturnType<typeof makeAssert>["assert"], rows: Row[]): Promise<void> {
  for (const forge of ["github", "gitlab"] as Forge[])
    for (const [name, row, before, why] of rows) {
      const got = await land(forge, {}, (rig) => {
        before?.(rig);
        rig.forge.patch({ row: row(forge) });
      });
      const label = `${forge}, ${name}`;
      if (why === undefined)
        assert(got.f.merged && got.f.mergedAt === got.head && got.r.state === "landed", `${label}: lands (${got.why})`);
      else
        assert(
          !got.f.merged && got.r.code === 10 && why.test(got.why) && why.test(got.said),
          `${label}: refused, and the record and the comment say why (${got.why} ${got.said.slice(0, 200)} ${walk(got.r.run)})`,
        );
      const reads = got.f.calls.filter((c) => /mergeStateStatus,mergeable|^glab api \/projects\/:id\/merge_requests\/42$/.test(c.join(" "))).length;
      assert(reads === 1, `${label}: the evidence is read once (${reads})`);
    }
}
