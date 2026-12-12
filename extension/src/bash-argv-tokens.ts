/**
 * bash-argv-tokens — the one tokenizer `bash-issues-rest` reads a shell command
 * through, the two inert tokens it substitutes for an expansion it cannot read, and
 * the rule that makes a token's CONTENT match what bash would hand the CLI.
 *
 * Why not `stripQuotedSegments`, the stripper every other guard uses: that function
 * DELETES a quoted argument, and the endpoint is precisely the argument that decides
 * the issue-creation verdict. `glab api '/projects/1/issues' -X POST` is what
 * `glab api --help` documents and what an agent pastes; stripped, it arrives as
 * `glab api  -X POST` — a call with no path in it, judged "not an issue endpoint" and
 * run. A token is therefore kept here, not deleted, and a quoted run is judged as
 * what its CONTENT is.
 *
 * Four rules, and each exists because its absence was a bypass:
 *
 *   - a word is built the way bash builds one. Adjacent quoted and unquoted
 *     fragments are ONE word, a backslash removes the next character's meaning, and
 *     `$'…'`/`$"…"` quote their run away: `PO''ST`, `P\OST` and `$'POST'` are all
 *     the bytes `POST` by the time the CLI sees them. A tokenizer that makes a
 *     quoted run opaque reads `-X PO''ST` as `p∆ost` — neither a verb nor a method —
 *     and lets the POST out. Fragment merging lives here, in the tokenizer contract,
 *     not in the classifier's vocabulary;
 *   - a fragment whose content is wholly path material (`WHOLE_QUOTED_PATH` in
 *     `bash-issues-rest.ts`) contributes that material, so the endpoint survives the
 *     quotes around it and survives being only part of a word;
 *   - any other expansion contributes ONE inert token — no path character, no `-`
 *     prefix, no verb — and the token that carries it is marked unreadable
 *     (`unresolvedIndex`). A two-word filler put its own first word in the endpoint
 *     slot, and since the path walk takes the FIRST bare token, an empty `""` sitting
 *     before the endpoint disarmed the whole door. An unreadable token is a REFUSAL
 *     for the classifier, never a value: a word the tokenizer cannot resolve states
 *     no method and no endpoint, and "states nothing" is not "is a read";
 *   - a separator inside quotes does not split the command, so a `|` in a `--jq`
 *     program or a commit message stays part of its argument instead of cutting the
 *     segment and taking the CLI name from a fragment.
 *
 * Fail-closed on an unterminated run: a command whose quoting does not parse is
 * judged on its raw bytes, so nothing inside an unbalanced run is excused by quoting
 * it — the same rule and the same reason as `stripQuotedSegments`.
 */

/**
 * The two inert tokens substituted for a run the tokenizer cannot read, and the only
 * tokens the tokenizer produces that are neither a path, a flag nor a verb. Both are
 * fixed constants: no text from the command is ever copied into either, so quoting
 * can neither invent a method nor a body flag. `parseApiCall` skips them rather than
 * claiming one as the endpoint.
 */
export const INERT_EMPTY = "\u2205";
export const INERT_OTHER = "\u2206";

/** The inert set, exported so the classifier skips exactly these tokens. */
export const INERT = new Set([INERT_EMPTY, INERT_OTHER]);

/** The token standing for a command separator, so a segment boundary survives tokenizing. */
export const SEPARATOR = "\u0000sep";

