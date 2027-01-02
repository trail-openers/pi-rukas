/**
 * lean/run-pr-body — the draft body a run writes when its verified state is withdrawn.
 *
 * The renderer owns the body format; this module supplies the run's current contract and gate so
 * CI and land do not maintain separate copies of that mapping.
 */
import type { NormalizedPullRequest } from "../forge-types.ts";
import type { HandlerCtx } from "./engine.ts";
import { fetchIssueBody } from "./io.ts";
import { refreshPublishBody } from "./publish-body.ts";
import { specFor } from "./spec-for.ts";
import { newestDecided } from "./state.ts";

/** Re-render the current PR body as a draft for `head`, preserving its host-owned sections. */
export async function draftRunPublishBody(
  ctx: HandlerCtx,
  current: NormalizedPullRequest,
  head: string,
): Promise<string> {
  const read = specFor(await fetchIssueBody(ctx.repoRoot, ctx.issue), ctx.run);
  if (!read.ok) throw new Error(`the issue's spec is unusable: ${read.reason}`);
  const gate = newestDecided(ctx.steps, "direct")?.outcome?.directVerify;
  return refreshPublishBody({
    body: current.body,
    spec: read.spec,
    head,
    draft: true,
    ...(gate === undefined ? {} : { gate, gateName: "direct gate" }),
    issue: ctx.issue,
    version: ctx.run.version,
    models: ctx.run.models,
    baseSha: ctx.run.baseSha,
  });
}
