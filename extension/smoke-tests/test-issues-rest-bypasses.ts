#!/usr/bin/env bun
/**
 * #2937 review wave — the three CRITICAL bypasses the attack review found on the
 * REST door, plus the over-block that refused the PM doctrine's own backlog read.
 *
 * Each block below is a spelling that reached the CLI as a write while the
 * classifier answered "not an issue create". They are grouped by the defect that
 * let them through, and each group is the proof for one fix:
 *
 *   1. METHOD FRAGMENTS. bash joins adjacent quoted and unquoted fragments into
 *      one word, honours a backslash, and expands `$'…'`. The tokenizer turned a
 *      quoted run into one opaque inert token, so `-X PO''ST` read as `p∆ost` —
 *      neither a verb nor a method — and `-X $'POST'` read as `$POST`. The CLI
 *      received the bytes `POST`. A fragment run must merge to the ONE literal
 *      word bash would build, and a token that still carries an unresolvable
 *      expansion (`$VAR`, `$(`, backtick) next to a method flag or in the
 *      verb/endpoint position is REFUSED rather than read as "some method".
 *
 *   2. WRAPPERS AND PREFIXES. The classifier took the forge CLI from the FIRST
 *      token only, so anything standing in front of it — `sudo`, `env`, `command`,
 *      `time`, `nohup`, `watch`, a `NAME=value` assignment, an absolute path, a
 *      `( … )` / `{ …; }` group, `bash -c`, `xargs` — made the call invisible. The
 *      repo already owns that rule twice over (`unwrap` in
 *      `bash-destructive-write.ts`, `commandWord` in `public-hygiene-prefix.ts`):
 *      the door reuses it rather than hand-rolling a third list.
 *
 *   3. THE ARGV ARM. `createsIssueViaRest(cmd, argv)` prepended `cmd` unless
 *      `argv[0]` equalled it byte for byte, so an absolute-path executable read
 *      the program twice, landed the subcommand on the duplicate, and answered
 *      "not an api".
 *
 *   4. THE OVER-BLOCK. `gh api repos/o/r/issues` with NO method and NO body flag
 *      is a plain GET — gh only switches itself to POST when a body field is
 *      present — and the golden table pinned that read as blocked, which is the
 *      shape the PM doctrine's backlog-read examples use. `-X HEAD` and
 *      `-X OPTIONS` are reads too.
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

// ------------------------------------------------- 1. method fragments bash joins

// Every spelling below is the bytes `POST` by the time `glab`/`gh` sees them.
for (const cmd of [
  // Adjacent quoted and unquoted fragments: PO''ST is one word to bash.
  "glab api /projects/1/issues -X PO''ST -f title=x",
  "glab api /projects/1/issues -X PO\"\"ST -f title=x",
  "glab api /projects/1/issues -XP''OST -f title=x",
  // A backslash before the next character removes its meaning: P\\OST is POST.
  "glab api /projects/1/issues -X P\\OST -f title=x",
  "glab api /projects/1/issues -X P\\O\\ST -f title=x",
  "glab api /projects/1/issues -X $'POST' -f title=x",
  "glab api /projects/1/issues --method=$'POST' -f title=x",
  // A quoted empty fragment between two literal fragments is still one word.
  "glab api /projects/1/issues -X PO''''ST -f title=x",
  // The same tricks on the PATH, where the merge must also happen.
  "glab api 'proj'ects/1/iss\"ues\" -X POST -f title=x",
  "glab api /projects/1/''issues -X POST -f title=x",
  "glab api /projects/1/\\issues -X POST -f title=x",
  "glab api proj''ects/1/iss\\ues -X POST -f title=x",
  // gh side, same shapes.
  "gh api repos/o/r/issues -X PO''ST -f title=x",
  "gh api repos/o/r/issues -X $'POST'",
  "gh api 'repos/o/r/''issues' -f title=x",
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — fragments that join to a write: ${cmd}`);
}

// The quoted empty token alone: a fragment run of nothing is one empty word, which
// holds a slot without putting text anywhere.
for (const cmd of [
  `glab api '' /projects/1/issues -X POST -f title=x`,
  `glab api "" /projects/1/issues -X POST -f title=x`,
  `glab api '' '' /projects/1/issues -X POST -f title=x`,
  `gh api "" repos/o/r/issues -f title=x`,
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — a quoted empty token cannot disarm: ${cmd}`);
}

// --------------------------------- 1b. an unresolvable expansion is a refusal

// A token that still carries `$VAR`, `$(…)` or a backtick next to a method flag,
// or in the verb/endpoint position, states nothing the classifier can read. It is
// REFUSED — never read as "some method", and never read as "no method" either.
for (const cmd of [
  "glab api /projects/1/issues -X $METHOD -f title=x",
  "glab api /projects/1/issues --method $METHOD -f title=x",
  "glab api /projects/1/issues -X $(printf POST) -f title=x",
  "glab api /projects/1/issues -X `printf POST` -f title=x",
  "glab api /projects/1/issues $METHOD -f title=x",
  "glab api $ENDPOINT -X POST -f title=x",
  "glab api ${EP} -X POST -f title=x",
  "glab api /projects/1/$(printf issues) -X POST -f title=x",
  "gh api repos/o/r/issues -f $FIELD=x",
]) {
  assert(createsIssue(cmd) !== undefined, `refused — unresolvable expansion: ${cmd}`);
}

// An expansion the classifier CAN resolve — a literal `$'…'` — is not a refusal,
// and a read with a `$` nowhere near the verb still stays open.
for (const cmd of [
  `glab api /projects/1/issues -X $'GET' -f title=x`,
  `glab api /projects/1/issues --method $'GET'`,
  `glab api '/projects/1/issues' --jq '.[] | .title'`,
  `glab api /projects/1/issues --method GET -f state=opened`,
]) {
  assert(createsIssue(cmd) === undefined, `allowed — resolved or absent expansion: ${cmd}`);
}

// --------------------------------------------- 2. wrappers and prefixes stripped

for (const cmd of [
  "sudo glab api /projects/1/issues -X POST -f title=x",
  "env glab api /projects/1/issues -X POST -f title=x",
  "command glab api /projects/1/issues -X POST -f title=x",
  "time glab api /projects/1/issues -X POST -f title=x",
  "nohup glab api /projects/1/issues -X POST -f title=x",
  "watch glab api /projects/1/issues -X POST -f title=x",
  "FOO=bar glab api /projects/1/issues -X POST -f title=x",
  "/usr/local/bin/glab api /projects/1/issues -X POST -f title=x",
  "( glab api /projects/1/issues -X POST -f title=x )",
  "{ glab api /projects/1/issues -X POST -f title=x; }",
  "bash -c 'glab api /projects/1/issues -X POST -f title=x'",
  'sh -c "glab api /projects/1/issues -X POST -f title=x"',
  "echo 1 | xargs -I@ glab api /projects/1/issues -X POST -f title=@",
  // gh side, and the harness's own verbose-runner wrapper.
  "sudo gh api repos/o/r/issues -f title=x",
  "oo sudo glab api /projects/9/issues -X POST -f title=x",
  "nice -n 5 glab api /projects/1/issues -X POST -f title=x",
  "env -u GLAB_TOKEN gh api repos/o/r/issues -f title=x",
  "cd /tmp && bash -c 'glab api /projects/1/issues -X POST -f title=x'",
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — wrapped forge write: ${cmd}`);
}

// A wrapper whose program position cannot be resolved, but which carries a forge
// CLI word followed later by `api`, is refused rather than excused.
for (const cmd of [
  "glab${SHELL} api /projects/1/issues -X POST -f title=x",
  "/usr/local/li*/glab api /projects/1/issues -X POST -f title=x",
]) {
  assert(createsIssue(cmd) !== undefined, `refused — unresolvable program position: ${cmd}`);
}