/** An expansion no token-level read can resolve: `$VAR`, `${…}`, `$(…)`, a backtick. */
const EXPANSION = /\$\{|\$\(|\$[A-Za-z_]|`/;

/** Does a `$` at `i` begin a `$'…'` / `$"…"` run, which quotes its content away? */
function dollarQuote(raw: string, i: number): boolean {
  return raw[i] === "$" && (raw[i + 1] === "'" || raw[i + 1] === '"');
}

/** Does the `$` at `i` begin an expansion whose bytes the tokenizer cannot resolve? */
function unresolvedExpansion(raw: string, i: number): boolean {
  if (raw[i] !== "$" || dollarQuote(raw, i)) return false;
  return EXPANSION.test(raw.slice(i, i + 2));
}

/**
 * The caller's judgement of one fragment's CONTENT: a fragment that is nothing but
 * path material is unquoted to that material, and anything else is ONE inert token.
 * `contentIsPath` is the caller's `WHOLE_QUOTED_PATH` rule — the tokenizer never
 * decides that some text is an endpoint, it only assembles the word.
 */
export type QuotedRun = (inner: string) => string;

/** A tokenised segment: the words, and the index of the first word bash may rewrite. */
export interface Tokenised {
  tokens: string[];
  /** -1 when every word is literal; else the index of the first unreadable word. */
  unresolved: number;
  /**
   * Which words carry a quoted run whose content is more than one word for the CLI.
   *
   * The tokenizer's only report about WHERE a word's bytes came from, and the classifier needs
   * it for one question: is this word the single argument bash was handed, or the several words
   * the CLI will read out of one quoted run? `glab api "/projects/1/issues"` and
   * `glab api "/projects/1/issues/7/move"` reach the classifier as the same readable path word —
   * the run's content is path material either way — and the difference between the read `glab
   * api --help` documents and a positional-verb POST to a child endpoint is not visible in
   * either word's text. Only the run knew.
   */
  runs: boolean[];
}

/**
 * The words of one command, plus the first word carrying an unresolvable expansion.
 *
 * `unquote` is the caller's judgement of a run's CONTENT (for the issue classifier:
 * the path inside a wholly-quoted run, else the inert token for whatever it held), so
 * this file stays a tokenizer with no policy of its own.
 */
export function tokenise(command: string, unquote: QuotedRun): Tokenised {
  const tokens: string[] = [];
  const runs: boolean[] = [];
  let unresolved = -1;
  for (const segment of splitSegments(command)) {
    if (tokens.length > 0) {
      tokens.push(SEPARATOR);
      runs.push(false);
    }
    const { words, firstUnresolved, runGap } = splitWords(segment, unquote);
    for (let k = 0; k < words.length; k++) {
      tokens.push(words[k] ?? "");
      runs.push(runGap[k] === true);
    }
    if (unresolved === -1 && firstUnresolved !== -1) {
      unresolved = tokens.length - words.length + firstUnresolved;
    }
  }
  return { tokens, unresolved, runs };
}

/** The command split on every separator that is neither quoted nor escaped. */
function splitSegments(src: string): string[] {
  const segments: string[] = [];
  let start = 0;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\") i++;
      continue;
    }
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    // A command substitution is its own command: its body carries its own separators
    // and its own quotes, so nothing here may treat them as this command's.
    if (ch === "$" && src[i + 1] === "(") {
      const close = matchParen(src, i + 1);
      if (close !== -1) i = close;
      continue;
    }
    if (ch === "`") {
      const close = src.indexOf("`", i + 1);
      if (close !== -1) i = close;
      continue;
    }
    if (ch === ";" || ch === "&" || ch === "|" || ch === "\n") {
      segments.push(src.slice(start, i));
      start = i + 1;
    }
  }
  segments.push(src.slice(start));
  return segments;
}

