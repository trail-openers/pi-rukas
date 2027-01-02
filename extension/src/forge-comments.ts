/**
 * forge-comments — comment read + write seam for the forge adapter (#775).
 *
 * The `Forge` interface models `issueComments` / `prComments` (list) and
 * `prComment` (post on a PR target). These implementations live here —
 * separate from `forge.ts` (which is at the §12 500-line cap) — and are
 * wired into the Forge object in `forge.ts` as plain function references.
 *
 * The PR comment seam is the load-bearing half of the #775 in-process
 * handoff fallback: PR-targeted cycles (prNumber set) previously had NO
 * in-process path to post the handoff comment (the adapter modeled
 * `issueComment` only), so a failed ops dispatch on a PR handoff left the
 * banner firing even though the driver had the body and the issue number.
 *
 * All commands are single, unchained invocations (#408 recovery-command
 * rule — the fallback runs in-process in the driver, not through the
 * permission layer, but the unchained shape is pinned by test-forge-*.ts).
 */

import type { BodyWriter, StoredTextInput } from "./forge-body-transport.ts";
import {
  pathTokenBodyRefusal,
  readBackEnabled,
  readBackStoredText,
  refusePathTokenBody,
} from "./forge-body-transport.ts";
import * as cmds from "./forge-commands.ts";
import type { ForgeType } from "./forge-detect.ts";
import { asArray, asRecord, mapGhComment, mapGlComment } from "./forge-mapping.ts";
import { storedRowIdFromReply, storedTextFromReply } from "./forge-read-back.ts";
import type { NormalizedComment } from "./forge-types.ts";
import type { ForgeExecFn } from "./forge.ts";
import { trace } from "./trace.ts";

/**
 * What the forge's public-text check decided about one piece of text.
 *
 * `text` is the bytes the caller must publish: the check rewrites host paths to
 * `~`/`<repo>` on the public-or-unknown branch, and the posted file has to be
 * the same bytes the matcher judged. A caller that ignores it posts text nobody
 * checked.
 */
export interface PublicTextCheck {
  text: string;
  /** True when at least one host path was rewritten out of the text. */
  rewritten: boolean;
}

/** A comment-read seam: takes the forge type + the exec/run helpers from
 * `createForge` and returns a list of NormalizedComment for the given
 * target. `run` is the same closure `createForge` builds (it carries the
 * forge's cwd + maxBuffer + per-call execOpts).
 */
export interface CommentSeamDeps {
  forge: ForgeType;
  run: <T>(cmd: string, map: (stdout: string) => T) => Promise<T>;
  withBodyFile: <T>(
    prefix: string,
    body: string,
    withFile: (file: string) => Promise<T>,
  ) => Promise<T>;
  /**
   * The read the read-back consults when a post's own reply carries no stored
   * text — every GitHub post, which prints the comment's URL and nothing else.
   *
   * REQUIRED, and consulted unconditionally: a seam that could be left out is a
   * seam a caller forgets, and the PR comment posted through this path is the
   * artefact the merge guard's disclosure condition is decided against. A caller
   * whose forge cannot be read passes a function that returns `undefined`, which
   * the transport reports as a NAMED SKIP rather than a confirmed write.
   */
  readStoredComment: () => Promise<StoredTextInput[] | undefined>;
  /**
   * #1788 — the forge's public-text check, threaded from `createForge` so a
   * comment posted through this seam is held to the same rule as one posted
   * through `issueComment`.
   *
   * REQUIRED, and called unconditionally: an optional seam is a seam a caller
   * can forget, and a forgotten one posts an unchecked comment while the module
   * still reads as covered. A caller with no forge of its own (a bare read seam,
   * or a residuals poster whose repository is not a forge target) passes an
   * explicit no-op, which says in the call site what the type used to allow
   * silently.
   *
   * RETURNS the text to publish (#1788 follow-up): the seam rewrites host paths
   * and the caller writes what it returns, so judged bytes and posted bytes are
   * one string. Throws `PublicHygieneError` on a refusal.
   */
  checkPublicText: (label: string, text: string) => Promise<PublicTextCheck>;
}

/** List an issue's comments (the idempotency check for the handoff fallback).
 *  `gh issue view N --json comments` returns `{"comments": [...]}` — a single
 *  object, not a bare array. GitLab's notes endpoint returns a bare array. */
export async function listIssueComments(
  deps: CommentSeamDeps,
  number: number,
): Promise<NormalizedComment[]> {
  return deps.run(cmds.issueCommentsCmd(deps.forge, number), (stdout) => {
    const rows = extractCommentRows(deps.forge, stdout);
    return rows.map((raw) => {
      const o = raw as Record<string, unknown>;
      if (deps.forge === "github") return mapGhComment(o);
      return mapGlComment(o);
    });
  });
}

/** List a PR/MR's review comments (notes `gh pr comment N --body-file` creates).
 *  Same shape as `listIssueComments`: GitHub returns `{"comments": [...]}`. */
