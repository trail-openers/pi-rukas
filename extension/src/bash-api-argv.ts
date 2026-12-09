/**
 * bash-api-argv — the argv GRAMMAR of a forge `api` call: which word is the
 * program, which is the subcommand, and what the remaining words say about the
 * HTTP method, the body and the endpoint.
 *
 * This is the half of the REST classifier that reads a token list the way the CLI
 * would. The other half (`bash-issues-rest.ts`) decides POLICY — which endpoint
 * shape files an issue and what a method means for a creation gate. The seam is
 * drawn there because the two change for different reasons: the grammar tracks what
 * `gh api` / `glab api` accept (their flags, their wrappers, their quoting), while
 * the policy tracks what this harness refuses to let an agent file.
 *
 * The wrapper rule is REUSED, not re-decided. `unwrap` (`bash-destructive-write.ts`)
 * is the repo's owner of "which words of this argv are the command", and
 * `commandWord` (`public-hygiene-prefix.ts`) is the owner of "a path-prefixed
 * program is the same program" — both were written after their own guards missed a
 * publish or a remover standing behind `sudo`/`env`/`watch`/`xargs`. A third list of
 * wrappers is how the REST door came to be invisible to `sudo glab api …`: the door
 * asks the two owners instead.
 *
 * The interpreter rule is REUSED too: the same word/code-letter tables the forge read
 * guard trusts (`child-forge-read-programs.ts`) decide which programs run an operand
 * as a command line. A door that judged only the interpreter itself never saw the
 * forge call written inside its argument.
 */

import path from "node:path";
import type { ForgeCli } from "./bash-api-policy.ts";
import { argvSegments, pushSegment, quoteWord } from "./bash-api-segments.ts";
import { INERT, type QuotedRun } from "./bash-argv-tokens.ts";
export {
  argvSegments,
  commandSegments,
  quotedRawSegments,
  tokenisedSegments,
} from "./bash-api-segments.ts";

export type { ForgeCli } from "./bash-api-policy.ts";

/**
 * Flags whose operand is always a value in its own token, never the endpoint.
 * Anything not listed here is treated as a switch, so `--paginate issues` still
 * reads `issues` as the path.
 *
 * The list is the union of what the two CLIs implement for `api`: gh's body flags,
 * jq/cache/host/output selectors and `-R`/`--repo`; glab's `-f`/`-F`/`--field` and
 * `--host`. A flag is listed only where the operand genuinely occupies its own word
 * — `--silent` is NOT listed because `gh api --silent` is a switch, and treating it
 * as a value flag would eat the endpoint.
 */
const VALUE_FLAGS = new Set([
  "--method",
  "-x",
  "-f",
  "-F",
  "--field",
  "--raw-field",
  "--input",
  "--jq",
  "--cache",
  "--hostname",
  "--output",
  "--repo",
  "-R",
  "--host",
]);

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
function unreadable(t: string, quoted = false): boolean {
  if (INERT.has(t) || EXPANSION.test(t)) return true;
  return quoted
    ? ESCAPE_OR_QUOTE.test(t) && quotedEndpointShape(t) === undefined
    : MIXED_QUOTE.test(t);
}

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
const ESCAPE_OR_QUOTE = new RegExp(`[${Q}${SQ}${BS}${BT}]`);

/** A quote byte and an expansion byte in the same word — bytes no read of it can settle. */
const MIXED_QUOTE = new RegExp(
  `[${Q}${SQ}${BT}][^${Q}${SQ}${BT}]*[${D}${BT}]|[${D}${BT}][^${Q}${SQ}${BT}]*[${Q}${SQ}${BT}]`,
);

/** A word that is nothing but endpoint material inside its quotes. */
const WHOLE_QUOTED_PATH = new RegExp(`^[${Q}${SQ}]([A-Za-z0-9._~%${D}/-]+)[${Q}${SQ}]$`);

/**
 * The endpoint inside a wholly-quoted token, as the argv arm's grammar sees it.
 *
 * The same shape test the policy half applies to a quoted path (`pathToken` in
 * `bash-issues-rest.ts`), kept next to the pattern so the two sites cannot disagree
 * about which quoted words count as a readable endpoint.
 */
