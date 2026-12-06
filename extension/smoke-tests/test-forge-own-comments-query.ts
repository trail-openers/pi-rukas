#!/usr/bin/env bun
/**
 * The two thread queries, as the forge gets them. The stub forge answers any GraphQL call, so it cannot see a
 * query a real forge refuses; these texts were sent to github.com and gitlab.com by hand on 2026-12-03. The
 * GitLab one names no `filter`: an older self-hosted GitLab that does not know the argument would refuse
 * every read, and no report would ever be posted.
 */
import { listOwnIssueComments } from "../src/forge-own-comments.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

async function sent(forge: "github" | "gitlab", host?: string): Promise<string[][]> {
  const calls: string[][] = [];
  const info = { hasPreviousPage: false, startCursor: null };
  const list = {
    nodes: [{ id: "gid://x/Note/5", viewerDidAuthor: true, author: { username: "me" } }],
    pageInfo: info,
  };
  await listOwnIssueComments(
    {
      forge,
      owner: "o",
      repo: "r",
      host,
      run: async (cmd, map) => {
        calls.push((cmd as { argv: string[] }).argv);
        const data = {
          currentUser: { username: "me" },
          repository: { issue: { comments: list } },
          project: { issue: { notes: list } },
          nodes: [{ body: "b" }],
        };
        return map(JSON.stringify({ data, body: "b" }));
      },
    },
    7,
  );
  return calls;
}

const gh = await sent("github");
assert(
  gh[0]?.includes(
    "query=query($owner:String!,$repo:String!,$number:Int!,$before:String){repository(owner:$owner,name:$repo){issue(number:$number){comments(last:100,before:$before){nodes{id viewerDidAuthor} pageInfo{hasPreviousPage startCursor}}}}}",
  ) === true,
  `github: the page query is the one that was tried (${gh[0]?.join(" ")})`,
);
assert(
  gh[1]?.includes("query=query($ids:[ID!]!){nodes(ids:$ids){... on IssueComment{body}}}") === true,
  `github: the text query is the one that was tried (${gh[1]?.join(" ")})`,
);
assert(!gh.flat().includes("--hostname"), "github.com: no --hostname");
const ghe = await sent("github", "ghe.example.test");
assert(
  ghe.length === 2 && ghe.every((c) => c[c.indexOf("--hostname") + 1] === "ghe.example.test"),
  `GitHub Enterprise: both calls name their host (${JSON.stringify(ghe)})`,
);
const gl = await sent("gitlab");
assert(
  gl[0]?.includes(
    "query=query($path:ID!,$iid:String!,$before:String){currentUser{username} project(fullPath:$path){issue(iid:$iid){notes(last:100,before:$before){nodes{id author{username}} pageInfo{hasPreviousPage startCursor}}}}}",
  ) === true,
  `gitlab: the page query names no filter (${gl[0]?.join(" ")})`,
);

process.exit(failures());
