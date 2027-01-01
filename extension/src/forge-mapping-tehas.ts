/**
 * forge-mapping-tehas — the one mapper from tehas-forge's JSON envelope to the
 * normalized forge types.
 *
 * The tehas native face answers exactly ONE envelope per call on stdout, on
 * success and on failure:
 * `{forge, port, method, project, ok, data, more, error}`. One envelope shape
 * gets one parser and one mapper: a second reader would be a second source of
 * truth about what the host said. `data` is the port record serialised
 * mechanically — snake_case fields, enums as strings, variants as `{"kind":…,
 * …}`, missing optionals as `null`, times in RFC 3339. Unknown fields are
 * ignored; the contract major is checked HERE because it is the one field that
 * decides whether anything below it can be trusted: this backend speaks
 * major `1` and refuses any other with an unread that names it.
 *
 * An answer this module cannot read is never read as empty or as ok: every
 * unreadable shape throws `TehasForgeError` with kind `unread` (repo doctrine:
 * silence is never a pass). Turning a host FAILURE (exit code + `error.kind`)
 * into the refusal sentence the merge drivers classify is the sibling module
 * `forge-tehas-failure.ts`; this one maps answers.
 */

import { ForgeFieldError } from "./forge-mapping.ts";
import { hasOverflowMarker } from "./forge-overflow.ts";
import type { NormalizedReview } from "./forge-reviews.ts";
import type {
  IssueState,
  NormalizedCICheck,
  NormalizedCIRun,
  NormalizedComment,
  NormalizedIssue,
  NormalizedLabel,
  NormalizedPullRequest,
  NormalizedRepo,
  PullRequestState,
} from "./forge-types.ts";

/** The single stdout envelope every `tehas-forge … --json` call prints. */
export interface TehasEnvelope {
  forge: string;
  port?: string;
  method?: string;
  project?: string;
  ok: boolean;
  data: unknown;
  more?: boolean;
  error?: { kind?: string; detail?: string; message?: string };
}

/** The majors this backend speaks; the envelope's must be one of these. */
const SPEAK_MAJORS = ["1"];

/** A tehas failure the caller must see: the kind decides what it means. */
export class TehasForgeError extends Error {
  readonly kind: string;
  readonly detail?: string;
  readonly exitCode?: number;
  constructor(kind: string, message: string, detail?: string, exitCode?: number) {
    super(message);
    this.name = "TehasForgeError";
    this.kind = kind;
    if (detail !== undefined) this.detail = detail;
    if (exitCode !== undefined) this.exitCode = exitCode;
  }
}

/** Parse the one envelope stdout must carry. Throws kind `unread` on anything else. */
export function parseTehasEnvelope(stdout: string, ctx: string): TehasEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw unread(`tehas-forge ${ctx}: unread — stdout is not parsable JSON`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw unread(`tehas-forge ${ctx}: unread — stdout is not one JSON object envelope`);
  }
  const o = parsed as Record<string, unknown>;
  if (typeof o.ok !== "boolean") {
    throw unread(`tehas-forge ${ctx}: unread — the envelope carries no boolean "ok"`);
  }
  // The major decides whether any field below can be trusted; the minor is
  // free to add fields this mapper ignores.
  const major = typeof o.forge === "string" ? o.forge.split(".")[0] : undefined;
  if (major === undefined || !SPEAK_MAJORS.includes(major)) {
    throw unread(
      `tehas-forge ${ctx}: unsupported contract major ${JSON.stringify(o.forge ?? null)} — this backend speaks ${SPEAK_MAJORS.map((m) => `major ${m} (forge "m.x")`).join(", ")}`,
    );
  }
  if (o.error !== undefined && (typeof o.error !== "object" || o.error === null)) {
    throw unread(`tehas-forge ${ctx}: unread — the envelope's "error" is not an object`);
  }
  return o as unknown as TehasEnvelope;
}

function unread(message: string): TehasForgeError {
  return new TehasForgeError("unread", message);
}

// ── Envelope data → normalized rows ───────────────────────────────────────

/** The record `data` must be for a view-shaped answer. */
export function tehasRecord(data: unknown, ctx: string): Record<string, unknown> {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw unread(`tehas-forge ${ctx}: unread — data is not one JSON object`);
  }
  return data as Record<string, unknown>;
}

/**
 * The rows of a list answer: `data` is the array itself or carries it under
 * its own name (checked before the generic `rows`/`items` fallbacks). An
 * answer with no row array anywhere is unread, not "no rows".
 */
export function tehasRows(data: unknown, keys: string[], ctx: string): unknown[] {
  if (Array.isArray(data)) return data;
  if (typeof data === "object" && data !== null) {
    const o = data as Record<string, unknown>;
    for (const key of [...keys, "rows", "items"]) {
      const v = o[key];
      if (Array.isArray(v)) return v;
    }
  }
  throw unread(`tehas-forge ${ctx}: unread — data carries no row array`);
}

