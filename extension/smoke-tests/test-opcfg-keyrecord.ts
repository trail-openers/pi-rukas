#!/usr/bin/env bun
/** Redacted key-set classification for the operator-config restore line. */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  OPCFG_KEY_CLAUSE_MAX_UNITS,
  OPCFG_KEY_RECORD_MAX_BYTES,
  OPCFG_KEY_RECORD_MAX_ENTRIES,
  OPCFG_KEY_PATH_MAX_UNITS,
  OPCFG_KEY_PATH_LIMIT,
  keySetClause,
} from "../src/opcfg-keyrecord.ts";
import {
  YAML_BEFORE,
  YAML_CHANGED,
  YAML_VALUE_ONLY,
  cleanup,
  guarded,
  makeResult,
  sentinel,
  write,
} from "./lib/opcfg-keyrecord-cases.ts";

let exit = 0;
let count = 0;
function assert(cond: boolean | undefined, msg: string): void {
  count++;
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}
const buffer = (text: string): Buffer => Buffer.from(text);
const yaml = (name: string): string => path.join(name, "config.yml");

// ---- pure classification: values never cross into the rendered clause

{
  const clause = keySetClause(yaml("glab"), buffer(YAML_BEFORE), buffer(YAML_VALUE_ONLY));
  assert(clause.includes("key set unchanged"), "a value-only YAML rewrite has an unchanged key set");
  assert(!clauseHasValue(clause, "replacement-token"), "YAML values are not rendered");
}
{
  const clause = keySetClause(yaml("glab"), buffer(YAML_BEFORE), buffer(YAML_CHANGED));
  assert(clause.includes("key set changed"), "an added YAML leaf is a changed key set");
  assert(clause.includes("host.gitlab.com.added_key"), "the added dotted YAML path is named");
  assert(!clauseHasValue(clause, "added-value"), "an added value is not rendered");
}
{
  const before = buffer("host:\n  gitlab.com:\n    old_key: old-value\n");
  const after = buffer("host:\n  gitlab.com:\n    new_key: new-value\n");
  const clause = keySetClause(yaml("glab"), before, after);
  assert(clause.includes("removed") && clause.includes("host.gitlab.com.old_key"), "a removed YAML path is named");
  assert(clause.includes("added") && clause.includes("host.gitlab.com.new_key"), "an added YAML path is named");
}
{
  const before = buffer("[Ipc]\n\tName = one\n[remote \"Origin\"]\n\turl = https://operator.invalid/secret\n");
  const after = buffer("[ipc]\n\tname = two\n[remote \"Origin\"]\n\turl = https://operator.invalid/other\n");
  const clause = keySetClause(path.join("git", "config"), before, after);
  assert(clause.includes("key set unchanged"), "git section and key folding uses toLowerCase semantics");
  assert(!clause.includes("secret") && !clause.includes("other"), "git values are not rendered");
}
{
  const before = buffer("[remote \"Origin\"]\n\turl = one\n");
  const after = buffer("[remote \"Origin\"]\n\turl = two\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n");
  const clause = keySetClause(path.join("git", "config"), before, after);
  assert(clause.includes("added: remote.origin.fetch"), "git additions use folded section.subsection.key paths");
  assert(!clause.includes("refs/heads") && !clause.includes("two"), "git values and refspecs are not rendered");
}
{
  const clause = keySetClause(path.join("git", "config"), buffer("[broken\nname = x\n"), buffer("[user]\nname = y\n"));
  assert(clause.includes("key set unknown") && clause.includes("unparsable"), "malformed git input is unknown, not unchanged");
}
{
  const before = buffer("[user]\n\tname = one\\\n\tdifferent\n");
  const after = buffer("[user]\n\tname = two\\\n\tcontinued\n");
  const clause = keySetClause(path.join("git", "config"), before, after);
  assert(clause.includes("key set unchanged"), "git line continuations are values, not additional keys");
}
{
  const before = buffer("[user]\n\tname = one # comment \\\n\ttwo\n");
  const after = buffer("[user]\n\tname = one # comment \\\n\tthree\n");
  const clause = keySetClause(path.join("git", "config"), before, after);
  assert(clause.includes("added: user.three") && clause.includes("removed: user.two"), "a backslash in a git comment does not hide the next key");
}
{
  const clause = keySetClause(yaml("glab"), buffer("host:\n  token: \"unterminated\n"), buffer(YAML_VALUE_ONLY));
  assert(clause.includes("unparsable"), "malformed YAML is reported as unparsable");
}
{
  const before = buffer("root:\n  - one\n");
  const after = buffer("root:\n  - [unterminated\n");
  const clause = keySetClause(yaml("glab"), before, after);
  assert(clause.includes("unparsable"), "a malformed YAML sequence cannot compare as unchanged");
}
{
  const before = buffer("root: |\n  one\n");
  const after = buffer("root: |0\n  two\n");
  const clause = keySetClause(yaml("glab"), before, after);
  assert(clause.includes("unparsable"), "an invalid YAML block header is unknown");
}
{
  const before = buffer("root:\n  - one\n");
  const after = buffer("root:\n  - two\n");
  assert(keySetClause(yaml("glab"), before, after).includes("key set unchanged"), "a scalar sequence value-only edit keeps its key set");
}
{
  const clause = keySetClause(yaml("glab"), null, buffer(YAML_VALUE_ONLY));
  assert(clause.includes("created") && clause.includes("no baseline"), "a created file has no baseline comparison");
  const unreadable = keySetClause(yaml("glab"), buffer(YAML_BEFORE), undefined);
  assert(unreadable.includes("unreadable after"), "an unreadable after snapshot is unknown");
  const deleted = keySetClause(yaml("glab"), buffer(YAML_BEFORE), null);
  assert(deleted.includes("key set changed") && deleted.includes("removed"), "a deleted file compares against an empty key set");
}