// The wrapper pass must not turn a READ into a write.
for (const cmd of [
  "sudo glab api /projects/1/issues",
  "sudo glab api /projects/1/issues -X GET",
  "watch glab api /projects/1/issues --method GET",
  "bash -c 'glab api /projects/1/issues/456/notes -X POST -f body=hi'",
  "sudo gh api repos/o/r/issues/123",
  "sudo gh api user",
]) {
  assert(createsIssue(cmd) === undefined, `allowed — wrapped read: ${cmd}`);
}

// ----------------------------------------------------------- 3. the argv arm

for (const [cmd, argv] of [
  ["/usr/local/bin/glab", ["glab", "api", "/projects/1/issues", "-X", "POST", "-f", "title=x"]],
  [
    "/usr/local/bin/glab",
    ["/usr/local/bin/glab", "api", "/projects/1/issues", "-X", "POST", "-f", "title=x"],
  ],
  ["/usr/bin/gh", ["gh", "api", "repos/o/r/issues", "-f", "title=x"]],
  ["/usr/bin/gh", ["/usr/bin/gh", "api", "repos/o/r/issues", "-f", "title=x"]],
  ["./glab", ["glab", "api", "/projects/1/issues", "--method=POST"]],
] as [string, string[]][]) {
  assert(
    createsIssueViaRest(cmd, argv) !== undefined,
    `blocked — argv arm with an absolute-path executable: ${cmd} ${argv.join(" ")}`,
  );
}

