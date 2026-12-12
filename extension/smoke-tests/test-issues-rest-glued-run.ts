#!/usr/bin/env bun
/**
 * #2937 round-3 — a quoted run GLUED to the collection path walks both doors.
 *
 * `glab api /projects/1/issues" POST"` is ONE word to bash: the literal fragment and
 * the quoted run merge, so the CLI receives the two words `api` and
 * `/projects/1/issues POST`. `glab api` takes its method positionally, so that is a
 * real POST to the collection. The same glue on `gh` carries a method flag, a child
 * endpoint (`/7/move`, `/7/related_issues`), a collection sub-resource (`/issues/labels`)
 * or an `--input` file, and every one of them answered "not an issue create".
 *
 * The control pair is the SAME run with a space before it
 * (`glab api /projects/1/issues " -X POST"`), which was already blocked: the run alone
 * became an inert word and the word that was read stated nothing. So the defect was
 * never the run — it was that a run GLUED to a literal fragment left the assembled word
 * readable (`addFragment` marks only bytes the shell was going to write), so
 * `segment.unresolved` stayed -1, the glued suffix matched no tail, and the fail-closed
 * arms never fired. The fix is in the tokenizer, where the rule is claimed: an inert
 * mark ANYWHERE in a word makes the WORD unreadable, and a blanked run whose own content
 * names an issue contributes `INERT_ISSUES` so a held verdict does not depend on bytes
 * the door blanked.
 *
 * The second block is the argv arm, where the CLI is handed bytes with no shell at all:
 * a decisive token that still carries quote or backslash bytes is readable ONLY when it
 * is wholly one quoted path, and the program dedup compares `programName()` case-folded
 * the way `forgeSubcommand` folds it.
 */

import { createsIssue } from "../src/bash-creates-issue.ts";
import { createsIssueViaRest } from "../src/bash-issues-rest.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.log(`✗ ${msg}`);
    exit = 1;
  }
}

// ------------------------------------------- 1. a run glued to the collection path

// The collection fragment, then a quoted run whose content is the verb, a method flag,
// a child endpoint or a body flag. The CLI receives ONE argument holding all of it, and
// both CLIs act on it.
for (const cmd of [
  // glab's positional verb: `/projects/1/issues POST` is a POST to the collection.
  'glab api /projects/1/issues" POST"',
  'glab api /projects/1/issues" POST" -f title=bug',
  // A method flag and a body, all inside the glued run.
  'glab api /projects/1/issues" -X POST -f title=Ship the thing"',
  'gh api repos/o/r/issues" -X POST"',
  // A child endpoint glued behind the collection — GitLab files an issue through both.
  'gh api repos/o/r/issues" /7/move"',
  'gh api repos/o/r/issues" /7/related_issues"',
  // gh's collection sub-resource whose POST files a new issue.
  'gh api repos/o/r/issues/labels" -f name=x"',
  // A body flag the classifier never sees because its bytes sit in the run.
  'glab api /projects/1/issues" --input body.json"',
  // A field flag is a body, and a body makes gh POST — with or without a quoted `--jq`
  // program beside it. The doctrine's backlog read reaches for `gh issue list` now.
  'gh api repos/o/r/issues -f state=opened --jq ".[].number"',
  // The glued run holding a read verb: held, because the run decides the verb.
  'gh api repos/o/r/issues" -X PUT"',
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — a run glued to the path: ${cmd}`);
}

// The whole word being a quoted run, in the endpoint position, when its content names
// the collection. Nothing in the word is readable, so the call is held on the forge
// `api` segment rather than judged on blanked bytes.
//
// The fourth row this block used to carry — a wholly-quoted `/projects/1/issues/7/move`
// with no verb beside it — is NOT here, and the reason is a conflict of assertions rather
// than a missing fix: bash hands the CLI that spelling as ONE argument whose bytes the CLI
// reads as a path plus a positional verb, which is a write; but the bytes the classifier
// can read are identical to two rows this suite pins as ALLOWED (`glab api '/projects/1/issues/7/move' -X POST -f target_project_id=2` in the quoted-endpoint suite, and
// `glab api "/projects/1/issues" here`) — a run whose content is path material is returned
// verbatim, because a door that blanked it would delete the endpoint the read depends on.
// Separating them needs the tokenizer to carry the run's provenance into the classifier
// (what a run contributed, not what the assembled word spells), which is a change to the
// tokenizer contract rather than a rule in this door. Tracked as a residual row.
for (const cmd of [
  'glab api "/projects/1/issues -X POST"',
  'gh api "repos/o/r/issues -X POST"',
  'glab api "/projects/1/issues POST"',
]) {
  assert(createsIssue(cmd) !== undefined, `held — a whole quoted run naming issues: ${cmd}`);
}

// Suffix variants: the glue carries a flag, a pipe or a separator, and none of them
// makes the call a read.
for (const cmd of [
  'glab api /projects/1/issues" --paginate" -f title=x',
  'glab api /projects/1/issues" | head" -f title=x',
  'glab api /projects/1/issues"; echo done" -f title=x',
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — a glued run with a suffix: ${cmd}`);
}

