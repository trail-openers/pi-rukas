#!/usr/bin/env bun
/**
 * #2937 review wave 2 — the prefilter, the shell control words, and the argv arm's
 * decisive positions.
 *
 * Three groups, each the proof for one fix:
 *
 *   1. THE PREFILTER. The REST door reads command TEXT and runs on every bash
 *      tool_call, so its first pass must be cheap. The gate now folds the command
 *      with `command.replace(/['"\\$]/g, "")` — the four bytes whose only job is to
 *      quote — and refuses to look further unless the fold still contains a whole
 *      `gh`/`glab` word. The fold is why the cheap bail cannot be fooled by the
 *      spellings the tokenizer exists for: `gl''ab`, `g\h` and `$'gh'` all fold to a
 *      bare forge word and are judged as before. A command with no forge word at all
 *      is a far larger shape than the classifier needs to walk.
 *
 *   2. THE CONTROL WORDS. `for i in 1 2; do gh api …; done` is the shape an agent
 *      actually writes when it files a batch, and it was the real incident: the
 *      segment builder handed the classifier a segment whose PROGRAM was `for` (or
 *      `do`, `then`, `{glab`), so the forge CLI never reached the program position
 *      and the call was invisible. A shell reserved word in front of a simple
 *      command is not the command — the NEXT word is — so the segment builder strips
 *      the leading ones.
 *
 *   3. THE ARGV ARM. `execFile` hands the CLI the bytes it is given, so a decisive
 *      word (the subcommand, the verb, the method operand, the endpoint) that still
 *      carries quote bytes is a word this session cannot read: refused, fail closed.
 *      And the arm judges EVERY segment of the word list, not only the first — a
 *      word list with a leading `cd`/separator is the argv shape, not a shell one.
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

// ------------------------------------------------ 1. the prefilter keeps its rows

// Each spelling's PROGRAM word carries quote bytes. The fold is what lets the cheap
// bail still see them: strip the fold and every row below is a write that ran.
for (const cmd of [
  // Adjacent quoted fragments spell the program.
  "gl''ab api /projects/1/issues -X POST -f title=x",
  "gl''ab api repos/o/r/issues -X POST -f title=x",
  "g'h' api /projects/1/issues -X POST -f title=x",
  // A backslash before a program character.
  "g\\h api /repos/o/r/issues -X POST -f title=x",
  "g\\lab api /projects/1/issues -X POST -f title=x",
  // $'…' quotes the program away.
  "$'gh' api /repos/o/r/issues -X POST -f title=x",
  "$'glab' api /projects/1/issues -X POST -f title=x",
  '$"glab" api /projects/1/issues -X POST -f title=x',
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — the prefilter fold keeps it: ${cmd}`);
}

// The command door is armed by the same fold: `gh'' issue create` is `gh issue create`.
for (const cmd of [
  "gh'' issue create --title x",
  "g\\h issue create --title x",
  "$'glab' issue create -t x",
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — verb door behind quote bytes: ${cmd}`);
}

// The fold cannot invent a forge word out of a command that has none: the read half
// of every table stays open, and so does a large command that names no CLI at all.
for (const cmd of [
  "echo 'gh api repos/o/r/issues -f title=x'",
  "cat /tmp/gh-notes.md",
  `python3 -c 'print("gh")'`,
]) {
  assert(createsIssue(cmd) === undefined, `allowed — no forge program to judge: ${cmd}`);
}

// The cost the prefilter exists to bound: a command of the adversarial size that
// carries no forge word at all returns in well under the 20 ms the review named.
{
  const big = `echo '${"z".repeat(232_000)}'`;
  assert(big.length > 230_000, `the bail-out command is ≥230 KB (${big.length} bytes)`);
  createsIssue(big);
  const started = performance.now();
  const verdict = createsIssue(big);
  const elapsed = performance.now() - started;
  assert(verdict === undefined, `a 232 KB command with no forge word is not an issue create`);
  assert(
    elapsed < 20,
    `performance: the 232 KB no-forge-word command classified in ${elapsed.toFixed(1)} ms (bound 20 ms)`,
  );
}

// The heavy shape still classifies inside the same bound — the door did not trade
// its own worst case for the bail-out.
{
  const heavy = [
    "glab api /projects/1/issues -X POST -f title=x",
    `--jq '${Array.from({ length: 30000 }, (_, i) => `.f${i}`).join("")}'`,
    `--input '${"y".repeat(190_000)}'`,
  ].join(" ");
  const started = performance.now();
  const verdict = createsIssue(heavy);
  const elapsed = performance.now() - started;
  assert(verdict !== undefined, `blocked — the 232 KB substitution-heavy write is still held`);
  assert(
    elapsed < 3000,
    `performance: the 232 KB substitution-heavy command classified in ${elapsed.toFixed(0)} ms (bound 3000 ms)`,
  );
}

// ------------------------------------------ 2. shell control words prefix commands

// A reserved word standing where the program belongs is not the program. Each row
// below is a POST to the collection that the segment builder used to report with a
// control word in the program position.
for (const cmd of [
  "for i in 1 2; do gh api repos/o/r/issues -f title=x; done",
  "for i in 1 2; do glab api /projects/1/issues -X POST -f title=x; done",
  "while true; do glab api /projects/1/issues -X POST -f title=x; done",
  "until false; do gh api repos/o/r/issues -f title=x; done",
  "if true; then gh api repos/o/r/issues -f title=x; fi",
  "if gh api repos/o/r/issues -f title=x; then echo ok; fi",
  "if true; then echo hi; else glab api /projects/1/issues -X POST -f title=x; fi",
  "elif true; then gh api repos/o/r/issues -f title=x",
  "! gh api repos/o/r/issues -f title=x",
  // The unspaced brace group: `{glab` is one word, and its braces are the group.
  "{glab api /projects/1/issues -X POST -f title=x;}",
  "{ gh api repos/o/r/issues -f title=x; }",
  // A loop whose body is separated by newlines, not `;`.
  "for i in 1 2; do\ngh api repos/o/r/issues -f title=x\ndone",
  "while true; do\nglab api /projects/1/issues -X POST -f title=x\ndone",
  // A control word and a wrapper together.
  "do sudo gh api repos/o/r/issues -f title=x",
  "then env glab api /projects/1/issues -X POST -f title=x",
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — forge write behind a control word: ${cmd}`);
}

// The same pass must not turn a read into a write.
for (const cmd of [
  "for i in 1 2; do gh api repos/o/r/issues/$i; done",
  "for i in 1 2; do gh issue list; done",
  "for i in 1 2; do glab api /projects/1/issues; done",
  "while true; do gh api repos/o/r/issues -X GET; done",
  "if true; then gh api repos/o/r/issues/123; fi",
  "{ glab api /projects/1/issues/456/notes -X POST -f body=hi; }",
]) {
  assert(createsIssue(cmd) === undefined, `allowed — control word in front of a read: ${cmd}`);
}

// ----------------------------------------- 3. the argv arm's decisive positions

// `execFile` receives the bytes it is handed, so a decisive token that still carries
// quote bytes states nothing this session can read: refused, fail closed.
for (const [cmd, argv] of [
  // The subcommand position.
  ["glab", ["glab", "api", "/projects/1/issues", "-X", "POST"]],
  // The verb position (glab takes its method positionally).
  ["glab", ["glab", "api", "/projects/1/issues", "'POST'", "-f", "title=x"]],
  // A method operand that still carries its quotes.
  ["glab", ["glab", "api", "/projects/1/issues", "-X", "'POST'", "-f", "title=x"]],
  ["gh", ["gh", "api", "repos/o/r/issues", "--method", "$'POST'"]],
  // The endpoint.
  ["gh", ["gh", "api", "$'repos/o/r/issues'", "-f", "title=x"]],
] as [string, string[]][]) {
  const label = argv.join(" ");
  // The first row is the ordinary held POST; the rest are refused for their bytes.
  assert(createsIssueViaRest(cmd, argv) !== undefined, `blocked — argv arm: ${label}`);
}

// The argv arm judges EVERY segment of the word list, not only the first: a word list
// that carries a separator (or a leading non-forge word) still gets its forge call
// judged.
for (const [cmd, argv] of [
  ["sh", ["sh", "-c", "glab api /projects/1/issues -X POST -f title=x"]],
  ["glab", ["glab", "issue", "list", ";", "glab", "api", "/projects/1/issues", "-X", "POST"]],
  ["gh", ["echo", "hi", "&&", "gh", "api", "repos/o/r/issues", "-f", "title=x"]],
] as [string, string[]][]) {
  assert(
    createsIssueViaRest(cmd, argv) !== undefined,
    `blocked — argv arm judges every segment: ${argv.join(" ")}`,
  );
}

// The argv arm still excuses the plan driver's filing verb and a plain read.
for (const [cmd, argv] of [
  ["glab", ["glab", "issue", "create", "-t", "x", "-d", "body"]],
  ["glab", ["glab", "api", "/projects/1/issues"]],
  ["glab", ["glab", "api", "/projects/1/issues", "-X", "GET"]],
  ["gh", ["gh", "api", "repos/o/r/issues", "--method", "GET", "-f", "state=open"]],
] as [string, string[]][]) {
  assert(
    createsIssueViaRest(cmd, argv) === undefined,
    `allowed — argv arm read/filing: ${argv.join(" ")}`,
  );
}

// A `-X`/`--method` with NO OPERAND — the flag is the last word the executor was
// handed — states no method, and the CLI will decide the verb from its own default.
// `glab api` sends GET and `gh api` sends GET until a body flag appears, but neither
// default is a word in this argv: the decisive word is MISSING rather than readable, so
// the arm fails closed on the collection instead of vouching for a GET nobody stated.
// (A flag whose operand is another flag — `-X -f` — already reads as no method and is
// covered by the bypasses table; this row is the end-of-argv shape.)
for (const [cmd, argv] of [
  ["glab", ["glab", "api", "/projects/1/issues", "-X"]],
  ["gh", ["gh", "api", "repos/o/r/issues", "--method"]],
  ["glab", ["glab", "api", "/projects/1/issues/7/move", "--method"]],
] as [string, string[]][]) {
  assert(
    createsIssueViaRest(cmd, argv) !== undefined,
    `blocked — method flag with no operand: ${argv.join(" ")}`,
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
