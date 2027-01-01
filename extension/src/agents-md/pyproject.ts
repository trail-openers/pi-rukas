import { statSync } from "node:fs";
import path from "node:path";
import { sanitizeKeyedToml } from "./pyproject-keyed-toml.ts";

/**
 * pyproject.toml predicates for a Python repository — the one place that
 * decides whether a manifest asks for pytest or ruff.
 *
 * Two callers read these: `agents-md/detect.ts` renders the answer into
 * AGENTS.md's Testing Standards section, and `work-driver-verify-cmd.ts`
 * discovers a Python repo's develop-gate verify command from it. The SAME
 * question must be asked of the SAME files, so neither site keeps its own
 * regex set.
 *
 * Why a walker and not a substring regex: TOML has comments and strings, and
 * `/pytest/` cannot tell them apart. `# run pytest for the helpers`,
 * `keywords = ["pytest"]` and `readme = "pytest.md"` all "name" pytest to a
 * regex, yet none of them says the project runs a pytest suite — and once this
 * predicate also gates a verify command, one of those lines parks a cycle on a
 * repository that never asked for a Python gate. So the document is walked:
 * comments are removed first (a `#` inside a quoted run is data), then an entry
 * counts only where a dependency list can actually sit.
 */

/** A `#` outside a quoted run starts a comment; inside one it is data. */
function stripTomlComments(content: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < content.length; i++) {
    const c = content[i] ?? "";
    if (quote !== null) {
      out += c;
      if (c === "\\") out += content[++i] ?? "";
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      out += c;
      continue;
    }
    if (c === "#") {
      while (i < content.length && content[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    out += c;
  }
  return out;
}

/** The string bodies of ONE line. A TOML string is not allowed to span lines
 * here, so an unbalanced quote cannot pull the next line's values under this
 * line's key. */
function stringBodies(line: string, escapeLiteral = true): string[] {
  const bodies: string[] = [];
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] ?? "";
    if (quote === null) {
      if (c === '"' || c === "'") {
        quote = c;
        start = i + 1;
      }
      continue;
    }
    if (c === "\\" && (quote === '"' || escapeLiteral)) {
      i++;
      continue;
    }
    if (c === quote) {
      bodies.push(line.slice(start, i));
      quote = null;
    }
  }
  return bodies;
}

/**
 * The offset of the `=` that ASSIGNs a value, or -1. `indexOf("=")` is not
 * enough: an array element `"pytest>=8",` carries one inside its string, and
 * splitting there would judge `>=8",` — the entry's tail — instead of the
 * entry. An assignment's `=` sits in code, outside every quote.
 */
function assignmentOffset(line: string, escapeLiteral = true): number {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] ?? "";
    if (quote !== null) {
      if (c === "\\" && (quote === '"' || escapeLiteral)) i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === "=") return i;
  }
  return -1;
}

