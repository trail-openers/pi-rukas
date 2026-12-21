#!/usr/bin/env bun
/**
 * #2937 — doctrine must not teach an issue-creating command.
 *
 * `gh api repos/o/r/issues -f state=open` LOOKS like a read and IS a write:
 * gh's own default method for `api` is GET only when no body flag is present,
 * and any `-f`/`-F`/`--field`/`--input` makes gh POST (docs/configuration.md
 * states gh's own default method as part of the endpoint policy in
 * `bash-issues-rest.ts`). So the two PM/backlog examples that told agents to
 * list the backlog that way named a command that would create an issue, and
 * the REST door correctly refused the very command the prompt handed out.
 *
 * The doctrine fix is to name a shape that is neither the collection path nor
 * a body-flagged call — `gh issue list --state open --json ...`. This canary
 * keeps it fixed: any doctrine/module/prompt markdown that spells a `gh api`
 * or `glab api` against an `/issues` COLLECTION path with a body flag is a
 * regression, because that is the one forge read example that files a ticket.
 *
 * Numbered-issue reads (`.../issues/123`, `.../issues/{number}`, `.../comments`,
 * `.../labels`) are NOT the collection and stay allowed — the single-issue REST
 * fallback is the documented `projectCards` workaround and must not be swept up.
 *
 * Non-vacuity: the scan asserts it would have caught the pre-fix lines, by
 * matching the same pattern against an inline copy of them.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const ROOT = path.resolve(import.meta.dirname, "..", "..");

/**
 * A `…api` invocation whose endpoint is the issues COLLECTION (nothing after
 * `/issues` but an optional slash or query string) and which is not stated as a
 * GET — the shape `bash-issues-rest.ts` refuses, because gh/glab POST the moment
 * a body flag appears. Explicit GET spellings stay open: they are reads, and the
 * classifier leaves them open too.
 */
const REST_COLLECTION_WRITE =
  /\b(?:gh|glab)\s+api\b[^\n]*?\/issues\/?(?:\?[^\s"]*)?(?:\s|$)[^\n]*?(?:\s(?:-f|-F|--field|--field-string|--input)\b|--method[= ]|-[Xx][= ])(?!\s*=?\s*GET\b)/i;

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e === "node_modules" || e.startsWith(".")) continue;
    const full = path.join(dir, e);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (e.endsWith(".md")) out.push(full);
  }
  return out;
}

const files = [
  ...walk(path.join(ROOT, "agents-base")),
  ...walk(path.join(ROOT, "modules")),
  ...walk(path.join(ROOT, "pi-prompts")),
  ...walk(path.join(ROOT, "skill")),
];

const hits: { file: string; n: number; line: string }[] = [];
for (const f of files) {
  let content: string;
  try {
    content = readFileSync(f, "utf8");
  } catch {
    continue;
  }
  const rel = path.relative(ROOT, f);
  content.split("\n").forEach((raw, i) => {
    // Only command lines are the hazard — doctrine prose legitimately names the
    // shape to forbid ("never list through `gh api …/issues -f state=open`"),
    // and a canary that refused the explanation would be a canary that cannot
    // document its own rule. A command line is one that starts with the forge
    // binary, optionally indented (a fenced block nested in a list item).
    if (!/^\s*(?:gh|glab)\s+api\b/.test(raw)) return;
    if (REST_COLLECTION_WRITE.test(raw)) hits.push({ file: rel, n: i + 1, line: raw });
  });
}

assert(
  hits.length === 0,
  hits.length
    ? `doctrine names an issue-creating REST collection call: ${hits
        .map((h) => `${h.file}:${h.n} [${h.line.trim().slice(0, 90)}]`)
        .join("\n    ")}`
    : `no doctrine markdown names a \`gh api\`/\`glab api\` POST to the /issues collection (${files.length} files scanned)`,
);

// Non-vacuity: the pattern must still recognise the pre-fix spellings — a grep
// that rots to zero matches would otherwise pass every future regression.
const PREFIX = [
  "gh api repos/trail-openers/pi-rukas/issues -f state=open -f per_page=30 | jq -r '.[]'",
  "   gh api repos/{owner}/{repo}/issues -f state=open -f per_page=100",
  "glab api /projects/1/issues -f state=opened -f per_page=100",
];
const caught = PREFIX.filter((l) => REST_COLLECTION_WRITE.test(l));
assert(caught.length === PREFIX.length, `non-vacuity: pattern catches all ${PREFIX.length} pre-fix spellings`);

// And must NOT catch the reads the doctrine legitimately keeps.
const KEEP = [
  "gh api repos/trail-openers/pi-rukas/issues/123 | jq -r '.body'",
  "gh api repos/{owner}/{repo}/issues/{number}",
  "glab api \"projects/1/issues/250/notes\" --jq '.[].body'",
  "gh api repos/o/r/issues -X GET --jq '.[].title'",
];
const falsePositives = KEEP.filter((l) => REST_COLLECTION_WRITE.test(l));
assert(
  falsePositives.length === 0,
  falsePositives.length
    ? `pattern over-blocks legitimate reads: ${falsePositives.join(" | ")}`
    : "numbered-issue reads and an explicit GET on the collection are not flagged",
);

console.log(`\nexit ${exit}`);
process.exit(exit);
