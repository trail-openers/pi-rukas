/** Plan-child dispatch with explicit, non-cycle transcript attribution. */
import { runWithDispatchContext } from "./dispatch-context.ts";
import type { PlanDispatchFn } from "./plan-driver-seams.ts";
import { withPlanImages } from "./plan-images.ts";
import type { IssueImage } from "./work-driver-issue-images.ts";

export function planDispatch(
  repoRoot: string,
  images: IssueImage[],
  dispatch: PlanDispatchFn,
): PlanDispatchFn {
  const imageDispatch = withPlanImages(images, dispatch);
  return (host, spec, opts) =>
    runWithDispatchContext({ repoRoot, issues: [], cycleId: null }, () =>
      imageDispatch(host, spec, opts),
    );
}
