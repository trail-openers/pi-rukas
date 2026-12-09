/**
 * bash-argv-tokens — the one tokenizer `bash-issues-rest` reads a shell command
 * through, and the two inert tokens it substitutes for a deleted quoted argument.
 *
 * Why not `stripQuotedSegments`, the stripper every other guard uses: that function
 * DELETES a quoted argument, and the endpoint is precisely the argument that decides
 * the issue-creation verdict. `glab api '/projects/1/issues' -X POST` is what
 * `glab api --help` documents and what an agent pastes; stripped, it arrives as
 * `glab api  -X POST` — a call with no path in it, judged "not an issue endpoint" and
 * run. A token is therefore kept here, not deleted, and a quoted run is judged as
 * what its CONTENT is.
 *
 * Three rules, and each exists because its absence was a bypass:
 *
 *   - a quoted run whose WHOLE content is path material (`WHOLE_QUOTED_PATH` in
 *     `bash-issues-rest.ts`) is unquoted to a bare token, so the endpoint survives
 *     the quotes around it;
 *   - any other quoted run becomes ONE inert token — no path character, no `-`
 *     prefix, no verb. A two-word filler put its own first word in the endpoint
 *     slot, and since the path walk takes the FIRST bare token, an empty `""` sitting
 *     before the endpoint disarmed the whole door;
 *   - a separator inside quotes does not split the command, so a `|` in a `--jq`
 *     program or a commit message stays part of its argument instead of cutting the
 *     segment and taking the CLI name from a fragment.
 *
 * Fail-closed on an unterminated run: a command whose quoting does not parse is
 * judged on its raw bytes, so nothing inside an unbalanced run is excused by quoting
 * it — the same rule and the same reason as `stripQuotedSegments`.
 */

/**
 * The two inert tokens substituted for a quoted run that is not a path, and the only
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

/** A command that carries no quote at all, or one whose quoted run closed. */
const NO_QUOTE = /^[^'"]*$/;
const CLOSED_RUN = /['"][^'"]*['"]/;

/** Does this quoted run's content need the inert treatment, or is it path material? */
export type QuotedRun = (inner: string) => string;

/**
 * The argument list bash would hand the CLI, as the classifier needs it.
 *
 * `unquote` is the caller's judgement of a quoted run's CONTENT (for the issue
 * classifier: the path inside a wholly-quoted path, else the inert token for
 * whatever the run held), so this file stays a tokenizer with no policy of its own —
 * it cannot decide that some text is an endpoint.
 */
export function shellTokens(raw: string, unquote: QuotedRun): string[] {
  // Nothing quoted, or quoting that does not parse: the raw split, which is the
  // fail-closed direction a creation gate wants (see the module header).
  if (NO_QUOTE.test(raw) ? false : !CLOSED_RUN.test(raw)) return raw.split(/\s+/);
  const toks: string[] = [];
  let cur = "";
  let started = false;
  const push = () => {
    if (started) {
      toks.push(cur);
      cur = "";
      started = false;
    }
  };
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (/\s/.test(ch)) {
      push();
      continue;
    }
    if (ch === ";" || ch === "&" || ch === "|" || ch === "\n") {
      push();
      toks.push(SEPARATOR);
      continue;
    }
    if (ch !== "'" && ch !== '"') {
      // `$`, a backtick and a backslash stay in the token exactly as
      // `stripQuotedSegments` keeps them, so an injection vector is never hidden by
      // this view either.
      cur += ch;
      started = true;
      continue;
    }
    const close = raw.indexOf(ch, i + 1);
    if (close === -1) return raw.split(/\s+/); // unterminated → judge the raw bytes
    cur += unquote(raw.slice(i + 1, close));
    started = true;
    i = close;
  }
  push();
  return toks;
}