/** The index of the `)` closing the `(` at `open`, honouring nested runs. */
function matchParen(src: string, open: number): number {
  let depth = 0;
  let quote: "'" | '"' | null = null;
  for (let i = open; i < src.length; i++) {
    const ch = src[i] ?? "";
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"') i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "$" && src[i + 1] === "(") {
      depth++;
      i++;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** One word's fragments as the shell would join them, and whether any was unreadable. */
interface Fragments {
  text: string;
  hadExpansion: boolean;
  /** Any fragment of this word came out of a quoted run (see `Tokenised.runs`). */
  fromRun: boolean;
}

/**
 * The separator-split command's words, built fragment by fragment.
 *
 * The scan tracks quoting and escapes the way the shell does, so a word assembled
 * here is the word the CLI is handed — which is the only reason `-X PO''ST` and
 * `-X P\OST` can be judged at all.
 */
function splitWords(
  segment: string,
  unquote: QuotedRun,
): { words: string[]; firstUnresolved: number; runGap: boolean[] } {
  const words: string[] = [];
  const runGap: boolean[] = [];
  let firstUnresolved = -1;
  let cur: Fragments = { text: "", hadExpansion: false, fromRun: false };
  let started = false;
  const push = (): void => {
    // `started` records that the scanner is mid-word. A word made ONLY of quoted runs sets
    // it at the run's OPENING quote (below), not by contributing a character: `"a b"` is one
    // empty-quoted-delimited word whose fragments are all run bytes, and a gate that only
    // literal bytes set would drop the whole word here — and with it its run provenance.
    if (!started) return;
    words.push(cur.text);
    runGap.push(cur.fromRun);
    if (cur.hadExpansion && firstUnresolved === -1) firstUnresolved = words.length - 1;
    cur = { text: "", hadExpansion: false, fromRun: false };
    started = false;
  };
  const i = { at: 0 };
  while (i.at < segment.length) {
    const ch = segment[i.at] ?? "";
    if (/\s/.test(ch)) {
      push();
      i.at++;
      continue;
    }
    started = true;
    if (ch === "\\") {
      // A backslash removes the next character's special meaning; the character
      // itself is what the word carries. A trailing backslash keeps its own byte,
      // which is what the raw-bytes fallback does with it too.
      const next = segment[i.at + 1];
      cur.text += next ?? "\\";
      i.at += next === undefined ? 1 : 2;
      continue;
    }
    if (ch === "$" && dollarQuote(segment, i.at)) {
      // `$'…'` / `$"…"`: the run is quoted away, so its content is literal bytes.
      const q = segment[i.at + 1] ?? "'";
      const close = segment.indexOf(q, i.at + 2);
      if (close === -1) return { words, firstUnresolved, runGap };
      addFragment(cur, unquote(segment.slice(i.at + 2, close)), false, true);
      i.at = close + 1;
      continue;
    }
    if (ch === "$" && unresolvedExpansion(segment, i.at)) {
      // `$VAR`, `${…}`, `$(…)` or a backtick: read to the next whitespace outside
      // quotes, so the whole expansion is one fragment of this word.
      const end = expansionEnd(segment, i.at);
      cur.text += segment.slice(i.at, end);
      cur.hadExpansion = true;
      i.at = end;
      continue;
    }
    if (ch === "$") {
      cur.text += ch;
      i.at++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const close = closingRun(segment, i.at, ch);
      // An unterminated run is judged on raw bytes, so no provenance survives the fall-back.
      if (close === -1) return { words: segment.split(/\s+/), firstUnresolved, runGap };
      addFragment(cur, unquote(segment.slice(i.at + 1, close)), false, true);
      i.at = close + 1;
      continue;
    }
    cur.text += ch;
    i.at++;
  }
  push();
  return { words, firstUnresolved, runGap };
}

/**
 * A fragment contributes its content. Only bytes the SHELL was going to write make the
 * word unreadable — a quoted run the door chose to blank (a `--jq` program, a body, an
 * empty `''`) contributes an inert placeholder and leaves the word readable, so quoting
 * a filter in the doctrine's own backlog read cannot mark the whole command unreadable,
 * and `-X PO''ST` keeps the verb its fragments spell.
 */
function addFragment(word: Fragments, content: string, shell: boolean, run: boolean): void {
  if (shell && INERT.has(content)) word.hadExpansion = true;
  // A run whose CONTENT is more than one word for the CLI — a space the shell protected — is
  // the fact the classifier cannot recover from the assembled word, so it is recorded on the
  // word rather than inferred from it: `glab api "/projects/1/issues POST"` reaches the CLI as
  // one argument whose bytes the CLI then reads as a path and a positional verb.
  if (run && !/^[^\s]*$/.test(content)) word.fromRun = true;
  word.text += content;
}

/** The end of a `$VAR` / `${…}` / `$(…)` / `` `…` `` run. */
function expansionEnd(src: string, from: number): number {
  const ch = src[from + 1];
  if (ch === "{") {
    const close = src.indexOf("}", from + 2);
    return close === -1 ? src.length : close + 1;
  }
  if (ch === "(") {
    const close = matchParen(src, from + 1);
    return close === -1 ? src.length : close + 1;
  }
  if (ch === "`") {
    const close = src.indexOf("`", from + 2);
    return close === -1 ? src.length : close + 1;
  }
  let i = from + 1;
  while (i < src.length && !/[\s"']/.test(src[i] ?? "")) i++;
  return i;
}

/** The index of the quote closing the run opened at `open`, honouring `\` inside `"`. */
function closingRun(src: string, open: number, quote: string): number {
  for (let i = open + 1; i < src.length; i++) {
    const ch = src[i] ?? "";
    if (ch === "\\" && quote === '"') i++;
    else if (ch === quote) return i;
  }
  return -1;
}
