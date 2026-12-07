/**
 * The offline counterpart of the live shape test's roster canary (#2822).
 *
 * `test-pi-shape-live.ts` compares its two hand-maintained lists
 * (`EXPECTED_ROSTER`, `COMPANION_TOOLS` in `lib/live-roster-lists.ts`)
 * against the `pi.registerTool` sites under `extension/src` — but its
 * `-live.ts` suffix keeps verify-loop and CI from ever running it, so the
 * lists drifted (start_lean_driver was registered and listed nowhere) and
 * the canary has been red where nobody looks. This module is the same
 * comparison as pure functions over injected inputs, so the gate runs
 * offline AND its canaries can feed it mutated text without writing a byte
 * into the source tree.
 *
 * Three properties the naive version of this gate gets wrong:
 *
 *   1. **The scan is recursive and resolves the constant form.** A
 *      top-level-only, literal-only scan misses a companion under a
 *      subdirectory and a registration whose name is a `const`
 *      (`name: FORGE_READ_TOOL` in `child-forge-read-activation.ts`), so the
 *      offline gate would disagree with the live one. The parse rules are
 *      `registeredToolNames`' own, applied per file, and the gate asserts
 *      this scan equals `registeredToolNames` over the real tree — the two
 *      cannot drift apart.
 *   2. **Rendered text is not a registration site.** A file can carry the
 *      literal lines `pi.registerTool({` and `name: "some_tool",` as
 *      RENDERED STRINGS for a golden-output comparison — the frozen-route
 *      golden harness did exactly this for `report_blocked`, in a file that
 *      registered no tool at all. A bare regex counts that as a call site
 *      and the gate then demands a roster entry no child can ever offer. So
 *      only a call that stands as CODE counts (`REAL_CALL_SITE`), and a file
 *      with no such call contributes nothing.
 *   3. **A broken scan must fail, not pass.** Both reads carry a lower bound
 *      (registrations found, names parsed from the lists): a regex that
 *      stops matching yields zero, and zero fails loudly instead of
 *      comparing two empty sets green. A GLOBAL bound is not enough on its
 *      own — a scan that reads only part of the tree, or stops at a comment,
 *      still clears it — so `registrationsByFile` reports the per-file
 *      picture and the gate demands a name from every file that carries a
 *      real call site.
 *
 * The prefix between `pi.registerTool({` and `name:` therefore tolerates
 * whitespace, `//` line comments and block comments (a JSDoc included): a
 * call site documented that way is still a registration, and a scan that
 * reads only the whitespace form contributes zero names for it while the call
 * site still counts. No global bound notices that, and neither does the
 * agreement assert with `registeredToolNames` — that scanner carries the same
 * restriction, so the two blind scans agree.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/** Below this, the src scan is broken (it finds 23 today), not empty. */
export const MIN_REGISTRATIONS = 15;

/** Below this, the list parse found nothing to compare. */
export const MIN_LISTED_NAMES = 15;

/**
 * The escapes a pattern built with `new RegExp` needs, as char-code constants,
 * plus the plain quote/bracket characters the forms are assembled from.
 *
 * Neither obvious spelling of an escape is available in this file. A template
 * literal such as `` `${BS}/` `` lets the literal itself eat the backslash and
 * hands the pattern a bare `/`; a `BS + "/"` concatenation is the form biome's
 * `useTemplate` rule rewrites back into that broken literal. Reading the escape
 * out of this table is the seam both accept, and a source literal is out of the
 * question regardless: a comment terminator written into this file would make
 * it match its own scanner.
 */
const BS = String.fromCharCode(92);
const DQ = String.fromCharCode(34);
const SQ = String.fromCharCode(39);
const STAR = String.fromCharCode(42);
const REGEXP_ESCAPES: Record<"s" | "S" | "n" | "(" | "{" | "b" | "/" | "*", string> = {
  s: String.fromCharCode(92, 115),
  S: String.fromCharCode(92, 83),
  n: String.fromCharCode(92, 110),
  "(": String.fromCharCode(92, 40),
  "{": String.fromCharCode(92, 123),
  b: String.fromCharCode(92, 98),
  "/": String.fromCharCode(92, 47),
  "*": String.fromCharCode(92, 42),
};

/**
 * One piece of the gap between `pi.registerTool({` and `name:`: whitespace, a
 * `//` line comment (its newline terminator included, so the next line starts
 * clean), or a block comment — which also covers a JSDoc. The block body
 * consumes any character that does not BEGIN the terminator: it can only END
 * where a real close follows, so a comment with no close matches nothing at
 * all rather than swallowing the rest of the file, and a JSDoc line of stars
 * stays inside the body instead of eating the terminator. Slash is an ordinary
 * body character — the exclusion is the two-character terminator, never `/`
 * alone — so a URL, a `src/foo.ts` path or a nested opener inside the
 * documentation stays inside the body. The body is built as a lookahead over
 * the escaped terminator plus a negated whitespace/non-whitespace class, not
 * as the shorter character-class spelling of the same exclusion: the latter
 * would write the comment terminator into this file and make it match its own
 * scanner.
 */
const BLOCK_OPEN = [REGEXP_ESCAPES["/"], REGEXP_ESCAPES["*"]].join("");
const BLOCK_BODY = [
  "(?:",
  "(?!",
  REGEXP_ESCAPES["*"],
  REGEXP_ESCAPES["/"],
  ")[",
  REGEXP_ESCAPES.s,
  REGEXP_ESCAPES.S,
  "])",
  "*",
].join("");
const BLOCK_CLOSE = [REGEXP_ESCAPES["*"], REGEXP_ESCAPES["/"]].join("");
const LINE_COMMENT = [
  REGEXP_ESCAPES["/"],
  REGEXP_ESCAPES["/"],
  "[^",
  REGEXP_ESCAPES.n,
  "]*",
  REGEXP_ESCAPES.n,
].join("");
const GAP_PIECES: readonly string[] = [
  REGEXP_ESCAPES.s,
  LINE_COMMENT,
  BLOCK_OPEN + BLOCK_BODY + BLOCK_CLOSE,
];

