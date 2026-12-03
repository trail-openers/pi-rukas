/**
 * forge-own-comments — what the logged-in account itself said on an issue, read so that nobody else can make
 * the read fail.
 *
 * A marker counts only in this account's own comments, and a run that cannot read them stays silent, because
 * a second comment on every retry is a flood. A stranger who could fail the read could therefore silence the
 * report. So the pages of the thread carry no text: one row is an id and its author, whatever was written
 * there. Text is asked for this account's own comments only.
 *
 * Both bounds count calls, the newest comment first. An own comment beyond them is not found, so it is said
 * again: that costs a stranger {@link PAGES} pages of comments for each repeat, and nothing they write is a
 * reason to say nothing. Only a forge that does not answer is.
 */
import type { ForgeArgvCmd } from "./forge-commands-pr.ts";
import type { ForgeType } from "./forge-detect.ts";
import { asRecord } from "./forge-mapping.ts";

/** The calls that list the thread. */
const PAGES = 10;
const PAGE_SIZE = 100;
/** How many own comments are read: one call in all on GitHub, one each on GitLab. */
const OWN_MAX = 20;
/** One own comment at GitLab's bound (1,000,000 characters), escaped. GitHub's twenty are smaller. */
const OWN_BUFFER = 16 * 1024 * 1024;

const PAGE_INFO = "pageInfo{hasPreviousPage startCursor}";
const GITHUB_PAGE = `query($owner:String!,$repo:String!,$number:Int!,$before:String){repository(owner:$owner,name:$repo){issue(number:$number){comments(last:${PAGE_SIZE},before:$before){nodes{id viewerDidAuthor} ${PAGE_INFO}}}}}`;
const GITHUB_BODIES = "query($ids:[ID!]!){nodes(ids:$ids){... on IssueComment{body}}}";
const GITLAB_PAGE = `query($path:ID!,$iid:String!,$before:String){currentUser{username} project(fullPath:$path){issue(iid:$iid){notes(filter:ONLY_COMMENTS,last:${PAGE_SIZE},before:$before){nodes{id author{username}} ${PAGE_INFO}}}}}`;

export interface OwnCommentsDeps {
  forge: ForgeType;
  run: <T>(
    cmd: ForgeArgvCmd,
    map: (stdout: string) => T,
    extra: { maxBuffer: number },
  ) => Promise<T>;
  host?: string;
  owner: string;
  repo: string;
}

type Row = Record<string, unknown>;

/** The value at `keys`, or a throw: an answer without it is no answer, and must not read as "said nothing". */
function at(from: Row, ...keys: string[]): Row {
  return keys.reduce((o, key) => {
    const next = o[key];
    if (typeof next !== "object" || next === null)
      throw new Error(`the forge's answer has no ${key}`);
    return next as Row;
  }, from);
}

/** The newest own comments' texts. Throws when the forge does not answer. */
export async function listOwnIssueComments(
  deps: OwnCommentsDeps,
  number: number,
): Promise<string[]> {
  const github = deps.forge === "github";
  const call = (argv: string[]): Promise<Row> =>
    deps.run({ cmd: github ? "gh" : "glab", argv: ["api", ...argv] }, asRecord, {
      maxBuffer: OWN_BUFFER,
    });
  // `gh api` asks github.com unless told; `glab api` asks the host of the checkout's remote.
  const host = github && deps.host && deps.host !== "github.com" ? ["--hostname", deps.host] : [];
  const target = github
    ? ["-f", `owner=${deps.owner}`, "-f", `repo=${deps.repo}`, "-F", `number=${number}`]
    : ["-f", `path=${deps.owner}/${deps.repo}`, "-f", `iid=${number}`];
  const own: string[] = [];
  let before: string[] = [];
  for (let page = 0; page < PAGES && own.length < OWN_MAX; page++) {
    const query = `query=${github ? GITHUB_PAGE : GITLAB_PAGE}`;
    const reply = await call(["graphql", ...host, ...target, ...before, "-f", query]);
    const data = at(reply, "data");
    const me = github ? undefined : at(data, "currentUser").username;
    const list = github
      ? at(data, "repository", "issue", "comments")
      : at(data, "project", "issue", "notes");
    // A row that does not say who wrote it is somebody else's.
    const mine = (at(list, "nodes") as unknown as (Row | null)[]).filter((row) =>
      github
        ? row?.viewerDidAuthor === true
        : typeof me === "string" && (row?.author as Row | null | undefined)?.username === me,
    );
    own.push(...mine.map((row) => String(row?.id)).reverse());
    const info = at(list, "pageInfo");
    if (info.hasPreviousPage !== true) break;
    before = ["-f", `before=${String(info.startCursor)}`];
  }
  const ids = own.slice(0, OWN_MAX);
  if (ids.length === 0) return [];
  const text = (row: Row | null): string => (typeof row?.body === "string" ? row.body : "");
  if (github) {
    const fields = ids.flatMap((id) => ["-f", `ids[]=${id}`]);
    const reply = await call(["graphql", ...host, ...fields, "-f", `query=${GITHUB_BODIES}`]);
    return (at(reply, "data", "nodes") as unknown as (Row | null)[]).map(text);
  }
  const bodies: string[] = [];
  for (const id of ids)
    bodies.push(
      text(await call([`/projects/:id/issues/${number}/notes/${id.split("/").pop() ?? ""}`])),
    );
  return bodies;
}
