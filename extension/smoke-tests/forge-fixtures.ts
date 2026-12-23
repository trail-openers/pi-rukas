/**
 * forge-fixtures — side-effect-free fixtures shared by the forge S2 smoke
 * tests (test-forge-github.ts, test-forge-gitlab.ts, test-forge-merge-
 * readiness.ts, test-forge-ci-watch.ts).
 *
 * Extracted so each test imports the typed fixtures WITHOUT executing the
 * other tests' top-level assertions and `process.exit` — importing an
 * executable test file runs it (the work-driver-merged-fixtures.ts
 * precedent, issue #356).
 *
 * This module MUST stay free of assertions, top-level execution, and
 * process.exit.
 *
 * `mkExec` also answers the read-back rows the forge layer's #2936 write
 * confirmation asks for. Those are separate keys (`gh issue view N --json
 * comments`, the GitLab `.../notes` list, `glab issue view N --output json`) so
 * a test that wants to drive a stored text the write did NOT send can still
 * inject one; a test that leaves them out gets the honest text below, which is
 * why the comment fixtures carry the bodies the existing rows post. A read the
 * fake cannot make answers `""`, which the transport reports as UNCONFIRMED —
 * never as a stored difference — so a read-back key a test forgot shows up as
 * a missing row, not as a false failed write.
 */

import type { ForgeDetection } from "../src/forge-detect.ts";
import type { VerifyExecFn } from "../src/work-driver-git.ts";
import { bodyEcho } from "./lib/forge-body-echo.ts";
import { readBackAnswer, readBackIsRead } from "./lib/forge-read-back-model.ts";

export { readBackIsRead } from "./lib/forge-read-back-model.ts";

/**
 * A `mkExec`-style command-substring fake, with a calls array.
 *
 * `opts` records the exec options object passed to the fake per call,
 * positionally aligned with `calls` (issue #636: tests need to observe
 * the `timeout` applied at readiness call sites). The `calls` array keeps
 * its string shape for the existing seven consumers.
 */
export function mkExec(
  o: Record<string, { stdout?: string; stderr?: string; error?: boolean }> = {},
  readBack?: (cmd: string, argv?: string[]) => string | undefined,
): { fn: VerifyExecFn; calls: string[]; opts: Array<Record<string, unknown> | undefined> } {
  const calls: string[] = [];
  const opts: Array<Record<string, unknown> | undefined> = [];
  // The bodies this fake saw handed to the CLI, oldest first (#2936): a write
  // records what it carried, and a confirmation read answers with those bytes.
  const sent: string[] = [];
  const fn: VerifyExecFn = async (cmd, o2) => {
    // #2936 — the confirmation's baseline is the string the layer handed the
    // transport, and the fake's own canned stdout is never that string. So the
    // command that CARRIES a body (a file behind `--body-file` / `--field`, or one
    // `-d` element) is recorded once, and every confirmation read afterwards answers
    // with exactly those bytes: agreement means the transport carried the text, and a
    // command that carried the pointer instead fails its own write — the field run's
    // defect, visible in the fake. A test that wants a stored text that DISAGREES
    // keys the read command itself, and its key wins. Recorded at the point the
    // command is answered (below), so a write whose reply the test made unreadable
    // never logs bytes the forge never got.
    // An argv call is recorded as `cmd` + its argv, so a fixture can key on the
    // whole command (`mkExec` matches on `cmd` alone, and an argv exec's `cmd` is
    // the bare executable — keying on that would let it collide with every other
    // call to the same binary). The string form is recorded unchanged, so the
    // existing consumers' keys are unaffected.
    const key = o2?.argv ? [cmd, ...(o2.argv as string[])].join(" ") : cmd;
    const argvFor = o2?.argv as string[] | undefined;
    calls.push(key);
    opts.push(o2 as Record<string, unknown> | undefined);
    // #2936 — the confirmation reads are answered by the model BEFORE the caller's
    // canned stdout. A fixture keyed on `glab issue view 42` matches that read as
    // literally as it matches the row's own `issueView`, and letting the canned row
    // answer the confirmation would compare the write against a string the fixture
    // invented — agreement bought from the fixture, not earned from the transport.
    if (readBack !== undefined) {
      const modelled = readBackAnswer(key, o, readBack, argvFor, sent);
      if (modelled !== undefined) return { stdout: modelled };
    }
    // #2936 — with no per-test model supplied, the bytes the write carried answer
    // the confirmation, unless the test named this read itself (its key wins, so a
    // row can drive a stored text that disagrees).
    if (readBack === undefined && sent.length > 0 && readBackIsRead(cmd, argvFor)) {
      const named = Object.keys(o).some((k) => key.includes(k));
      if (!named) {
        const modelled = readBackAnswer(key, o, undefined, argvFor, sent);
        if (modelled !== undefined) return { stdout: modelled };
      }
    }
    for (const [k, v] of Object.entries(o)) {
      if (key.includes(k)) {
        if (v.error) {
          const e = new Error(v.stderr ?? "err") as Error & { stderr?: string };
          e.stderr = v.stderr;
          throw e;
        }
        // A write records the bytes it was handed, so the read that follows can
        // answer with them. Only a command that CARRIES a body counts, and only one
        // whose reply this fake did not carry a body for itself: a read (the view or
        // the notes list) whose canned reply happens to hold a `body=` / `-d` token is
        // not somebody publishing a body, and logging it would let a row's own fixture
        // text masquerade as the forge's stored text. Keyed on the ANSWER, not the
        // command: a broad key like `glab` matches the write too, and excluding keyed
        // commands there would leave the write with nothing to record.
        if (!readBackIsRead(cmd, argvFor) && !/"(body|description)"\s*:/.test(v.stdout ?? "")) {
          const carried = readBack?.(cmd, argvFor) ?? bodyEcho(cmd, argvFor);
          if (carried !== undefined) sent.push(carried);
        }
        return { stdout: v.stdout ?? "", stderr: v.stderr };
      }
    }
    const back = readBackAnswer(key, o, readBack, argvFor, sent);
    if (back !== undefined) return { stdout: back };
    return { stdout: "" };
  };
  return { fn, calls, opts };
}

