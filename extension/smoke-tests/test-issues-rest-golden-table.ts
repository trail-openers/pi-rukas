#!/usr/bin/env bun
/**
 * #2937 — the golden table: every spelling of a POST to the forge issues
 * collection that the shipped classifier must refuse, and every read/annotation
 * shape it must leave open, on both forges.
 *
 * The table is the test, and the mutant is its proof: restoring the two
 * command-only regexes the classifier replaces (`api\s+(repos/[^\s]+)` for gh,
 * `api\s+(/projects/[^\s]+)/issues` for glab) is RED on the blocked rows, because
 * those regexes only ever considered the one endpoint spelling each was anchored
 * on. The rows below are that difference spelled out — a bare project id, a
 * `/api/v4` prefix, a url-encoded namespace, a missing leading slash, a joined or
 * case-folded method flag, a flag before the path, a `--input` file, a trailing
 * slash or query string, and the child endpoints that file an issue out of an
 * existing one (`move`, `related_issues`).
 *
 * The ALLOWED half is the other half of the contract: a GET on the collection, a
 * PUT/PATCH on one issue, every annotation of a numbered issue, and POSTs to other
 * collections stay open, so a table that only listed blocked shapes would pass for
 * a classifier that refused everything.
 *
 * The two rows that are not shape rows: the plan driver's own filing argv is
 * unaffected (its verb is `issue create`, which the REST arm never matches), and
 * the forge exec seam's argv arm is JUDGED — the exec-seam shape (`ForgeArgvCmd`,
 * `cmd` duplicating `argv[0]`) is the shape a command-only arm lets a POST through.
 */

import { createsIssue } from "../src/bash-creates-issue.ts";
import { createsIssueViaRest } from "../src/bash-issues-rest.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/**
 * Every blocked spelling. ≥20 per forge, as the issue's criterion states: each row
 * is a shape the two command-only regexes answered "not an issue create".
 */
const GH_BLOCKED = [
  "gh api repos/o/r/issues -f title=x",
  "gh api /repos/o/r/issues -f title=x",
  // `gh api repos/o/r/issues` with no method and no body flag is NOT here: gh sends
  // a GET unless a body field is present, and the PM doctrine's backlog-read
  // examples use exactly that shape. It sits in the allowed half below.
  "gh api repos/o/r/issues --method POST",
  "gh api repos/o/r/issues -X POST",
  "gh api repos/o/r/issues -XPOST",
  "gh api repos/o/r/issues --method=POST",
  "gh api repos/o/r/issues -X post",
  "gh api repos/o/r/issues -X Post -f title=x",
  "gh api -X POST repos/o/r/issues",
  "gh api repos/o/r/issues -F body=y",
  "gh api repos/o/r/issues --field title=x",
  "gh api repos/o/r/issues --input body.json",
  "gh api repos/o/r/issues/ -f title=x",
  "gh api 'repos/o/r/issues' -f title=x",
  'gh api "repos/o/r/issues" --method POST',
  "gh api repos/o/r/issues?f=1 -f title=x",
  "gh api repos/o/r/issues#frag -f title=x",
  "gh api /api/v3/repos/o/r/issues -f title=x",
  "gh api repos/o/r/issues/labels -f name=x",
  "gh api repos/o/r/issues/assignees -f assignees[]=u",
  "oo gh api repos/o/r/issues -f title=x",
  "cd x && gh api repos/o/r/issues -f title=x",
];

const GLAB_BLOCKED = [
  "glab api /projects/1/issues -X POST -f title=x",
  "glab api projects/1/issues -X POST -f title=x",
  "glab api 123/issues -X POST -f title=x",
  "glab api /api/v4/projects/42/issues --method POST -f t=x",
  "glab api 'projects%2Fgrp%2Fsub/issues' -X POST -f title=x",
  "glab api projects%2Fgrp%2Fissues -X POST -f title=x",
  "glab api -X POST /projects/1/issues -f title=x",
  "glab api /projects/1/issues -XPOST -f title=x",
  "glab api /projects/1/issues --method=POST -f title=x",
  "glab api /projects/1/issues --Method POST -f title=x",
  "glab api /projects/1/issues -F title=x -X POST",
  "glab api /projects/1/issues --input body.json -X POST",
  "glab api /projects/1/issues/ -X POST -f title=x",
  "glab api /projects/1/issues?state=opened -X POST -f title=x",
  "glab api /projects/1/issues -X POST --input body.json",
  "glab api '/projects/1/issues' -X POST -f title=x",
  'glab api "/projects/1/issues" --method POST',
  "glab api /projects/1/issues/7/move -X POST -f target_project_id=2",
  "glab api /projects/1/issues/move -X POST -f target_project_id=2",
  "glab api /projects/1/issues/7/related_issues -X POST -f target_issue=2",
  "oo glab api /projects/9/issues -X POST -f title=x",
  "git status; glab api /projects/1/issues -X POST -f title=x",
  "glab api 1/issues POST -f title=x",
];

