/**
 * forge-issue-list-all — page through every issue for an operator repair pass.
 *
 * The ordinary issue-list commands answer one capped page. This module uses the
 * forges' REST endpoints with an explicit page number so a caller can tell a
 * short final page from a full page that may have more rows. GitHub's issues
 * endpoint also returns pull requests; those rows are not issues and are removed.
 */
import { FORGE_LIST_LIMIT, shq } from "./forge-commands.ts";
import type { ForgeType } from "./forge-detect.ts";
import { asArray, mapGhIssue, mapGlIssue } from "./forge-mapping.ts";
import type { IssueListOpts, NormalizedIssue } from "./forge-types.ts";

type ListRun = <T>(cmd: string, map: (stdout: string) => T) => Promise<T>;

function pageCommand(
  forge: ForgeType,
  owner: string,
  repo: string,
  opts: IssueListOpts | undefined,
  page: number,
): string {
  const state = opts?.state ?? "open";
  const apiState = forge === "gitlab" && state === "open" ? "opened" : state;
  const stateQuery =
    forge === "gitlab" && state === "all" ? "" : `state=${encodeURIComponent(apiState)}&`;
  const labelQuery = opts?.label === undefined ? "" : `labels=${encodeURIComponent(opts.label)}&`;
  const endpoint =
    forge === "github"
      ? `/repos/${owner}/${repo}/issues?${stateQuery}${labelQuery}per_page=${String(FORGE_LIST_LIMIT)}&page=${String(page)}`
      : `/projects/:id/issues?${stateQuery}${labelQuery}per_page=${String(FORGE_LIST_LIMIT)}&page=${String(page)}`;
  return forge === "github" ? `gh api ${shq(endpoint)}` : `glab api ${shq(endpoint)} --output json`;
}

/** Map one REST page, retaining its raw size for the continuation decision. */
function mapPage(forge: ForgeType, stdout: string): { rows: NormalizedIssue[]; count: number } {
  const rawRows = asArray(stdout);
  const rows = rawRows
    .filter((raw) => {
      if (forge !== "github" || typeof raw !== "object" || raw === null) return true;
      return !("pull_request" in raw);
    })
    .map((raw) => {
      const row = raw as Record<string, unknown>;
      if (forge === "gitlab") return mapGlIssue(row);
      const labels = Array.isArray(row.labels)
        ? row.labels.map((label) => (typeof label === "string" ? { name: label } : label))
        : [];
      return mapGhIssue({
        ...row,
        url: typeof row.html_url === "string" ? row.html_url : row.url,
        author: row.user,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        labels,
      });
    });
  return { rows, count: rawRows.length };
}

/**
 * Read every matching issue, stopping only at a short page. A repeated row or
 * an oversized page is an unreadable pagination answer, never a complete list.
 */
export async function listAllIssues(
  forge: ForgeType,
  run: ListRun,
  owner: string,
  repo: string,
  opts?: IssueListOpts,
): Promise<NormalizedIssue[]> {
  if (owner === "" || repo === "") throw new Error("issue list needs a repository owner and name");
  const all: NormalizedIssue[] = [];
  const seen = new Set<number>();
  for (let page = 1; ; page++) {
    const result = await run(pageCommand(forge, owner, repo, opts, page), (stdout) =>
      mapPage(forge, stdout),
    );
    if (result.count > FORGE_LIST_LIMIT)
      throw new Error(
        `issue list page ${String(page)} returned more than ${String(FORGE_LIST_LIMIT)} rows`,
      );
    for (const row of result.rows) {
      if (seen.has(row.number))
        throw new Error(`issue list page ${String(page)} repeated issue #${String(row.number)}`);
      seen.add(row.number);
      all.push(row);
    }
    if (result.count < FORGE_LIST_LIMIT) return all;
  }
}
