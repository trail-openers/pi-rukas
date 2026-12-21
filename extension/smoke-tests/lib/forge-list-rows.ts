/**
 * lib/forge-list-rows — the row generators the forge list fixtures cannot be
 * hand-written as (`n` well-formed comments / issues / MRs, for the page-cap
 * tests). Split out of `forge-fixtures.ts` along the same seam as
 * `lib/forge-read-back-model.ts`: fixtures in one module, generated rows in
 * another, each under the size cap.
 */

import {
  GH_CHECKS,
  GH_COMMENTS,
  GH_ISSUE,
  GH_ISSUE_COMMENTS,
  GH_PR,
  GH_PR_COMMENTS,
  GL_ISSUE,
  GL_ISSUE_NOTES,
  GL_JOBS,
  GL_MR,
  GL_MR_NOTES,
  GL_NOTES,
} from "../forge-fixtures.ts";

/**
 * `n` well-formed rows of each list reply, for the cap tests: a list read that
 * answers EXACTLY its page size is the one case the child must be told about,
 * and hand-writing a hundred rows is not how anyone writes that case.
 */
export function ghIssueRows(n: number): unknown[] {
  return Array.from({ length: n }, (_unused, i) => ({
    number: 100 + i,
    title: `issue ${i}`,
    state: "OPEN",
    url: `https://github.com/acme/widget/issues/${100 + i}`,
  }));
}

/** `n` `gh pr list` rows. */
export function ghPrRows(n: number): unknown[] {
  return Array.from({ length: n }, (_unused, i) => ({
    number: 100 + i,
    title: `pr ${i}`,
    body: "",
    state: "OPEN",
    url: `https://github.com/acme/widget/pull/${100 + i}`,
    headRefName: `feature/issue-${i}`,
    baseRefName: "main",
    labels: [],
  }));
}

/** `n` `glab issue list` rows (snake_case). */
export function glIssueRows(n: number): unknown[] {
  return Array.from({ length: n }, (_unused, i) => ({
    iid: 100 + i,
    title: `issue ${i}`,
    description: "",
    state: "opened",
    web_url: `https://gitlab.com/acme/widget/-/issues/${100 + i}`,
    author: { username: "dev" },
    labels: [],
  }));
}

/** `n` `glab mr list` rows (snake_case). */
export function glMrRows(n: number): unknown[] {
  return Array.from({ length: n }, (_unused, i) => ({
    iid: 100 + i,
    title: `mr ${i}`,
    description: "",
    state: "opened",
    web_url: `https://gitlab.com/acme/widget/-/merge_requests/${100 + i}`,
    source_branch: `feature/issue-${i}`,
    target_branch: "main",
    author: { username: "dev" },
    labels: [],
  }));
}

/** `gh pr view N --json reviews` — one object carrying `reviews`. */
export const GH_PR_REVIEWS = {
  reviews: [
    {
      id: 51,
      author: { login: "reviewer" },
      state: "APPROVED",
      body: "LGTM",
      submittedAt: "2026-09-05T00:00:00Z",
    },
    {
      id: 52,
      author: { login: "second" },
      state: "CHANGES_REQUESTED",
      body: "",
      submittedAt: "2026-09-05T01:00:00Z",
    },
  ],
};

/** `glab api /projects/:id/merge_requests/:iid/approvals`. */
export const GL_MR_APPROVALS = {
  approved_by: [{ user: { username: "reviewer" }, created_at: "2026-09-05T00:00:00Z" }],
};

/**
 * `gh api /repos/o/r/actions/runs/:id/jobs` (snake_case) — the REST endpoint
 * answers an object envelope `{"total_count":N,"jobs":[...]}`, and
 * `gh api --paginate` passes it through unchanged.
 */
export const GH_RUN_JOBS = {
  total_count: 2,
  jobs: [
    { id: 7001, name: "build", status: "completed", conclusion: "failure" },
    { id: 7002, name: "lint", status: "completed", conclusion: "success" },
  ],
};

/** The concatenated failed-job log `gh run view --log-failed` prints. */
export const GH_RUN_FAILED_LOG = "build  | error: expected 1 to be 2\n";

/** `glab api /projects/:id/pipelines/:pid/jobs` rows. */
export const GL_PIPELINE_JOBS = [
  { id: 8001, name: "build", status: "failed" },
  { id: 8002, name: "lint", status: "success" },
];

/** One GitLab job's trace rows (`glab api /projects/:id/jobs/:id/trace`). */
export const GL_JOB_TRACE = { id: 8001, name: "build", trace: "TRACE-MARKER-8001 FAILED test_x\n" };
