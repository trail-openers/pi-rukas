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
 *      comparing two empty sets green.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/** Below this, the src scan is broken (it finds 23 today), not empty. */
export const MIN_REGISTRATIONS = 15;

/** Below this, the list parse found nothing to compare. */
export const MIN_LISTED_NAMES = 15;

const BS = String.fromCharCode(92);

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
  `registerTool${BS}(${BS}s*${BS}{${BS}s*${BS}n?${BS}s*name:${BS}s*"([^"]+)"`,
  "g",
);
const CONSTANT_FORM = new RegExp(
  `registerTool${BS}(${BS}s*${BS}{${BS}s*${BS}n?${BS}s*name:${BS}s*([A-Z][A-Z0-9_]*)${BS}b`,
  "g",
);

/**
 * The tool names one file's source registers — the string-literal form and
 * the same-file `const` form, exactly the two `registeredToolNames` accepts.
 * A file without a real call site registers nothing.
 *
 * Exported for the gate's mutation canaries, which feed it mutated file
 * contents through an injected reader rather than editing `extension/src`.
 */
export function registeredToolNamesOfText(text: string): Set<string> {
  const names = new Set<string>();
  if (!hasRealCallSite(text)) return names;
  for (const m of text.matchAll(LITERAL_FORM)) names.add(m[1] as string);
  for (const m of text.matchAll(CONSTANT_FORM)) {
    const constName = m[1] as string;
    const decl = new RegExp(`const${BS}s+${constName}${BS}s*(?::[^=]+)?=${BS}s*"([^"]+)"`).exec(
      text,
    );
    if (decl?.[1]) names.add(decl[1]);
  }
  return names;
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
 * legitimately empty. */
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
