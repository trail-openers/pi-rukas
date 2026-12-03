/**
 * forge-mapping — field mappers between forge-native JSON and the
 * normalized types in `forge-types.ts` (S2 of epic #608).
 *
 * Per-endpoint JSON convention asymmetry (epic #608):
 *   - GitHub GraphQL (`gh … --json`): camelCase — `number`, `body`, `OPEN`,
 *     `headRefName`, `url`.
 *   - GitHub REST (`gh api`): snake_case (CI).
 *   - GitLab (`glab … --output json` / `glab api`): uniform snake_case —
 *     `iid`, `description`, `opened`, `source_branch`, `web_url`.
 *
 * Every mapper is pure and total: a missing optional field yields
 * `undefined`/`null`; a missing REQUIRED field (number/iid, state, …)
 * throws `ForgeFieldError`, which the forge entry points convert into the
 * fail-closed result shape.
 */

import { glJobIsBlocking } from "./forge-gl-grade.ts";
import type {
  NormalizedCICheck,
  NormalizedCIRun,
  NormalizedComment,
  NormalizedIssue,
  NormalizedLabel,
  NormalizedPullRequest,
  NormalizedRepo,
} from "./forge-types.ts";

/** Thrown by mappers when a required field is missing or malformed. */
export class ForgeFieldError extends Error {
  constructor(field: string, source: string) {
    super(`forge mapping: required field "${field}" missing or malformed in ${source}`);
    this.name = "ForgeFieldError";
  }
}

