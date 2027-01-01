/**
 * forge-read-back — the seam that asks the forge what it stored for a write that
 * just landed.
 *
 * `forge-body-transport.ts` holds the RULE (equal after line-ending/trailing-newline
 * normalisation and, on GitHub, ASCII control removal, a stored path token is a
 * failed write, an unreadable forge is a named skip). This
 * module holds the READS that rule consults, and why each seam's read is the one
 * it is:
 *
 *   - a GitLab `glab api` write answers with the row it created, and that row
 *     carries the stored `body` / `description`. It is the same reply the write
 *     already paid for, so confirming a GitLab post costs NO extra call — which is
 *     also why it is trusted first: a second read of a mutable comment is a second
 *     moment, and this one is the moment the forge answered.
 *   - GitHub has no such reply. `gh issue comment` and `gh pr comment` print the
 *     comment's canonical URL and nothing else; `gh issue edit` answers JSON but the
 *     adapter's own field list is the view's, not the body's. So GitHub reads the
 *     comment back through the list read the adapter already builds.
 *   - a read that throws, or answers no text at all, is the forge saying nothing.
 *     It returns `undefined` — never `""`, which the rule would read as a body
 *     stored empty and report as a failed write when the truth is "unconfirmed". A
 *     read that was never answered at all (a stub executor, a forge with no such
 *     route) is the same absence and returns the same `undefined`: it has not failed
 *     to read, there was nothing to read, and an absence that surfaced as a throw
 *     came back as a create error whose retry files a duplicate in public.
 *
 * Split from `forge.ts` at the 500-line cap (AGENTS.md §12), in the same shape
 * `forge-comments.ts` and `forge-label-ops.ts` take: it receives the adapter's
 * `run` seam so every read goes through the one executor, its cwd, its buffer
 * bound and its timeout.
 */

import type { StoredTextRow } from "./forge-body-transport.ts";
import * as cmds from "./forge-commands.ts";
import type { ForgeType } from "./forge-detect.ts";
import { asArray, mapGlComment, mapGlIssue } from "./forge-mapping.ts";

/** The adapter's `run` seam, as `createForge` closes over it. */
export type ReadBackRun = <T>(
  cmd: string,
  map: (stdout: string) => T,
  extra?: { env?: NodeJS.ProcessEnv; maxBuffer?: number },
) => Promise<T>;
/** The text a read found, or `undefined` when the forge said nothing usable. */
function storedField(raw: unknown, field: string): string | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const value = (raw as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
}

/** Parse a reply into a row, or `undefined` for bytes that are not one.
 *
 * `asRecord` throws on bytes that are not JSON — and a CLI that answers a write
 * with a URL line, a banner, or nothing at all is ordinary, not an error. These
 * reads answer "the forge said nothing" for unreadable bytes so the transport
 * reports an UNCONFIRMED write; a parse failure that escaped would surface as a
 * failed write whose message is the parser's, which is a confident wrong answer
 * about a post that may well have landed. */