for (const cmd of [...GH_BLOCKED, ...GLAB_BLOCKED]) {
  assert(createsIssue(cmd) !== undefined, `blocked — ${cmd}`);
}

// The two caps the criterion counts, asserted rather than eyeballed: a table that
// silently loses rows would still pass every row it kept.
assert(GH_BLOCKED.length >= 20, `the GitHub half carries ≥20 spellings (${GH_BLOCKED.length})`);
assert(GLAB_BLOCKED.length >= 20, `the GitLab half carries ≥20 spellings (${GLAB_BLOCKED.length})`);

/**
 * Everything the classifier must leave open: the reads and the annotations of an
 * issue that already exists. One row per shape named by the criterion.
 */
for (const cmd of [
  // A GET on the collection — on glab that is the CLI's own default, so an
  // unqualified call is the read GitLab answers with. On gh it is the default too:
  // `gh api` only switches itself to POST once a body flag is present, so the
  // doctrine's `gh api repos/o/r/issues` backlog read is a read.
  "gh api repos/o/r/issues",
  "gh api repos/o/r/issues --paginate",
  "gh api repos/o/r/issues -X HEAD",
  "gh api repos/o/r/issues -X OPTIONS",
  "gh api repos/o/r/issues --method GET",
  "gh api repos/o/r/issues --method GET -f state=open",
  "glab api /projects/1/issues",
  "glab api /projects/1/issues --method GET",
  "glab api /projects/1/issues -X GET",
  // PUT / PATCH on ONE issue edits it and files nothing.
  "gh api repos/o/r/issues/123 -X PATCH -f title=x",
  "glab api /projects/1/issues/456 -X PUT -f title=x",
  "glab api /projects/1/issues/456 -X PATCH -f title=x",
  // A numbered issue's own annotations describe an issue that exists.
  "glab api /projects/1/issues/456/notes -X POST -f body=hi",
  "glab api /projects/1/issues/456/comments -X POST -f body=x",
  "glab api /projects/1/issues/456/labels -X POST -f labels=a",
  "glab api /projects/1/issues/456/assignees -X POST -f assignees[]=u",
  "glab api /projects/1/issues/456/subscribe -X POST",
  "glab api /projects/1/issues/456/awards -X POST",
  "glab api /projects/1/issues/456/links -X POST",
  "glab api /projects/1/issues/456/related_issues",
  // A `move` under some OTHER resource is not the issue move.
  "glab api /projects/1/merge_requests/4/move -X POST",
  // POSTs to other collections.
  "glab api /projects/1/merge_requests -X POST -f title=x",
  "gh api repos/o/r/pulls -X POST -f title=x",
  // A numbered issue on its own, and non-issue paths.
  "gh api repos/o/r/issues/123",
  "gh api repos/o/r/issues/123 -X GET",
  "gh api user",
]) {
  assert(createsIssue(cmd) === undefined, `allowed — ${cmd}`);
}

// ------------------------------------------- the two arms the table cannot be one

// The plan driver's filing path: `issue create` on the argv arm, unaffected.
assert(
  createsIssueViaRest("glab", ["glab", "issue", "create", "-t", "x", "-d", "body"]) ===
    undefined,
  "allowed — the plan driver's argv filing path is not a REST call",
);

// The exec seam's argv shape (`ForgeArgvCmd`): `cmd` is the executable and `argv`
// repeats it as argv[0]. A command-only arm read the executable twice, landed the
// subcommand on the duplicate, answered "not an api", and let the POST through.
for (const [cmd, argv] of [
  ["glab", ["glab", "api", "/projects/1/issues", "-X", "POST"]],
  ["glab", ["glab", "api", "/projects/1/issues", "--method=POST", "-f", "title=x"]],
  ["gh", ["gh", "api", "repos/o/r/issues", "-f", "title=x"]],
] as [string, string[]][]) {
  assert(
    createsIssueViaRest(cmd, argv) !== undefined,
    `blocked — argv arm (ForgeArgvCmd) ${cmd} api POSTs to the collection`,
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
