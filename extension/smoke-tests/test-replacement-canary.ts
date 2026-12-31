#!/usr/bin/env bun
/**
 * Source canary for string-replacement sinks.
 *
 * The TypeScript parser supplies the multi-line and comment handling: comments
 * and string contents are not call expressions, and arguments may span lines.
 * A function replacement is safe by construction. String literals and literal
 * const declarations are constant; interpolated templates and other identifiers
 * need declaration evidence or a reasoned exemption.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

interface Violation {
  file: string;
  line: number;
  method: string;
  replacement: string;
}

interface Exemption {
  file: string;
  reason: string;
  replacement?: string;
  symbol?: string;
}

// These are deliberate, reviewed exceptions, not a wildcard for the tree.
const EXEMPTIONS: Exemption[] = [
  {
    file: "work-driver-handoff-recovery.ts",
    reason: "handoff path templates are fixed internal route shapes, not caller text",
  },
  {
    file: "dispatch-deck-line.ts",
    replacement: "NEWLINE_SEP",
    reason: "NEWLINE_SEP is the fixed visible newline separator",
  },
  {
    file: "probe-cause.ts",
    replacement: "REDACTED",
    reason: "REDACTED is the fixed inert redaction marker",
  },
  {
    file: "forge-commands.ts",
    reason: "command builders use fixed shell quoting and validated command fragments",
  },
  {
    file: "claim-scan.ts",
    reason: "claim scanning uses fixed regex-escape replacements",
  },
  {
    file: "work-driver-plan-unfence-defines.ts",
    reason: "unfence definitions use fixed regex-escape replacements",
  },
  {
    file: "plan-writeback.ts",
    symbol: "escapeRe",
    reason: "the escapeRe replacement intentionally expands the matched regex character",
  },
  {
    file: "plan-writeback.ts",
    symbol: "escapeRegExp",
    reason: "the escapeRegExp replacement intentionally expands the matched regex character",
  },
];

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(full));
    else if (/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) files.push(full);
  }
  return files;
}

function enclosingSymbol(node: ts.Node): string | undefined {
  let current = node.parent;
  while (current) {
    if (ts.isFunctionDeclaration(current) && current.name) return current.name.text;
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name))
      return current.name.text;
    current = current.parent;
  }
  return undefined;
}

function exempt(
  file: string,
  node: ts.Node,
  source: ts.SourceFile,
  replacement: ts.Expression,
): boolean {
  const replacementText = replacement.getText(source);
  const symbol = enclosingSymbol(node);
  return EXEMPTIONS.some(
    (entry) =>
      entry.file === file &&
      (entry.replacement === undefined || entry.replacement === replacementText) &&
      (entry.symbol === undefined || entry.symbol === symbol),
  );
}

interface Declarations {
  functions: Set<string>;
  constants: Set<string>;
  dynamic: Set<string>;
}

function declarations(source: ts.SourceFile): Declarations {
  const result: Declarations = { functions: new Set(), constants: new Set(), dynamic: new Set() };
  const addDynamicBinding = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) {
      result.dynamic.add(name.text);
      return;
    }
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) addDynamicBinding(element.name);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name) result.functions.add(node.name.text);
    if (ts.isParameter(node) && ts.isIdentifier(node.name)) result.dynamic.add(node.name.text);
    if (ts.isParameter(node) && !ts.isIdentifier(node.name)) addDynamicBinding(node.name);
    if (ts.isVariableDeclaration(node) && !ts.isIdentifier(node.name)) addDynamicBinding(node.name);
    if (ts.isImportClause(node) && node.name) result.dynamic.add(node.name.text);
    if (ts.isImportSpecifier(node) && node.name) result.dynamic.add(node.name.text);
    if (ts.isNamespaceImport(node) && node.name) result.dynamic.add(node.name.text);
    if (ts.isImportEqualsDeclaration(node) && node.name) result.dynamic.add(node.name.text);
    if (
      (ts.isClassDeclaration(node) ||
        ts.isClassExpression(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isModuleDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      result.dynamic.add(node.name.text);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      const initializer = node.initializer;
      const isConst =
        ts.isVariableDeclarationList(node.parent) &&
        (node.parent.flags & ts.NodeFlags.Const) !== 0;
      if (
        isConst &&
        initializer &&
        (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
      ) {
        result.functions.add(name);
      } else if (
        isConst &&
        initializer &&
        (ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer))
      ) {
        result.constants.add(name);
      } else {
        result.dynamic.add(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return result;
}

function safeReplacement(node: ts.Expression, declared: Declarations): boolean {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return true;
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return safeReplacement(node.expression, declared);
  }
  if (ts.isIdentifier(node)) {
    const name = node.text;
    return (
      !declared.dynamic.has(name) && (declared.functions.has(name) || declared.constants.has(name))
    );
  }
  return false;
}

/** Return unsafe replacement sites in one source file. */
export function findUnsafeReplacements(file: string, text: string): Violation[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declared = declarations(source);
  const violations: Violation[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === "replace" || node.expression.name.text === "replaceAll") &&
      node.arguments.length >= 2
    ) {
      const replacement = node.arguments[1];
      if (
        replacement &&
        !safeReplacement(replacement, declared) &&
        !exempt(file, node, source, replacement)
      ) {
        const position = source.getLineAndCharacterOfPosition(node.getStart(source));
        violations.push({
          file,
          line: position.line + 1,
          method: node.expression.name.text,
          replacement: replacement.getText(source),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

// Prove the canary can fail, including a multi-line call and comment stripping.
{
  const fixture = `
const value = "x";
export function fixture(text: string, value: string) {
  text.replace("a", \`prefix \${value}\`);
  text.replaceAll("a",
    value
  );
  text.replace("a", () => value);
  text.replace("a", "constant");
  // text.replace("a", value);
  /* text.replaceAll("a", \`prefix \${value}\`); */
}
`;
  const found = findUnsafeReplacements("fixture.ts", fixture);
  assert.equal(
    found.length,
    2,
    "interpolated and identifier replacements fail; functions and comments do not",
  );
  assert.deepEqual(
    found.map((v) => v.line),
    [4, 5],
    "the multi-line replacement is reported at its call",
  );
}

// A declaration in a nested scope must not hide a dynamic binding at the call.
{
  const fixture = `
import { imported } from "./imported";
class Klass {}
const { destructured } = object;
let mutable = () => "outer";
function nested() {
  const imported = "inner";
  const Klass = "inner";
  const destructured = "inner";
  const mutable = "inner";
}
text.replace("a", imported);
text.replaceAll("a", Klass);
text.replace("a", destructured);
text.replace("a", mutable);
`;
  assert.equal(
    findUnsafeReplacements("shadowing.ts", fixture).length,
    4,
    "imported, class, destructured, and mutable bindings cannot be masked by nested constants",
  );
}

const root = path.resolve(import.meta.dirname, "..", "src");
const violations: Violation[] = [];
let sites = 0;
for (const full of sourceFiles(root)) {
  const file = path.relative(root, full).split(path.sep).join("/");
  const text = readFileSync(full, "utf8");
  const source = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const count = (source.text.match(/\.(?:replace|replaceAll)\s*\(/g) ?? []).length;
  sites += count;
  violations.push(...findUnsafeReplacements(file, text));
}

assert.ok(sites > 0, "the canary must inspect replacement call sites");
if (violations.length > 0) {
  for (const violation of violations) {
    console.error(
      `✗ ${violation.file}:${violation.line} .${violation.method} replacement ${violation.replacement}`,
    );
  }
}
assert.equal(violations.length, 0, "extension/src has no unexempted dynamic replacements");
console.log(
  `✓ ${sites} replacement sites scanned; dynamic replacements are safe or explicitly exempted`,
);
process.exitCode = violations.length === 0 ? 0 : 1;
