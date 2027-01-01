/**
 * bash-ansi-c — the bytes Bash hands to a command from `$'…'` quoting.
 *
 * The publish scanner reads shell words after quote removal. ANSI-C quotes are
 * not ordinary single quotes: their backslash escapes are decoded by the shell,
 * so leaving the prefix in the word makes a probe payload look different from
 * the bytes the CLI receives. Locale quotes (`$"…"`) keep double-quote
 * expansion semantics and are handled by the ordinary double-quote scanner.
 */

export type DollarQuote =
  | { kind: "ansi"; text: string; end: number }
  | { kind: "locale"; end: number };

/** The index of a dollar quote's closing quote, or undefined when unterminated. */
function dollarQuoteEnd(src: string, start: number): number | undefined {
  const quote = src[start + 1];
  if (src[start] !== "$" || (quote !== "'" && quote !== '"')) return undefined;
  for (let i = start + 2; i < src.length; i++) {
    const ch = src[i] ?? "";
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === quote) return i;
  }
  return undefined;
}

/** Read one dollar quote, decoding ANSI-C content and marking locale quotes. */
export function readDollarQuote(src: string, start: number): DollarQuote | undefined {
  const quote = src[start + 1];
  if (src[start] !== "$" || (quote !== "'" && quote !== '"')) return undefined;
  const end = dollarQuoteEnd(src, start);
  if (end === undefined) return undefined;
  if (quote === '"') return { kind: "locale", end };
  return { kind: "ansi", text: decodeAnsiC(src.slice(start + 2, end)), end };
}

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?",
};

const HEX = /^[0-9A-Fa-f]$/;
const OCTAL = /^[0-7]$/;

function codePoint(value: number): string {
  return value <= 0x10ffff ? String.fromCodePoint(value) : "\uFFFD";
}

/** Decode the escapes Bash defines inside ANSI-C quotes. */
function decodeAnsiC(inner: string): string {
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== "\\") {
      out += inner[i] ?? "";
      continue;
    }
    const ch = inner[i + 1];
    if (ch === undefined) {
      out += "\\";
      continue;
    }
    if (ch === "\n") {
      i++;
      continue;
    }
    const simple = SIMPLE_ESCAPES[ch];
    if (simple !== undefined) {
      out += simple;
      i++;
      continue;
    }
    if (ch === "c") {
      const controlled = inner[i + 2];
      if (controlled === undefined) {
        out += "\\c";
        i++;
        continue;
      }
      const value = controlled === "?" ? 127 : controlled.toUpperCase().charCodeAt(0) & 0x1f;
      out += String.fromCharCode(value);
      i += 2;
      continue;
    }
    if (ch === "x" || ch === "u" || ch === "U") {
      const width = ch === "x" ? 2 : ch === "u" ? 4 : 8;
      let end = i + 2;
      while (end < inner.length && end < i + 2 + width && HEX.test(inner[end] ?? "")) end++;
      if (end === i + 2) {
        out += `\\${ch}`;
        i++;
        continue;
      }
      out += codePoint(Number.parseInt(inner.slice(i + 2, end), 16));
      i = end - 1;
      continue;
    }
    if (OCTAL.test(ch)) {
      let end = i + 1;
      while (end < inner.length && end < i + 4 && OCTAL.test(inner[end] ?? "")) end++;
      out += codePoint(Number.parseInt(inner.slice(i + 1, end), 8));
      i = end - 1;
      continue;
    }
    // An unknown escape retains its backslash; do not invent bytes Bash did not
    // produce, and keep the scanner total on malformed input.
    out += `\\${ch}`;
    i++;
  }
  return out;
}