function req<T>(obj: Record<string, unknown>, field: string, source: string): T {
  const v = obj[field];
  if (v === undefined || v === null) throw new ForgeFieldError(field, source);
  return v as T;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

// ── Labels ────────────────────────────────────────────────────────────────

/** gh `--json labels` rows: `{name, id, color, description}` (camelCase). */
export function mapGhIssueLabel(raw: unknown): NormalizedLabel {
  const o = raw as Record<string, unknown>;
  return {
    name: str(o.name) ?? "",
    id: num(o.id),
    color: str(o.color),
    description: str(o.description),
  };
}

/** glab label rows: an issue or MR lists bare names; a label listing gives `{name, color, description}`. */
export function mapGlIssueLabel(raw: unknown): NormalizedLabel {
  const o = (typeof raw === "string" ? { name: raw } : raw) as Record<string, unknown>;
  return {
    name: str(o.name) ?? "",
    id: num(o.id) ?? num(o.iid),
    color: str(o.color),
    description: str(o.description),
  };
}

// ── Comments / notes ─────────────────────────────────────────────────────────

/**
 * GitHub issue/PR comment rows (camelCase: `id`, `body`, `html_url`,
 * `created_at`). `gh issue comment N --body-file` prints the canonical
 * `…#issuecomment-<id>` URL; the list endpoint returns it as `html_url`.
 */
export function mapGhComment(raw: unknown): NormalizedComment {
  const o = raw as Record<string, unknown>;
  return {
    id: num(o.id),
    body: str(o.body) ?? "",
    url: str(o.html_url),
    createdAt: str(o.created_at),
  };
}

/** GitLab note rows (snake_case: `id`, `body`, `web_url`, `created_at`). */
export function mapGlComment(raw: unknown): NormalizedComment {
  const o = raw as Record<string, unknown>;
  return {
    id: num(o.id),
    body: str(o.body) ?? "",
    url: str(o.web_url),
    createdAt: str(o.created_at),
  };
}

// ── Issues ────────────────────────────────────────────────────────────────

/** gh `issue view --json …` (camelCase) → NormalizedIssue. */
export function mapGhIssue(raw: Record<string, unknown>): NormalizedIssue {
  const labels = Array.isArray(raw.labels) ? (raw.labels as unknown[]).map(mapGhIssueLabel) : [];
  return {
    number: req<number>(raw, "number", "gh issue view"),
    title: str(raw.title) ?? "",
    body: str(raw.body) ?? "",
    state: req<string>(raw, "state", "gh issue view").toUpperCase() as NormalizedIssue["state"],
    url: str(raw.url) ?? "",
    author: (raw.author as Record<string, unknown> | null | undefined)?.login as string | undefined,
    labels,
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
  };
}

/**
 * Like `mapGhIssue` but falls back to the known issue number when the
 * response lacks a `number` field (e.g. a bare `gh issue view` without
 * `--json` fields, or a test fake that omits it).
 */
export function mapGhIssueWithNumber(
  raw: Record<string, unknown>,
  fallback: number,
): NormalizedIssue {
  const r = { ...raw };
  if (r.number === undefined || r.number === null) r.number = fallback;
  return mapGhIssue(r);
}

/** glab `issue view --output json` (snake_case) → NormalizedIssue. */
export function mapGlIssue(raw: Record<string, unknown>): NormalizedIssue {
  const labels = Array.isArray(raw.labels) ? (raw.labels as unknown[]).map(mapGlIssueLabel) : [];
  const state = req<string>(raw, "state", "glab issue view").toLowerCase();
  return {
    number: req<number>(raw, "iid", "glab issue view"),
    title: str(raw.title) ?? "",
    body: str(raw.description) ?? "",
    state: (state === "opened"
      ? "OPEN"
      : state === "closed"
        ? "CLOSED"
        : state.toUpperCase()) as NormalizedIssue["state"],
    url: str(raw.web_url) ?? "",
    author: (raw.author as Record<string, unknown> | null | undefined)?.username as
      | string
      | undefined,
    labels,
    createdAt: str(raw.created_at),
    updatedAt: str(raw.updated_at),
  };
}

// ── Pull requests / MRs ───────────────────────────────────────────────────

/** gh `pr view --json …` (camelCase) → NormalizedPullRequest. */
export function mapGhPr(raw: Record<string, unknown>): NormalizedPullRequest {
  const labels = Array.isArray(raw.labels) ? (raw.labels as unknown[]).map(mapGhIssueLabel) : [];
  const mergeable = raw.mergeable;
  const mergeState = raw.mergeStateStatus;
  const isDraft = typeof raw.isDraft === "boolean" ? raw.isDraft : undefined;
  return {
    number: req<number>(raw, "number", "gh pr view"),
    title: str(raw.title) ?? "",
    body: str(raw.body) ?? "",
    state: req<string>(raw, "state", "gh pr view").toUpperCase() as NormalizedPullRequest["state"],
    url: str(raw.url) ?? "",
    headRefName: str(raw.headRefName),
    baseRefName: str(raw.baseRefName),
    author: (raw.author as Record<string, unknown> | null | undefined)?.login as string | undefined,
    mergeable:
      mergeable === "TRUE" || mergeable === "FALSE" || mergeable === "UNKNOWN" ? mergeable : null,
    mergeStateStatus: typeof mergeState === "string" ? mergeState : null,
    isDraft,
    labels,
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
  };
}

/**
 * Like `mapGhPr` but falls back to the known PR number when the response
 * lacks a `number` field (e.g. a bare `gh pr view` without `--json` fields,
 * or a test fake that omits it).
 */
export function mapGhPrWithNumber(
  raw: Record<string, unknown>,
  fallback: number,
): NormalizedPullRequest {
  const r = { ...raw };
  if (r.number === undefined || r.number === null) r.number = fallback;
  return mapGhPr(r);
}

function glDraftOf(raw: Record<string, unknown>): boolean | undefined {
  if (typeof raw.draft === "boolean") return raw.draft;
  return typeof raw.work_in_progress === "boolean" ? raw.work_in_progress : undefined;
}

/** glab `mr view --output json` (snake_case) → NormalizedPullRequest. */
export function mapGlMr(raw: Record<string, unknown>): NormalizedPullRequest {
  const labels = Array.isArray(raw.labels) ? (raw.labels as unknown[]).map(mapGlIssueLabel) : [];
  const state = req<string>(raw, "state", "glab mr view").toLowerCase();
  return {
    number: req<number>(raw, "iid", "glab mr view"),
    title: str(raw.title) ?? "",
    body: str(raw.description) ?? "",
    state: (state === "opened"
      ? "OPEN"
      : state === "merged"
        ? "MERGED"
        : state === "closed"
          ? "CLOSED"
          : state.toUpperCase()) as NormalizedPullRequest["state"],
    url: str(raw.web_url) ?? "",
    headRefName: str(raw.source_branch),
    baseRefName: str(raw.target_branch),
    author: (raw.author as Record<string, unknown> | null | undefined)?.username as
      | string
      | undefined,
    // GitLab's view payload does not carry a mergeable/mergeStateStatus pair
    // — readiness is composed separately (see forge-merge.ts).
    mergeable: null,
    mergeStateStatus: null,
    // #1292 — GitLab's `draft` (or the older `work_in_progress` alias).
    isDraft: glDraftOf(raw),
    labels,
    createdAt: str(raw.created_at),
    updatedAt: str(raw.updated_at),
  };
}

// ── CI checks ─────────────────────────────────────────────────────────────

/** gh `pr checks --json name,state,bucket` rows → NormalizedCICheck. */
export function mapGhChecks(rows: unknown): NormalizedCICheck[] {
  if (!Array.isArray(rows)) throw new ForgeFieldError("checks rows", "gh pr checks");
  return (rows as Record<string, unknown>[]).map((r) => {
    const state = (str(r.state) ?? "").toUpperCase();
    const bucket = str(r.bucket);
    // If the check is completed but the bucket is fail/error, the effective
    // state is FAIL (the state field is the check-run state, the bucket is
    // the pass/fail verdict).
    const effectiveState = state === "COMPLETED" && bucket ? bucket.toUpperCase() : state;
    return {
      name: str(r.name) ?? "(unnamed)",
      state: effectiveState,
      bucket: bucket?.toUpperCase(),
    };
  });
}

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

/** gh REST `run list` rows (snake_case: `database_id`, `head_branch`) → NormalizedCIRun. */
export function mapGhRun(raw: Record<string, unknown>): NormalizedCIRun {
  return {
    id: req<number>(raw, "database_id", "gh api run list"),
    name: str(raw.name),
    status: (str(raw.status) ?? "").toUpperCase(),
    conclusion: (str(raw.conclusion) ?? null)?.toUpperCase() ?? null,
    url: str(raw.url) ?? "",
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

// ── Repo settings ─────────────────────────────────────────────────────────

/** gh `repo view --json …` (camelCase) → NormalizedRepo. */
export function mapGhRepo(raw: Record<string, unknown>): NormalizedRepo {
  return {
    name: str((raw.nameWithOwner as string) ?? "") ?? "",
    owner: str((raw.nameWithOwner as string)?.split("/")[0]) ?? "",
    url: str(raw.url) ?? "",
    defaultBranch: ((raw.defaultBranchRef as Record<string, unknown> | null)?.name as string) ?? "",
    squashMergeAllowed: req<boolean>(raw, "squashMergeAllowed", "gh repo view"),
    mergeCommitAllowed: req<boolean>(raw, "mergeCommitAllowed", "gh repo view"),
    rebaseMergeAllowed: req<boolean>(raw, "rebaseMergeAllowed", "gh repo view"),
  };
}

/**
 * glab project row (snake_case) → NormalizedRepo.
 *
 * GitLab encodes merge capability in TWO enums:
 *   - `merge_method`: `merge_commit` | `fast_forward_merge` | `squash`
 *   - `squash_option`: `squash_and_commit` | `no_fast_forward` | `squash_by_default`
 * The normalized booleans are derived so a caller can ask "can I squash-merge?"
 * uniformly: squash is allowed iff the method is `squash` OR squash is
 * available alongside `merge_commit`/`fast_forward_merge` with a non-
 * `no_fast_forward` squash option.
 */
export function mapGlRepo(raw: Record<string, unknown>): NormalizedRepo {
  const pathWithNs = str(raw.path_with_namespace) ?? "";
  const mergeMethod = str(raw.merge_method) ?? "merge_commit";
  const squashOption = str(raw.squash_option) ?? "squash_and_commit";
  const squashAllowed = mergeMethod === "squash" || squashOption !== "no_fast_forward";
  return {
    name: pathWithNs,
    owner: pathWithNs.split("/")[0] ?? "",
    url: str(raw.web_url) ?? "",
    defaultBranch: str(raw.default_branch) ?? "",
    squashMergeAllowed: squashAllowed,
    mergeCommitAllowed: mergeMethod !== "squash",
    rebaseMergeAllowed: false,
    mergeMethod,
    squashOption,
  };
}

/**
 * Build a minimal NormalizedPullRequest from a plain-text PR URL response.
 * Used as a fallback when `gh pr create` returns a URL instead of JSON.
 *
 * `parsed.url` is optional because `parsePrNumberFromResponse` extracts it
 * only when the response is JSON (the plain-text URL shape only carries the
 * number, not the full URL); the caller can post-fill `url` from the
 * trimmed stdout if it wants the full URL on the result.
 */
export function makeMinimalPr(parsed: { number: number; url?: string }): NormalizedPullRequest {
  return {
    number: parsed.number,
    title: "",
    body: "",
    state: "" as NormalizedPullRequest["state"],
    url: parsed.url ?? "",
    headRefName: undefined,
    baseRefName: undefined,
    author: undefined,
    mergeable: null,
    mergeStateStatus: null,
    labels: [],
    createdAt: undefined,
    updatedAt: undefined,
  };
}

/**
 * Build a minimal NormalizedIssue from a plain-text issue URL response.
 * Used when `gh issue create` returns a URL (it has no `--json` flag).
 * Mirror of `makeMinimalPr`; the issue shape has no mergeable/mergeStateStatus.
 */
export function makeMinimalIssue(parsed: { number: number; url?: string }): NormalizedIssue {
  return {
    number: parsed.number,
    title: "",
    body: "",
    state: "" as NormalizedIssue["state"],
    url: parsed.url ?? "",
    author: undefined,
    labels: [],
    createdAt: undefined,
    updatedAt: undefined,
  };
}

/**
 * Parse a PR number from a forge response that may be JSON or plain text.
 *
 * The adapter issues `gh pr create --json number,title,state,url` which
 * returns JSON. But the pre-migration driver issued `gh pr create` (no
 * `--json`) which returns a plain URL. This helper handles both shapes:
 *   - JSON: `JSON.parse(stdout).number`
 *   - Plain text URL: regex `/pull/(\d+)/` or `/-/merge_requests/(\d+)/`
 */
export function parsePrNumberFromResponse(
  stdout: string,
): { number: number; url?: string } | undefined {
  // Try JSON first.
  try {
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    const n = parsed.number ?? parsed.iid;
    if (typeof n === "number" && Number.isFinite(n)) {
      return {
        number: n,
        url:
          typeof parsed.url === "string"
            ? parsed.url
            : typeof parsed.web_url === "string"
              ? parsed.web_url
              : undefined,
      };
    }
    return undefined;
  } catch {
    // Not JSON — try plain-text URL extraction.
  }
  // Plain-text URL shapes: the URL is the trimmed line, but the capture must
  // stop at `#` (anchor fragments like `#discussion_r123`) or whitespace so
  // the caller carries a CLEAN url, not the fragment-carrying prose.
  const ghPull = stdout.match(/https?:\/\/[^\s#]+\/pull\/(\d+)/);
  if (ghPull?.[1]) return { number: Number.parseInt(ghPull[1], 10), url: ghPull[0] };
  const ghIssue = stdout.match(/https?:\/\/[^\s#]+\/issues\/(\d+)/);
  if (ghIssue?.[1]) return { number: Number.parseInt(ghIssue[1], 10), url: ghIssue[0] };
  const glMr = stdout.match(/https?:\/\/[^\s#]+-\/merge_requests\/(\d+)/);
  if (glMr?.[1]) return { number: Number.parseInt(glMr[1], 10), url: glMr[0] };
  const glIssue = stdout.match(/https?:\/\/[^\s#]+-\/issues\/(\d+)/);
  if (glIssue?.[1]) return { number: Number.parseInt(glIssue[1], 10), url: glIssue[0] };
  return undefined;
}

/** Parse a plain-text state string (e.g. `"OPEN"`, `"MERGED"`) into a NormalizedPullRequest. */
export function parsePlainTextPr(stdout: string, number: number): NormalizedPullRequest {
  const state = stdout.trim().toUpperCase();
  return {
    number,
    title: "",
    body: "",
    state: state as NormalizedPullRequest["state"],
    url: "",
    headRefName: undefined,
    baseRefName: undefined,
    author: undefined,
    mergeable: null,
    mergeStateStatus: null,
    labels: [],
    createdAt: undefined,
    updatedAt: undefined,
  };
}

/** Parse a plain-text body string into a NormalizedIssue. */
export function parsePlainTextIssue(stdout: string, number: number): NormalizedIssue {
  return {
    number,
    title: "",
    body: stdout,
    state: "" as NormalizedIssue["state"],
    url: "",
    author: undefined,
    labels: [],
    createdAt: undefined,
    updatedAt: undefined,
  };
}

/** Parse stdout as a JSON object. Throws on non-JSON. */
export function asRecord(stdout: string): Record<string, unknown> {
  return JSON.parse(stdout) as Record<string, unknown>;
}

/** Parse stdout as a JSON array. Throws on non-array JSON. */
export function asArray(stdout: string): unknown[] {
  const parsed = JSON.parse(stdout || "[]");
  if (!Array.isArray(parsed)) throw new Error(`forge: expected a JSON array, got ${typeof parsed}`);
  return parsed;
}

/**
 * The row count of a list reply, or `undefined` when the bytes are not a JSON
 * array. The caller must never treat that `undefined` as zero: the read that
 * decides "was this list truncated?" answering "no rows" for bytes it could not
 * read is how a truncated list is reported as a complete one.
 */
export function listRowCount(stdout: string): number | undefined {
  try {
    const parsed = JSON.parse(stdout || "[]");
    return Array.isArray(parsed) ? parsed.length : undefined;
  } catch {
    return undefined;
  }
}
