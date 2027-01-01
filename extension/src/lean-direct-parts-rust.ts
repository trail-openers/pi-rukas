/**
 * lean-direct-parts-rust — what a reviewer's break of a part may not be, read from Rust source text
 * alone: no compiler, no Cargo.
 *
 * A break is refused when it lies in test code, because a test that is broken holds no part: an item
 * under `#[cfg(...)]` whose predicate names `test` (`any(test, ...)` and `all(test, ...)` too), found
 * by its span (the item brace-matched from its first `{`, so production code below such an item is
 * not caught), or a file that such a `mod x;` loads. A predicate that negates `test` marks code the
 * tests never compile, which no test can hold either; it is refused with its own reason. A break that
 * changes only comments or spacing changes nothing, and is refused too.
 *
 * The probe, the reviewer's test that shows the break changes behaviour, must be ONE module
 * `#[cfg(test)] mod probe_<word> { ... }` with nothing outside it, and may not read source text:
 * a probe that reads a file's bytes goes red on a comment.
 *
 * The scanner skips string, raw string, byte string, char and comment text (block comments nest),
 * and tells a lifetime (`'a`) from a char literal, so braces and attributes inside them count for
 * nothing.
 */

/** Where the code at `i` ends when a comment, string or char literal starts there, else `-1`. */
function skipText(s: string, i: number): number {
  const c = s[i];
  if (c === "/" && s[i + 1] === "/") {
    const end = s.indexOf("\n", i);
    return end < 0 ? s.length : end;
  }
  if (c === "/" && s[i + 1] === "*") {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === "/" && s[j + 1] === "*") {
        depth++;
        j++;
      } else if (s[j] === "*" && s[j + 1] === "/") {
        depth--;
        j++;
        if (depth === 0) return j + 1;
      }
    }
    return s.length;
  }
  const raw = /^b?r(#*)"/.exec(s.slice(i, i + 260));
  if (raw !== null && !/[A-Za-z0-9_]/.test(s[i - 1] ?? "")) {
    const close = `"${raw[1] ?? ""}`;
    const end = s.indexOf(close, i + raw[0].length);
    return end < 0 ? s.length : end + close.length;
  }
  const quoted = c === '"' || (c === "b" && s[i + 1] === '"' && !/\w/.test(s[i - 1] ?? ""));
  if (quoted) {
    for (let j = s.indexOf('"', i) + 1; j < s.length; j++) {
      if (s[j] === "\\") j++;
      else if (s[j] === '"') return j + 1;
    }
    return s.length;
  }
  if (c === "'" || (c === "b" && s[i + 1] === "'" && !/\w/.test(s[i - 1] ?? ""))) {
    const at = s.indexOf("'", i);
    const char = /^'(?:\\(?:u\{[0-9a-fA-F]{1,6}\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/u.exec(s.slice(at));
    // No closing quote in reach is a lifetime or a label, which is code.
    return char === null ? -1 : at + char[0].length;
  }
  return -1;
}

/** The index of the bracket that closes the one at `open`, skipping text; `-1` when none does. */
function closing(s: string, open: number): number {
  const pair: Record<string, string> = { "{": "}", "[": "]", "(": ")" };
  const want: string[] = [];
  for (let i = open; i < s.length; i++) {
    const end = skipText(s, i);
    if (end >= 0) {
      i = end - 1;
      continue;
    }
    const c = s[i] as string;
    if (pair[c] !== undefined) want.push(pair[c] as string);
    else if (c === want[want.length - 1]) {
      want.pop();
      if (want.length === 0) return i;
    }
  }
  return -1;
}

/** The text with comments gone and no spacing outside strings: equal means the same tokens. */
export function rustTokens(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const end = skipText(s, i);
    if (end >= 0) {
      if (!s.startsWith("//", i) && !s.startsWith("/*", i)) out += s.slice(i, end);
      i = end - 1;
    } else if (!/\s/.test(s[i] as string)) out += s[i];
  }
  return out;
}

