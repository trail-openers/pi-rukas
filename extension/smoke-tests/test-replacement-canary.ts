#!/usr/bin/env bun
/**
 * Source canary for string-replacement sinks.
 *
 * The TypeScript parser supplies the multi-line and comment handling: comments
 * and string contents are not call expressions, and arguments may span lines.
 * A function replacement is safe by construction. String literals and literal
 * const declarations are constant; interpolated templates and other identifiers
 * need declaration evidence or a reasoned exemption. Bindings are resolved
 * lexically, and reassigned functions are dynamic.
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
  symbol: string;
  replacement: string;
  search?: string;
  reason: string;
}

const exemption = (
  file: string,
  symbol: string,
  replacement: string,
  reason: string,
  search?: string,
): Exemption => ({ file, symbol, replacement, reason, search });

// Each entry names one reviewed call site; no file-wide wildcards.
const EXEMPTIONS: Exemption[] = [
  exemption("work-driver-handoff-recovery.ts", "requalifyLine", "`rm ${repoRoot}/.pi/`", "fixed internal handoff path template", "/^rm \\.pi\\//"),
  exemption("work-driver-handoff-recovery.ts", "requalifyLine", "`cat ${scratchDirAbs}/`", "fixed internal scratch path template", "/^cat tmp\\//"),
  exemption("work-driver-handoff-recovery.ts", "requalifyLine", "`cat ${repoRoot}/.pi/`", "fixed internal repository path template", "/^cat \\.pi\\//"),
  exemption("dispatch-deck-line.ts", "toTerminalLine", "NEWLINE_SEP", "fixed visible newline separator", "/\\n+/g"),
  exemption("dispatch-deck-line.ts", "sanitizeForStorage", "NEWLINE_SEP", "fixed visible newline separator", "/\\n+/g"),
  exemption("probe-cause.ts", "redactTokenShapes", "REDACTED", "fixed inert redaction marker", "re"),
  exemption("probe-cause.ts", "boundThenRedact", "REDACTED", "fixed inert redaction marker", "re"),
  exemption("forge-commands.ts", "shq", "`'\\\\''`", "fixed shell quoting fragment", "'"),
  exemption("claim-scan.ts", "escapeRe", '"\\\\$&"', "regex escape intentionally expands the matched character"),
  exemption("claim-scan.ts", "escapeRegExp", '"\\\\$&"', "regex escape intentionally expands the matched character"),
  exemption("work-driver-plan-unfence-defines.ts", "definesSymbolLine", '"\\\\$&"', "regex escape intentionally expands the matched character"),
  exemption("plan-writeback.ts", "escapeRe", '"\\\\$&"', "regex escape intentionally expands the matched character"),
  exemption("plan-writeback.ts", "escapeRegExp", '"\\\\$&"', "regex escape intentionally expands the matched character"),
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
  for (let current = node.parent; current; current = current.parent) {
    if (
      (ts.isFunctionDeclaration(current) ||
        ts.isFunctionExpression(current) ||
        ts.isMethodDeclaration(current)) &&
      current.name &&
      ts.isIdentifier(current.name)
    ) {
      return current.name.text;
    }
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) {
      return current.name.text;
    }
  }
  return undefined;
}

function exempt(
  file: string,
  node: ts.CallExpression,
  source: ts.SourceFile,
  replacement: ts.Expression,
): boolean {
  const symbol = enclosingSymbol(node);
  const search = node.arguments[0]?.getText(source);
  return EXEMPTIONS.some(
    (entry) =>
      entry.file === file &&
      entry.symbol === symbol &&
      entry.replacement === replacement.getText(source) &&
      (entry.search === undefined || entry.search === search),
  );
}

interface Binding {
  kind: "constant" | "function" | "dynamic";
  assigned: boolean;
}
interface Scope {
  parent?: Scope;
  kind: "root" | "function" | "block";
  bindings: Map<string, Binding>;
}
interface Analysis {
  root: Scope;
  scopes: WeakMap<ts.Node, Scope>;
}

function addBinding(scope: Scope, name: string, kind: Binding["kind"]): void {
  const existing = scope.bindings.get(name);
  if (existing) existing.kind = "dynamic";
  else scope.bindings.set(name, { kind, assigned: false });
}

function declarePattern(scope: Scope, name: ts.BindingName, kind: Binding["kind"]): void {
  if (ts.isIdentifier(name)) {
    addBinding(scope, name.text, kind);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) declarePattern(scope, element.name, kind);
  }
}

function functionScope(scope: Scope): Scope {
  let current = scope;
  while (current.kind === "block" && current.parent) current = current.parent;
  return current;
}

function isFunctionLike(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function isBlockScope(node: ts.Node): boolean {
  return (
    ts.isBlock(node) ||
    ts.isCaseBlock(node) ||
    ts.isModuleBlock(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isCatchClause(node) ||
    ts.isClassStaticBlockDeclaration(node)
  );
}

function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function analyze(source: ts.SourceFile): Analysis {
  const root: Scope = { kind: "root", bindings: new Map() };
  const scopes = new WeakMap<ts.Node, Scope>();
  const visit = (node: ts.Node, scope: Scope): void => {
    scopes.set(node, scope);
    if (isFunctionLike(node)) {
      if (ts.isFunctionDeclaration(node) && node.name) {
        addBinding(scope, node.name.text, node.body ? "function" : "dynamic");
      }
      const inner: Scope = { parent: scope, kind: "function", bindings: new Map() };
      scopes.set(node, inner);
      if (ts.isFunctionExpression(node) && node.name) {
        addBinding(inner, node.name.text, "function");
      }
      ts.forEachChild(node, (child) => visit(child, inner));
      return;
    }
    if (isBlockScope(node)) {
      const inner: Scope = { parent: scope, kind: "block", bindings: new Map() };
      scopes.set(node, inner);
      ts.forEachChild(node, (child) => visit(child, inner));
      return;
    }
    if (ts.isParameter(node)) declarePattern(scope, node.name, "dynamic");
    if (ts.isVariableDeclaration(node)) {
      const list = node.parent;
      const isList = ts.isVariableDeclarationList(list);
      const isConst = isList && (list.flags & ts.NodeFlags.Const) !== 0;
      const isVar = isList && (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0;
      const initializer = node.initializer ? unwrap(node.initializer) : undefined;
      const kind =
        isConst &&
        initializer &&
        (ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer))
          ? "constant"
          : isConst &&
              initializer &&
              (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
            ? "function"
            : "dynamic";
      declarePattern(isVar ? functionScope(scope) : scope, node.name, kind);
    }
    if (
      ts.isImportClause(node) ||
      ts.isImportSpecifier(node) ||
      ts.isNamespaceImport(node) ||
      ts.isImportEqualsDeclaration(node)
    ) {
      if (node.name) addBinding(scope, node.name.text, "dynamic");
    }
    if (
      (ts.isClassDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isModuleDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      addBinding(scope, node.name.text, "dynamic");
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  };
  visit(source, root);
  return { root, scopes };
}

function resolve(name: string, node: ts.Node, analysis: Analysis): Binding | undefined {
  for (let scope: Scope | undefined = analysis.scopes.get(node) ?? analysis.root; scope; scope = scope.parent) {
    const binding = scope.bindings.get(name);
    if (binding) return binding;
  }
  return undefined;
}

function markTarget(target: ts.Expression, analysis: Analysis): void {
  if (ts.isIdentifier(target)) {
    const binding = resolve(target.text, target, analysis);
    if (binding) binding.assigned = true;
  } else if (ts.isArrayLiteralExpression(target)) {
    for (const element of target.elements) {
      if (!ts.isOmittedExpression(element)) markTarget(element, analysis);
    }
  } else if (ts.isObjectLiteralExpression(target)) {
    for (const property of target.properties) {
      if (ts.isPropertyAssignment(property)) markTarget(property.initializer, analysis);
      else if (ts.isShorthandPropertyAssignment(property)) markTarget(property.name, analysis);
      else if (ts.isSpreadAssignment(property)) markTarget(property.expression, analysis);
    }
  } else {
    const unwrapped = unwrap(target);
    if (unwrapped !== target) markTarget(unwrapped, analysis);
  }
}

function markAssignments(source: ts.SourceFile, analysis: Analysis): void {
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      markTarget(node.left, analysis);
    }
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      markTarget(node.operand, analysis);
    }
    if (
      (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    ) {
      markTarget(node.initializer, analysis);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

function safeReplacement(node: ts.Expression, analysis: Analysis): boolean {
  node = unwrap(node);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return true;
  if (ts.isIdentifier(node)) {
    const binding = resolve(node.text, node, analysis);
    return !!binding && !binding.assigned && binding.kind !== "dynamic";
  }
  return false;
}

/** Return unsafe replacement sites in one source file. */
export function findUnsafeReplacements(file: string, text: string): Violation[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const analysis = analyze(source);
  markAssignments(source, analysis);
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
        !safeReplacement(replacement, analysis) &&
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

// Multi-line calls fail; comments and function replacements do not.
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

// Exemptions are exact sites, never file-wide wildcard permissions.
for (const file of [
  "work-driver-handoff-recovery.ts",
  "dispatch-deck-line.ts",
  "probe-cause.ts",
  "forge-commands.ts",
  "claim-scan.ts",
  "work-driver-plan-unfence-defines.ts",
]) {
  const fixture = `
export function probe(text: string, value: string) {
  text.replace("a", \`prefix \${value}\`);
}
`;
  assert.equal(findUnsafeReplacements(file, fixture).length, 1, file);
}

// A reviewed path template is exempt, but the same text at another site is not.
{
  const fixture = `
export function requalifyLine(line: string, repoRoot: string, scratchDirAbs: string) {
  line = line.replace(/^rm \\.pi\\//, \`rm \${repoRoot}/.pi/\`);
  line = line.replace(/^cat tmp\\//, \`cat \${scratchDirAbs}/\`);
  line = line.replace(/^cat \\.pi\\//, \`cat \${repoRoot}/.pi/\`);
}
`;
  assert.equal(findUnsafeReplacements("work-driver-handoff-recovery.ts", fixture).length, 0);
  const other = fixture.replace("requalifyLine", "other");
  assert.equal(findUnsafeReplacements("work-driver-handoff-recovery.ts", other).length, 3);
}

// Exact replacement and symbol are both required.
{
  const fixture = `
import { REDACTED } from "./secret-patterns.ts";
export function redactTokenShapes(text: string, value: string) {
  text.replace("a", \`prefix \${value}\`);
}
export function other(text: string, re: RegExp) {
  text.replace(re, REDACTED);
}
`;
  assert.equal(findUnsafeReplacements("probe-cause.ts", fixture).length, 2);
}

// Reassigned function declarations are dynamic; an untouched one is safe.
{
  const fixture = `
function f() {}
f = "$&";
text.replace("a", f);
function safe() {}
text.replace("a", safe);
`;
  assert.equal(findUnsafeReplacements("reassignment.ts", fixture).length, 1);
}

// Lexical scope prevents nested constants from masking dynamic bindings.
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
  const name = "inner";
}
text.replace("a", imported);
text.replaceAll("a", Klass);
text.replace("a", destructured);
text.replace("a", mutable);
text.replace("a", name);
`;
  assert.equal(
    findUnsafeReplacements("shadowing.ts", fixture).length,
    5,
    "imported, class, destructured, mutable, and ambient bindings cannot be masked by nested constants",
  );
}

// Constant and function bindings are safe only in their own lexical scope.
{
  const fixture = `
const constant = "x";
function fn() {}
const arrow = () => "x";
text.replace("a", constant);
text.replace("a", fn);
text.replace("a", arrow);
text.replace("a", (fn));
text.replace("a", (() => "x"));
declare function ambient(): string;
text.replace("a", ambient);
function nested(value: string) {
  const constant = value;
  text.replace("a", constant);
}
`;
  assert.equal(findUnsafeReplacements("scope.ts", fixture).length, 2);
}

const root = path.resolve(import.meta.dirname, "..", "src");
const violations: Violation[] = [];
let sites = 0;
for (const full of sourceFiles(root)) {
  const file = path.relative(root, full).split(path.sep).join("/");
  const text = readFileSync(full, "utf8");
  const source = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  sites += (source.text.match(/\.(?:replace|replaceAll)\s*\(/g) ?? []).length;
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