function quotedEndpointShape(token: string): string | undefined {
  return WHOLE_QUOTED_PATH.exec(token)?.[1];
}

/** What an `api` call's argv says about itself. */
export interface ApiCall {
  endpoint?: string;
  method?: string;
  hasBody: boolean;
  /** The verb, method or method-operand position carried an unreadable expansion. */
  unresolved: boolean;
  /**
   * A DECISIVE word carries bytes the tokenizer blanked to an inert placeholder.
   *
   * `unresolved` answers "did a shell expansion sit where the verb or the path belongs";
   * this answers the same question for the other blanked shape — a QUOTED RUN the door
   * chose to blank because its content is neither a path nor a literal word (a verb glued
   * behind the endpoint, a whole endpoint quoted together with its flags or a child
   * endpoint, a separator inside somebody's run). The run's bytes are gone from the word
   * by the time the walk reads it, so the tail test matches nothing and a read verdict
   * would be a guess about bytes the door itself erased — while the word still sits where
   * the CLI reads the verb: the endpoint, a positional verb, a method operand, a field
   * word. The caller holds the call instead of reading `…/issues∆` as a path no rule
   * names. A placeholder the walk passed over as DATA (a `--jq` program, a `--cache`,
   * `--header` or `--hostname` operand) never sets it, which is what keeps the doctrine's
   * own reads with a quoted filter open.
   */
  inertDecisive: boolean;
}

/** A segment of a command line, already unwrapped to its program and arguments. */
export interface Segment {
  /** The program word with its directory removed (`/usr/local/bin/glab` → `glab`). */
  program: string;
  /** The words after the program (global flags included), empty when none remain. */
  args: string[];
  /** -1 when every word is literal; else the index into `args` of the first unreadable word. */
  unresolved: number;
}

/** The forge CLI, subcommand and `api` arguments of one segment, or undefined. */
export interface ForgeApi {
  cli: ForgeCli;
  sub: string;
  argv: string[];
  unresolved: boolean;
  /** True when the word this call's VERB lands on is a blanked quoted run. */
  inertVerb: boolean;
  /**
   * True when the endpoint word is a quoted run whose content is more than one word, which
   * the tokenizer read as a path (`glab api "/projects/1/issues/7/move"`). `glab api` reads
   * the word after a path as its POSITIONAL verb, so the CLI is being pointed at a child
   * endpoint of an existing issue — a POST to which files one. The door must keep a quoted
   * PATH (`glab api '/projects/1/issues'`, what `glab api --help` documents), so the word
   * carries no mark; the whitespace inside it is the only fact that separates the two.
   */
  /**
   * True when the word this call's ENDPOINT lands on is unreadable BYTES rather than a
   * path: a token that carries a quote or backslash byte and is not wholly one quoted
   * path (`/projects/1/issues" POST"`, `'"/projects/1/issues -X POST"'`).
   *
   * `execFile` hands the CLI those bytes verbatim, so the endpoint the request will be
   * sent to is not the word the classifier can read — and it is not blanked either, so
   * nothing else in the call says "this word was never read". The caller's fail-closed arm
   * refuses the call when its other words still name an issues collection.
   */
  unreadableEndpoint: boolean;
  /** True for the argv arm, where a quote byte is a byte the CLI itself receives. */
  quoted: boolean;
}

/**
 * The forge CLI, subcommand and `api` arguments of one segment, or undefined when
 * the segment is not a forge CLI call.
 *
 * The program arrives path-stripped (`commandWord`) and is compared case-folded, so
 * `/usr/local/bin/Glab API …` is the same call as `glab api …`.
 *
 * `quoted` is the argv arm's mark (see `unreadable`): the shell arm never passes it,
 * so its behaviour is byte-for-byte what it was before the argv arm existed.
 */
