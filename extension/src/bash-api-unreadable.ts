/**
 * The one question a word of a forge `api` call is asked before it is believed: does it
 * is believed: does it carry bytes no read of it can vouch for?
 *
 * Both halves of the REST door ask it and must give the same answer — the grammar
 * ("bash-api-argv.ts") before it reads a word as the endpoint or the verb, the flag
 * vocabulary ("bash-api-flags.ts") before it reads a field's name or value. Two copies of
 * the rule is how one arm came to read a word the other refused. An expansion always
 * answers yes. A QUOTE or backslash byte does only on the argv arm, which reaches the
 * CLI through `execFile` and sends those bytes verbatim; the shell arm passes `quoted`
 * false, because its tokenizer has already merged `-X 'GET'` and `-X PO''ST` into the
 * literal word bash builds.
 */

import { INERT } from "./bash-argv-tokens.ts";

/** The bytes a shell would have taken off, had there been one. */
const Q = String.fromCharCode(34);
const SQ = String.fromCharCode(39);
const BT = String.fromCharCode(96);
const BS = String.fromCharCode(92);
const D = String.fromCharCode(36);

/**
 * An expansion no word-level read can resolve: `${…}`, `$(…)`, `$NAME`, or a backtick.
 * The backtick is its own character class — a lone quote or backslash byte is NOT an
 * expansion (that is `ESCAPE_OR_QUOTE`'s business), so a word quoted with the shell's
 * own `$'…'` spelling is judged on its bytes rather than refused outright.
 */
const EXPANSION = /\$\{|\$\(|\$[A-Za-z_]|`[^`]*`/;

/** A byte the shell would have taken off, had there been a shell. */
export const ESCAPE_OR_QUOTE = new RegExp(`[${Q}${SQ}${BS}${BT}]`);

/** A quote byte and an expansion byte in the same word — bytes no read of it can settle. */
export const MIXED_QUOTE = new RegExp(
  `[${Q}${SQ}${BT}][^${Q}${SQ}${BT}]*[${D}${BT}]|[${D}${BT}][^${Q}${SQ}${BT}]*[${Q}${SQ}${BT}]`,
);

/** A word that is nothing but endpoint material inside its quotes. */
const WHOLE_QUOTED_PATH = new RegExp(`^[${Q}${SQ}]([A-Za-z0-9._~%${D}/-]+)[${Q}${SQ}]$`);

/** The endpoint inside a wholly-quoted token, as the argv arm's grammar sees it. */

/**
 * A word that is nothing but endpoint material inside its quotes — the one argv-arm
 * quoted word that IS read: `glab api --help` documents the endpoint quoted, and
 * `execFile` sends the quotes to the CLI, so the shape test decides which quoted words
 * count as a readable endpoint. It sits next to the pattern so the two sites cannot
 * disagree, and the policy half applies the same reading to a quoted path
 * (`pathToken` in `bash-api-policy.ts`).
 */
export function quotedEndpointShape(token: string): string | undefined {
  return WHOLE_QUOTED_PATH.exec(token)?.[1];
}

/**
 * Does this word carry bytes no read of it can vouch for?
 *
 * An expansion always does. A QUOTE or backslash byte does only where the shell never
 * takes them off — the argv arm, which reaches the CLI through `execFile` and sends
 * the bytes verbatim — so `quoted` is true for that arm alone. The shell arm passes
 * false and keeps its existing behaviour exactly: its tokenizer has already merged
 * `-X 'GET'` and `-X PO''ST` into the literal word bash builds, and a quoted `--jq`
 * program or field value is still the readable data it always was.
 *
 * On the argv arm one quoted word is read rather than refused: a wholly-quoted
 * ENDPOINT, which is what `glab api --help` documents and what the policy half judges
 * through `pathToken`. A wholly-quoted VERB is no such thing — `execFile` sends the
 * quotes and the CLI receives them — so it stays unreadable, fail closed.
 *
 * On the shell arm one shape is still refused: a word that MIXES a quote with an
 * expansion. The dollar test needs a name character after the dollar and a quote is
 * not one, so a mixed word is caught by this rule instead.
 */
export function unreadable(t: string, quoted = false): boolean {
  if (INERT.has(t) || EXPANSION.test(t)) return true;
  return quoted
    ? ESCAPE_OR_QUOTE.test(t) && quotedEndpointShape(t) === undefined
    : MIXED_QUOTE.test(t);
}