/** GitHub detection: github.com, owner/repo from the URL. */
export function ghDetection(owner: string, repo: string): ForgeDetection {
  return {
    forge: "github",
    host: "github.com",
    remote: "origin",
    url: `https://github.com/${owner}/${repo}.git`,
    source: "known-host",
  };
}

/** GitLab detection: gitlab.com, owner/repo from the URL. */
export function glDetection(owner: string, repo: string): ForgeDetection {
  return {
    forge: "gitlab",
    host: "gitlab.com",
    remote: "origin",
    url: `https://gitlab.com/${owner}/${repo}.git`,
    source: "known-host",
  };
}

// ── GitHub JSON fixtures (camelCase, GraphQL --json convention) ──────────

/** `gh issue view N --json …` (camelCase). */
export const GH_ISSUE = {
  number: 42,
  title: "A GitHub issue",
  body: "the issue body",
  state: "OPEN",
  url: "https://github.com/acme/widget/issues/42",
  author: { login: "dev" },
  labels: [{ name: "bug", id: 7, color: "d73a4a", description: "a bug" }],
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-02T00:00:00Z",
};

/** `gh pr view N --json …` (camelCase). */
export const GH_PR = {
  number: 17,
  title: "A GitHub PR",
  body: "the PR body",
  state: "OPEN",
  url: "https://github.com/acme/widget/pull/17",
  headRefName: "feature/issue-17-x",
  baseRefName: "main",
  author: { login: "dev" },
  mergeable: "TRUE",
  mergeStateStatus: "CLEAN",
  labels: [{ name: "enhancement", id: 9, color: "a2eeff" }],
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-02T00:00:00Z",
};

/**
 * `gh issue view N --json comments` / `gh pr view N --json comments` — the
 * thread the read-back reads after a comment post. The newest row is the last
 * one, which is the rule `readStoredNewestComment` reads by.
 */
export const GH_COMMENTS = {
  comments: [
    { id: 1, body: "a comment", html_url: "u1" },
    { id: 2, body: "pr comment", html_url: "u2" },
  ],
};

/** `glab api .../issues/N/notes` — the same thread on the notes endpoint. */
export const GL_NOTES = [
  { id: 1, body: "a comment", author: { username: "dev" } },
  { id: 2, body: "pr comment", author: { username: "dev" } },
];