export async function listPrComments(
  deps: CommentSeamDeps,
  number: number,
): Promise<NormalizedComment[]> {
  return deps.run(cmds.prCommentsCmd(deps.forge, number), (stdout) => {
    const rows = extractCommentRows(deps.forge, stdout);
    return rows.map((raw) => {
      const o = raw as Record<string, unknown>;
      if (deps.forge === "github") return mapGhComment(o);
      return mapGlComment(o);
    });
  });
}

/**
 * Extract the comment rows from the forge's comment-list response.
 * GitHub (`gh … view N --json comments`) returns a single object
 * `{"comments": [...]}` — extract the array. GitLab (notes endpoint)
 * returns a bare JSON array. This helper handles both shapes.
 */
export function extractCommentRows(forge: ForgeType, stdout: string): unknown[] {
  const trimmed = stdout.trim();
  if (!trimmed || !trimmed.startsWith("{")) {
    // GitLab: bare array (or empty).
    return asArray(stdout);
  }
  const obj = asRecord(stdout);
  const comments = obj.comments;
  if (Array.isArray(comments)) return comments as unknown[];
  // Fallback: the response was an object but had no `comments` field —
  // return empty (the caller's idempotency check finds no match → posts).
  return [];
}

/**
 * Post a comment on a PR target. GitHub PRs are GitHub issues under the
 * hood, so `gh pr comment N --body-file` is the same call shape as the
 * issue path. GitLab: the MR's notes endpoint (same shape as `issueComment`).
 *
 * Returns the posted comment's URL (GitHub: the canonical `…#issuecomment-<id>`
 * form `gh pr comment` prints; GitLab: the note's `web_url`).
 */
export async function postPrComment(
  deps: CommentSeamDeps,
  number: number,
  body: string,
): Promise<string> {
  // #1788 — a PR comment is public text like any other publish, and the
  // driver's in-process handoff fallback reaches the forge through this seam
  // rather than a `tool_call`, so the check has to be here too. Not optional:
  // see `CommentSeamDeps.checkPublicText` for why the type refuses a caller
  // that never thought about it. AWAITED, because the check now resolves the
  // target repository's visibility — a seam a caller cannot forget awaiting is
  // a comment posted unchecked, which is exactly what this line exists to stop.
  const checked = await deps.checkPublicText(
    deps.forge === "gitlab" ? "merge request comment" : "pull request comment",
    body,
  );
  // The same fence as the adapter's other body writers: refused before a command
  // is built, then confirmed against the stored text. `writer` names this seam so
  // a refusal and a failed confirmation both say which post path produced them —
  // per forge, because `gh pr comment` and the MR notes endpoint are different
  // commands and a reader chasing a lost body needs the one that ran.
  const writer: BodyWriter =
    deps.forge === "gitlab" ? "merge request comment" : "pull request comment";
  if (refusePathTokenBody(checked.text))
    throw new Error(pathTokenBodyRefusal(writer, checked.text));
  return deps.withBodyFile(`pr-comment-${number}`, checked.text, async (file) => {
    const stdout = await deps.run(cmds.prCommentCmd(deps.forge, number, file), (s) => s);
    // The thread read, at most once, and only when the read-back asks for it: with
    // the guarantees off this seam must issue exactly the command it issued before
    // this module existed, which is what makes the switch a baseline rather than a
    // different shape of the same code.
    let missingRead: Promise<StoredTextInput[] | undefined> | undefined;
    // Memoised so a read-back that reads the thread pays for it once, whatever the
    // reply carried.
    const threadRead = async (): Promise<StoredTextInput[] | undefined> => {
      if (missingRead === undefined) missingRead = deps.readStoredComment();
      return missingRead;
    };
    // The read-back reads BEFORE the post is reported: the thread read is a command,
    // and with the guarantees off the seam must issue exactly the command it issued
    // before this module existed — that is what makes the switch a baseline.
    const replyStored = storedTextFromReply(deps.forge, stdout, "body");
    const back = readBackEnabled()
      ? await readBackStoredText(
          writer,
          checked.text,
          async () => {
            // The write's own reply first, and the thread read only when it carried no
            // text at all: a reply that carried text and disagrees is already a verdict,
            // and re-reading a mutable note a moment later could turn a real disagreement
            // into an agreement. `undefined` therefore means "the reply said nothing".
            const found = replyStored ?? (await threadRead());
            if (found === undefined) throw new Error("the forge gave no stored text for this post");
            return found;
          },
          deps.forge,
          replyStored === undefined ? storedRowIdFromReply(stdout) : undefined,
        )
      : { ok: true as const };
    if (back.ok === false) throw new Error(back.reason);
    if (back.ok !== true) trace(`${back.reason} (comment reported as posted)`);
    if (deps.forge === "github") return stdout.trim();
    try {
      const o = asRecord(stdout);
      return (o.web_url as string) ?? stdout.trim();
    } catch {
      return stdout.trim();
    }
  });
}