function row(stdout: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The GitLab reply to a write: the body the created/updated row carries.
 *
 * `field` is `body` for a note and `description` for an issue — the two names the
 * two endpoints use for the same text.
 */
export function storedTextFromWriteReply(stdout: string, field: string): string | undefined {
  return storedField(row(stdout), field);
}

/**
 * The write's own reply as the confirmation's source: `undefined` when the reply
 * carries no stored text (GitHub, or a GitLab reply that is not JSON), which sends
 * the caller to the read below rather than reporting a difference nobody read.
 */
export function storedTextFromReply(
  forge: ForgeType,
  stdout: string,
  field: string,
): string | undefined {
  if (forge !== "gitlab") return undefined;
  return storedTextFromWriteReply(stdout, field);
}

/** The row identity printed by a comment write, when the reply carries one. */
export function storedRowIdFromReply(stdout: string): string | number | undefined {
  const o = row(stdout);
  const id = o?.id;
  if (typeof id === "string" || typeof id === "number") return id;
  const url =
    typeof o?.web_url === "string"
      ? o.web_url
      : typeof o?.html_url === "string"
        ? o.html_url
        : stdout;
  return /#(?:issuecomment-|note_)(\d+)(?:\s|$)/.exec(url)?.[1];
}

/** The issue's stored description, read back after an edit. */
export async function readStoredIssueBody(
  forge: ForgeType,
  run: ReadBackRun,
  number: number,
): Promise<string | undefined> {
  return run(cmds.issueViewCmd(forge, number), (stdout) => {
    // A CLI that answered nothing at all is a read that did not happen, not an issue
    // whose description is empty: reported as `undefined` (UNCONFIRMED), so a silent
    // or empty answer can never be read as a stored difference from the sent body —
    // and never as a create error whose retry files a duplicate in public. RETURNED,
    // not thrown: an adapter that answers a command it was never given with no bytes (a
    // stub exec, a forge with no such route) has said NOTHING, which is the named skip,
    // and a throw here escapes the transport's skip arm as a create error.
    if (stdout.trim() === "") return undefined;
    const o = row(stdout);
    if (o === undefined) return undefined;
    // GitLab names the field `description` and `mapGlIssue` normalises it to
    // `body`; GitHub's `--json` field list already asks for `body`. One mapper
    // per forge, so the read agrees with every other issue read in the adapter.
    if (forge === "github") return storedField(o, "body");
    try {
      return mapGlIssue(o).body;
    } catch {
      return undefined;
    }
  });
}

/** The PR/MR description, read back after an edit. */
export async function readStoredPrBody(
  forge: ForgeType,
  run: ReadBackRun,
  number: number,
): Promise<string | undefined> {
  return run(cmds.prViewCmd(forge, number), (stdout) => {
    if (stdout.trim() === "") return undefined;
    const o = row(stdout);
    if (o === undefined) return undefined;
    return storedField(o, forge === "github" ? "body" : "description");
  });
}

/**
 * The comment rows of a thread read, in either shape the forges answer.
 *
 * GitHub answers one object carrying `comments`; GitLab's notes endpoint answers a
 * bare array. The two shapes are read apart rather than guessed at from the forge,
 * because a forge that answers the other shape is reported unconfirmed rather than
 * compared against nothing. `undefined` means "no thread was read" — never "a thread
 * of none", which is an empty array and means the same to the caller's rule as any
 * other read that found no text.
 */
function commentRows(forge: ForgeType, stdout: string): StoredTextRow[] | undefined {
  const trimmed = stdout.trim();
  let rows: unknown[] | undefined;
  if (trimmed.startsWith("[")) {
    try {
      rows = asArray(stdout);
    } catch {
      return undefined;
    }
  } else {
    const o = row(stdout);
    const carried = o === undefined ? undefined : o.comments;
    if (!Array.isArray(carried)) return undefined;
    rows = carried;
  }
  const bodies: StoredTextRow[] = [];
  for (const r of rows) {
    // GitLab names a note's text `body` too, but its author/ids are snake_case, so
    // the row still goes through the forge's own mapper for the text it keeps.
    const body =
      forge === "gitlab" && typeof r === "object" && r !== null
        ? safeGlCommentBody(r as Record<string, unknown>)
        : storedField(r, "body");
    const raw = typeof r === "object" && r !== null ? (r as Record<string, unknown>) : undefined;
    const id = raw?.id;
    const url =
      typeof raw?.url === "string"
        ? raw.url
        : typeof raw?.html_url === "string"
          ? raw.html_url
          : typeof raw?.web_url === "string"
            ? raw.web_url
            : undefined;
    if (typeof body === "string") {
      bodies.push({
        body,
        ...(typeof id === "string" || typeof id === "number" ? { id } : {}),
        ...(url === undefined ? {} : { url }),
      });
    }
  }
  return bodies;
}

/** A GitLab note row's text, or `undefined` for a row the mapper cannot read. */
function safeGlCommentBody(raw: Record<string, unknown>): string | undefined {
  try {
    return mapGlComment(raw).body;
  } catch {
    return undefined;
  }
}

/**
 * The stored rows of this post's thread, read back after the post.
 *
 * The list builders are the adapter's own, so the read is the same command the
 * idempotency check issues — one shape, one set of fixtures. It returns the WHOLE
 * page's rows and identities, not the newest row: an author who posts while this write is being
 * confirmed puts their own row on top of the thread, and a rule that compared only
 * the last row would report our good post as a failed write — a false failure whose
 * cost is the retry, which publishes the same text twice. The caller decides; a
 * thread with no text rows answers `undefined` (unconfirmed), never a comparison
 * against somebody else's comment.
 */
export async function readStoredCommentRows(
  forge: ForgeType,
  run: ReadBackRun,
  target: "issue" | "pr",
  number: number,
  // The thread read can be arbitrarily large — a PR with nine 64 KB comments is
  // 573 KB of JSON, over the adapter's ordinary 512 KB output bound — and this read
  // is a CONFIRMATION, not the feature. A bound it cannot carry would make the read
  // fail, and a failed read is an unconfirmed post, never a failed one; so the read
  // that answers "what did you store?" gets the larger bound the thread itself needs.
  maxBuffer = 4 * 1024 * 1024,
): Promise<StoredTextRow[] | undefined> {
  const cmd =
    target === "issue" ? cmds.issueCommentsCmd(forge, number) : cmds.prCommentsCmd(forge, number);
  return run(
    cmd,
    (stdout) => {
      const rows = commentRows(forge, stdout);
      return rows === undefined || rows.length === 0 ? undefined : rows;
    },
    { maxBuffer },
  );
}

/** The stored bodies form of the thread read, for callers that only need text. */
export async function readStoredNewestComment(
  forge: ForgeType,
  run: ReadBackRun,
  target: "issue" | "pr",
  number: number,
  maxBuffer?: number,
): Promise<string[] | undefined> {
  const rows = await readStoredCommentRows(forge, run, target, number, maxBuffer);
  return rows?.map((row) => row.body);
}