/** `gh pr checks N --json name,state,bucket` rows (gh 2.98.0; no isRequired). */
export const GH_CHECKS = [
  { name: "ci", state: "completed", bucket: "pass" },
  { name: "lint", state: "completed", bucket: "pass" },
];

/**
 * `gh api /repos/o/r/actions/runs/:id` — the single-run GET (REST snake_case).
 * The run's number is `id`; `url` is the api URL and `html_url` the page a
 * human opens, matching what the cloud REST API actually answers.
 */
export const GH_RUN_RUNNING = {
  id: 901,
  name: "CI",
  status: "in_progress",
  conclusion: null,
  url: "https://api.github.com/repos/acme/widget/actions/runs/901",
  html_url: "https://github.com/acme/widget/actions/runs/901",
  head_branch: "feature/issue-17-x",
};

/** The same run completed. Keeps `database_id` alongside `id` to pin the mapper's fallback. */
export const GH_RUN_DONE = {
  id: 901,
  database_id: 901,
  name: "CI",
  status: "completed",
  conclusion: "success",
  url: "https://api.github.com/repos/acme/widget/actions/runs/901",
  html_url: "https://github.com/acme/widget/actions/runs/901",
  head_branch: "feature/issue-17-x",
};

/** `gh repo view --json …` (camelCase). */
export const GH_REPO = {
  nameWithOwner: "acme/widget",
  url: "https://github.com/acme/widget",
  defaultBranchRef: { name: "main" },
  squashMergeAllowed: true,
  mergeCommitAllowed: true,
  rebaseMergeAllowed: false,
};

// ── GitLab JSON fixtures (snake_case, uniform convention) ────────────────

/** `glab issue view N --output json` (snake_case). */
export const GL_ISSUE = {
  iid: 42,
  title: "A GitLab issue",
  description: "the issue body",
  state: "opened",
  web_url: "https://gitlab.com/acme/widget/-/issues/42",
  author: { username: "dev" },
  labels: ["bug"],
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-02T00:00:00Z",
};

/**
 * `glab mr view N --output json` (snake_case). Does NOT include the four
 * readiness fields — those come from the REST API (`glab api`), not the
 * view command. The readiness path uses the REST API directly.
 */
export const GL_MR_VIEW = {
  iid: 17,
  title: "A GitLab MR",
  description: "the MR body",
  state: "opened",
  web_url: "https://gitlab.com/acme/widget/-/merge_requests/17",
  source_branch: "feature/issue-17-x",
  target_branch: "main",
  author: { username: "dev" },
  labels: ["enhancement"],
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-02T00:00:00Z",
};

/**
 * `glab api /projects/:id/merge_requests/:iid` (REST, snake_case). Carries
 * the four readiness fields the epic spec names, plus `diff_refs.head_sha`:
 * the normalized MR (`mapGlMr`) drops them and the pipeline, so the raw reply is the
 * only place a caller can read which commit its verdict is about.
 *
 * `detailed_merge_status` is a value from GitLab's own documented enum — the one
 * a ready MR answers with. A fixture carrying a name the API never emits makes
 * every readiness test in the repo pass over a table that matches no real reply.
 */
export const GL_MR = {
  iid: 17,
  title: "A GitLab MR",
  description: "the MR body",
  state: "opened",
  web_url: "https://gitlab.com/acme/widget/-/merge_requests/17",
  source_branch: "feature/issue-17-x",
  target_branch: "main",
  author: { username: "dev" },
  labels: ["enhancement"],
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-02T00:00:00Z",
  detailed_merge_status: "mergeable",
  has_conflicts: false,
  blocking_discussions_resolved: true,
  approvals_left: 0,
  diff_refs: { base_sha: "a".repeat(40), head_sha: "b".repeat(40), start_sha: "c".repeat(40) },
  open_pipeline: { id: 5001, status: "running" },
};

/** A MR in `checking` state (retryable UNKNOWN). */
export const GL_MR_CHECKING = {
  ...GL_MR,
  detailed_merge_status: "checking",
  has_conflicts: false,
  blocking_discussions_resolved: true,
  approvals_left: 0,
};

/** `glab api /projects/:id/pipelines/:pid` (snake_case). */
export const GL_PIPELINE_RUNNING = {
  id: 5001,
  name: null,
  status: "running",
  web_url: "https://gitlab.com/acme/widget/-/pipelines/5001",
  ref: "feature/issue-17-x",
};