// The argv arm still excuses the plan driver's own filing verb, and a read.
for (const [cmd, argv] of [
  ["glab", ["glab", "issue", "create", "-t", "x", "-d", "body"]],
  ["/usr/local/bin/glab", ["glab", "issue", "create", "--title", "x"]],
  ["glab", ["glab", "api", "/projects/1/issues"]],
  ["/usr/local/bin/glab", ["glab", "api", "/projects/1/issues", "-X", "GET"]],
] as [string, string[]][]) {
  assert(
    createsIssueViaRest(cmd, argv) === undefined,
    `allowed — argv arm read/filing: ${cmd} ${argv.join(" ")}`,
  );
}

// -------------------------------------------------------- 4. gh defaults to a GET

// With no method and no body field, `gh api` sends a GET — the reads the PM
// doctrine itself documents. They stay open.
for (const cmd of [
  "gh api repos/o/r/issues",
  "gh api repos/o/r/issues --paginate",
  "gh api repos/trail-openers/pi-rukas/issues -f state=open -f per_page=30",
  "gh api repos/trail-openers/pi-rukas/issues -f state=open -f per_page=100",
  "gh api repos/o/r/issues/123",
  "gh api repos/o/r/issues -X HEAD",
  "gh api repos/o/r/issues -X OPTIONS",
  "gh api repos/o/r/issues -X head",
  "glab api /projects/1/issues -X HEAD",
  "glab api /projects/1/issues -X OPTIONS",
]) {
  assert(createsIssue(cmd) === undefined, `allowed — a plain read: ${cmd}`);
}