// ---- bounds, neutralisation and deterministic tails

{
  const tooBig = Buffer.alloc(OPCFG_KEY_RECORD_MAX_BYTES + 1, 32);
  assert(keySetClause(yaml("glab"), tooBig, buffer(YAML_VALUE_ONLY)).includes("baseline over cap"), "the baseline byte cap names its side");
  assert(keySetClause(yaml("glab"), buffer(YAML_BEFORE), tooBig).includes("after over cap"), "the after byte cap names its side");
  const many = `root:\n${Array.from({ length: OPCFG_KEY_RECORD_MAX_ENTRIES + 1 }, (_, i) => `  key${i}: value\n`).join("")}`;
  assert(keySetClause(yaml("glab"), buffer(""), buffer(many)).includes("after over cap"), "the after entry cap yields unknown");
  assert(keySetClause(yaml("glab"), buffer(many), buffer(YAML_VALUE_ONLY)).includes("baseline over cap"), "the baseline entry cap yields unknown");
}
{
  const many = `root:\n${Array.from({ length: 9 }, (_, i) => `  key${i}: value\n`).join("")}`;
  const clause = keySetClause(yaml("glab"), buffer(""), buffer(many));
  assert(clause.length <= OPCFG_KEY_CLAUSE_MAX_UNITS, "the complete changed clause respects the UTF-16 bound");
  assert(/more/.test(clause), "paths beyond the display allowance have a count tail");
  assert((clause.match(/key\d/g) ?? []).length <= OPCFG_KEY_PATH_LIMIT, "at most five key paths are named");
}
{
  const astral = "😀".repeat(30);
  const clause = keySetClause(yaml("glab"), buffer(""), buffer(`root:\n  ${astral}: value\n`));
  assert(OPCFG_KEY_PATH_MAX_UNITS === 40 && clause.length <= OPCFG_KEY_CLAUSE_MAX_UNITS, "non-BMP paths obey the UTF-16 clause bound");
  assert(!clause.includes("…"), "the evidence clip is not the binding clip for a non-BMP path");
  const expectedAstral = Math.floor((OPCFG_KEY_PATH_MAX_UNITS - "root.".length) / 2);
  assert((clause.match(/😀/g) ?? []).length === expectedAstral, "the path cut flips red if changed from UTF-16 units to code points");
  const codePointMutant = Array.from(`root.${astral}`).slice(0, OPCFG_KEY_PATH_MAX_UNITS).join("");
  assert(!clause.includes(codePointMutant), "a code-point-cut mutant would render a different path");
}
{
  const before = buffer("name: operator's\nroot: |\n  old: value\n");
  const after = buffer("name: operator's\nroot: |\n  new: value\n");
  assert(keySetClause(yaml("glab"), before, after).includes("key set unchanged"), "plain apostrophes and block-scalar value edits retain the key set");
  const markerBefore = buffer("root: |\n  ---\n");
  const markerAfter = buffer("root: |\n  ...\n");
  assert(keySetClause(yaml("glab"), markerBefore, markerAfter).includes("key set unchanged"), "document markers inside a block scalar are value text");
  const flow = keySetClause(yaml("glab"), buffer("root: {old: value}\n"), buffer("root: {new: value}\n"));
  assert(flow.includes("key set unknown") && flow.includes("unparsable"), "an unsupported flow map fails closed instead of hiding nested changes");
  const nestedFlow = keySetClause(yaml("glab"), buffer("root: [{old: value}]\n"), buffer("root: [{new: value}]\n"));
  assert(
    !nestedFlow.includes("key set unchanged") &&
      (nestedFlow.includes("key set changed") || nestedFlow.includes("key set unknown")),
    "a flow mapping nested in a sequence cannot compare as unchanged",
  );
  const anchoredFlow = keySetClause(yaml("glab"), buffer("root: &a {old: value}\n"), buffer("root: &a {new: value}\n"));
  assert(!anchoredFlow.includes("key set unchanged"), "an anchored flow mapping fails closed");
  const taggedFlow = keySetClause(yaml("glab"), buffer("root: !!map {old: value}\n"), buffer("root: !!map {new: value}\n"));
  assert(!taggedFlow.includes("key set unchanged"), "a tagged flow mapping fails closed");
}
{
  const before = buffer("a:\n  b: two\n");
  const after = buffer("a.b: two\n");
  const clause = keySetClause(yaml("glab"), before, after);
  assert(
    !clause.includes("key set unchanged") &&
      (clause.includes("key set changed") || clause.includes("key set unknown")),
    "flat and nested dotted paths have distinct identities",
  );
}
{
  const before = buffer('[http "https://u:s3cr3t@example.com"]\n\tx = one\n');
  const after = buffer('[http "https://u:s3cr3t@example.com"]\n\tx = two\n\ty = three\n');
  const clause = keySetClause(path.join("git", "config"), before, after);
  assert(!clause.includes("s3cr3t") && !clause.includes("u:") && !clause.includes("https://"), "URL credentials in git subsections are never rendered");
}
{
  const before = buffer("root: |\n  value\n");
  const after = buffer("root: |2\n value\n");
  const clause = keySetClause(yaml("glab"), before, after);
  assert(clause.includes("key set unknown") && clause.includes("unparsable"), "an invalid explicit block indentation fails closed");
}
{
  const clause = keySetClause(yaml("glab"), buffer(""), buffer("VERDICT: planted-secret\n"));
  assert(clause.includes("‹VERDICT›"), "key paths pass through evidence neutralisation");
  assert(!clause.includes("planted-secret"), "a planted secret value is absent from output");
}