/** The text answer of a text-carrying read (`diff`, `log`). */
export function tehasText(data: unknown, field: string, ctx: string): string {
  if (typeof data === "string") return data;
  if (typeof data === "object" && data !== null) {
    const o = data as Record<string, unknown>;
    const v = o[field] ?? o.text;
    if (typeof v === "string") return v;
  }
  throw unread(`tehas-forge ${ctx}: unread — data carries no "${field}" text`);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function req<T>(o: Record<string, unknown>, field: string, source: string): T {
  const v = o[field];
  if (v === undefined || v === null) throw new ForgeFieldError(field, source);
  return v as T;
}

/** The mechanical serialization names an author plainly, or as a small record. */
function authorOf(row: Record<string, unknown>): string | undefined {
  const a = row.author;
  if (typeof a === "string") return a !== "" ? a : undefined;
  if (typeof a === "object" && a !== null) {
    const o = a as Record<string, unknown>;
    return str(o.login) ?? str(o.username) ?? str(o.name);
  }
  return undefined;
}

function labelsOf(value: unknown): NormalizedLabel[] {
  if (!Array.isArray(value)) return [];
  return value.map((raw) => {
    if (typeof raw === "string")
      return { name: raw, id: undefined, color: undefined, description: undefined };
    const o = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    return {
      name: str(o.name) ?? "",
      id: num(o.id),
      color: str(o.color),
      description: str(o.description),
    };
  });
}

function issueStateOf(v: unknown, ctx: string): IssueState {
  const u = (str(v) ?? "").toUpperCase();
  if (u === "OPEN" || u === "CLOSED") return u;
  throw new ForgeFieldError(`state ${JSON.stringify(v)}`, ctx);
}

function prStateOf(v: unknown, ctx: string): PullRequestState {
  const u = (str(v) ?? "").toUpperCase();
  if (u === "OPEN" || u === "MERGED" || u === "CLOSED") return u;
  throw new ForgeFieldError(`state ${JSON.stringify(v)}`, ctx);
}

/** One blueprint record → NormalizedIssue. Labels arrive separately, from the ticket. */
export function mapTehasIssue(data: unknown, ctx: string): NormalizedIssue {
  const o = tehasRecord(data, ctx);
  return {
    number: req<number>(o, "number", ctx),
    title: str(o.title) ?? "",
    body: str(o.body) ?? "",
    state: issueStateOf(o.state, ctx),
    url: str(o.url) ?? "",
    author: authorOf(o),
    labels: labelsOf(o.labels),
    createdAt: str(o.created_at),
    updatedAt: str(o.updated_at),
  };
}

/** The issue rows of a `blueprint search` / `ticket recent` list answer. */
export function mapTehasIssueRows(data: unknown, keys: string[], ctx: string): NormalizedIssue[] {
  return tehasRows(data, keys, ctx).map((row) => {
    if (typeof row !== "object" || row === null) throw new ForgeFieldError("issue row", ctx);
    return mapTehasIssue(row, ctx);
  });
}

/** The mark names of a `ticket view` / `ticket marks` answer. */
export function tehasMarkNames(data: unknown, ctx: string): string[] {
  return tehasRows(data, ["marks", "labels"], ctx)
    .map((raw) =>
      typeof raw === "string" ? raw : (str((raw as Record<string, unknown>)?.name) ?? ""),
    )
    .filter((n) => n !== "");
}

/** One comment row → NormalizedComment (`by_me` is read separately by callers). */
export function mapTehasComment(raw: unknown, ctx: string): NormalizedComment {
  if (typeof raw !== "object" || raw === null) throw new ForgeFieldError("comment row", ctx);
  const o = raw as Record<string, unknown>;
  return {
    id: num(o.id),
    body: str(o.body) ?? "",
    url: str(o.url),
    createdAt: str(o.created_at),
  };
}

/** One change record → NormalizedPullRequest. */
export function mapTehasPr(data: unknown, ctx: string): NormalizedPullRequest {
  const o = tehasRecord(data, ctx);
  const mergeable = mergeableOf(o.mergeable);
  const mergeState = str(o.merge_state);
  const merge = o.merge_commit;
  const mergeCommitOid =
    str(o.squash_commit_sha) ??
    str(o.merge_commit_sha) ??
    (typeof merge === "string"
      ? merge
      : typeof merge === "object" && merge !== null
        ? str((merge as Record<string, unknown>).oid)
        : undefined);
  return {
    number: req<number>(o, "number", ctx),
    title: str(o.title) ?? "",
    body: str(o.body) ?? "",
    state: prStateOf(o.state, ctx),
    url: str(o.url) ?? "",
    headRefName: str(o.head_ref_name) ?? str(o.head_branch),
    baseRefName: str(o.base_ref_name) ?? str(o.base_branch),
    author: authorOf(o),
    mergeable,
    mergeStateStatus: mergeState === undefined ? null : mergeState.toUpperCase(),
    isDraft: typeof o.draft === "boolean" ? o.draft : undefined,
    ...(mergeCommitOid === undefined ? {} : { mergeCommitOid }),
    ...(typeof o.from_fork === "boolean" ? { crossRepository: o.from_fork } : {}),
    labels: labelsOf(o.labels),
    createdAt: str(o.created_at),
    updatedAt: str(o.updated_at),
  };
}

/** The mergeable variant/bool/string → the gh-shaped TRUE/FALSE/UNKNOWN|null. */
function mergeableOf(v: unknown): "TRUE" | "FALSE" | "UNKNOWN" | null {
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "string") {
    const u = v.toUpperCase();
    if (u === "TRUE" || u === "FALSE" || u === "UNKNOWN") return u;
    return null;
  }
  if (typeof v === "object" && v !== null) {
    const kind = str((v as Record<string, unknown>).kind)?.toUpperCase();
    if (kind === "TRUE" || kind === "FALSE" || kind === "UNKNOWN") return kind;
    if (kind === "MERGEABLE") return "TRUE";
    if (kind === "NOT_MERGEABLE") return "FALSE";
  }
  return null;
}