export const GL_PIPELINE_DONE = {
  id: 5001,
  name: null,
  status: "success",
  web_url: "https://gitlab.com/acme/widget/-/pipelines/5001",
  ref: "feature/issue-17-x",
};

/**
 * `glab api /projects/:id/pipelines/:pid/jobs` rows (snake_case).
 *
 * `allow_failure` is a real field on every row of that endpoint, so the fixture
 * carries it: the merge-evidence gate grades an allow-failure `manual`/`skipped`
 * row as passing, and a fixture that omitted it would hide the difference
 * between "allowed to fail" and "the row did not say".
 */
export const GL_JOBS = [
  { name: "build", status: "success", allow_failure: false },
  { name: "test", status: "success", allow_failure: false },
];

/** `glab api /projects/:id` project row (snake_case). */
export const GL_PROJECT = {
  path_with_namespace: "acme/widget",
  web_url: "https://gitlab.com/acme/widget",
  default_branch: "main",
  merge_method: "squash",
  squash_option: "squash_and_commit",
};

// ── #2160 rows for the `forge_read` read surface ───────────────────────
// Each row is the exact payload the command builder in forge-commands.ts makes
// the CLI answer, so the read-coverage test pins the whole path (builder →
// exec seam → mapper) against the same fake the forge suites use.

/** `gh issue view N --json comments` — a single object, not a bare array. */
export const GH_ISSUE_COMMENTS = {
  comments: [
    {
      id: 11,
      body: "first note",
      html_url: "https://github.com/acme/widget/issues/42#issuecomment-11",
      created_at: "2026-09-03T00:00:00Z",
    },
  ],
};

/** `glab api /projects/:id/issues/:iid/notes` — a bare array. */
export const GL_ISSUE_NOTES = [
  {
    id: 21,
    body: "first note",
    web_url: "https://gitlab.com/acme/widget/-/issues/42#note_21",
    created_at: "2026-09-03T00:00:00Z",
  },
];

/** `gh pr view N --json comments`. */
export const GH_PR_COMMENTS = {
  comments: [
    {
      id: 31,
      body: "review note",
      html_url: "https://github.com/acme/widget/pull/17#issuecomment-31",
      created_at: "2026-09-04T00:00:00Z",
    },
  ],
};

/** `glab api /projects/:id/merge_requests/:iid/notes`. */
export const GL_MR_NOTES = [
  {
    id: 41,
    body: "review note",
    web_url: "https://gitlab.com/acme/widget/-/merge_requests/17#note_41",
    created_at: "2026-09-04T00:00:00Z",
  },
];

/** `gh issue list … --json number,title,state,url` rows — also the search rows. */
export const GH_ISSUE_LIST = [
  {
    number: 42,
    title: "A GitHub issue",
    state: "OPEN",
    url: "https://github.com/acme/widget/issues/42",
  },
];

/** `gh issue list --search … --json …` rows. */
export const GH_ISSUE_SEARCH = GH_ISSUE_LIST;

/** `glab issue list --output json` rows (snake_case). */
export const GL_ISSUE_LIST = [
  {
    iid: 42,
    title: "A GitLab issue",
    description: "the issue body",
    state: "opened",
    web_url: "https://gitlab.com/acme/widget/-/issues/42",
    author: { username: "dev" },
    labels: ["bug"],
    created_at: "2026-09-01T00:00:00Z",
    updated_at: "2026-09-02T00:00:00Z",
  },
];

/** `glab issue list --search … --output json` rows. */
export const GL_ISSUE_SEARCH = GL_ISSUE_LIST;

/** `gh pr list --json …` rows. */
export const GH_PR_LIST = [
  {
    number: 17,
    title: "A GitHub PR",
    body: "the PR body",
    state: "OPEN",
    url: "https://github.com/acme/widget/pull/17",
    headRefName: "feature/issue-17-x",
    baseRefName: "main",
    labels: [],
  },
];

/** `glab mr list --output json` rows. */
export const GL_MR_LIST = [
  {
    iid: 17,
    title: "A GitLab MR",
    description: "the MR body",
    state: "opened",
    web_url: "https://gitlab.com/acme/widget/-/merge_requests/17",
    source_branch: "feature/issue-17-x",
    target_branch: "main",
    author: { username: "dev" },
    labels: [],
  },
];