export function forgeSubcommand(segment: Segment, quoted = false): ForgeApi | undefined {
  // The program is what the shell EXECUTES, so it must be a word and not the bytes bash
  // was going to write there: an expansion in the program position is the same call
  // with its binary hidden. A view whose program is unreadable reads no `api` call, and
  // the caller's program arm refuses that shape rather than excusing it.
  if (unreadable(segment.program, quoted)) return undefined;
  const cliTok = segment.program.toLowerCase();
  if (cliTok !== "gh" && cliTok !== "glab") return undefined;
  const cli: ForgeCli = cliTok;
  const tokens = segment.args;
  // Both CLIs spell the subcommand before their `api` arguments (`gh [-R o/r] api
  // <path>`, `glab [-h HOST] api <path> [-X POST]`), and gh's own body flags (`-f`,
  // `-F`, `--field`) are only ever arguments of `api` — never global options. So the
  // subcommand is the first non-option word, where an option that takes its value in
  // the NEXT word also takes that word: `gh -R trail-openers/pi-rukas api o/r/issues`
  // names `api`, not the repository. Skipping only the flag word made the repo the
  // subcommand and the whole call read as something that was not `api` at all.
  let i = 0;
  while (i < tokens.length) {
    const w = tokens[i] ?? "";
    if (!w.startsWith("-")) break;
    // A `--flag=value` carries its own value and consumes nothing; a flag at the end of
    // the argv consumes nothing either, and the scan stops rather than running off.
    i += takesOperand(w) && (tokens[i + 1] ?? "").length > 0 ? 2 : 1;
  }
  const sub = tokens[i] ?? "";
  if (sub === "") return undefined;
  const rest = tokens.slice(i + 1);
  const decisive = decisiveWordUnreadable(sub, rest, quoted);
  return {
    cli,
    sub,
    argv: rest,
    // The endpoint word, from the same walk: the first non-option word that is not a bare
    // verb. On the argv arm a quote byte there is a byte the CLI receives, so a word that
    // carries one and is not wholly a quoted path states no endpoint this session read.
    unreadableEndpoint: decisive.unreadableEndpoint,
    // Only the words the verdict READS have to be readable: the subcommand (it settles
    // whether this is an `api` call at all), the endpoint, and the verb — a positional
    // verb word or a method flag's operand. A quoted `--jq` program, a field value or a
    // commit message is unreadable data the verdict never reads, so it must not mark the
    // call: that is how a plain doctrine read with a jq filter stays open.
    // `segment.unresolved` is the tokenizer's own report and is deliberately NOT
    // consulted here — it names the first unreadable word anywhere in the segment, which
    // would let a quoted `--jq` program in the doctrine's own backlog read block a GET.
    // `parseApiCall` records the same condition from inside its walk.
    unresolved: decisive.unreadable,
    inertVerb: decisive.inert,
    quoted,
  };
}

/** What the word-level walk of one `api` call reports about the words it READS. */
export interface DecisiveWords {
  /** An expansion sat in a decisive position. */
  unreadable: boolean;
  /** A blanked quoted run sat in a decisive position (see `ApiCall.inertDecisive`). */
  inert: boolean;
  /** The endpoint word carries quote/escape bytes and is not wholly a quoted path. */
  unreadableEndpoint: boolean;
}

/**
 * Is the subcommand, or the word the walk would take as the endpoint, unreadable — and is
 * either of them a blanked quoted run?
 *
 * Mirrors `parseApiCall`'s own walk: the first non-option word that is not a bare HTTP
 * verb is the endpoint, and that is the word whose bytes matter. The walk also runs the
 * raw view, whose words are the command's own bytes with the quotes taken off — which is
 * the only place the glued shape is visible at all (`/projects/1/issues POST`), and the
 * reason the two answers travel together here instead of being asked twice.
 */
