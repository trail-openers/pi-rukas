/**
 * forge-overflow — the one marker and the one read for the full text a compact
 * filing puts in an issue's first comment.
 *
 * A filing over the byte budget files a compact description and posts the whole
 * drafted spec as the issue's first comment. That comment is part of the ticket's
 * contract: lean's direct prompt and the direct certificate's spec reader must see
 * the SAME bytes whether the spec was filed as one body or split into body plus
 * comment. So there is ONE constant that defines the comment's fixed marker line,
 * and ONE read per forge, behind the existing forge seam, that returns the issue
 * body together with the marked overflow comment(s) whose author is the issue's
 * author. A marker posted by somebody else contributes no text — anyone can write
 * the line, and a read that trusted the text alone would let a stranger replace a
 * ticket's contract.
 *
 * The author check is the whole security story of this read: the body is the
 * author's, the overflow is ours, and "ours" is decided by the forge's own answer
 * for who wrote the note, not by the note's contents.
 */
import type { ForgeType } from "./forge-detect.ts";
import { asArray, asRecord, mapGlComment } from "./forge-mapping.ts";

/** The fixed marker line, minted in ONE place so writer and reader cannot drift. */
export function overflowMarker(): string {
  return "[pi-rukas: full spec]";
}

/**
 * The comment's own text: the marker line, then EVERY byte of the full drafted spec.
 *
 * The marker is transport framing — the line that says "this comment is the rest of
 * the ticket's contract, written by its author" — and everything after it is the
 * body verbatim, written by ONE writer on each side of the seam. `full` is the
 * drafted text and nothing else: a comment that carried a heading, a rewrite or a
 * note of its own could not be reassembled into the bytes the operator reviewed,
 * which is the equivalence AC10 pins.
 */
export function overflowComment(full: string): string {
  return `${overflowMarker()}

${full}`;
}

/** Is this comment text one of ours? */
export function hasOverflowMarker(text: string): boolean {
  return text.trimStart().startsWith(overflowMarker());
}

/**
 * The comment's own text, with the marker line removed.
 *
 * The marker is TRANSPORT FRAMING — the line that says "this comment is the rest of
 * the ticket's contract, written by its author" — and it is not part of the contract
 * itself. A reassembly that kept it would hand the builder a byte string no single
 * body ever contained, and the split filing would parse differently from the same
 * spec filed whole, which is the equivalence the read exists to guarantee.
 */
export function withoutMarkerLine(text: string): string {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith(overflowMarker())) return text;
  return trimmed.slice(overflowMarker().length).replace(/^\s+/, "");
}

/** One comment row of either forge's thread reply. */
type CommentRow = { body: string; author: string | undefined };

/**
 * The ONE marked comment body a thread reply contributes, written by `issueAuthor`.
 *
 * BOTH the writer and the reader keep exactly one overflow comment: `fileIssue`
 * posts the full text as the issue's FIRST comment, so a thread that carries two
 * author-marked rows is a thread where something else was appended after our
 * contract — and a reassembly that concatenated both would hand `parsePiSpec` two
 * `pi-spec v1` blocks, which it refuses outright. Two rows means the contract could
 * not be read at all, where the first row is the one that was filed with the issue.
 * So the FIRST author-marked row in the order the thread answers is the answer, and
 * every later one contributes nothing. It is returned as a one-element array (or
 * none) because the caller's reassembly takes a list.
 *
 * Both shapes the forges answer are read apart rather than guessed: GitHub's
 * `gh issue view --json comments` answers an object carrying `comments` whose rows
 * are camelCase (`body`); GitLab's notes endpoint answers a bare array whose rows
 * carry a nested `author.username`. A reply that is neither is no thread at all —
 * `[]`, so the caller sees the body alone rather than a comparison against nothing.
 */
export function markedCommentBodies(
  forge: ForgeType,
  stdout: string,
  issueAuthor?: string,
): string[] {
  const trimmed = stdout.trim();
  if (trimmed === "") return [];
  let rows: unknown[];
  if (trimmed.startsWith("[")) {
    try {
      rows = asArray(stdout);
    } catch {
      return [];
    }
  } else {
    let carried: unknown;
    try {
      carried = asRecord(stdout).comments;
    } catch {
      return [];
    }
    if (!Array.isArray(carried)) return [];
    rows = carried;
  }
  const read = (raw: unknown): CommentRow | undefined => {
    if (typeof raw !== "object" || raw === null) return undefined;
    const o = raw as Record<string, unknown>;
    const body = typeof o.body === "string" ? o.body : undefined;
    if (body === undefined) return undefined;
    if (forge === "github") return { body, author: mapGhAuthor(o) };
    try {
      return { body: mapGlComment(o).body, author: glAuthor(o) };
    } catch {
      return { body, author: glAuthor(o) };
    }
  };
  const out: string[] = [];
  for (const raw of rows) {
    const row = read(raw);
    if (row === undefined || !hasOverflowMarker(row.body)) continue;
    // A marker whose author is not the issue's author is somebody else quoting the
    // line — and the issue's own author is the only party that ever posts it. When
    // the forge named no author for either side there is nothing to compare, and an
    // unattributable row contributes nothing: the body already carries the contract
    // when it is whole, and a stranger must not be able to supply it.
    if (issueAuthor === undefined || row.author === undefined) continue;
    if (row.author !== issueAuthor) continue;
    // The first author-marked row is the whole answer — see the docstring.
    return [row.body];
  }
  return out;
}
/**
 * A GitHub comment row's author login.
 *
 * The `--json comments` view carries an author on a THREAD comment, and an
 * EVENT row carries none; a row without one can never be matched to the issue's
 * author, so it contributes nothing. A plain string is accepted as well as the
 * `{login}` object because the two views spell it differently.
 */
function mapGhAuthor(o: Record<string, unknown>): string | undefined {
  const a = o.author ?? o.user;
  if (typeof a === "string") return a;
  if (typeof a === "object" && a !== null) {
    const login = (a as Record<string, unknown>).login;
    return typeof login === "string" ? login : undefined;
  }
  return undefined;
}

/** A GitLab note row's author username. */
function glAuthor(o: Record<string, unknown>): string | undefined {
  const a = o.author;
  if (typeof a !== "object" || a === null) return undefined;
  const username = (a as Record<string, unknown>).username;
  return typeof username === "string" ? username : undefined;
}

/**
 * The one text a reader sees for an issue: its body, plus the overflow comment(s)
 * the issue's author posted, in the order the thread answers them.
 *
 * This is what makes a compact filing and a single-body filing indistinguishable
 * downstream — the same string reaches `lean`'s prompt builder and its spec
 * reader, so a spec split across two writes parses identically to one write.
 */
export function issueText(body: string, marked: string[]): string {
  const parts = marked.map((m) => withoutMarkerLine(m)).filter((m) => m.trim() !== "");
  return parts.length === 0 ? body : `${body}\n\n${parts.join("\n\n")}`;
}
