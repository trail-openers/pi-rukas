#!/usr/bin/env bun
/**
 * gh-failure: which failed `gh` calls are GitHub's (or gh's) last word, and the line a reason quotes.
 *
 * The texts are what gh 2.104.0 prints for each fault. A fault read as an answer ends a run over a
 * network that was away for seconds; an answer read as a fault is asked again for nothing.
 */
import { ghAnswered, ghLastLine } from "../src/gh-failure.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const failed = (stderr: string, code: number | null = 1, cmd = "gh") =>
  Object.assign(new Error(`Command failed: ${cmd}\n${stderr}`), { code, stdout: "", stderr });
const UNSERVED = "gh: 'run list' is not in this gh subset, and nothing was asked\n";

for (const [name, err] of [
  ["a refused login", failed("HTTP 401: Bad credentials (https://api.github.com/graphql)\n")],
  ["no login at all", failed("To get started with GitHub CLI, please run:  gh auth login\n", 4)],
  ["a missing permission", failed("gh: Resource not accessible by integration (HTTP 403)\n")],
  ["a path that is not there", failed("gh: Not Found (HTTP 404)\n")],
  ["a refused write", failed("HTTP 422: Validation Failed (https://api.github.com/graphql)\n")],
  [
    "a PR that is not there",
    failed("GraphQL: Could not resolve to a PullRequest with the number of 9. (repository.pullRequest)\n"),
  ],
  [
    "a refused create",
    failed("pull request create failed: GraphQL: No commits between main and x (createPullRequest)\n"),
  ],
  ["a flag this gh does not know", failed("unknown flag: --json\n\nUsage:  gh pr checks\n")],
  ["a field this gh does not know", failed('Unknown JSON field: "bucket"\n')],
  ["no gh on the PATH", failed("/bin/sh: 1: gh: not found\n", 127)],
  ["a line a restricted gh does not serve", failed(UNSERVED, 64, "gh run list --json databaseId")],
  ["a line a restricted gh by its path does not serve", Object.assign(failed(UNSERVED, 64), { cmd: "/usr/bin/gh run list" })],
] as [string, unknown][])
  assert(ghAnswered(err), `${name} is an answer`);

for (const [name, err] of [
  ["a refused connection", failed('Post "https://api.github.com/graphql": dial tcp: connect: connection refused\n')],
  ["a name that does not resolve", failed("error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n")],
  ["a bad gateway", failed("HTTP 502: Bad Gateway (https://api.github.com/graphql)\n")],
  ["a request time-out", failed("gh: Request Timeout (HTTP 408)\n")],
  ["too many requests", failed("HTTP 429: Too Many Requests (https://api.github.com/graphql)\n")],
  ["a rate limit said as 403", failed("HTTP 403: You have exceeded a secondary rate limit.\n")],
  ["a rate limit said by GraphQL", failed("GraphQL: API rate limit exceeded for user ID 1.\n")],
  ["a GraphQL fault", failed("GraphQL: Something went wrong while executing your query.\n")],
  ["a call stopped at its time limit", Object.assign(failed("", null), { killed: true })],
  ["an exit 64 of glab with the same words", failed(UNSERVED, 64, "glab mr list")],
  ["an exit 64 of gh without those words", failed("usage: gh run list [flags]\n", 64)],
] as [string, unknown][])
  assert(!ghAnswered(err), `${name} is no answer`);

assert(
  ghLastLine(failed("first\nlast\u001b[31m | line\n\n")) === "last [31m \\| line",
  `the last line gh wrote is quoted, made inert (${ghLastLine(failed("first\nlast\u001b[31m | line\n\n"))})`,
);
assert(
  ghLastLine(Object.assign(failed("", null), { killed: true })) === "nothing: it was stopped at its time limit",
  "a call stopped at its time limit says so",
);
assert(ghLastLine(failed("")) === "nothing", "a silent failure quotes no command line");

if (exit === 0) console.log("✓ test-gh-failure");
process.exit(exit);