export function decisiveWordUnreadable(
  sub: string,
  rest: readonly string[],
  quoted: boolean,
): DecisiveWords {
  let inert = false;
  // The endpoint word's own report, filled in when the walk below stops on it.
  let unreadableEndpoint = false;
  if (hasInertPlaceholder(sub)) inert = true;
  else if (unreadable(sub, quoted)) return { unreadable: true, inert, unreadableEndpoint };
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i] ?? "";
    if (t === "") continue;
    // The method flag's operand, a field flag's value, and the endpoint are the
    // positions whose bytes decide the verdict, so an unreadable word in any of them
    // marks the call. A quoted `--jq` program is neither: it falls to the next loop
    // step as an ordinary flag, and the call stays judged on the words it states.
    if (methodFlagOf(t) !== undefined || isBodyFlag(t)) {
      const nxt = rest[i + 1] ?? "";
      if (hasInertPlaceholder(nxt)) inert = true;
      else if (unreadable(nxt, quoted)) return { unreadable: true, inert, unreadableEndpoint };
      continue;
    }
    // A flag the walk skips entirely (a `--jq` switch, whatever its operand is) can
    // never become the verb, so its operand is not decisive either.
    if (t.startsWith("-")) {
      if (takesOperand(t) && unreadable(rest[i + 1] ?? "", quoted)) {
        return { unreadable: true, inert, unreadableEndpoint };
      }
      continue;
    }
    if (bareVerb(t) !== undefined) continue;
    // The endpoint position. The walk stops here, so this is the word the CLI is pointed
    // at, and on the argv arm a quote byte in it is a byte the request carries.
    unreadableEndpoint = quoted && ESCAPE_OR_QUOTE.test(t) && quotedEndpointShape(t) === undefined;
    return {
      unreadable: unreadable(t, quoted),
      inert: hasInertPlaceholder(t),
      unreadableEndpoint,
    };
  }
  return { unreadable: false, inert, unreadableEndpoint };
}

/**
 * Does this word carry bytes the tokenizer blanked to an inert placeholder?
 *
 * The placeholder is not a value and not text from the command: it marks a quoted run the
 * door refused to read because its content was neither REST path material nor a literal
 * word. Wherever the classifier is about to act on the word that carries one, the bytes it
 * would act on are the bytes the door blanked — so the question "what does this word say"
 * has no answer, and the answer `nothing, so it is not a write` is the wrong one.
 */
export function hasInertPlaceholder(word: string): boolean {
  for (const c of word) {
    if (c === "\u2205" || c === "\u2206") return true;
  }
  return false;
}

/** Could this token be a flag's operand — i.e. is it a real word, not another flag? */
function isOperand(next: string | undefined, quoted = false): boolean {
  return (
    next !== undefined &&
    next !== "" &&
    !next.startsWith("-") &&
    !INERT.has(next) &&
    !(quoted && ESCAPE_OR_QUOTE.test(next))
  );
}

/** Does this flag carry its value inline (`--method=POST`)? */
function carriesOwnValue(t: string): boolean {
  return t.includes("=");
}

/** Does this flag take its value in the NEXT token (`--method POST`, not `--method=POST`)? */
export function takesOperand(t: string): boolean {
  if (carriesOwnValue(t)) return false;
  return VALUE_FLAGS.has((t.split("=")[0] ?? "").toLowerCase());
}

/** The method a `-X`/`--method` token states, and how many tokens it spans. */
export interface Method {
  method?: string;
  span: number;
}

/**
 * Read a method token in all three spellings. The original classifier read only the
 * split form (`-X POST`), so `-XPOST` and `--method=POST` stated nothing to it and
 * the call went out as the POST it was.
 */
export function methodOf(flag: string, token: string, next: string | undefined): Method {
  const eq = token.indexOf("=");
  if (eq !== -1) return { method: token.slice(eq + 1).toLowerCase(), span: 1 };
  // `-XPOST`: only the short form joins its value, so a token longer than the flag
  // itself carries that value; a bare flag takes the next token.
  if (token.length > flag.length) {
    return { method: token.slice(flag.length).toLowerCase(), span: 1 };
  }
  if (next === undefined) return { span: 1 };
  return { method: next.toLowerCase(), span: 2 };
}

/**
 * The method flag a token spells, in any case. `-x`/`-X` and `--method` are the same
 * flag to both CLIs (`gh api -x POST` posts, `glab api --method POST` posts), and an
 * option name is never case-folded by an agent that typed it from a doc — so the
 * match is case-insensitive and the value is lower-cased before it is compared.
 */