// A body flag flips gh's own default to POST, and stays held whatever the stated
// verb says it is not.
for (const cmd of [
  "gh api repos/o/r/issues -f title=x",
  "gh api repos/o/r/issues -F body=y",
  "gh api repos/o/r/issues --field title=x",
  "gh api repos/o/r/issues --raw-field title=x",
  "gh api repos/o/r/issues --input body.json",
  "gh api repos/o/r/issues --paginate -f title=x",
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — a body flag is a write: ${cmd}`);
}

// ------------------------------------------ 5. lens: PUT/PATCH on the collection

// A PUT/PATCH on the issues COLLECTION path itself is not a valid update, so a
// body flag there stays held whatever `-X` claims.
for (const cmd of [
  "glab api /projects/1/issues -X PUT -f title=x",
  "glab api /projects/1/issues -X PATCH -f title=x",
  "glab api /projects/1/issues --method=PUT -f title=x",
  "gh api repos/o/r/issues -X PUT -f title=x",
  "gh api repos/o/r/issues -X PATCH -f title=x",
]) {
  assert(
    createsIssue(cmd) !== undefined,
    `blocked — a body flag on the collection, whatever the verb: ${cmd}`,
  );
}

// A method flag must never be swallowed as another flag's operand, and neither
// may the endpoint: `-X` whose operand is itself a flag states nothing about a
// method, so the CLI's own default decides the verdict.
for (const cmd of [
  "glab api /projects/1/issues --method --input body.json",
  "glab api /projects/1/issues -f -X POST",
  "glab api /projects/1/issues -f --input body.json -X POST",
  "glab api -f --method POST /projects/1/issues",
]) {
  assert(createsIssue(cmd) !== undefined, `blocked — a flag never swallows a flag: ${cmd}`);
}

// A numbered issue edited with PUT/PATCH is the update the rule excuses.
for (const cmd of [
  "glab api /projects/1/issues/456 -X PUT -f title=x",
  "glab api /projects/1/issues/456 -X PATCH -f title=x",
  "gh api repos/o/r/issues/123 -X PATCH -f title=x",
]) {
  assert(createsIssue(cmd) === undefined, `allowed — an update of one issue: ${cmd}`);
}

// ------------------------------- the doctrine's own `api` examples stay allowed

// Every `gh api` / `glab api` command quoted in PM doctrine or the issue-workflow
// module must classify as a read. Extracted from the sources rather than
// transcribed, so a doctrine edit moves the table with it.
{
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const root = path.resolve(import.meta.dirname, "..", "..");
  const DOCTRINE = ["agents-base/project-manager.md", "modules/workflows/issue-workflow.md"];
  // A doctrine command is always emitted at the start of a line or an inline
  // code span, which is what bounds the match to one command line.
  const CMD = /(?:^|\n|\s|`)((?:gh|glab)\s+api\s+[^\n`]*)(?:\s*\|\s*[^\n`]*)?/g;
  let seen = 0;
  for (const doc of DOCTRINE) {
    const src = readFileSync(path.join(root, doc), "utf8");
    for (const line of src.split("\n")) {
      for (const m of line.matchAll(CMD)) {
        const cmd = (m[1] ?? "").trim();
        if (cmd.length === 0) continue;
        // A command substitution in a doctrine example is a shape the permission
        // guard refuses separately; the read/write verdict is not what it tests.
        if (cmd.includes("$(") || cmd.includes("`")) continue;
        seen++;
        assert(
          createsIssue(cmd) === undefined,
          `allowed — doctrine example quoted in ${doc}: ${cmd}`,
        );
      }
    }
  }
  assert(seen > 0, `the doctrine extraction found api examples to judge (found ${seen})`);
}

// --------------------------------------------------------- performance bound

// The classifier reads command TEXT and runs on every bash tool_call. An
// adversarial command must not turn that into a hang: a 200 KB command with a
// 30000-token quoted run classifies in well under a second.
{
  const big = [
    "glab api /projects/1/issues -X POST -f title=x",
    `--jq '${Array.from({ length: 30000 }, (_, i) => `.f${i}`).join("")}'`,
    `--input '${"y".repeat(190_000)}'`,
  ].join(" ");
  assert(big.length > 200_000, `the adversarial command is ≥200 KB (${big.length} bytes)`);
  const started = performance.now();
  createsIssue(big);
  const elapsed = performance.now() - started;
  assert(
    elapsed < 3000,
    `performance: a 200 KB adversarial command classified in ${elapsed.toFixed(0)} ms (bound 3000 ms)`,
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