/** The gap itself, quantified: any number of the pieces above. */
const GAP = `(?:${GAP_PIECES.join("|")})*`;

/** A tool name spelled as a quoted string — double or single quotes. */
const QUOTED_NAME = `(?:${DQ}([^${DQ}]+)${DQ}|${SQ}([^${SQ}]+)${SQ})`;

/**
 * A real call site: the statement itself, so `pi.registerTool({` at the
 * start of a code line (after indentation, or after an opening bracket /
 * assignment / separator). A quoted occurrence — a golden-rendered
 * registration line — always has a quote, a comment star or prose before
 * the `pi.` prefix, so it never matches. Built from char codes because the
 * separator class contains the two characters that would otherwise end a
 * source literal here.
 */
const REAL_CALL_SITE = new RegExp(
  `^[${BS}t ]*(?:[[(){}${","}=:;+&|]${BS}s*)?pi${BS}.registerTool${BS}(${BS}s*${BS}{`,
);

/** Every `.ts` file under `dir`, recursively (the scan must reach `src/lean/`). */
export function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry);
    let isDir = false;
    try {
      isDir = statSync(full).isDirectory();
    } catch {
      continue;
    }
    if (isDir) out.push(...listTsFiles(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** True when the source contains at least one `pi.registerTool({` that is
 * code rather than rendered text (see `REAL_CALL_SITE`). */
export function hasRealCallSite(text: string): boolean {
  return text.split("\n").some((line) => REAL_CALL_SITE.test(line));
}

const LITERAL_FORM = new RegExp(
  [
    "registerTool",
    REGEXP_ESCAPES["("],
    `${REGEXP_ESCAPES.s}*`,
    REGEXP_ESCAPES["{"],
    GAP,
    "name:",
    `${REGEXP_ESCAPES.s}*`,
    QUOTED_NAME,
  ].join(""),
  "g",
);
const CONSTANT_FORM = new RegExp(
  [
    "registerTool",
    REGEXP_ESCAPES["("],
    `${REGEXP_ESCAPES.s}*`,
    REGEXP_ESCAPES["{"],
    GAP,
    "name:",
    `${REGEXP_ESCAPES.s}*`,
    "([A-Z][A-Z0-9_]*)",
    REGEXP_ESCAPES.b,
  ].join(""),
  "g",
);

/** The same-file declaration of a constant name — double- or single-quoted. */
function constantDeclaration(name: string): RegExp {
  return new RegExp(
    [
      "const",
      `${REGEXP_ESCAPES.s}+`,
      name,
      `${REGEXP_ESCAPES.s}*`,
      "(?::[^=",
      BS, // the class excludes `=` and a literal backslash
      BS,
      "]+)?=",
      `${REGEXP_ESCAPES.s}*`,
      QUOTED_NAME,
    ].join(""),
  );
}

/**
 * The tool names one file's source registers — the string-literal form and
 * the same-file `const` form, the two spellings `registeredToolNames` accepts
 * plus their single-quoted forms. A file without a real call site registers
 * nothing.
 *
 * Exported for the gate's mutation canaries, which feed it mutated file
 * contents through an injected reader rather than editing `extension/src`.
 */
export function registeredToolNamesOfText(text: string): Set<string> {
  const names = new Set<string>();
  if (!hasRealCallSite(text)) return names;
  for (const m of text.matchAll(LITERAL_FORM)) names.add((m[1] ?? m[2]) as string);
  for (const m of text.matchAll(CONSTANT_FORM)) {
    const decl = constantDeclaration(m[1] as string).exec(text);
    const value = decl?.[1] ?? decl?.[2];
    if (value) names.add(value);
  }
  return names;
}

/**
 * The names one file registers, alongside whether that file carries a real
 * call site at all. The gate needs the pair: a file whose call site the scan
 * cannot read contributes zero names while still counting as a call site, and
 * only the per-file comparison tells that apart from a file that genuinely
 * registers nothing.
 */
export function registrationsByFile(text: string): { callSite: boolean; names: Set<string> } {
  return { callSite: hasRealCallSite(text), names: registeredToolNamesOfText(text) };
}

/**
 * Every tool name registered under `srcDir`: recursive, both name forms,
 * rendered registration text excluded. The caller's lower bound is what
 * turns a silently broken scan into a red gate.
 */
export function scannedRegistrations(srcDir: string): Set<string> {
  const found = new Set<string>();
  for (const file of listTsFiles(srcDir)) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const name of registeredToolNamesOfText(text)) found.add(name);
  }
  return found;
}

/** The two live lists as one set, with the lower bound the caller must
 * honour: an empty union means the lists were not read, not that they are
 * legitimately empty. Used by the gate in `test-live-roster-offline.ts`. */
export function listedNames(
  expected: readonly string[],
  companion: ReadonlySet<string>,
): { listed: Set<string>; tooFew: boolean } {
  const listed = new Set<string>([...expected, ...companion]);
  return { listed, tooFew: listed.size < MIN_LISTED_NAMES };
}

/** Set equality both ways, in the shape the live canary prints. */
export function rosterDiff(
  listed: ReadonlySet<string>,
  registered: ReadonlySet<string>,
): { missingFromList: string[]; missingFromSource: string[] } {
  return {
    missingFromList: [...registered].filter((n) => !listed.has(n)).sort(),
    missingFromSource: [...listed].filter((n) => !registered.has(n)).sort(),
  };
}