export function methodFlagOf(t: string): string | undefined {
  const head = (t.split("=")[0] ?? "").toLowerCase();
  if (head === "--method") return "--method";
  if (/^-x[a-z]*$/.test(head)) return "-x";
  return undefined;
}

/**
 * The body flags the two CLIs implement, read from their own help: gh's
 * `-f`/`--raw-field`, `-F`/`--field` and `--input`; glab's `-f`/`--raw-field`,
 * `-F`/`--field`, `--input` and `--form`. Every one of them puts a body on the wire —
 * both CLIs' help says a parameter flips the default method to POST — so a body flag
 * states a WRITE wherever it appears, which is the safe direction for a creation gate.
 *
 * Neither CLI has a `-d`/`--data`/`--data-raw`, and neither has a short host flag
 * (`--hostname` on gh and `--hostname` on glab are long-only, and `-h` is help on
 * both), so neither joins this vocabulary or `VALUE_FLAGS`.
 */
export function isBodyFlag(t: string): boolean {
  const head = (t.split("=")[0] ?? "").toLowerCase();
  return (
    head === "-f" ||
    head === "-F" ||
    head === "--field" ||
    head === "--raw-field" ||
    head === "--input" ||
    head === "--form"
  );
}

/**
 * Does this field flag, with the word after it, carry a VALUE?
 *
 * `-f title=x`, `-F body=y`, `--input body.json` and their `=` forms carry one; a
 * bare `-f`/`--field` followed by nothing states nothing on its own. A value-less
 * `-f title=` STILL carries its `=` and so still states a body — gh posts an issue
 * with a blank title, and excusing the empty spelling was a one-token bypass of the
 * whole door.
 */
function bodyOperand(flag: string, next: string | undefined, quoted: boolean): boolean {
  if (flag.includes("=")) return true;
  return next !== undefined && !next.startsWith("-") && !unreadable(next, quoted);
}

/**
 * Does this field flag spell a field, or the NAME of one, in bytes this session cannot
 * read? `-f $FIELD=x`, `-f title=$TITLE`, `-f $SPEC open` and `--field $SPEC` do;
 * `-f state=open` — the doctrine's backlog filter — does not, and stays unmarked.
 */
function unreadableField(flag: string, next: string | undefined, quoted: boolean): boolean {
  if (unreadable(flag, quoted)) return true;
  if (flag.includes("=")) return unreadable(flag.slice(0, flag.indexOf("=")), quoted);
  return next !== undefined && !next.startsWith("-") && unreadable(next, quoted);
}

/** A bare token that states an HTTP verb, or undefined. */
export function bareVerb(t: string): string | undefined {
  const lower = t.toLowerCase();
  return HTTP_VERBS.has(lower) ? lower : undefined;
}

const HTTP_VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

/** A verb that cannot create anything. */
export function isReadOnlyVerb(method: string): boolean {
  return method === "get" || method === "head" || method === "options";
}

/**
 * Partition an `api` call's argv into the endpoint it names, the method it states
 * and whether it carries a body.
 *
 * Flags may precede or follow the path and some take their value in a separate
 * token, so a positional read of `argv[0]` is precisely what let
 * `glab api -X POST 1/issues` through: there the path is the third token.
 *
 * A token that spells an HTTP verb is never the endpoint. `glab api` takes its
 * method POSITIONALLY — `glab api /projects/1/issues POST -f title=x` is how the
 * CLI's own help shows a verb call — and a walk that took the first bare token as
 * the path read that call as `…/issues POST`: a path no rule matched, so the
 * creation went out. The verb reads as the method instead, wherever it sits.
 *
 * A value flag NEVER swallows a neighbouring flag: the operand is consumed only when
 * the next word is not itself an option, so `-X` before `-f` states no method and
 * `-f` before `-X` still states a body. The alternative let an agent hide a method
 * flag behind the operand position of the flag in front of it.
 *
 * `quoted` is the argv arm's mark (see `unreadable`): the shell arm never passes it.
 */
