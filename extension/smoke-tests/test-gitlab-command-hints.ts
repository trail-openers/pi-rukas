#!/usr/bin/env bun
/** Shipped GitLab command text must use the forms glab actually accepts. */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

let exit = 0;
function assert(cond: unknown, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const HTTP_VERB = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i;

/** A bare HTTP verb after `glab api`, excluding the operand of -X/--method. */
function positionalApiVerb(line: string): boolean {
  const match = /\bglab\s+api\b(.*)$/i.exec(line);
  if (!match) return false;
  const rest = (match[1] ?? "").replace(
    /(?:-X|--method)(?:=|\s+)(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/gi,
    "",
  );
  return rest.split(/\s+/).some((token) => HTTP_VERB.test(token.replace(/^["']|["']$/g, "")));
}

function badInputLine(line: string): boolean {
  if (!/\bglab\s+api\b/i.test(line) || !line.includes("--input")) return false;
  return (
    !line.includes("Content-Type: application/json") &&
    !/(?:--field|-F)(?:\s+|=)\s*["']?body=@/.test(line)
  );
}

/** Body/description file writes need both --field (which expands @file) and JSON. */
function badBodyFileLine(line: string): boolean {
  if (!/\bglab\s+api\b/i.test(line) || !/(?:body|description)=@/.test(line)) return false;
  if (/(?:^|\s)(?:-f|--raw-field)(?:\s+|=)\s*["']?(?:body|description)=@/.test(line))
    return true;
  if (line.includes("--input")) return false;
  const field = /(?:^|\s)(?:--field|-F)(?:\s+|=)\s*["']?(?:body|description)=@/.test(line);
  return !field || !line.includes("Content-Type: application/json");
}

// Planted rows prove every scanner can fail, rather than passing over an empty surface.
assert(
  positionalApiVerb('glab api -f "body=x" POST /projects/:id/issues/1/notes'),
  "the positional-verb scanner rejects a planted bad hint",
);
assert(
  !positionalApiVerb('glab api -X POST -f "body=x" /projects/:id/issues/1/notes'),
  "the positional-verb scanner accepts -X POST",
);
assert(
  badInputLine("glab api /projects/:id/issues/1/notes --input body.json"),
  "the input scanner rejects a body without a JSON content type",
);
assert(
  !badInputLine('glab api -X POST --header "Content-Type: application/json" --input body.json'),
  "the input scanner accepts an explicit JSON content type",
);
assert(
  !badInputLine('glab api -X POST --field "body=@body.md" /projects/:id/issues/1/notes'),
  "the input scanner accepts the file-field transport",
);
assert(
  !badInputLine('glab api -X POST -F "body=@body.md" /projects/:id/issues/1/notes'),
  "the input scanner accepts the short file-field transport",
);
assert(
  badBodyFileLine('glab api -X POST -f "body=@body.md" /projects/:id/issues/1/notes'),
  "the raw-field scanner rejects a path posted literally",
);
assert(
  badBodyFileLine(
    'glab api -X POST --header "Content-Type: application/json" -f "body=@body.md" /projects/:id/issues/1/notes',
  ),
  "a JSON header does not make raw -f expand a file",
);
assert(
  badBodyFileLine('glab api -X POST --field "body=@body.md" /projects/:id/issues/1/notes'),
  "the file-field scanner requires an explicit JSON content type",
);
assert(
  badBodyFileLine(
    'glab api -X POST --header "Content-Type: application/json" --field "body=@body.md" -f "body=@body.md" /projects/:id/issues/1/notes',
  ),
  "a raw field is refused even beside a correct field",
);
assert(
  badBodyFileLine(
    'glab api -X POST --header "Content-Type: application/json" --input body.json -f "body=@body.md" /projects/:id/issues/1/notes',
  ),
  "a raw field is refused even beside --input",
);
assert(
  !badBodyFileLine(
    'glab api -X POST --header "Content-Type: application/json" --field "body=@body.md" /projects/:id/issues/1/notes',
  ),
  "the file-field scanner accepts the file-field transport with JSON",
);

const sourceRoot = path.join(ROOT, "extension", "src");
const sourceFiles = readdirSync(sourceRoot, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts"))
  .map((file) => path.join(sourceRoot, file));
const hintDocFiles = ["docs", "modules", "agents-base", "pi-prompts"].flatMap((dir) =>
  readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".md"))
    .map((file) => path.join(ROOT, dir, file)),
);

const problems: string[] = [];
let scannedApiCommands = 0;
for (const file of sourceFiles) {
  const text = readFileSync(file, "utf8");
  for (const [index, line] of text.split("\n").entries()) {
    if (/^\s*(?:\/\/|\*|\/\*|\*\/)/.test(line)) continue;
    const where = `${path.relative(ROOT, file)}:${index + 1}`;
    if (/\bglab\s+api\b/i.test(line)) scannedApiCommands++;
    if (positionalApiVerb(line)) problems.push(`${where}: positional HTTP verb after glab api`);
    if (/\bglab\s+issue\s+(?:comment|edit)\b/i.test(line))
      problems.push(`${where}: nonexistent glab issue verb`);
    if (badInputLine(line))
      problems.push(`${where}: --input lacks a JSON body contract`);
    if (badBodyFileLine(line))
      problems.push(`${where}: @file body lacks --field and a JSON content type`);
  }
}
assert(scannedApiCommands > 0, "the shipped-source scan includes glab api commands");
for (const file of hintDocFiles) {
  const text = readFileSync(file, "utf8");
  for (const [index, line] of text.split("\n").entries()) {
    if (badInputLine(line))
      problems.push(
        `${path.relative(ROOT, file)}:${index + 1}: --input lacks a JSON body contract`,
      );
    if (badBodyFileLine(line))
      problems.push(
        `${path.relative(ROOT, file)}:${index + 1}: @file body lacks --field and a JSON content type`,
      );
  }
}
assert(
  hintDocFiles.some((file) => file.endsWith("agents-base/code-review-specialist.md")),
  "the shipped-hint scan includes the MR-note operator hint",
);
assert(
  problems.length === 0,
  `shipped GitLab hints satisfy their command contracts${problems.length ? ` — ${problems.slice(0, 20).join("; ")}` : ""}`,
);

// The flag gate must judge commands directly, with no named-defect escape hatch.
for (const name of [
  "lib/glab-calls.ts",
  "lib/glab-flags-pinned.ts",
  "lib/glab-flags-both-ways.ts",
  "test-glab-flags.ts",
]) {
  const file = path.join(ROOT, "extension", "smoke-tests", name);
  const text = readFileSync(file, "utf8");
  assert(
    !text.includes("expectedNoteBodyFile") && !text.includes("expectedUnknown"),
    `${name} carries no declared-defect exemption`,
  );
  assert(
    !text.includes("refuses-a-positional-HTTP-verb"),
    `${name} carries no positional-verb sentinel row`,
  );
  assert(!text.includes("glab mr note"), `${name} carries no legacy mr-note gate row`);
}

console.log(
  `\n${exit === 0 ? "GitLab command hints green" : "GitLab command hints RED"} — exit ${exit}`,
);
process.exit(exit);
