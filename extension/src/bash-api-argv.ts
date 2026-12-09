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
 * The interpreter rule is REUSED too: `firstForgeReadInInlineCode`
 * (`child-forge-read-programs.ts`) owns which programs run an operand as a command
 * line (`bash -c`, `sh -c`, `perl -e`, `deno eval`, …) and the same word/code-letter
 * tables are the ones the forge read guard trusts. A door that judged only the
 * interpreter itself never saw the forge call written inside its argument.
 */

import path from "node:path";
import { commandPrefixLength, commandWord } from "./public-hygiene-prefix.ts";
import { simpleCommands, unwrap } from "./bash-destructive-write.ts";
import { INTERPRETERS, isCodeOperand } from "./child-forge-read-programs.ts";
import { INERT, SEPARATOR, type QuotedRun, tokenise } from "./bash-argv-tokens.ts";

/** The forge CLI a segment starts with. */
export type ForgeCli = "gh" | "glab";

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

/** A word no view can read as data: a run the tokenizer replaced, or an expansion. */
function unreadable(t: string): boolean {
  return INERT.has(t) || /\$\{|\$\(|\$[A-Za-z_0-9]|`/.test(t);
}

/** What an `api` call's argv says about itself. */
export interface ApiCall {
  endpoint?: string;
  method?: string;
  hasBody: boolean;
  /** The verb, method or method-operand position carried an unreadable expansion. */
  unresolved: boolean;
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

/**
 * The simple commands of one shell string, each reduced to its program and arguments.
 *
 * `simpleCommands` owns the separator scan (including the fact that a command
 * substitution opens a new command) and `unwrap` owns the runner prefixes; the two
 * together are why `sudo`, `env`, `command`, `time`, `nohup`, `watch`, `nice`, an
 * assignment prefix, an absolute path, a `( … )` group and an `xargs` operand all
 * arrive here with the forge CLI in the program position.
 */
export function commandSegments(raw: string, unquote: QuotedRun): Segment[] {
  const out: Segment[] = [];
  for (const words of simpleCommands(raw)) {
    pushSegment(out, words, unquote, -1);
  }
  return out;
}

/**
 * `oo` and `NAME=value` are the two prefixes `unwrap` does not skip in every
 * position the prefix rule covers (it drops assignments only at the head and knows
 * nothing of this harness's verbose runner), so the program word comes from
 * `commandWord`, which runs that rule over the unwrapped list.
 */
function unwrapWords(words: string[]): UnwrappedArgs {
  const { argv, split } = unwrap(words);
  if (argv.length === 0) return { argv, split };
  const rest = argv.slice(commandPrefixLength(argv));
  return { argv: rest.length > 0 ? rest : argv, split };
}

/** The unwrapped words of one segment, or the `env -S` payload split. */
interface UnwrappedArgs {
  argv: string[];
  split?: string[];
}

/** One segment's words, unwrapped and re-read through the interpreter carriers. */
function pushSegment(
  out: Segment[],
  words: string[],
  unquote: QuotedRun,
  unresolved: number,
): void {
  if (words.length === 0) return;
  // A leading `oo` is this harness's verbose runner, not a process wrapper bash
  // resolves: `unwrap`'s table does not name it and does not need to, because its
  // own callers hand it their own prefix rule. Stripping it here once, before that
  // rule runs, is what lets `oo sudo glab api …` reach the same program word as
  // `sudo glab api …`.
  const head = words[0] === "oo" ? words.slice(1) : words;
  const { argv, split } = unwrapWords(head);
  if (split !== undefined) {
    // `env -S STRING`: the payload is a command line of its own, so it is judged as
    // one. Words after it are quoted operands of that line.
    const [payload = "", ...tail] = split;
    for (const inner of commandSegments([payload, ...tail.map(quoteWord)].join(" "), unquote)) {
      out.push(inner);
    }
    return;
  }
  if (argv.length === 0) return;
  const program = commandWord(argv);
  const args = argv.slice(1);
  out.push({ program, args, unresolved });
  const carrier = interpreterCarrier(program, args);
  if (carrier !== undefined) {
    // `bash -c 'glab api …'`, `sh -c "…"`, `python -c …`: the operand IS a command
    // line, so it is split as one and every segment of it is judged on its own.
    for (const inner of simpleCommands(carrier)) {
      pushSegment(out, inner, unquote, -1);
    }
  }
  // A forge CLI that takes fields by name — `xargs -I@ glab api … -f title=@`,
  // `watch -n 5 gh api …` — still runs that CLI: every later word is a candidate
  // program, exactly as it is for the wrappers `unwrap` knows.
  if (program === "xargs" || program === "watch") {
    for (let k = 0; k < args.length; k++) {
      const word = commandWord([args[k] ?? ""]);
      if (word.toLowerCase() !== "gh" && word.toLowerCase() !== "glab") continue;
      out.push({ program: word, args: args.slice(k + 1), unresolved });
      break;
    }
  }
}

/**
 * The operand an interpreter carrier runs as a command line, or undefined.
 *
 * `INTERPRETERS` / `isCodeOperand` are the forge read guard's own tables — which
 * programs run a word as code (`sh -c`, `bash -ic`, `perl -e`, `deno eval`) — so the
 * REST door re-enters an interpreter's payload through the same rule the read guard
 * already trusts, rather than keeping a list of its own.
 */
function interpreterCarrier(program: string, args: string[]): string | undefined {
  if (!INTERPRETERS.has(program.toLowerCase())) return undefined;
  for (let i = 0; i < args.length - 1; i++) {
    if (isCodeOperand(args[i] ?? "")) return args[i + 1];
  }
  return undefined;
}

/** Shell-quote one word, so the re-split sees it as the same single word. */
const quoteWord = (w: string): string => `'${w.replace(/'/g, "'\\''")}'`;

/**
 * The tokenised segments of a raw command line: the tokenizer's words, cut at the
 * separators it carries, each unwrapped to its program and arguments.
 *
 * The `unresolved` index comes from the tokenizer, so a word whose bytes bash would
 * rewrite (`$VAR`, `$(…)`, a backtick) survives as a refusal rather than as text.
 */
export function tokenisedSegments(raw: string, unquote: QuotedRun): Segment[] {
  const { tokens, unresolved } = tokenise(raw, unquote);
  const out: Segment[] = [];
  let current: string[] = [];
  let start = 0;
  const flush = (): void => {
    if (current.length === 0) return;
    pushSegment(out, current, unquote, unresolved >= start ? unresolved - start - 1 : -1);
    current = [];
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? "";
    if (t === SEPARATOR) {
      flush();
      start = i + 1;
      continue;
    }
    if (current.length === 0) start = i;
    current.push(t);
  }
  flush();
  return out;
}

/** The forge CLI, subcommand and `api` arguments of one segment, or undefined. */
export interface ForgeApi {
  cli: ForgeCli;
  sub: string;
  argv: string[];
  unresolved: boolean;
}

/**
 * The forge CLI, subcommand and `api` arguments of one segment, or undefined when
 * the segment is not a forge CLI call.
 *
 * The program arrives path-stripped (`commandWord`) and is compared case-folded, so
 * `/usr/local/bin/Glab API …` is the same call as `glab api …`.
 */
export function forgeSubcommand(segment: Segment): ForgeApi | undefined {
  const cliTok = segment.program.toLowerCase();
  if (cliTok !== "gh" && cliTok !== "glab") return undefined;
  const cli: ForgeCli = cliTok;
  const tokens = segment.args;
  // Both CLIs spell the subcommand before its arguments (`gh [-R o/r] api <path>`,
  // `glab [-h HOST] api <path> [-X POST]`), and gh's own body flags (`-f`, `-F`,
  // `--field`) are only ever arguments of `api` — never global options. So the
  // subcommand is the FIRST non-option word, and no global flag can swallow it.
  let i = 0;
  while (i < tokens.length && (tokens[i] ?? "").startsWith("-")) i++;
  const sub = tokens[i] ?? "";
  if (sub === "") return undefined;
  const rest = tokens.slice(i + 1);
  return {
    cli,
    sub,
    argv: rest,
    // The words that decide the verdict must be readable: the subcommand itself (it
    // settles whether this is an `api` call at all) and the endpoint, the first
    // non-option word after it. A quoted `--jq` program, a field value or a commit
    // message is unreadable data the verdict never reads, so it must not mark the
    // call — that is how a plain doctrine read with a jq filter stays open.
    unresolved: decisiveWordUnreadable(sub, rest),
    // Only the words the verdict READS have to be readable: the subcommand, the
    // endpoint, and the verb (a positional verb word or a method flag's operand).
    // `segment.unresolved` is the tokenizer's own report and is deliberately NOT
    // consulted here — it names the first unreadable word anywhere in the segment,
    // which would let a quoted `--jq` program in the doctrine's own backlog read
    // block a GET. `parseApiCall` records the same condition from inside its walk.
  };
}

/**
 * Is the subcommand, or the word the walk would take as the endpoint, unreadable?
 *
 * Mirrors `parseApiCall`'s own walk: the first non-option word that is not a bare
 * HTTP verb is the endpoint, and that is the word whose bytes matter.
 */
function decisiveWordUnreadable(sub: string, rest: readonly string[]): boolean {
  if (mentionsExpansion(sub)) return true;
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i] ?? "";
    if (t === "") continue;
    // The method flag's operand, a field flag's value, and the endpoint are the
    // positions whose bytes decide the verdict, so an unreadable word in any of them
    // marks the call. A quoted `--jq` program is neither: it falls to the next loop
    // step as an ordinary flag, and the call stays judged on the words it states.
    if (methodFlagOf(t) !== undefined || isBodyFlag(t)) {
      if (mentionsExpansion(rest[i + 1] ?? "")) return true;
      continue;
    }
    // A flag the walk skips entirely (a `--jq` switch, whatever its operand is) can
    // never become the verb, so its operand is not decisive either.
    if (t.startsWith("-")) {
      if (takesOperand(t) && mentionsExpansion(rest[i + 1] ?? "")) return true;
      continue;
    }
    if (bareVerb(t) !== undefined) continue;
    return mentionsExpansion(t);
  }
  return false;
}