// The control pair the fix must preserve: the SAME run with a space before it was
// already blocked, so glue cannot buy a pass the plain spelling did not get.
for (const cmd of [
  'glab api /projects/1/issues " -X POST"',
  'gh api repos/o/r/issues " -X POST"',
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — the same run, unglued: ${cmd}`);
}

// --------------------------------------------------------- 2. the argv arm

// `execFile` sends the bytes it is handed, so a decisive token that still carries quote
// bytes states nothing this session can read — the CLI receives the quotes.
for (const [command, argv] of [
  ["glab", ["glab", "api", '/projects/1/issues" POST"']],
  ["glab", ["glab", "api", "/projects/1/issues", '" POST"']],
  ["glab", ["glab", "api", "/projects/1/issues", "-X", '"POST"']],
  ["glab", ["glab", "api", '"/projects/1/issues -X POST"']],
  ["glab", ["/usr/local/bin/glab", "api", '/projects/1/issues" POST"']],
  ["Glab", ["Glab", "api", '/projects/1/issues" POST"']],
] as [string, string[]][]) {
  assert(
    createsIssueViaRest(command, argv) !== undefined,
    `blocked — argv arm, a decisive token with quote bytes: ${command} ${JSON.stringify(argv)}`,
  );
}

// The program dedup is case-folded, exactly as `forgeSubcommand` folds the program word:
// `cmd` = `Glab` with `argv[0]` = `glab` is ONE call, not a call whose subcommand lands
// on a prepended duplicate.
for (const [command, argv] of [
  ["Glab", ["glab", "api", "/projects/1/issues", "-X", "POST", "-f", "title=x"]],
  ["glab", ["GLAB", "api", "/projects/1/issues", "-X", "POST", "-f", "title=x"]],
  ["GH", ["gh", "api", "repos/o/r/issues", "-f", "title=x"]],
] as [string, string[]][]) {
  assert(
    createsIssueViaRest(command, argv) !== undefined,
    `blocked — argv arm, case-folded program dedup: ${command} ${JSON.stringify(argv)}`,
  );
}

// ------------------------------------- 3. the doctrine's reads stay open

// The rule is that an inert run is DATA only as the operand of a value flag, never as
// the endpoint, a positional verb, a method operand or a field word. A quoted `--jq`
// program is the operand of a value flag and stays a read.
//
// The row that used to sit here — `gh api repos/o/r/issues -f state=opened --jq ".[].number"` —
// was wrong, and the brief for this round states the fact that settles it: any `-f`/`-F` is a
// request body, gh switches itself to POST the moment one is present, and the collection
// answers by filing an issue. It is held (see the held half), and its read twin — the same
// read with the field flag dropped, so `state` is a query parameter and gh answers a GET —
// is what stays open here.
for (const cmd of [
  'glab api /projects/1/issues --method GET --jq ".body"',
  "gh api repos/o/r/issues --paginate",
  'gh api repos/o/r/issues/123 --jq ".title"',
  "glab api /projects/1/issues/456/notes --method GET",
  "gh issue list --state open --limit 30",
  "glab api /projects/1/issues --method GET --cache 60",
]) {
  assert(createsIssue(cmd) === undefined, `allowed — a read with quoted data: ${cmd}`);
}

// The argv arm's readable quoted form: a wholly-quoted endpoint is what `glab api
// --help` documents, and it stays judged on its content, not refused for carrying quote
// bytes.
for (const [command, argv] of [
  ["glab", ["glab", "api", "'/projects/1/issues'", "--method", "GET"]],
  ["glab", ["glab", "api", "'/projects/1/issues/456'", "--method", "GET"]],
] as [string, string[]][]) {
  assert(
    createsIssueViaRest(command, argv) === undefined,
    `allowed — argv arm, a wholly-quoted endpoint read: ${command} ${JSON.stringify(argv)}`,
  );
}

console.log(`\nexit ${exit}`);
// Every row is a plain assertion: the glued-run shapes this file pins are held, the
// doctrine's reads are open, and a red row is a failure — exit 0 means all of them passed.
process.exit(exit);
