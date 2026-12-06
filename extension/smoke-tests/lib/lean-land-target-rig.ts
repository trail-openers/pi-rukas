/**
 * lib/lean-land-target-rig — one landing whose PR row, repository or change is the thing that differs.
 *
 * Every landing is the production `land` step over a fake forge (`lean-land-review-rig.ts`), so the row
 * under test is the one thing that can refuse. A direct-only log is held for review after the grant and
 * the row checks have passed, so a row that passes them reads that hold.
 */
import { makeAssert } from "./lean-engine-fixtures.ts";
import { type LandRig, landRig } from "./lean-land-review-rig.ts";
import { BRANCH, git } from "./lean-review-fixtures.ts";

export type Forge = "github" | "gitlab";
export type Opts = Omit<Parameters<typeof landRig>[0], "forge">;

export async function land(forge: Forge, opts: Opts, before: (rig: LandRig) => void = () => undefined) {
  const rig = await landRig({ forge, ...opts });
  before(rig);
  const outcome = await rig.land();
  const f = rig.forge.read();
  return { outcome, f, why: outcome.reason ?? "", head: git(rig.origin, "rev-parse", `refs/heads/${BRANCH}`) };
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

/** Drive every row on both forges, and judge each the same way: a refusal names its cause, and a grant passes to the review hold. */
export async function driveRows(assert: ReturnType<typeof makeAssert>["assert"], rows: Row[]): Promise<void> {
  for (const forge of ["github", "gitlab"] as Forge[])
    for (const [name, row, before, why] of rows) {
      const got = await land(forge, {}, (rig) => {
        before?.(rig);
        rig.forge.patch({ row: row(forge) });
      });
      const label = `${forge}, ${name}`;
      assert(!got.f.merged, `${label}: nothing merged`);
      if (why === undefined)
        assert(/does not land/.test(got.why), `${label}: the grant passes and the direct head is held (${got.why})`);
      else
        assert(
          got.outcome.kind === "refused" && why.test(got.why),
          `${label}: refused, and the reason says why (${got.why})`,
        );
      // Neither a grant refusal nor the direct hold reaches the forge's merge evidence.
      const reads = got.f.calls.filter((c) => /mergeStateStatus,mergeable|^glab api \/projects\/:id\/merge_requests\/42$/.test(c.join(" "))).length;
      assert(reads === 0, `${label}: the merge evidence is not read (${reads})`);
    }
}
