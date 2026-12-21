/**
 * forge-mapping-ci — the CI-shape field mappers of the forge mapping layer:
 * workflow-run and pipeline-job rows → `NormalizedCIRun` / `NormalizedCICheck`
 * in `forge-types.ts`. Same conventions as `forge-mapping.ts` (pure, total,
 * `ForgeFieldError` on a missing required field); split out as its own seam
 * because run/job answers are read by `forge-ci.ts`/`forge-checks.ts` alone.
 */

import { glJobIsBlocking } from "./forge-gl-grade.ts";
import { ForgeFieldError, req, str } from "./forge-mapping.ts";
import type { NormalizedCICheck, NormalizedCIRun } from "./forge-types.ts";

/**
 * GitLab: `gh pr checks` has no direct equivalent. The forge.ts path lists
 * the MR's open pipeline and maps its jobs. `glab api /projects/:id/merge_requests/:iid`
 * exposes `.open_pipeline.id`, and `/pipelines/:pid` exposes the jobs via
 * `?per_page=100`. This mapper takes the pipeline's `jobs` rows.
 * Job `status` values (snake) → uppercased `state`; GitLab has no per-job
 * "required" concept, so `isRequired` is undefined. `allow_failure` is the one
 * per-job field that decides whether a `success` is a green at all, so it is
 * carried as `blocking` (its negation) rather than dropped: a job the pipeline
 * tolerates failing is not a gate, and a caller that never sees the field cannot
 * say so. Absent means GitLab's own default — blocking.
 */
export function mapGlPipelineJobs(rows: unknown): NormalizedCICheck[] {
  if (!Array.isArray(rows)) throw new ForgeFieldError("pipeline jobs", "glab pipeline jobs");
  return (rows as Record<string, unknown>[]).map((j) => ({
    name: str(j.name) ?? "(unnamed)",
    state: (str(j.status) ?? "").toUpperCase(),
    blocking: glJobIsBlocking(j.allow_failure),
  }));
}

/**
 * gh REST single-run rows — `gh api /repos/{o}/{r}/actions/runs/{id}` —
 * (snake_case: `id`, `head_branch`, `html_url`) → NormalizedCIRun.
 * The run's number is `id`; `database_id` appears only on older GHES
 * replies and recorded fixtures, so it stays as a fallback. The web page
 * is `html_url`: REST `url` is the api.github.com URL, which a human
 * following the link would not want.
 */
export function mapGhRun(raw: Record<string, unknown>): NormalizedCIRun {
  const idRaw = raw.id ?? raw.database_id;
  if (typeof idRaw !== "number" || !Number.isFinite(idRaw))
    throw new ForgeFieldError("id", "gh api run");
  return {
    id: idRaw,
    name: str(raw.name),
    status: (str(raw.status) ?? "").toUpperCase(),
    conclusion: (str(raw.conclusion) ?? null)?.toUpperCase() ?? null,
    url: str(raw.html_url) ?? str(raw.url) ?? "",
    headBranch: str(raw.head_branch),
  };
}

/** glab `pipeline show --output json` / pipeline rows (snake_case) → NormalizedCIRun. */
export function mapGlPipeline(raw: Record<string, unknown>): NormalizedCIRun {
  return {
    id: req<number>(raw, "id", "glab pipeline"),
    name: str(raw.name),
    status: (str(raw.status) ?? "").toUpperCase(),
    conclusion: null,
    url: str(raw.web_url) ?? "",
    headBranch: str(raw.ref),
  };
}