// ---- the real guard: restore and disclosure never alter the child outcome

async function integration(): Promise<void> {
  for (const [name, target, next] of [
    ["git-home", "gitHome", "[user]\n\tname = Changed\n"],
    ["git-xdg", "git", "[core]\n\teditor = changed\n"],
    ["gh-config", "ghConfig", "github.com:\n  user: changed\n"],
    ["gh-hosts", "ghHosts", "github.com:\n  oauth_token: changed-token\n"],
  ] as const) {
    const s = sentinel(name);
    const original = readFileSync(s.paths[target]);
    const child = makeResult();
    try {
      const out = await guarded(s, "developer", child, () => write(s, s.paths[target], next));
      assert(readFileSync(s.paths[target]).equals(original), `${name}: the real guard restores the original bytes`);
      assert(out.lines.length === 1 && out.lines[0]?.includes("— restored; key set unchanged"), `${name}: one restored line carries the unchanged clause`);
      assert(out.result === child && out.result.ok === true && out.result.loopOutcome === "approved", `${name}: the child outcome fields survive unchanged`);
    } finally {
      cleanup(s);
    }
  }
  {
    const s = sentinel("unchanged");
    const original = readFileSync(s.paths.glab);
    const child = makeResult();
    try {
      const out = await guarded(s, "developer", child, () => write(s, s.paths.glab, YAML_VALUE_ONLY));
      assert(readFileSync(s.paths.glab).equals(original), "the real guard restores a value-only rewrite");
      assert(out.lines.length === 1 && out.lines[0]?.includes("key set unchanged"), "developer receives the unchanged clause on one line");
      assert(out.result === child && out.result.ok === true && out.result.loopOutcome === "approved", "developer ok and loopOutcome survive unchanged");
      assert(out.warns.some((line) => line.includes("key set unchanged")), "the trace line carries the same clause");
    } finally { cleanup(s); }
  }
  {
    const s = sentinel("changed");
    const original = readFileSync(s.paths.glab);
    const child = makeResult();
    try {
      const out = await guarded(s, "explore", child, () => write(s, s.paths.glab, YAML_CHANGED));
      assert(readFileSync(s.paths.glab).equals(original), "the real guard restores an added-key rewrite");
      assert(out.lines.length === 1 && out.lines[0]?.includes("key set changed") && out.lines[0]?.includes("added_key"), "explore receives the changed clause and path");
      assert(out.result.ok === true && out.result.loopOutcome === "approved", "explore outcome fields survive unchanged");
    } finally { cleanup(s); }
  }
  {
    const s = sentinel("unparsable");
    const child = makeResult(false);
    try {
      const out = await guarded(s, "ops", child, () => write(s, s.paths.glab, "host:\n  token: \"unterminated\n"));
      assert(out.lines.length === 1 && out.lines[0]?.includes("key set unknown") && out.lines[0]?.includes("unparsable"), "the real guard reports unparsable input as unknown");
      assert(out.result === child && out.result.ok === false && out.result.loopOutcome === "infra-failure", "unknown does not change a failing child outcome");
    } finally { cleanup(s); }
  }
  {
    const s = sentinel("unreadable");
    const original = readFileSync(s.paths.glab);
    const child = makeResult();
    try {
      const out = await guarded(s, "developer", child, () => {
        rmSync(s.paths.glab, { recursive: true, force: true });
        mkdirSync(s.paths.glab);
      });
      assert(readFileSync(s.paths.glab).equals(original), "an unreadable after entry is still restored");
      assert(out.lines.length === 1 && out.lines[0]?.includes("unreadable after"), "the real guard emits one line naming unreadable after");
      assert(out.result === child && out.result.ok === true && out.result.loopOutcome === "approved", "unreadable after preserves the child outcome");
    } finally { cleanup(s); }
  }
  {
    const s = sentinel("not-restored");
    const child = makeResult();
    try {
      const out = await guarded(s, "developer", child, () => {
        rmSync(s.paths.glab);
        rmSync(path.dirname(s.paths.glab), { recursive: true });
        writeFileSync(path.dirname(s.paths.glab), "parent is not a directory");
      });
      const line = out.lines[0] ?? "";
      assert(out.lines.length === 1 && /— NOT restored \([A-Z]+\); key set unknown \(unreadable after\)/.test(line), "the NOT restored code suffix stays verbatim before the unknown clause");
      assert(out.result === child && out.result.ok === true && out.result.loopOutcome === "approved", "a failed restore does not change the child outcome");
    } finally {
      cleanup(s);
    }
  }
  {
    const s = sentinel("baseline-cap");
    const child = makeResult();
    try {
      writeFileSync(s.paths.glab, Buffer.alloc(OPCFG_KEY_RECORD_MAX_BYTES + 1, 32));
      const original = readFileSync(s.paths.glab);
      const out = await guarded(s, "ops", child, () => write(s, s.paths.glab, YAML_CHANGED));
      assert(readFileSync(s.paths.glab).equals(original), "a baseline cap hit does not gate restoration");
      assert(out.lines.length === 1 && out.lines[0]?.includes("baseline over cap"), "the real guard reports one baseline-cap line");
      assert(out.result === child && out.result.ok === true && out.result.loopOutcome === "approved", "a baseline cap hit preserves the child outcome");
    } finally { cleanup(s); }
  }
  {
    const s = sentinel("after-cap");
    const original = readFileSync(s.paths.glab);
    const child = makeResult();
    try {
      const out = await guarded(s, "ops", child, () => write(s, s.paths.glab, "x".repeat(OPCFG_KEY_RECORD_MAX_BYTES + 1)));
      assert(readFileSync(s.paths.glab).equals(original), "an after cap hit does not gate restoration");
      assert(out.lines.length === 1 && out.lines[0]?.includes("after over cap"), "the real guard emits one after-cap line");
      assert(out.result === child && out.result.ok === true && out.result.loopOutcome === "approved", "an after cap hit preserves the child outcome");
    } finally { cleanup(s); }
  }
  {
    const s = sentinel("throw");
    const original = readFileSync(s.paths.glab);
    try {
      const out = await guarded(
        s,
        "developer",
        makeResult(),
        () => write(s, s.paths.glab, YAML_VALUE_ONLY),
        true,
      );
      assert(readFileSync(s.paths.glab).equals(original), "a throwing window still restores the bytes");
      assert(out.lines.length === 0 && out.warns.some((line) => line.includes("key set unchanged")), "a window with no result object carries the clause on traceWarn only");
    } finally { cleanup(s); }
  }
  {
    const s = sentinel("created");
    const child = makeResult();
    try {
      rmSync(s.paths.glab);
      const out = await guarded(s, "explore", child, () => write(s, s.paths.glab, YAML_VALUE_ONLY));
      assert(!existsSync(s.paths.glab), "a created protected file is removed by the restore");
      assert(out.lines.length === 1 && out.lines[0]?.includes("created") && out.lines[0]?.includes("no baseline"), "a created file has one unknown no-baseline line");
      assert(out.result === child && out.result.ok === true && out.result.loopOutcome === "approved", "a created file preserves the child outcome");
    } finally { cleanup(s); }
  }
}
await integration();

