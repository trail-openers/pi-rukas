/**
 * merge-command-raw — the rules of the command-word classifier that can only be
 * read OFF THE RAW segment text, split out of `merge-command-word.ts` (which the
 * 500-line cap bounds): a lexer's quote removal destroys exactly the evidence these
 * rules consult, so they take the segment as bash saw it.
 *
 * Two questions, both about quoting:
 *
 *   1. `rawSegments` — the raw text of each simple command, aligned index-for-index
 *      with `simpleCommands`' word lists. It splits on the same unquoted separators
 *      (`;`, `|`, `&`, newline, `(`, `)`) but WITHOUT quote removal and without
 *      opening `$(…)`: every other unreadable shape (a `$`, a backtick, an unbalanced
 *      quote, a brace group, a comment) `unreadableShape` and
 *      `hasQuotedCommandWord` already refused, so what is left to ask here is
 *      whether a word was spelled with a quote. Splitting on a character INSIDE a
 *      quote would cut a prose word in half and call half of it a command word,
 *      which is why the quotes are tracked rather than ignored.
 *
 *   2. `wrapperDenies` — whether the segment's WRAPPER runs one of its own
 *      arguments, or hides a quoted word the guard never judged. A wrapper's name is
 *      what bash execs, and the words after it are its private protocol: `nohup CMD`
 *      execs `CMD`, `watch CMD` re-runs it, so a quoted word after one is exactly
 *      such an argument (`nohup 'gh pr merge 17 --squash'` runs the merge, and base
 *      held it). For the transparent wrappers (`env`, `sudo`, `timeout`, …) the
 *      payload's OWN command word is what bash execs, and `unwrap` has already
 *      skipped the words in between — a quoted one is a word the guard never read,
 *      which is R5's rule applied one word further out than the head.
 */

/**
 * The wrappers whose OWN name bash execs, and which run one of their OWN arguments
 * as a program: `nohup CMD …` execs `CMD` (nohup's whole job is an `execvp` of its
 * argv), `watch CMD` runs its argument as a command line on every repeat, `script`
 * runs a shell over its argument, `setsid` and `parallel` launch what they are
 * given. A quoted word after one of these is exactly such an argument, and the
 * lexer's quote removal hides that fact from the word list, so the RAW segment is
 * the only text that still shows it: `nohup 'gh pr merge 17 --squash'` runs the
 * merge, and base held it.
 */
const RUNS_A_QUOTED_WORD = new Set(["nohup", "watch", "script", "setsid", "parallel"]);

/**
 * The wrappers whose payload's OWN command word is what bash execs. `unwrap` sees
 * through these, so a word quoted to the WRAPPER is a word the guard has not read
 * (`env 'gh' pr merge 1`, `sudo "gh" pr merge 1`): the segment is simply not proved
 * inert, which is R5's rule applied one word further out than the head.
 */
const TRANSPARENT_WRAPPERS = new Set([
  "env",
  "command",
  "builtin",
  "exec",
  "sudo",
  "doas",
  "timeout",
  "gtimeout",
  "nice",
  "ionice",
  "stdbuf",
  "time",
  "caffeinate",
]);

/** The first word of a raw segment that is not a `VAR=value` prefix. */
function rawHead(toks: readonly string[]): string {
  for (const w of toks) if (!/^[A-Za-z_]\w*=/.test(w)) return w;
  return "";
}

/**
 * The raw text of each simple command, split on the SAME unquoted separators
 * `simpleCommands` splits on (`;`, `|`, `&`, newline, `(`, `)`) — but WITHOUT its
 * quote removal, and without opening `$(…)`: the caller only asks whether a word
 * was spelled with a quote, and every other unreadable shape (a `$`, a backtick,
 * an unbalanced quote, a brace group, a comment) `unreadableShape` and
 * `hasQuotedCommandWord` already refused before this ran. Splitting on a character
 * INSIDE a quote would cut a prose word in half and call half of it a command word,
 * which is why the quotes are tracked rather than ignored.
 */
export function rawSegments(src: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | undefined;
  const flush = (): void => {
    if (cur.trim() !== "") out.push(cur);
    cur = "";
  };
  for (const ch of src) {
    if (quote !== undefined) {
      cur += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&" || ch === "\n" || ch === "(" || ch === ")") {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return out;
}

/**
 * The quote SPANS of one raw segment — the text inside each `'…'` or `"…"`, in
 * order, with the quote characters removed. Bash's quote removal hides both the
 * quotes and the spaces they protected, so this is the only text that still shows
 * which words were one quoted token and how many spaces each carried.
 */
function quotedSpans(rawSegment: string): string[] {
  const out: string[] = [];
  let quote: string | undefined;
  let body = "";
  for (const ch of rawSegment) {
    if (quote !== undefined) {
      if (ch === quote) {
        out.push(body);
        body = "";
        quote = undefined;
      } else body += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      body = "";
    }
  }
  return out;
}

/**
 * Whether a word of a raw segment was spelled with a quote AND carries a space
 * INSIDE that quote — the shape a launcher or a runner takes as the command line
 * (`ssh host 'gh pr merge 1'`, `bash -i "gh pr merge 17"`).
 *
 * It is read off the RAW text because the lexer performs bash's quote removal: the
 * word list cannot say which word was quoted. A quoted single word (`vipune add
 * "the ssh host ran the merge guard"`) is ordinary prose and must stay released,
 * which is why the spaces are counted per QUOTE SPAN and never over the segment's
 * whitespace-separated tokens — one quoted prose word splits into tokens like
 * `"run`, `gh`, `merge 12 once`, and a token that merely happens to hold a space
 * would make every prose write look like a hand-off.
 */
export function rawQuotedPayload(rawSegment: string): boolean {
  return quotedSpans(rawSegment).some((s) => /[ \t]/.test(s));
}

/**
 * Whether a wrapper word makes its segment unprovable or runs one of its own
 * arguments, judged on the RAW segment text — the lexer removes the quotes that
 * mark a word as the wrapper's argument, so this is the one place that can still
 * see them (#2390 fix wave).
 */
export function wrapperDenies(rawSegment: string): boolean {
  const toks = rawSegment
    .trim()
    .split(/\s+/)
    .filter((w) => w !== "");
  const head = rawHead(toks);
  const name = (head.split("/").pop() ?? "").toLowerCase();
  if (name === "") return false;
  if (RUNS_A_QUOTED_WORD.has(name) || TRANSPARENT_WRAPPERS.has(name)) {
    // Any word after the wrapper that was spelled with a quote could be the
    // program it execs (a runner) or a word the guard never judged (a transparent
    // wrapper); either way the segment is not proved inert.
    return toks.some((w) => /^["']/.test(w) || /^\\/.test(w));
  }
  return false;
}
