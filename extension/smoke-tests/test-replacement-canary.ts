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
  replacement?: string;
  reason: string;
}

// Keep these as site-specific decisions, not a blanket exemption for a file.
// Historical entries document safe sites even after their module is removed.
const EXEMPTIONS: Exemption[] = [
  {
    file: "work-driver-handoff-recovery.ts",
    replacement: "`rm ${repoRoot}/.pi/`",
    reason: "the rm path template requalifies a constant command prefix with the repo path",
  },
  {
    file: "work-driver-handoff-recovery.ts",
    replacement: "`cat ${scratchDirAbs}/`",
    reason: "the cat path template requalifies a constant command prefix with the scratch path",
  },
  {
    file: "work-driver-handoff-recovery.ts",
    replacement: "`cat ${repoRoot}/.pi/`",
    reason: "the cat path template requalifies a constant command prefix with the repo path",
  },
  {
    file: "dispatch-deck-line.ts",
    replacement: "NEWLINE_SEP",
    reason: "NEWLINE_SEP is the fixed visible newline separator, not caller text",
  },
  {
    file: "probe-cause.ts",
    replacement: "REDACTED",
    reason: "REDACTED is the fixed redaction marker used as replacement text",
  },
  {
    file: "forge-commands.ts",
    replacement: "`'\\\\''`",
    reason: "the shell-quote replacement is a constant quote sequence",
  },
  {
    file: "comment-evidence.ts",
    replacement: '"\\\\$&"',
    reason: "escapeRe intentionally reinserts the matched character with $&",
  },
  {
    file: "plan-writeback.ts",
    replacement: '"\\\\$&"',
    reason: "escapeRe intentionally reinserts the matched character with $&; this file stays byte-identical",
  },
  {
    file: "lean/verify-roster-command.ts",
    replacement: '"\\\\$&"',
    reason: "escapeRegExp intentionally reinserts the matched character with $&",
  },
  {
    file: "work-driver-toolchain-canary.ts",
    replacement: '"\\\\$&"',
    reason: "escapeRegExp intentionally reinserts the matched character with $&",
  },
  {
    file: "claim-scan.ts",
    replacement: '"\\\\$&"',
    reason: "claim scanning uses a constant regex-escape replacement",
  },
  {
    file: "work-driver-plan-unfence-defines.ts",
    replacement: '"\\\\$&"',
    reason: "symbol unfencing uses a constant regex-escape replacement",
  },
  {
    file: "lean-direct-proof-review-budget-end.ts",
    replacement: "`the ${lever}`",
    reason: "the lever is internal bound metadata from endedByLever, not model or caller item text",
  },
];

function normalise(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function exemptionFor(file: string, replacement: ts.Expression, source: ts.SourceFile): Exemption | undefined {
  const text = normalise(replacement.getText(source));
  return EXEMPTIONS.find(
    (entry) =>
      entry.file === file &&
      (entry.replacement === undefined || entry.replacement === text),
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
  replacement: ts.Expression,
  file: string,
  source: ts.SourceFile,
): boolean {
  const unwrapped = unwrapExpression(replacement);
  if (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) return true;
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) return true;
  if (ts.isIdentifier(unwrapped) && identifierIsSafe(unwrapped, source)) return true;
  return exemptionFor(file, unwrapped, source) !== undefined;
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
      if (replacement && !replacementIsSafe(replacement, file, source)) {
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