/** One `change checks` row set → NormalizedCICheck rows. */
export function mapTehasChecks(data: unknown, ctx: string): NormalizedCICheck[] {
  return tehasRows(data, ["checks"], ctx).map((raw) => {
    if (typeof raw !== "object" || raw === null) throw new ForgeFieldError("check row", ctx);
    const o = raw as Record<string, unknown>;
    const bucket = str(o.bucket);
    return {
      name: str(o.name) ?? "(unnamed)",
      state: (str(o.state) ?? "").toUpperCase(),
      bucket: bucket?.toUpperCase(),
      url: str(o.url),
    };
  });
}

/** One `change reviews` row set → NormalizedReview rows. */
export function mapTehasReviews(data: unknown, ctx: string): NormalizedReview[] {
  return tehasRows(data, ["reviews"], ctx).map((raw) => {
    if (typeof raw !== "object" || raw === null) throw new ForgeFieldError("review row", ctx);
    const o = raw as Record<string, unknown>;
    return {
      author: authorOf(o),
      state: (str(o.state) ?? "").toUpperCase(),
      body: str(o.body) ?? "",
      submittedAt: str(o.submitted_at),
    };
  });
}

/** One `run view` record → NormalizedCIRun. */
export function mapTehasRun(data: unknown, ctx: string): NormalizedCIRun {
  const o = tehasRecord(data, ctx);
  const id = num(o.id);
  if (id === undefined) throw new ForgeFieldError("id", ctx);
  return {
    id,
    name: str(o.name),
    status: (str(o.status) ?? "").toUpperCase(),
    conclusion: str(o.conclusion) === undefined ? null : (str(o.conclusion)?.toUpperCase() ?? null),
    url: str(o.url) ?? "",
    headBranch: str(o.head_branch),
  };
}

/**
 * `code facts` + `code merge-ways` → NormalizedRepo. The merge-ways answer is
 * the array of way names the repo allows (each of `merge`/`squash`/`rebase`),
 * or the same array under `ways`; a way absent is not allowed. Anything else
 * is unread — a merge-way guessed from bytes that did not name it would pick
 * the method a cycle merges with.
 */
export function mapTehasRepo(facts: unknown, mergeWays: unknown, ctx: string): NormalizedRepo {
  const f = tehasRecord(facts, `${ctx} facts`);
  const owner = str(f.owner) ?? "";
  const name = str(f.name) ?? "";
  const ways = Array.isArray(mergeWays)
    ? mergeWays
    : typeof mergeWays === "object" && mergeWays !== null
      ? (mergeWays as Record<string, unknown>).ways
      : undefined;
  if (!Array.isArray(ways))
    throw unread(`tehas-forge ${ctx}: unread — merge-ways carries no way array`);
  const allowed = new Set(
    ways.filter((w): w is string => typeof w === "string").map((w) => w.toUpperCase()),
  );
  return {
    name: name === "" ? `${owner}/${name}` : owner === "" ? name : `${owner}/${name}`,
    owner,
    url: str(f.url) ?? str(f.web_url) ?? "",
    defaultBranch: str(f.default_branch) ?? "",
    squashMergeAllowed: allowed.has("SQUASH"),
    mergeCommitAllowed: allowed.has("MERGE") || allowed.has("MERGE_COMMIT"),
    rebaseMergeAllowed: allowed.has("REBASE"),
  };
}

/**
 * The marked overflow comment(s) of a tehas thread, written by the issue's own
 * author. The tehas thread row names its author plainly and carries `by_me`;
 * the author rule is the security half — the marker is a fixed string anyone
 * can post, so a row whose author is not the issue's author (or is unnamed)
 * contributes nothing, and only the FIRST author-marked row counts.
 */
export function tehasMarkedBodies(rows: unknown[], issueAuthor: string | undefined): string[] {
  if (issueAuthor === undefined) return [];
  for (const raw of rows) {
    if (typeof raw !== "object" || raw === null) continue;
    const o = raw as Record<string, unknown>;
    const body = str(o.body);
    if (body === undefined || !hasOverflowMarker(body)) continue;
    const author = authorOf(o);
    if (author === undefined || author !== issueAuthor) continue;
    return [body];
  }
  return [];
}