export function parseApiCall(argv: string[], quoted = false): ApiCall {
  let method: string | undefined;
  let hasBody = false;
  let endpoint: string | undefined;
  // An unreadable word in the verb or endpoint position. It is a REFUSAL only for a
  // call that names an issue endpoint, which is the caller's `verdict` to decide —
  // that ordering is what keeps a quoted `--jq` program from blocking a read.
  let unresolved = false;
  // The endpoint, a positional verb, a method operand or a field word carried a blanked
  // quoted run. Separate from `unresolved`, which an expansion in a decisive position also
  // sets: the two blanked shapes reach the caller together but answer different questions,
  // and only this one can be set by a word the walk treats as readable (`…/issues∆` is a
  // word the walk reads as a path) while an expansion in a VALUE flag's operand is a
  // placeholder nobody reads and marks nothing.
  let inertDecisive = false;
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i] ?? "";
    if (t === "") continue;

    if (!t.startsWith("-")) {
      // A blanked run in the verb or endpoint position decides the call without saying
      // anything about it, which is the shape the glued run leaves behind. It marks and
      // claims nothing else: no method, no endpoint, no body.
      if (hasInertPlaceholder(t)) {
        inertDecisive = true;
        continue;
      }
      // The VERB and the ENDPOINT are the two positions an expansion can rewrite.
      // An unreadable word in either is refused outright — the bytes that settle the
      // verdict are not in the command text, and the classifier does not get to
      // guess them (which also rules out reading a `$VARIABLE` as "not a verb").
      // Everywhere else (`--jq '…'`, a commit message, a field value) an unreadable
      // word is data the verdict never reads, so it cannot make a read a write.
      if (unreadable(t, quoted)) {
        unresolved = true;
        continue;
      }
      // The two quote shapes a word can carry in the executor's list, kept apart.
      // A word that MIXES a quote with an expansion byte (`$'repos/o/r/issues'`) is
      // unreadable outright — the dollar test above needs a name character after the
      // dollar, and a quote is not one, so the mixed shape is caught here. A word that
      // is nothing but a quoted PATH (`quotedEndpointShape`) is the endpoint an agent
      // pasted, and is read. `ESCAPE_OR_QUOTE` alone cannot make that distinction,
      // because a whole-quoted path carries a quote byte too.
      if (
        quoted &&
        (MIXED_QUOTE.test(t) || (ESCAPE_OR_QUOTE.test(t) && quotedEndpointShape(t) === undefined))
      ) {
        // A verb or endpoint the CLI will receive with its quotes or its escape byte on:
        // unreadable, and never read as the word its inner text happens to spell.
        unresolved = true;
        continue;
      }
      const verb = bareVerb(t);
      if (verb !== undefined) {
        method = verb;
        continue;
      }
      // A quoted ENDPOINT keeps its quotes in the WORD, not in this walk's view of it:
      // `execFile` hands the CLI `'/projects/1/issues'` with the quotes intact, so the
      // endpoint to match is what `quotedEndpointShape` sees inside them. Without this
      // the token is neither a verb nor a path the tail test names, and the call walks
      // out as a call with no endpoint at all.
      endpoint ??= quoted && ESCAPE_OR_QUOTE.test(t) ? (quotedEndpointShape(t) ?? t) : t;
      continue;
    }
    if (unreadable(t, quoted)) {
      // An unreadable FLAG word is not data the verdict reads and is not a verb
      // either: it is skipped without marking the call. A blanked run in the flag
      // position is the one exception — a body flag whose OWN word is a run nobody read
      // (`…issues" --input body.json"` leaves `-f` beside a blanked word holding the
      // field) is a write the door cannot read, and a flag is never a path, so it marks
      // the call without claiming a verb. A blanked run that is merely a value flag's
      // OPERAND (a `--jq` program, a `--cache`) is data and marks nothing: the loop below
      // consumes it as the operand and never asks this question of it.
      if (hasInertPlaceholder(t) && isBodyFlag(t)) inertDecisive = true;
      continue;
    }
    const flag = methodFlagOf(t);
    if (flag !== undefined) {
      const nxt = argv[i + 1];
      // A blanked run as the method operand is the verb glued inside somebody's quotes
      // (`…issues" -X POST"` leaves `-X` beside a word nobody can read): the CLI receives
      // those bytes, so no method is set and the call is marked. A method operand that
      // carries quote bytes without being wholly one quoted word (`-X '"POST"'` on the argv
      // arm) is the same shape by other bytes — `execFile` sends the quotes and the CLI
      // receives `-X "POST"`, which is no verb — so it marks too, and no method is set.
      if (
        nxt !== undefined &&
        !nxt.startsWith("-") &&
        (hasInertPlaceholder(nxt) || (quoted && ESCAPE_OR_QUOTE.test(nxt)))
      ) {
        inertDecisive = true;
        i += 1;
        continue;
      }
      // An unreadable operand states no method: the CLI gets whatever the variable held,
      // and a call whose verb a `$VARIABLE` decides is not a read the door can vouch
      // for. It marks the call and sets NO method, so no view reads it as the GET its
      // own text never stated.
      if (nxt !== undefined && !nxt.startsWith("-") && unreadable(nxt, quoted)) {
        unresolved = true;
        i += 1;
        continue;
      }
      if (nxt === undefined || nxt === "") {
        // The flag is the LAST word the executor was handed, so nothing in this argv
        // states the verb: the CLI falls back to its own default, and a default nobody
        // typed is not a read a creation gate can vouch for. Marked like an unreadable
        // operand — the caller refuses once the call names an issue endpoint — and no
        // method is set, so no view reads the call as the GET its text never stated.
        unresolved = true;
        continue;
      }
      const m = methodOf(flag, t, isOperand(nxt, quoted) ? nxt : undefined);
      if (m.method !== undefined) method = m.method;
      i += m.span - 1;
      continue;
    }
    if (isBodyFlag(t)) {
      // A field flag states a body — but only a flag that CARRIES one counts. gh's
      // backlog reads are `-f state=open -f per_page=30`: those are query parameters
      // gh appends to a GET, not the issue's fields, and gh only switches itself to
      // POST once a value-bearing field is present. A value-less field (`-f title=`)
      // still states a body: gh posts an issue with a blank title, so excusing the
      // empty spelling was a one-token bypass of the whole door.
      // `hasBody` is a monotone flag: once any word states a body, no later word can
      // take it back. `||`, not `=` — an overwrite made the LAST field flag decide a
      // call that several of them described.
      if (bodyOperand(t, argv[i + 1], quoted)) hasBody = true;
      // A field flag whose OWN word is a blanked run (`…issues" --input body.json"` leaves
      // `-f` beside a word whose bytes held the field) states a write nobody read, and a
      // flag is never a path: it marks the call without claiming a verb. The OPERAND of a
      // value flag is not asked this question — a `--jq` or `--cache` operand is data, and
      // the loop below consumes it before it can reach a decisive position.
      if (hasInertPlaceholder(t)) inertDecisive = true;
      // A field whose NAME or VALUE the shell was going to write is decisive: the walk
      // marks it, and the caller refuses once the call names the collection.
      if (unreadableField(t, argv[i + 1], quoted)) unresolved = true;
    }
    // Consume the operand of every flag that takes its value in the NEXT word, blanked or
    // not: a value flag's operand is data (`--jq '.[] | .title'`), and the walk must never
    // read it as the endpoint or the verb — which is what keeps the doctrine's backlog read
    // with a quoted filter a read. The blanked run still decides the verdict where it was
    // DECISIVE: `decisiveWordUnreadable` reads the same walk and reports the run sitting on
    // a field word, a method operand or the endpoint, and the caller holds that call.
    if (takesOperand(t)) {
      if (isOperand(argv[i + 1], quoted)) i += 1;
      else if (hasInertPlaceholder(argv[i + 1] ?? "")) i += 1;
    }
  }
  return { endpoint, method, hasBody, unresolved, inertDecisive };
}

/** A word that can only have come out of a quoted run: it holds whitespace. */
/** A word that holds more than one word for the CLI, which only a quoted run can produce. */
/** The basename of a program word — the argv arm's dedup comparison runs on this. */
export function programName(word: string): string {
  return path.basename(word);
}