/** What a `#[cfg(...)]` predicate says of test code: it names `test`, negated or not. */
function cfgKind(pred: string): "test" | "not-test" | undefined {
  if (!/\btest\b/.test(pred)) return undefined;
  return /\bnot\s*\(/.test(pred) ? "not-test" : "test";
}

/** One test-code item: its span, its kind, and the module file it loads when it is a `mod x;`. */
export interface TestSpan {
  from: number;
  to: number;
  kind: "test" | "not-test";
  /** `mod x;`: the module's name, and the `#[path]` value when one was given. */
  mod?: { name: string; path?: string };
}

/** Every item of `s` under a `#[cfg]` that names `test`, as spans of the text. */
export function testSpans(s: string): TestSpan[] {
  const spans: TestSpan[] = [];
  for (let i = 0; i < s.length; i++) {
    const end = skipText(s, i);
    if (end >= 0) {
      i = end - 1;
      continue;
    }
    if (!s.startsWith("#[", i)) continue;
    const attrEnd = closing(s, i + 1);
    if (attrEnd < 0) break;
    const pred = /^#\[\s*cfg\s*\(([\s\S]*)\)\s*\]$/.exec(s.slice(i, attrEnd + 1))?.[1];
    const kind = pred === undefined ? undefined : cfgKind(pred);
    if (kind === undefined) {
      i = attrEnd;
      continue;
    }
    // The attributes after it belong to the same item; a `#[path = "..."]` among them is kept.
    let at = attrEnd + 1;
    let modPath: string | undefined;
    for (;;) {
      const rest = /^\s*/.exec(s.slice(at))?.[0].length ?? 0;
      if (!s.startsWith("#[", at + rest)) {
        at += rest;
        break;
      }
      const close = closing(s, at + rest + 1);
      if (close < 0) return spans;
      modPath ??= /^#\[\s*path\s*=\s*"([^"]*)"\s*\]$/.exec(s.slice(at + rest, close + 1))?.[1];
      at = close + 1;
    }
    const decl = /^(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/.exec(
      s.slice(at),
    );
    if (decl !== null) {
      const mod = { name: decl[1] as string, ...(modPath === undefined ? {} : { path: modPath }) };
      spans.push({ from: i, to: at + decl[0].length, kind, mod });
      i = at + decl[0].length - 1;
      continue;
    }
    const to = itemEnd(s, at);
    spans.push({ from: i, to, kind });
    i = to - 1;
  }
  return spans;
}

/** Where the item starting at `at` ends: after its `;`, or after the brace that closes its first `{`. */
function itemEnd(s: string, at: number): number {
  for (let j = at; j < s.length; j++) {
    const end = skipText(s, j);
    if (end >= 0) {
      j = end - 1;
      continue;
    }
    if (s[j] === ";") return j + 1;
    if (s[j] === "{") {
      const close = closing(s, j);
      return close < 0 ? s.length : close + 1;
    }
  }
  return s.length;
}

/** The test span a text offset lies in, or `undefined`. */
export function spanAt(s: string, offset: number): TestSpan | undefined {
  return testSpans(s).find((sp) => sp.from <= offset && offset < sp.to);
}

/**
 * The files that may declare `file` as a module, and its name: `d/x.rs` and `d/x/mod.rs` are `x`,
 * declared by `d/mod.rs`, `d/lib.rs`, `d/main.rs` or `d.rs`. A crate root declares nothing here.
 */
export function moduleParents(file: string): { name: string; parents: string[] } | undefined {
  const parts = file.split("/");
  const base = parts.pop() ?? "";
  let name = base.replace(/\.rs$/, "");
  if (name === "mod") name = parts.pop() ?? "";
  if (name === "" || ["lib", "main"].includes(name)) return undefined;
  const dir = parts.join("/");
  const inDir = (f: string) => (dir === "" ? f : `${dir}/${f}`);
  const parents = [inDir("mod.rs"), inDir("lib.rs"), inDir("main.rs")];
  if (dir !== "") parents.push(`${dir}.rs`);
  return { name, parents };
}

/** Whether `parentText` (the file at `parent`) loads `file` as a test-only module. */
export function loadsAsTest(parent: string, parentText: string, file: string): boolean {
  const of = moduleParents(file);
  const dir = parent.includes("/") ? parent.slice(0, parent.lastIndexOf("/")) : "";
  return testSpans(parentText).some((sp) => {
    if (sp.kind !== "test" || sp.mod === undefined) return false;
    if (sp.mod.path !== undefined) return normal(dir, sp.mod.path) === file;
    return sp.mod.name === of?.name;
  });
}

const normal = (dir: string, rel: string): string => {
  const out: string[] = [];
  for (const p of [...(dir === "" ? [] : dir.split("/")), ...rel.split("/")]) {
    if (p === "..") out.pop();
    else if (p !== "." && p !== "") out.push(p);
  }
  return out.join("/");
};

/** Source text a probe may not read: it would go red on a comment. */
const READS_TEXT = /include_str!|include_bytes!|\bfile!\s*\(|CARGO_MANIFEST_DIR|\.rs"/;

/** Why `probe` is not one test module with nothing outside it, or `undefined` when it is. */
export function probeProblem(probe: string): string | undefined {
  const text = probe.trim();
  const attr = /^#\[\s*cfg\s*\(\s*test\s*\)\s*\]\s*/.exec(text);
  const decl = /^(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+(probe_[a-z0-9_]+)\s*\{/.exec(
    text.slice(attr?.[0].length ?? 0),
  );
  if (attr === null || decl === null)
    return "a probe must be one test module, #[cfg(test)] mod probe_<word>";
  const open = attr[0].length + decl[0].length - 1;
  const close = closing(text, open);
  if (close < 0 || rustTokens(text.slice(close + 1)) !== "")
    return "a probe must be one test module, with nothing outside it";
  if (READS_TEXT.test(text)) return "a probe may not read source text";
  return undefined;
}

/** The probe module's name, once `probeProblem` passed. */
export const probeName = (probe: string): string =>
  /mod\s+(probe_[a-z0-9_]+)/.exec(probe)?.[1] ?? "";
