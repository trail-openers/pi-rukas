/**
 * bash-api-policy — the endpoint half of the REST door's policy: which endpoint
 * shape FILES an issue, and the two readings an endpoint word needs before that
 * question is asked of it.
 *
 * `bash-issues-rest.ts` is the classifier (the segment walk, the two views, the
 * fail-closed refusals); `bash-api-argv.ts` is the grammar (which word is the
 * program, which the subcommand, what each flag means). This file is the narrow
 * seam between them: the tables that say `…/issues`, `…/issues/labels`,
 * `…/issues/{n}/move` and `…/issues/{n}/related_issues` file an issue, plus
 * `normalisePath`/`decodeEndpoint` (an endpoint is matched on its decoded,
 * version-prefix-free path) and `pathToken` (a wholly-quoted token is read as the
 * path inside its quotes). Every one of them answers "what does this word POINT
 * AT", which changes when a forge adds an issue-filing endpoint — not when a CLI
 * gains a flag (the grammar) and not when the door gains a fail-closed arm (the
 * classifier).
 *
 * The same rule is deliberately written twice in this repo, once here and once in
 * `bash-api-argv.ts`'s `WHOLE_QUOTED_PATH`, because the two arms see different
 * bytes: the shell arm's tokenizer has already taken the quotes off, so this file
 * matches the CONTENT of a quoted run, while the argv arm receives the quotes as
 * literal bytes (`execFile` sends them) and matches a whole quoted TOKEN. Neither
 * site can be reused by the other; each states its own shape.
 */

/** The forge CLI a segment starts with. */
export type ForgeCli = "gh" | "glab";

/**
 * The issue-creating tail of an endpoint, or undefined. Four shapes create an
 * issue: the collection itself (`…/issues`), gh's sub-resource POST on the bare
 * collection (`…/issues/labels`, `…/issues/assignees` — GitHub files a NEW issue
 * through those), GitLab's `move` (it files the issue again in another project),
 * and a child endpoint that creates an issue out of an existing one (GitLab's
 * `POST …/issues/{n}/related_issues`, which links and files).
 *
 * What is NOT a creation, and the rows that keep it that way: a numbered issue on
 * its own (`…/issues/{n}`, a read/edit target) and that issue's own annotations —
 * `notes`/`comments`/`labels`/`subscribe`/`assignees`/`links`/`awards` — which
 * describe an issue that already exists. The collection and one-issue sub-resources
 * share a spelling (`…/issues/labels` on the collection vs `…/issues/1/labels` on
 * one issue) and only the first files an issue, so the number in the path is what
 * settles it and the two child tables are keyed by forge as well: `related_issues`
 * and `move` are GitLab endpoints and gh's collection sub-resources are GitHub's.
 *
 * A GitLab `move` is refused on BOTH spellings — the numbered form
 * (`/projects/1/issues/7/move`) and the numberless one (`/projects/1/issues/move`,
 * which is how `glab api` documents the call when the id comes from the URL tail).
 * A bare `move` under no `issues` segment at all is some other resource and stays
 * open, so `…/merge_requests/4/move` is not caught by this rule.
 */
export function issuesCollectionTail(path: string, cli: ForgeCli = "glab"): string | undefined {
  const bare = path.replace(/\/+$/, "");
  const m = /(?:^|\/)issues(?:\/(\d+))?(?:\/([A-Za-z_]+))?$/i.exec(bare);
  if (!m) return undefined;
  const child = m[2] ?? "";
  if (m[1] === undefined) {
    // The bare collection, GitLab's move, or (gh only) one of its issue-filing
    // sub-resources.
    if (child === "") return "collection";
    return ghCollectionSub(cli, child) ?? glabCreatesChild(cli, child);
  }
  // A numbered issue: only GitLab's move and related-issue create file anything.
  return glabCreatesChild(cli, child);
}

/** The GitLab child of an issue whose POST files an issue, or undefined. */
function glabCreatesChild(cli: ForgeCli, child: string): string | undefined {
  return cli === "glab" && CREATES_ISSUE_CHILD.test(child) ? child.toLowerCase() : undefined;
}

/** gh's collection sub-resource whose POST files a new issue, or undefined. */
function ghCollectionSub(cli: ForgeCli, child: string): string | undefined {
  return cli === "gh" && GH_COLLECTION_SUB.test(child) ? child.toLowerCase() : undefined;
}

/** gh's collection sub-resources whose POST files a new issue. */
const GH_COLLECTION_SUB = /^(labels|assignees)$/i;

/**
 * GitLab child endpoints whose POST creates an issue rather than annotating one:
 * `related_issues` files a linked issue, and `move` files the issue in another
 * project (`…/issues/{n}/move` and the numberless form both). Every other child of
 * an issue — notes, comments, labels, links, related-issue LISTs on a numbered
 * issue's own link collection, assignees, subscribe, awards — describes an issue
 * that already exists and stays open.
 */
const CREATES_ISSUE_CHILD = /^(related_issues|move)$/i;

/**
 * A quoted run whose whole content is REST path material: the endpoint an agent
 * pasted (`'/projects/1/issues'`), which the general stripper deletes and this door
 * must keep. Anything else — whitespace, `;`, `$`, a quote, a redirect — is somebody
 * else's argument (a commit message, a `--jq` program) and is not an endpoint.
 */
const WHOLE_QUOTED_PATH = /^([A-Za-z0-9._~%/-]+)$/;

/** The REST path inside a wholly-path fragment, when the fragment is nothing but one. */
export function quotedPathFragment(inner: string): string | undefined {
  return WHOLE_QUOTED_PATH.test(inner) ? inner : undefined;
}

/**
 * The path form of an argv token: the path inside a wholly-quoted token, else the
 * token itself.
 *
 * Both arms need it. A shell string reaches the classifier already unquoted (by the
 * tokenizer) because the general stripper deleted it; an argv call carries the quotes
 * as LITERAL bytes — `execFile` hands `'/projects/1/issues'` to the CLI with them
 * intact — so the same rule must apply there too, or the argv arm loses the argument
 * the shell arm was handed.
 */
export function pathToken(token: string): string {
  return unquoteLiteral(token) ?? token;
}

/**
 * The path inside a wholly-quoted literal token (`'/projects/1/issues'`, or its
 * ANSI-C spelling `$'repos/o/r/issues'` — bash hands the CLI the bytes either way),
 * or undefined.
 */
export function unquoteLiteral(token: string): string | undefined {
  const m = /^(\$?)(['"])([^"']*)\2$/.exec(token);
  return m?.[3] !== undefined ? quotedPathFragment(m[3]) : undefined;
}

/**
 * Normalise an endpoint's path for matching: drop the query/fragment, a leading
 * slash (gh's `/repos/o/r/issues` and glab's `/projects/1/issues` both carry one,
 * and neither is more than decoration), and GitLab's `/api/v4` version prefix.
 */
export function normalisePath(path: string): string {
  const clean = path.split("?")[0]?.split("#")[0] ?? "";
  return clean.replace(/^\/+/, "").replace(/^api\/v\d+\//i, "");
}

/**
 * Percent-decodes an endpoint so an encoded namespace (`projects%2Fgroup%2Fproj`)
 * matches the same rule as the plain one. A stray `%` that is not a valid escape
 * is left alone — an endpoint that cannot be decoded is judged on its raw bytes,
 * which is the fail-closed direction for a creation gate.
 */
export function decodeEndpoint(endpoint: string): string {
  try {
    return decodeURIComponent(endpoint);
  } catch {
    return endpoint;
  }
}
