#!/usr/bin/env bun
/**
 * Replacement-string canary for extension/src.
 *
 * The TypeScript AST makes this check multi-line aware and keeps comments out
 * of the scan. A replacement may be a constant literal or a function; an
 * interpolated template, an identifier, or any other computed expression is
 * rejected unless the explicit exemption names the exact safe site.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { rewordNotRun } from "../src/lean-direct-proof-review-budget-end.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

interface Exemption {
  file: string;
  line: number;
  column: number;
  replacement: string;
  reason: string;
}

// Each exemption names one call site, not a file or a replacement shape. Line
// and column are 1-based positions of the call expression; historical entries
// document sites in deleted modules without authorizing a new site in them.
const EXEMPTIONS: Exemption[] = [
  {
    file: "work-driver-handoff-recovery.ts",
    line: 110,
    column: 7,
    replacement: "`rm ${repoRoot}/.pi/`",
    reason: "the rm path template requalifies a constant command prefix with the repo path",
  },
  {
    file: "work-driver-handoff-recovery.ts",
    line: 111,
    column: 7,
    replacement: "`cat ${scratchDirAbs}/`",
    reason: "the cat path template requalifies a constant command prefix with the scratch path",
  },
  {
    file: "work-driver-handoff-recovery.ts",
    line: 112,
    column: 7,
    replacement: "`cat ${repoRoot}/.pi/`",
    reason: "the cat path template requalifies a constant command prefix with the repo path",
  },
  {
    file: "dispatch-deck-line.ts",
    line: 171,
    column: 22,
    replacement: "NEWLINE_SEP",
    reason: "NEWLINE_SEP is the fixed visible newline separator, not caller text",
  },
  {
    file: "dispatch-deck-line.ts",
    line: 206,
    column: 10,
    replacement: "NEWLINE_SEP",
    reason: "NEWLINE_SEP is the fixed visible newline separator, not caller text",
  },
  {
    file: "probe-cause.ts",
    line: 291,
    column: 51,
    replacement: "REDACTED",
    reason: "REDACTED is the fixed redaction marker used as replacement text",
  },
  {
    file: "probe-cause.ts",
    line: 324,
    column: 49,
    replacement: "REDACTED",
    reason: "REDACTED is the fixed redaction marker used as replacement text",
  },
  {
    file: "forge-commands.ts",
    line: 23,
    column: 14,
    replacement: "`'\\\\''`",
    reason: "the shell-quote replacement is a constant quote sequence",
  },
  {
    file: "comment-evidence.ts",
    line: 40,
    column: 41,
    replacement: '"\\\\$&"',
    reason: "escapeRe intentionally reinserts the matched character with $&",
  },
  {
    file: "plan-writeback.ts",
    line: 351,
    column: 10,
    replacement: '"\\\\$&"',
    reason: "escapeRe intentionally reinserts the matched character with $&; this file stays byte-identical",
  },
  {
    file: "lean/verify-roster-command.ts",
    line: 147,
    column: 10,
    replacement: '"\\\\$&"',
    reason: "escapeRegExp intentionally reinserts the matched character with $&",
  },
  {
    file: "work-driver-toolchain-canary.ts",
    line: 241,
    column: 10,
    replacement: '"\\\\$&"',
    reason: "escapeRegExp intentionally reinserts the matched character with $&",
  },
  {
    file: "work-driver-plan-unfence-defines.ts",
    line: 49,
    column: 19,
    replacement: '"\\\\$&"',
    reason: "symbol unfencing uses a constant regex-escape replacement",
  },
];

function normalise(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function exemptionFor(
  file: string,
  call: ts.CallExpression,
  source: ts.SourceFile,
): Exemption | undefined {
  const replacement = call.arguments[1];
  if (replacement === undefined) return undefined;
  const at = source.getLineAndCharacterOfPosition(call.getStart(source));
  const text = normalise(replacement.getText(source));
  return EXEMPTIONS.find(
    (entry) =>
      entry.file === file &&
      entry.line === at.line + 1 &&
      entry.column === at.character + 1 &&
      entry.replacement === text,
  );
}

function sourceFiles(directory: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
  }
  return out.sort();
}

function isConstantExpression(expression: ts.Expression): boolean {
  return (
    ts.isArrowFunction(expression) ||
    ts.isFunctionExpression(expression) ||
    ts.isStringLiteral(expression) ||
    ts.isNoSubstitutionTemplateLiteral(expression) ||
    ts.isNumericLiteral(expression) ||
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword ||
    expression.kind === ts.SyntaxKind.NullKeyword
  );
}

function identifierIsSafe(identifier: ts.Identifier, source: ts.SourceFile): boolean {
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === identifier.text) return true;
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.name.text === identifier.text &&
        (statement.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
        declaration.initializer !== undefined &&
        isConstantExpression(declaration.initializer)
      ) {
        return true;
      }
    }
  }
  return false;
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function replacementIsSafe(
  call: ts.CallExpression,
  file: string,
  source: ts.SourceFile,
): boolean {
  const replacement = call.arguments[1];
  if (replacement === undefined) return true;
  const unwrapped = unwrapExpression(replacement);
  if (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) return true;
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) return true;
  if (ts.isIdentifier(unwrapped) && identifierIsSafe(unwrapped, source)) return true;
  return exemptionFor(file, call, source) !== undefined;
}

function scanSource(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const bad: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === "replace" || node.expression.name.text === "replaceAll") &&
      node.arguments.length >= 2
    ) {
      const replacement = node.arguments[1];
      if (replacement && !replacementIsSafe(node, file, source)) {
        const at = source.getLineAndCharacterOfPosition(node.getStart(source));
        bad.push(`${file}:${at.line + 1}:${at.character + 1} ${node.expression.name.text} replacement ${normalise(replacement.getText(source))}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return bad;
}

// The canary must reject the actual hazard, including across lines, while
// ignoring commented-out calls and accepting function replacers.
const mutant = `
const body = "body";
let dynamic = "replacement";
body.replace(
  /x/,
  \`prefix \${dynamic}\`,
);
body.replace(
  /y/,
  dynamic,
);
// body.replace(/z/, dynamic);
body.replace(/safe/, () => dynamic);
body.replace(/safe/, "constant");
function namedReplacer() { return dynamic; }
const constant = "constant";
body.replace(/safe/, namedReplacer);
body.replace(/safe/, constant);
body.replace(/safe/, (namedReplacer));
`;
const mutantBad = scanSource("mutant.ts", mutant);
assert(mutantBad.length === 2, `canary rejects interpolated and identifier replacements, ignores comments/functions (${mutantBad.length})`);

// The same file and replacement at a different call site must not inherit an
// exemption for the historical path-template site.
const scopedMutant = `
const repoRoot = "/repo";
const body = "body";
body.replace(
  /x/,
  \`rm \${repoRoot}/.pi/\`,
);
`;
const scopedBad = scanSource("work-driver-handoff-recovery.ts", scopedMutant);
assert(scopedBad.length === 1, "canary does not leak an exemption to another call site");

// The exported lever is an arbitrary string, so replacement patterns in it
// must remain data rather than becoming replacement directives.
const judged = [
  { verdict: { why: "ended by the undefined bound" } },
] as unknown as Parameters<typeof rewordNotRun>[0];
for (const lever of ["$&", "$`", "$'", "$$", "$1"]) {
  const [row] = rewordNotRun(judged, lever);
  assert(
    row?.verdict.why === `ended by the ${lever}`,
    `rewordNotRun inserts ${JSON.stringify(lever)} verbatim`,
  );
}

const root = path.resolve(import.meta.dirname, "..", "src");
const files = sourceFiles(root);
const bad = files.flatMap((full) => {
  const file = path.relative(root, full).split(path.sep).join("/");
  return scanSource(file, readFileSync(full, "utf8"));
});
console.log(`${bad.length === 0 ? "✓" : "✗"} ${files.length} extension/src files scanned`);
for (const row of bad) console.error(`✗ ${row}`);
if (bad.length > 0) exit = 1;
assert(files.length > 0, "canary scanned a non-empty source tree");

process.exit(exit);