/** The last dotted/quoted segment of a key — the part that names the field. */
function keySegment(key: string): string {
  const parts = key
    .replace(/["']/g, "")
    .trim()
    .split(/[.\s]+/)
    .filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

/** A table header line, `[table]` or `[[array.of.tables]]`. */
const TABLE_HEADER = /^[ \t]*\[{1,2}[^\]]*\]{1,2}[ \t]*$/;
/** `[[table]]` — an array of tables, whose string fields are that table's own
 * metadata even when the header names "dependenc" (`[[tool.uv.dependency-metadata]]`). */
const ARRAY_OF_TABLES_HEADER = /^[ \t]*\[\[[^\]]*\]\][ \t]*$/;
/** uv's dependency metadata is prose in either table form. */
const UV_DEPENDENCY_METADATA_HEADER = /^[ \t]*\[tool\.uv\.dependency-metadata\][ \t]*$/;
/** A key or table header declaring a dependency section: `dependencies =`,
 * `[dependency-groups]`, `[project.optional-dependencies]`,
 * `[tool.poetry.group.dev.dependencies]`. */
const DEPENDENCY_DECL =
  /^[ \t]*\[{0,2}["']?[A-Za-z0-9_. -]*dependenc[A-Za-z0-9_.-]*["']?\]{0,2}(?:[ \t]*[=:]|[ \t]*$)/;
/** A key whose own name says its contents are requirements. */
const REQUIREMENTS_SEGMENT = /^(?:optional-|dev-)?dependencies$|^(?:build-)?requires$/i;
/**
 * A PEP 508-ish dependency SPEC: name, optional extras, optional version
 * marker. A spec NEVER carries a space, which is what separates `"pytest>=8"`
 * from a prose value like `"a pytest plugin host"`.
 */
const specOf = (tool: string) =>
  new RegExp(`^${tool}(?:[A-Za-z0-9._-]*)?(?:\\[[A-Za-z0-9,_. -]+\\])?(?:[<>=!~+][^ ]*)?$`);
/** poetry/pdm pin a tool as a bare key with a quoted version value. */
const pinOf = (tool: string) =>
  new RegExp(`^[ \\t]*["']?${tool}["']?[ \\t]*=[ \\t]*["'][^"']*["'][ \\t]*$`);

/**
 * Does this manifest list `tool` as a dependency? An entry counts only where a
 * dependency list can sit: an element of a `dependencies`/`requires` array (the
 * opening line or a continuation line of it), or a bare `pytest = "^8"` pin
 * inside a dependency table. A metadata value — `keywords`, `description`,
 * `readme`, `name`, `classifiers`, an author's name — is the manifest talking
 * about itself and never counts.
 */
function manifestListsToolLegacy(pyprojectContent: string, tool: string): boolean {
  const spec = specOf(tool);
  const pin = pinOf(tool);
  let inDependencyTable = false;
  let inArrayOfTables = false;
  let arrayDepth = 0;
  for (const line of stripTomlComments(pyprojectContent).split("\n")) {
    if (TABLE_HEADER.test(line)) {
      inArrayOfTables = ARRAY_OF_TABLES_HEADER.test(line);
      inDependencyTable = DEPENDENCY_DECL.test(line) && !inArrayOfTables;
      arrayDepth = 0;
      continue;
    }
    const eq = assignmentOffset(line);
    const key = eq < 0 ? "" : line.slice(0, eq);
    const value = eq < 0 ? line : line.slice(eq + 1);
    // A dependency key of its own (`dependencies =`, `dev-dependencies =`) — but
    // only outside an array-of-tables, where the same key names that table's own
    // metadata — or any assignment while a dependency TABLE is current, which is
    // how `[dependency-groups]` + `dev = ["pytest"]` is spelled.
    const isDeclaration =
      eq >= 0 &&
      (inDependencyTable || (REQUIREMENTS_SEGMENT.test(keySegment(key)) && !inArrayOfTables));
    const opened = (value.match(/\[/g) ?? []).length;
    const closed = (value.match(/\]/g) ?? []).length;
    // `{` anywhere on the line means the strings there are inline-table FIELDS
    // (`[{ name = "pytest" }]`), not array elements, so they are not
    // dependencies of this manifest.
    if ((isDeclaration || (eq < 0 && arrayDepth > 0)) && !value.includes("{")) {
      for (const body of stringBodies(value)) if (spec.test(body.trim())) return true;
      // A poetry/pdm pin (`pytest = "^8"`): a bare key with a quoted version,
      // meaningful only outside an array.
      if (eq >= 0 && opened === 0 && arrayDepth === 0 && pin.test(line)) return true;
    }
    arrayDepth = Math.max(0, arrayDepth + opened - closed);
  }
  return false;
}

/** Metadata fields are prose even when a dependency table is current. */
const NON_DEPENDENCY_KEY =
  /^(?:name|version|description|keywords|classifiers|readme|authors?|maintainers?|license|license-files?|urls?|scripts?|entry-points?|gui-scripts|requires-python|dynamic)$/i;
/** A dependency list key, as opposed to a build requirement or prose field. */
const DEPENDENCY_KEY = /^(?:optional-|dev-)?dependencies$/i;

/** Count array brackets only in TOML code, not in quoted strings. */
function arrayShape(value: string): { opened: number; closed: number } {
  let quote: string | null = null;
  let opened = 0;
  let closed = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i] ?? "";
    if (quote !== null) {
      if (quote === '"' && c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[") opened++;
    else if (c === "]") closed++;
  }
  return { opened, closed };
}

/** Normalize whitespace around TOML header punctuation for the keyed walker. */
function normalizeTableHeader(line: string): string {
  return line
    .trim()
    .replace(/^\[{1,2}[ \t]*/, (prefix) => prefix.replace(/[ \t]/g, ""))
    .replace(/[ \t]*\]{1,2}$/, (suffix) => suffix.replace(/[ \t]/g, ""))
    .replace(/[ \t]*\.[ \t]*/g, ".")
    .replace(/["']/g, "");
}

/**
 * Keyed walker: a continuation line belongs to the key that opened its array,
 * not to whichever dependency-looking string happens to occur next. Only a
 * real dependency key can open such an array. In a dependency table, known
 * metadata keys remain prose; other keys are group or package names.
 */
function manifestListsToolKeyed(pyprojectContent: string, tool: string): boolean {
  const spec = specOf(tool);
  const pin = pinOf(tool);
  let inDependencyTable = false;
  let inNonDependencyTable = false;
  let arrayDepth = 0;
  let arrayIsDependency = false;
  for (const line of sanitizeKeyedToml(pyprojectContent).split(/\r?\n/)) {
    if (TABLE_HEADER.test(line)) {
      const header = normalizeTableHeader(line);
      inNonDependencyTable =
        ARRAY_OF_TABLES_HEADER.test(header) || UV_DEPENDENCY_METADATA_HEADER.test(header);
      inDependencyTable = DEPENDENCY_DECL.test(header) && !inNonDependencyTable;
      arrayDepth = 0;
      arrayIsDependency = false;
      continue;
    }
    const eq = assignmentOffset(line, false);
    const key = eq < 0 ? "" : line.slice(0, eq);
    const value = eq < 0 ? line : line.slice(eq + 1);
    const segment = keySegment(key);
    const continuingArray = arrayDepth > 0;
    const metadataKey = NON_DEPENDENCY_KEY.test(segment);
    const dependencyKey =
      eq >= 0 &&
      !continuingArray &&
      !inNonDependencyTable &&
      !metadataKey &&
      (inDependencyTable || DEPENDENCY_KEY.test(segment));
    const shape = arrayShape(value);
    const judgeEntries = continuingArray ? arrayIsDependency : dependencyKey && shape.opened > 0;
    if (judgeEntries) {
      for (const body of stringBodies(value, false)) if (spec.test(body.trim())) return true;
    }
    // Poetry/PDM package pins are the other valid dependency-table form.
    if (
      eq >= 0 &&
      !continuingArray &&
      inDependencyTable &&
      !metadataKey &&
      shape.opened === 0 &&
      arrayDepth === 0 &&
      pin.test(line)
    ) {
      return true;
    }
    arrayDepth = Math.max(0, arrayDepth + shape.opened - shape.closed);
    if (!continuingArray) arrayIsDependency = dependencyKey && shape.opened > 0;
  }
  return false;
}

/** The compatibility switch is deliberately read for every predicate call. */
const PYPROJECT_KEYED_WALK_ENV = "PI_ENSEMBLE_PYPROJECT_KEYED_WALK";
export function pyprojectKeyedWalkEnabled(): boolean {
  return process.env[PYPROJECT_KEYED_WALK_ENV] !== "0";
}

function manifestListsTool(pyprojectContent: string, tool: string, keyed: boolean): boolean {
  return keyed
    ? manifestListsToolKeyed(pyprojectContent, tool)
    : manifestListsToolLegacy(pyprojectContent, tool);
}

/**
 * Does this repository hold a pytest suite? True when the manifest configures
 * pytest (`[tool.pytest…]`) or lists it as a dependency, or when either of its
 * two conventional files sits at the root. `root` is where the conventional
 * filenames are looked for; the caller passes the `pyproject.toml` bytes it
 * already read rather than leaving this module to read them, because the verify
 * gate that shares the predicate reads every file asynchronously and must not
 * import a sync read.
 */
export function pyprojectNamesPytest(pyprojectContent: string, root: string): boolean {
  const keyed = pyprojectKeyedWalkEnabled();
  const content = keyed ? sanitizeKeyedToml(pyprojectContent) : pyprojectContent;
  const pytestTable = keyed ? /^[ \t]*\[tool\.pytest[ \t]*(?:[.\]])/ : /^[ \t]*\[tool\.pytest/m;
  return (
    (keyed
      ? content.split(/\r\n|\n|\r/).some((line) => pytestTable.test(line))
      : pytestTable.test(content)) ||
    manifestListsTool(pyprojectContent, "pytest", keyed) ||
    isFile(root, "pytest.ini") ||
    isFile(root, "conftest.py")
  );
}

/**
 * Does this repository configure ruff? A `[tool.ruff…]` table (the
 * `[tool.ruff.lint]` form implies it), a `ruff` dependency entry, or either of
 * ruff's own config filenames at the root.
 */
export function pyprojectConfiguresRuff(pyprojectContent: string, root: string): boolean {
  const keyed = pyprojectKeyedWalkEnabled();
  const content = keyed ? sanitizeKeyedToml(pyprojectContent) : pyprojectContent;
  const ruffTable = /^[ \t]*\[tool\.ruff[.\]]/;
  return (
    (keyed
      ? content.split(/\r\n|\n|\r/).some((line) => ruffTable.test(line))
      : /^[ \t]*\[tool\.ruff[.\]]/m.test(content)) ||
    manifestListsTool(pyprojectContent, "ruff", keyed) ||
    isFile(root, "ruff.toml") ||
    isFile(root, ".ruff.toml")
  );
}

/** Is `rel` a file under `root`? Read-only, never throws. */
function isFile(root: string, rel: string): boolean {
  try {
    return statSync(path.join(root, rel)).isFile();
  } catch {
    return false;
  }
}
