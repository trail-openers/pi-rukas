/**
 * bash-api-flags — the option VOCABULARY a forge "api" call is read with: which words
 * take their value in the next token, which spell the HTTP method (in every spelling the
 * CLIs accept), which put a body on the wire, and which bare word is an HTTP verb.
 *
 * This is the CLI's surface, not this harness's policy. The tables are the union of what
 * "gh api" and "glab api" implement, so they change when a CLI gains or renames a flag;
 * the walk that consumes them ("bash-api-argv.ts" "parseApiCall") changes when a spelling
 * of the endpoint or the method is missed. Keeping the tables together is what stops a
 * new flag being added to one of them and missed in the others.
 */

import { ESCAPE_OR_QUOTE, unreadable } from "./bash-api-unreadable.ts";
import { INERT } from "./bash-argv-tokens.ts";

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
  "--header",
  "--output",
  "--repo",
  "-R",
  "--host",
]);

/** Does this flag carry its value inline (`--method=POST`)? */
function carriesOwnValue(t: string): boolean {
  return t.includes("=");
}

/** Does this flag take its value in the NEXT token (`--method POST`, not `--method=POST`)? */
export function takesOperand(t: string): boolean {
  if (carriesOwnValue(t)) return false;
  return VALUE_FLAGS.has((t.split("=")[0] ?? "").toLowerCase());
}

/** Could this token be a flag's operand — i.e. is it a real word, not another flag? */
export function isOperand(next: string | undefined, quoted = false): boolean {
  return (
    next !== undefined &&
    next !== "" &&
    !next.startsWith("-") &&
    !INERT.has(next) &&
    !(quoted && ESCAPE_OR_QUOTE.test(next))
  );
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
export function bodyOperand(flag: string, next: string | undefined, quoted: boolean): boolean {
  if (flag.includes("=")) return true;
  return next !== undefined && !next.startsWith("-") && !unreadable(next, quoted);
}

/**
 * Does this field flag spell a field, or the NAME of one, in bytes this session cannot
 * read? `-f $FIELD=x`, `-f title=$TITLE`, `-f $SPEC open` and `--field $SPEC` do;
 * `-f state=open` — the doctrine's backlog filter — does not, and stays unmarked.
 */
export function unreadableField(flag: string, next: string | undefined, quoted: boolean): boolean {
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
