#!/usr/bin/env bun
/**
 * Replacement-string canary for extension/src.
 *
 * The TypeScript AST makes the scan multi-line aware and keeps comments out.
 * Inline and named function replacers are safe by construction. String literals
 * are safe only when they contain no replacement pattern; identifiers need a
 * stable binding and, for constants, an exact reasoned exemption. Exemptions
 * name a call site, never a whole file or replacement shape.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { EXEMPTIONS, type Exemption } from "./lib/replacement-canary-exemptions.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

interface Binding {
  declarations: ts.Node[];
  declarationKind?: "function" | "constant" | "import" | "other";
  topLevelKind?: "function" | "constant" | "import" | "other";
  writes: boolean;
}

interface Site {
  file: string;
  line: number;
  column: number;
  replacement: string;
  safe: boolean;
}

function normalise(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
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

function hasReplacementPattern(text: string): boolean {
  return /\$(?:[`'&]|\$|\d|<)/.test(text);
}

function literalText(node: ts.Expression): string | undefined {
  const value = unwrap(node);
  return ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)
    ? value.text
    : undefined;
}

function constantKind(initializer: ts.Expression | undefined): Binding["topLevelKind"] {
  if (!initializer) return "other";
  const value = unwrap(initializer);
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return "function";
  const literal = literalText(value);
  if (literal !== undefined) return hasReplacementPattern(literal) ? "other" : "constant";
  if (
    ts.isNumericLiteral(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  ) {
    return "constant";
  }
  return "other";
}

function bindingNames(name: ts.BindingName): ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  const out: ts.Identifier[] = [];
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) out.push(...bindingNames(element.name));
  }
  return out;
}

function isTopLevelVariable(declaration: ts.VariableDeclaration): boolean {
  const statement = declaration.parent.parent;
  return ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent);
}

function nearestScope(node: ts.Node): ts.Node | undefined {
  let current: ts.Node | undefined = node;
  while (current) {
    if (
      ts.isSourceFile(current) ||
      ts.isBlock(current) ||
      ts.isModuleBlock(current) ||
      ts.isFunctionLike(current) ||
      ts.isForStatement(current) ||
      ts.isForInStatement(current) ||
      ts.isForOfStatement(current)
    ) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}

function declarationScope(declaration: ts.Node): ts.Node {
  if (ts.isFunctionDeclaration(declaration)) return declaration.parent;
  if (ts.isFunctionExpression(declaration)) return declaration;
  if (ts.isParameter(declaration)) return declaration.parent;
  return nearestScope(declaration.parent) ?? declaration;
}

function resolvesToDeclaration(identifier: ts.Identifier, declaration: ts.Node): boolean {
  const scope = declarationScope(declaration);
  let current: ts.Node | undefined = identifier.parent;
  while (current) {
    if (current === scope) return true;
    current = current.parent;
  }
  return false;
}

function analyseBindings(source: ts.SourceFile): Map<string, Binding> {
  const bindings = new Map<string, Binding>();
  const binding = (name: string): Binding => {
    const existing = bindings.get(name);
    if (existing) return existing;
    const created: Binding = { declarations: [], writes: false };
    bindings.set(name, created);
    return created;
  };
  const addDeclaration = (
    name: ts.Identifier,
    node: ts.Node,
    topLevel: boolean,
    kind: Binding["topLevelKind"],
  ): void => {
    const info = binding(name.text);
    info.declarations.push(node);
    if (info.declarationKind === undefined || kind !== "other") {
      info.declarationKind = kind;
    }
    if (topLevel && (info.topLevelKind === undefined || kind !== "other")) {
      info.topLevelKind = kind;
    }
  };
  const markTarget = (target: ts.Expression): void => {
    const value = unwrap(target);
    const isGlobalObject = (expression: ts.Expression): boolean =>
      ts.isIdentifier(expression) &&
      ["globalThis", "global", "window", "self"].includes(expression.text);
    if (ts.isPropertyAccessExpression(value) && isGlobalObject(value.expression)) {
      binding(value.name.text).writes = true;
    } else if (ts.isElementAccessExpression(value) && isGlobalObject(value.expression)) {
      const property = literalText(value.argumentExpression);
      if (property !== undefined) binding(property).writes = true;
    }
    if (ts.isIdentifier(value)) {
      binding(value.text).writes = true;
    } else if (ts.isArrayLiteralExpression(value)) {
      for (const element of value.elements) {
        if (!ts.isOmittedExpression(element)) markTarget(element);
      }
    } else if (ts.isObjectLiteralExpression(value)) {
      for (const property of value.properties) {
        if (ts.isPropertyAssignment(property)) markTarget(property.initializer);
        else if (ts.isShorthandPropertyAssignment(property)) markTarget(property.name);
        else if (ts.isSpreadAssignment(property)) markTarget(property.expression);
      }
    } else if (ts.isSpreadElement(value)) {
      markTarget(value.expression);
    }
  };
  const assignmentOperators = new Set<ts.SyntaxKind>([
    ts.SyntaxKind.EqualsToken,
    ts.SyntaxKind.PlusEqualsToken,
    ts.SyntaxKind.MinusEqualsToken,
    ts.SyntaxKind.AsteriskEqualsToken,
    ts.SyntaxKind.AsteriskAsteriskEqualsToken,
    ts.SyntaxKind.SlashEqualsToken,
    ts.SyntaxKind.PercentEqualsToken,
    ts.SyntaxKind.LessThanLessThanEqualsToken,
    ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
    ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
    ts.SyntaxKind.AmpersandEqualsToken,
    ts.SyntaxKind.BarEqualsToken,
    ts.SyntaxKind.CaretEqualsToken,
    ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandEqualsToken,
    ts.SyntaxKind.QuestionQuestionEqualsToken,
  ]);

  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) {
      const topLevel = isTopLevelVariable(node);
      const isConst = (node.parent.flags & ts.NodeFlags.Const) !== 0;
      for (const name of bindingNames(node.name)) {
        addDeclaration(
          name,
          node,
          topLevel,
          topLevel && isConst ? constantKind(node.initializer) : "other",
        );
      }
    } else if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) {
      if (node.name) {
        addDeclaration(node.name, node, ts.isSourceFile(node.parent), "function");
      }
    } else if (ts.isParameter(node)) {
      for (const name of bindingNames(node.name)) addDeclaration(name, node, false, "other");
    } else if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause && !clause.isTypeOnly) {
        if (clause.name) addDeclaration(clause.name, clause, true, "import");
        if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
          addDeclaration(clause.namedBindings.name, clause.namedBindings, true, "import");
        } else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const element of clause.namedBindings.elements) {
            if (!element.isTypeOnly) addDeclaration(element.name, element, true, "import");
          }
        }
      }
    } else if (
      (ts.isClassDeclaration(node) || ts.isEnumDeclaration(node) || ts.isModuleDeclaration(node)) &&
      ts.isIdentifier(node.name)
    ) {
      addDeclaration(node.name, node, ts.isSourceFile(node.parent), "other");
    }

    if (ts.isBinaryExpression(node) && assignmentOperators.has(node.operatorToken.kind)) {
      markTarget(node.left);
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      markTarget(node.operand);
    } else if (
      (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    ) {
      markTarget(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return bindings;
}

function stableBinding(
  identifier: ts.Identifier,
  bindings: Map<string, Binding>,
): Binding | undefined {
  const info = bindings.get(identifier.text);
  if (!info || info.writes || info.declarations.length !== 1) return undefined;
  const [declaration] = info.declarations;
  if (!declaration || !resolvesToDeclaration(identifier, declaration)) return undefined;
  return info.declarationKind === "function" ||
    info.declarationKind === "constant" ||
    info.declarationKind === "import"
    ? info
    : undefined;
}

function exemptionFor(
  file: string,
  call: ts.CallExpression,
  source: ts.SourceFile,
): Exemption | undefined {
  const replacement = call.arguments[1];
  if (!replacement) return undefined;
  const at = source.getLineAndCharacterOfPosition(replacement.getStart(source));
  const text = replacement.getText(source);
  return EXEMPTIONS.find(
    (entry) =>
      !entry.historical &&
      entry.file === file &&
      entry.line === at.line + 1 &&
      entry.column === at.character + 1 &&
      entry.replacement === text,
  );
}

function templateIsStable(node: ts.TemplateExpression, bindings: Map<string, Binding>): boolean {
  return node.templateSpans.every((span) => {
    const expression = unwrap(span.expression);
    return ts.isIdentifier(expression) && stableBinding(expression, bindings) !== undefined;
  });
}

function replacementIsSafe(
  call: ts.CallExpression,
  file: string,
  source: ts.SourceFile,
  bindings: Map<string, Binding>,
): { safe: boolean; exemption?: Exemption } {
  const replacement = call.arguments[1];
  if (!replacement) return { safe: false };
  const value = unwrap(replacement);
  const exemption = exemptionFor(file, call, source);
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return { safe: true, exemption };
  const literal = literalText(value);
  if (literal !== undefined) {
    return {
      safe: !hasReplacementPattern(literal) || exemption?.literalPatterns === true,
      exemption,
    };
  }
  if (ts.isIdentifier(value)) {
    const binding = stableBinding(value, bindings);
    if (binding?.declarationKind === "function") return { safe: true, exemption };
    return {
      safe:
        binding !== undefined &&
        (binding.declarationKind === "constant" || binding.declarationKind === "import") &&
        exemption !== undefined,
      exemption,
    };
  }
  if (ts.isTemplateExpression(value)) {
    return {
      safe: exemption?.allowTemplate === true && templateIsStable(value, bindings),
      exemption,
    };
  }
  if (
    ts.isNumericLiteral(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  ) {
    return { safe: true, exemption };
  }
  return { safe: false, exemption };
}

function sourceFiles(directory: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(file));
    else if (entry.isFile() && /\.(?:[cm]?[jt]sx?)$/.test(entry.name)) out.push(file);
  }
  return out.sort();
}

function scanSource(
  file: string,
  text: string,
  matched?: Set<Exemption>,
): { sites: Site[]; bad: string[] } {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const bindings = analyseBindings(source);
  const sites: Site[] = [];
  const bad: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === "replace" || node.expression.name.text === "replaceAll")
    ) {
      const replacement = node.arguments[1];
      const assessed = replacementIsSafe(node, file, source, bindings);
      if (assessed.exemption) matched?.add(assessed.exemption);
      const at = source.getLineAndCharacterOfPosition(node.getStart(source));
      const site: Site = {
        file,
        line: at.line + 1,
        column: at.character + 1,
        replacement: replacement ? normalise(replacement.getText(source)) : "<missing>",
        safe: assessed.safe,
      };
      sites.push(site);
      if (!assessed.safe) {
        bad.push(`${file}:${site.line}:${site.column} replacement ${site.replacement}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { sites, bad };
}

// Failing-state proof: comments are ignored, multiline templates and dynamic
// identifiers fail, pattern-bearing literals fail, and function replacers pass.
const fixture = [
  '// "x".replace(/x/, replacement);',
  'const safeFunction = "x".replace(/x/, () => replacement);',
  'const safeLiteral = "x".replace(/x/, "constant");',
  'function namedReplacer() { return "x"; }',
  'const safeNamed = "x".replace(/x/, namedReplacer);',
  'const badPatternLiteral = "x".replace(/x/, "$&");',
  'const badIdentifier = "x".replace(/x/, replacement);',
  'const badTemplate = "x".replace(',
  "  /x/,",
  "  `prefix ${replacement}`,",
  ");",
].join("\n");
const fixtureResult = scanSource("fixture.ts", fixture);
assert(fixtureResult.sites.length === 6, "canary fixture scans code and ignores comments");
assert(
  fixtureResult.sites.filter((site) => !site.safe).length === 3,
  "canary fixture rejects a pattern literal, identifier, and multiline template",
);
assert(
  fixtureResult.sites.filter((site) => site.safe).length === 3,
  "canary fixture accepts inline and named function replacers and a constant literal",
);

const localNamed = scanSource(
  "local-named.ts",
  'function outer() { function replacer() { return "x"; } return "x".replace(/x/, replacer); }',
);
assert(localNamed.bad.length === 0, "canary accepts a stable local named function replacer");

const shadowed = scanSource(
  "shadowed.ts",
  'function dynamic() { return "x"; }\nfunction f() { let dynamic = "$&"; return "x".replace(/x/, dynamic); }',
);
assert(shadowed.bad.length === 1, "canary rejects a shadowed non-constant identifier");
const reassigned = scanSource(
  "reassigned.ts",
  'function dynamic() { return "x"; }\n[...dynamic] = [];\n"x".replace(/x/, dynamic);',
);
assert(reassigned.bad.length === 1, "canary rejects a function binding changed by destructuring");
const blockScoped = scanSource(
  "block-scoped.ts",
  '{ function dynamic() { return "safe"; } }\nglobalThis.dynamic = "$`"; "abc".replace(/b/, dynamic);',
);
assert(
  blockScoped.bad.length === 1,
  "canary rejects a block-local function used outside its scope",
);
const globalWrite = scanSource(
  "global-write.ts",
  'function dynamic() { return "x"; }\nglobalThis.dynamic = "$&"; "x".replace(/x/, dynamic);',
);
assert(globalWrite.bad.length === 1, "canary rejects a function changed through a global object");
const scoped = scanSource(
  "dispatch-deck-line.ts",
  'const NEWLINE_SEP = "x";\n"x".replace(/x/, NEWLINE_SEP);',
);
assert(scoped.bad.length === 1, "canary does not leak an exemption to another call site");

const root = path.resolve(import.meta.dirname, "..", "src");
const issueSpec = readFileSync(path.join(root, "issue-spec-block.ts"), "utf8");
const chained = issueSpec.replace(
  '"$1")\n      .replaceAll("**", "")',
  () => '"$1").replace(/./, "$1")\n      .replaceAll("**", "")',
);
const chainedResult = scanSource("issue-spec-block.ts", chained);
assert(chainedResult.bad.length === 1, "canary does not share an exemption across chained calls");
const baseline = readFileSync(path.join(root, "lean/verify-baseline-excuse.ts"), "utf8");
const whitespace = baseline.replace(
  '"$1 (<time>)")\n    .replace(/^(Time:',
  () => '"$1 (<time>)").replace(/./, "$1  (<time>)")\n    .replace(/^(Time:',
);
const whitespaceResult = scanSource("lean/verify-baseline-excuse.ts", whitespace);
assert(whitespaceResult.bad.length === 1, "canary does not alias whitespace-distinct replacements");
const files = sourceFiles(root);
const matched = new Set<Exemption>();
const bad = files.flatMap((full) => {
  const file = path.relative(root, full).split(path.sep).join("/");
  return scanSource(file, readFileSync(full, "utf8"), matched).bad;
});
const existing = new Set(files.map((file) => path.relative(root, file).split(path.sep).join("/")));
for (const exemption of EXEMPTIONS) {
  if (!exemption.historical && !matched.has(exemption) && existing.has(exemption.file)) {
    bad.push(`stale exemption ${exemption.file}:${exemption.line} (${exemption.reason})`);
  }
}
console.log(`${bad.length === 0 ? "✓" : "✗"} ${files.length} extension/src files scanned`);
for (const row of bad) console.error(`✗ ${row}`);
if (bad.length > 0) exit = 1;
assert(files.length > 0, "canary scanned a non-empty source tree");
process.exit(exit);
