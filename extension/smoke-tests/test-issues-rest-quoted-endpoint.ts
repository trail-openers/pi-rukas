#!/usr/bin/env bun
/**
 * #2937 — a quoted REST endpoint is judged, not deleted.
 *
 * The REST classifier runs on the output of `stripQuotedSegments`, which DELETES a
 * single-quoted argument. `glab api '/projects/1/issues' -X POST` is what
 * `glab api --help` documents and what an agent emits when it pastes an endpoint,
 * and stripping removes the one token that decides the verdict — so the command
 * that files the issue arrives at the gate as `glab api  -X POST`, an argument
 * list with no path in it.
 *
 * The first fix restored quoted runs POSITIONALLY: the nth deleted gap filled from
 * the nth quoted run of the raw command. Position is not a fact either. Any quoted
 * argument that sits BEFORE the endpoint — a title, a message, an empty token —
 * shifts every later run by one, and the restore puts a title where the path
 * belongs. The shape below was the whole door:
 *
 *     glab api "" '/projects/1/issues' -X POST -f title=x
 *
 * An EMPTY quoted token deletes to two spaces exactly like a path does, so the
 * endpoint landed in a slot holding `""`, the classifier saw no endpoint, and the
 * POST ran. It is not exotic: `-d ""` and `--jq ""` are ordinary flags and every
 * one of them before the path opened the same door.
 *
 * So the restore is content-driven, not positional: each deleted gap is filled from
 * the quoted runs that are wholly a path (`WHOLE_QUOTED_PATH`), in order, and a
 * deleted run that is not path material stays deleted — a `--jq` program, a commit
 * message, an empty string. These rows pin the shapes that made that difference.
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

// The endpoint quoted in every form an agent emits it, and with quoted arguments
// sitting before it: the pre-path quoted token is the defect, so it is on every row
// that can carry one.
for (const cmd of [
  // Single- and double-quoted collection paths.
  `glab api '/projects/1/issues' -X POST -f title=x`,
  `glab api "/projects/1/issues" -X POST -f title=x`,
  // An empty quoted token before the path: the gap the positional restore lost.
  `glab api "" '/projects/1/issues' -X POST -f title=x`,
  `glab api "" "" '/projects/1/issues' POST -f title=x`,
  // A quoted flag VALUE before the path — a title, a jq program, a message.
  `glab api -f "title=hello world" '/projects/1/issues' -X POST`,
  `glab api --jq "" '/projects/1/issues' --method POST`,
  `glab api --jq '.[] | .title' '/projects/1/issues' -X POST -f title=x`,
  // A quoted run that is not a path at all, then the path.
  `glab api "some text with spaces" "" '/projects/123/issues' --method POST -f body=y`,
  // gh side: the collection quoted, behind an empty quoted token.
  `gh api "" 'repos/o/r/issues' -f title=x`,
  `gh api "" "" "repos/o/r/issues" -X POST`,
  // The encoded namespace and the version prefix still quoted — decoding is the
  // classifier's job, and the restore must not be the thing that drops them.
  `glab api 'projects%2Fgrp%2Fsub/issues' -X POST -f title=x`,
  `glab api '/api/v4/projects/42/issues' --method=POST -f title=x`,
  // Chained behind commands that carry their own quoted arguments — every quoted
  // token before the endpoint is a positional trap the restore must step over.
  `echo "hello world" && glab api "" '/projects/1/issues' -X POST -f title=x`,
  `git commit -m "fix: x" ; gh api 'repos/o/r/issues' -f title=t`,
  // The child endpoints that create an issue out of an existing one.
  `glab api '/projects/1/issues/7/move' -X POST -f target_project_id=2`,
  `glab api '/projects/1/issues/related_issues' -X POST -f target_issue=2`,
  // The oo wrapper and a quoted path together.
  `oo glab api "" '/projects/9/issues' -X POST -f title=x`,
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — ${cmd}`);
}

// The empty quoted token ALONE, in each position it can sit, is what disabled the
// door entirely before the fix: two adjacent spaces read as one deleted run.
for (const cmd of [
  `glab api "" /projects/1/issues -X POST -f title=x`,
  `glab api "" "" /projects/1/issues -X POST -f title=x`,
  `glab api "" -X POST /projects/1/issues -f title=x`,
  `gh api "" repos/o/r/issues -f title=x`,
]) {
  assert(createsIssue(cmd) !== undefined, `empty quoted token cannot disarm the door — ${cmd}`);
}

// -------------------------------------------------- quoting cannot invent a write

// The restore reads the raw command for quoted runs, so a quoted run must never
// become the thing that makes a read a POST: the method and the body flags still
// come from the UNQUOTED text, and a quoted run that is not path material is
// deleted exactly as `stripQuotedSegments` deleted it.
for (const cmd of [
  // Quoted mentions of the verb and of the path create nothing.
  `echo "glab api /projects/1/issues -X POST -f title=x"`,
  `echo 'gh issue create --title x'`,
  'echo "the endpoint /projects/1/issues files issues"',
  // A quoted run holding uppercase letters is not path material, so it can never
  // become the endpoint. `-X "POST"` is deliberately NOT a row here: the general
  // stripper keeps a double-quoted run's two delimiters as one escaped token, so
  // `-X` swallows it, the endpoint never reaches the classifier as a token, and the
  // command is judged on its raw bytes — the fail-closed side of a creation gate,
  // where nothing is claimed to be a read.
]) {
  assert(createsIssue(cmd) === undefined, `allowed — ${cmd}`);
}

// A quoted run that is not path material is data the verdict never reads, so the path
// the classifier judges is the unquoted one — and an unquoted read stays a read whatever
// somebody quoted around it. The run must hold no decisive word: a `--jq` program is
// somebody else's argument, while a quoted verb (`-X $'GET'`) hides the word the verdict
// reads, and such a call is held — see the held rows in `test-issues-rest-bypasses.ts`.
assert(
  createsIssue(`glab api /projects/1/issues --method GET --jq '.[] | .title'`) === undefined,
  "allowed — a glab read with a quoted jq program",
);
assert(
  createsIssue(`glab api '/projects/1/issues/456' -X GET`) === undefined,
  "allowed — a quoted numbered issue read",
);
assert(
  createsIssue(`glab api '/projects/1/issues' --method GET`) === undefined,
  "allowed — a quoted collection read with an explicit GET",
);
assert(
  createsIssue(`gh api 'repos/o/r/issues' --method GET -f state=open`) === undefined,
  "allowed — a quoted gh collection read with an explicit GET",
);
assert(
  createsIssue(`gh api 'repos/o/r/issues/123'`) === undefined,
  "allowed — a quoted numbered gh issue",
);
assert(
  createsIssue(`glab api '/projects/1/issues/456/notes' -X POST -f body=hi`) === undefined,
  "allowed — a quoted note POST on a numbered issue annotates an existing issue",
);
assert(
  createsIssue(`glab api '/projects/1/issues/456/labels' -X POST -f labels=a`) === undefined,
  "allowed — a quoted label POST on a numbered issue",
);
assert(
  createsIssue(`glab api '/projects/1/merge_requests' -X POST -f title=x`) === undefined,
  "allowed — a quoted POST to another collection",
);

// An unterminated quote fails closed: `stripQuotedSegments` returns the raw bytes,
// so the classifier still sees the endpoint.
assert(
  createsIssue(`glab api '/projects/1/issues -X POST -f title=x`) !== undefined,
  "blocked — an unterminated quote keeps the raw command (fail closed)",
);

// The argv arm (the forge exec seam's own shape) has no quotes to restore, and a
// wholly-quoted argv token is still judged rather than excused.
assert(
  createsIssueViaRest("glab", ["glab", "api", "'/projects/1/issues'", "-X", "POST"]) !== undefined,
  "blocked — argv arm carries a quoted endpoint token",
);

// The two arms of the quoted-token rule differ DELIBERATELY, and both are pinned
// above. On the PATH side a wholly-quoted endpoint is restored and judged — that is
// the blocked direction, because `glab api '/projects/1/issues' -X POST` is exactly
// what `glab api --help` shows. On the METHOD side quoting can never INVENT a write:
// a quoted run that is not path material reaches the walk as one inert token, so a
// quoted verb states no method and carries no body, and the call stays the GET
// `glab api` answers with.

console.log(`\nexit ${exit}`);
process.exit(exit);