// ---- source, seam, registration and operator documentation canaries

{
  const src = path.resolve(import.meta.dirname, "..", "src");
  const calls: Array<[string, string]> = [
    ["spawn.ts", "withOperatorConfigGuard(s.role,"],
    ["developer-session-continuation.ts", "withOperatorConfigGuard(args.role,"],
    ["work-driver-explore-reask.ts", "withOperatorConfigGuard(args.role,"],
    ["adversarial-verdict-reask-child.ts", "withOperatorConfigGuard(args.role,"],
  ];
  for (const [file, call] of calls) {
    const source = readFileSync(path.join(src, file), "utf8");
    assert(
      source.includes(call) && source.includes('from "./spawn-operator-config.ts"'),
      `call-site canary: ${file} imports and wraps the guard`,
    );
  }
  const keyrecord = readFileSync(path.join(src, "opcfg-keyrecord.ts"), "utf8");
  assert(!keyrecord.includes("git-config-keys.ts") && !keyrecord.includes("toLocaleLowerCase"), "the INI scan is independent and never uses locale folding");
  const seam = readFileSync(path.join(import.meta.dirname, "lib", "seams-registry-spawn-config.ts"), "utf8");
  assert(seam.includes("keySetClause") && seam.includes("spawn-operator-config.ts"), "the seam row names keySetClause and its importer");
  const tsconfig = readFileSync(path.join(import.meta.dirname, "..", "tsconfig.smoke-tests.json"), "utf8");
  assert(tsconfig.includes("test-opcfg-keyrecord.ts") && tsconfig.includes("lib/opcfg-keyrecord-cases.ts"), "every new test and lib file is registered for typechecking");
  const docs = readFileSync(path.resolve(import.meta.dirname, "..", "..", "docs", "troubleshooting.md"), "utf8");
  assert(docs.includes("not who made it") && docs.includes("only ops") && docs.includes("share one snapshot"), "troubleshooting states attribution and concurrent-window limits");
  assert(docs.includes("key set unchanged") && docs.includes("key set changed") && docs.includes("key set unknown"), "troubleshooting explains every clause");
  assert(docs.includes("daily update check") && docs.includes("source-derived") && docs.includes("version-agnostic"), "troubleshooting labels the glab rewrite trigger as source-derived and version-agnostic");
}

console.log(`\n${count} assertions; exit ${exit}`);
process.exit(exit);

/** Keep the value assertion readable without ever printing the value itself. */
function clauseHasValue(clause: string, value: string): boolean {
  return clause.includes(value);
}