/** Does a word carry an expansion the tokenizer could not resolve? */
export function mentionsExpansion(t: string): boolean {
  return unreadable(t);
}

/** Could this token be a flag's operand — i.e. is it a real word, not another flag? */
function isOperand(next: string | undefined): boolean {
  return next !== undefined && next !== "" && !next.startsWith("-") && !INERT.has(next);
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
 * The body flags the two CLIs implement: gh's `-f`/`-F`/`--field`/`--raw-field`/
 * `--input` and glab's `-f`/`-F`/`--field`. `--input` and `--raw-field` are gh-only
 * options, but a body flag states a body wherever it appears, which is the safe
 * direction for a creation gate.
 */
export function isBodyFlag(t: string): boolean {
  const head = (t.split("=")[0] ?? "").toLowerCase();
  return (
    head === "-f" ||
    head === "-F" ||
    head === "--field" ||
    head === "--raw-field" ||
    head === "--input"
  );
}

/**
 * Does this field flag carry a VALUE, rather than name one and stop?
 *
 * `-f title=x`, `-F body=y`, `--input body.json` and their `=` forms carry one; a
 * bare `-f`/`--field` names a field whose value the next word would have to supply,
 * and an unreadable next word (`` `-f` `$V` ``) is not a value either. A value-less
 * `-f title=` STILL carries its `=` and so still states a body — gh posts an issue
 * with a blank title, and excusing the empty spelling was a one-token bypass.
 */

/**
 * Does this field flag, with the word after it, carry a VALUE?
 *
 * `-f title=x`, `-F body=y`, `--input body.json` and their `=` forms carry one; a
 * bare `-f`/`--field` followed by nothing states nothing on its own. A value-less
 * `-f title=` STILL carries its `=` and so still states a body — gh posts an issue
 * with a blank title, and excusing the empty spelling was a one-token bypass of the
 * whole door.
 */
function bodyOperand(flag: string, next: string | undefined): boolean {
  if (flag.includes("=")) return true;
  return next !== undefined && !next.startsWith("-") && !unreadable(next);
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
 */
export function parseApiCall(argv: string[]): ApiCall {
  let method: string | undefined;
  let hasBody = false;
  let endpoint: string | undefined;
  // An unreadable word in the verb or endpoint position. It is a REFUSAL only for a
  // call that names an issue endpoint, which is the caller's `verdict` to decide —
  // that ordering is what keeps a quoted `--jq` program from blocking a read.
  let unresolved = false;
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i] ?? "";
    if (t === "") continue;

    if (!t.startsWith("-")) {
      // The VERB and the ENDPOINT are the two positions an expansion can rewrite.
      // An unreadable word in either is refused outright — the bytes that settle the
      // verdict are not in the command text, and the classifier does not get to
      // guess them (which also rules out reading a `$VARIABLE` as "not a verb").
      // Everywhere else (`--jq '…'`, a commit message, a field value) an unreadable
      // word is data the verdict never reads, so it cannot make a read a write.
      if (unreadable(t)) {
        unresolved = true;
        continue;
      }
      const verb = bareVerb(t);
      if (verb !== undefined) {
        method = verb;
        continue;
      }
      endpoint ??= t;
      continue;
    }
    if (unreadable(t)) {
      // An unreadable FLAG word is not data the verdict reads and is not a verb
      // either: it is skipped without marking the call.
      continue;
    }
    const flag = methodFlagOf(t);
    if (flag !== undefined) {
      const nxt = argv[i + 1];
      // An unreadable method operand states no method, and the stated method is one
      // of the two positions an expansion decides: refuse rather than fall back to
      // whichever CLI default happens to be the read.
      if (nxt !== undefined && !nxt.startsWith("-") && unreadable(nxt)) unresolved = true;
      const m = methodOf(flag, t, isOperand(nxt) ? nxt : undefined);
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
      if (bodyOperand(t, argv[i + 1])) hasBody = true;
    }
    // Consume the operand only when it is a real operand: a word starting with `-`
    // belongs to the next flag, and the endpoint is never any flag's value.
    if (takesOperand(t) && isOperand(argv[i + 1])) i += 1;
  }
  return { endpoint, method, hasBody, unresolved };
}

/** The basename of a program word — the argv arm's comparison runs on this. */
export function programName(word: string): string {
  return path.basename(word);
}
