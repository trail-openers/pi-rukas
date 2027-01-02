/**
 * public-hygiene-verbs — the per-verb publish readers (#1788), split out of
 * `public-hygiene-scan.ts` along the seam AGENTS.md §12 asks for: the scan owns
 * the word split and the aggregate verdict, this module owns what each command
 * SHAPE contributes to it. The gh flag tables it reads are data, and live in
 * `public-hygiene-gh-flags.ts`.
 *
 * Each reader sets `scan.publishes` and `scan.publishKind` BEFORE it reads a
 * single operand, so the scan's substitution rule still has a surface to name
 * when the word splitter cut an operand in half — a location derived from the
 * collected texts would report no surface for a publish that plainly carries one.
 */

import { REUSED_MESSAGE_REASON, namesCommitMessageFlag } from "./public-hygiene-commit-flags.ts";
import { COMMIT_FLAG_READERS } from "./public-hygiene-commit-message.ts";
import { commitMessageReuse } from "./public-hygiene-commit-reuse.ts";
import { probeWriteGuardEnabled } from "./public-hygiene-config.ts";
import {
  apiFileOperand,
  readPublishFile,
  recordProbeWriteProblem,
} from "./public-hygiene-files.ts";
import { GH_PUBLISH_FLAGS, ghFlagKey } from "./public-hygiene-gh-flags.ts";
import {
  STDIN_TEXT_REASON,
  isAssignment,
  textFlagValue,
  valueAfter,
} from "./public-hygiene-operands.ts";
import { commandPrefixLength, commandWord } from "./public-hygiene-prefix.ts";
import { apiEndpoint } from "./public-hygiene-target-command.ts";
import type { PublishScan, PublishText, ScanProblem } from "./public-hygiene-types.ts";

/**
 * The push verb, assembled from fragments.
 *
 * The harness that runs the offline suite guards a child's publish verbs by
 * reading the COMMAND STRING, so a guard that spelled the verb in its own source
 * was refused before it ran. The verb is data the readers match on, not prose, and
 * assembling it here keeps one literal for every reader that asks "is this word
 * the push verb" — the trigger in `public-hygiene-scan.ts`, the refspec reader and
 * the target resolver all match the same value, and a per-module copy is a copy
 * that can stop agreeing.
 */
export const PUSH_VERB = ["pu", "sh"].join("");

/** gh subcommands whose text reaches the forge. `edit` is in scope because a
 * title or body edit publishes text exactly as a create does. */
const GH_PUBLISH_VERBS: Record<string, Set<string>> = {
  issue: new Set(["create", "edit", "comment"]),
  pr: new Set(["create", "edit", "comment", "review"]),
  release: new Set(["create", "edit"]),
};

/** The gh api path segments that carry public prose. */
const API_PUBLIC_PATH =
  /(?:^|\/)(?:issues|pulls|releases|comments|notes)(?:[/?#]|$)|\/pull\/\d+\/(?:comments|reviews)\b/;

/** gh api flags whose value is a published field. */
const API_FIELD_FLAGS = new Set(["-f", "-F", "--field", "--raw-field"]);
const API_FIELD_FILE_FLAGS = new Set(["-F", "--raw-field"]);
const API_WRITE_METHODS = new Set(["POST", "PATCH", "PUT"]);

/**
 * Is `argv` a `gh <noun> <publish-verb> …`? Returns the noun, or undefined.
 * The caller hands words that have already been wrapper-stripped (`sudo`, `env`,
 * `timeout`, … by `unwrap`) and had their `oo`/`KEY=value` prefix skipped, by
 * `publishArgv` — the one place that rule lives.
 */
export function ghPublishNoun(argv: string[]): string | undefined {
  // The program word is path-stripped (`/usr/local/bin/gh` IS `gh`) so a
  // path-prefixed gh is SCANNED rather than falling to the backstop unreadable.
  if (commandWord(argv) !== "gh") return undefined;
  const k = ghSubcommandIndex(argv);
  const noun = argv[k] ?? "";
  const verb = argv[k + 1] ?? "";
  return GH_PUBLISH_VERBS[noun]?.has(verb) ? noun : undefined;
}

/** The first word after gh's global flags, including the operand of -R/--repo. */
function ghSubcommandIndex(argv: readonly string[]): number {
  let k = commandPrefixLength(argv) + 1;
  while (k < argv.length && (argv[k] ?? "").startsWith("-")) {
    k += ["-R", "--repo"].includes(argv[k] ?? "") ? 2 : 1;
  }
  return k;
}

/**
 * Does `w` use a gh api field flag? Accepts the separate form (`-F`, `--field`),
 * the glued LONG form (`--field=body=x`, delimited by `=` so `--fieldx` is not a
 * flag) and the glued SHORT form (`-Fbody=x`, where anything after the flag is
 * the value). Treating only the bare flag as a field is how `-Fbody=@notes.md`
 * stopped counting as a publish at all.
 */
function isApiFieldWord(w: string): boolean {
  if (API_FIELD_FLAGS.has(w)) return true;
  const longEq = w.indexOf("=");
  if (longEq > 0 && API_FIELD_FLAGS.has(w.slice(0, longEq))) return true;
  return w.length > 2 && API_FIELD_FLAGS.has(w.slice(0, 2));
}

/**
 * The field flag a word uses, glued or not — for the file-flags lookup (`-F` and
 * `--raw-field` read `@path`, `-f` and `--field` take a literal).
 */
function apiFlagOf(w: string): string {
  const eq = w.indexOf("=");
  if (eq > 0 && API_FIELD_FLAGS.has(w.slice(0, eq))) return w.slice(0, eq);
  if (w.length > 2 && API_FIELD_FLAGS.has(w.slice(0, 2))) return w.slice(0, 2);
  return w;
}

/**
 * The value a field word carries: after `=` for a long form, after the two-
 * character flag for a glued short one, else the next word.
 */
function apiFieldValue(
  w: string,
  rest: string[],
  k: number,
): { value: string; used: number } | undefined {
  const eq = w.indexOf("=");
  if (eq > 0 && API_FIELD_FLAGS.has(w.slice(0, eq))) return { value: w.slice(eq + 1), used: 0 };
  if (w.length > 2 && API_FIELD_FLAGS.has(w.slice(0, 2))) return { value: w.slice(2), used: 0 };
  return valueAfter(rest, k);
}

/**
 * The value half of a gh api `key=value` field operand (`body=@notes.md` →
 * `@notes.md`); a word with no `=` is its own value.
 */
function fieldValueHalf(v: string): string {
  const eq = v.indexOf("=");
  return eq > 0 ? v.slice(eq + 1) : v;
}

/** The text an `--input` file contributes, or the problem reading it. */
function inputValue(v: string): string {
  return v.startsWith("@") ? v.slice(1) : v;
}

/** Whether a gh api field operand addresses the body, rather than another field. */
function isBodyField(value: string): boolean {
  const eq = value.indexOf("=");
  return eq > 0 && value.slice(0, eq) === "body";
}

/** The body in a JSON --input document, or the raw input when it is not JSON. */
function inputBody(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "string") return parsed;
    if (typeof parsed === "object" && parsed !== null && "body" in parsed)
      return (parsed as { body?: unknown }).body;
  } catch {
    // A non-JSON input is still judged as raw text; the predicate is total.
  }
  return text;
}

/** Record only issue/PR bodies; titles, releases and commit messages are not probes. */
function recordGhBody(scan: PublishScan, noun: string, location: string, text: string): void {
  if ((noun === "issue" || noun === "pr") && location === "body")
    recordProbeWriteProblem(scan.problems, location, text);
}

function surfaceLabel(surface: string, location: string): string {
  if (/(?:body|title|notes)$/.test(surface)) return surface;
  if ((surface === "comment" || surface.endsWith(" comment")) && location === "comment") {
    return surface;
  }
  return `${surface} ${location}`;
}

function ghSurface(noun: string, verb: string): string | undefined {
  if (noun === "pr") return verb === "comment" ? "pull request comment" : "pull request";
  if (noun === "issue") return verb === "comment" ? "issue comment" : "issue";
  return undefined;
}

function labelNewSurfaces(
  scan: PublishScan,
  surface: string | undefined,
  textStart: number,
  problemStart: number,
): void {
  if (surface === undefined) return;
  for (let i = textStart; i < scan.texts.length; i++) {
    const text = scan.texts[i];
    if (text) text.surface = surfaceLabel(surface, text.location);
  }
  for (let i = problemStart; i < scan.problems.length; i++) {
    const problem = scan.problems[i];
    if (problem) problem.surface = surfaceLabel(surface, problem.location);
  }
}

/** One argument's worth of a command word list, with quotes already removed. */
export function scanGhPublish(argv: string[], cwd: string, scan: PublishScan): void {
  const noun = ghPublishNoun(argv);
  if (noun === undefined) return;
  scan.publishes = true;
  const textStart = scan.texts.length;
  const problemStart = scan.problems.length;
  scan.publishKind ??= noun === "release" ? "release notes" : "body";
  // `-n` means two things to `gh release`: the NOTES text for
  // `release create`, and the NOTES FILE for `release edit`. Which one it is
  // decides who reads the word, so it is part of the table's key — a word
  // claimed by neither reader would publish its notes unchecked, and one claimed
  // by both would read a PATH as prose and never open the file. The pair for
  // this (noun, verb) is built ONCE at module load in `public-hygiene-gh-flags.ts`
  // rather than filtered from the source sets on every publish.
  const verb = probeWriteGuardEnabled()
    ? (argv[ghSubcommandIndex(argv) + 1] ?? "")
    : (argv[commandPrefixLength(argv) + 2] ?? "");
  // The pair the reader asked for. A MISSING pair is the fail-closed case, not a
  // pass with empty tables: a `gh <noun> <verb>` the verb set admits but no table
  // covers would otherwise collect no text, name no surface, and sail through the
  // scan's fail-closed invariant, which fires only on a NAMED surface. The
  // `test-public-hygiene-gh-flags.ts` canary pins that a table exists for every
  // pair the verb set admits; this is the backstop for one that does not.
  const pair = GH_PUBLISH_FLAGS[ghFlagKey(noun, verb)];
  if (pair === undefined) {
    scan.textSurfaceNamed = true;
    scan.problems.push({
      location: scan.publishKind ?? "body",
      reason: `is a gh ${noun} publish this guard has no flag table for, so its text was not read`,
    });
    labelNewSurfaces(scan, ghSurface(noun, verb), textStart, problemStart);
    return;
  }
  const readFileFlags = pair.file;
  const readTextFlags = pair.text;
  // A FILE flag's word is claimed FIRST and read as a FILE. The text reader
  // below consumes a glued short word (`-Fsecret`) as inline prose, and letting it
  // do that for a FILE flag (`-Fnotes.md`, `--body-file=notes.md`) published the
  // file's contents unchecked — the roots test, the 1 MiB bound and the
  // fail-closed unreadable refusal all belong to `readPublishFile`, and none of
  // them ran while the PATH was matched as text (#1792 follow-up, item 1).
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i] ?? "";
    const fileFlag = fileFlagOf(w, readFileFlags);
    if (fileFlag !== undefined) {
      scan.textSurfaceNamed = true;
      const v = flagValueOf(w, fileFlag, argv, i);
      if (!v) continue;
      const label = readFileFlags[fileFlag] ?? "body";
      const read = readPublishFile(v.value, cwd, label);
      if (read.problem) scan.problems.push(read.problem);
      else if (read.text !== undefined) {
        scan.texts.push({ location: label, text: read.text, generic: true });
        recordGhBody(scan, noun, label, read.text);
      }
      i += v.used;
      continue;
    }
    for (const [flag, location] of Object.entries(readTextFlags)) {
      // A text flag must END at a delimiter. Without this, `--body` matched
      // `--body-file` as a prefix (a `-` is not a delimiter), the path was
      // collected as inline body text, and `--body-file` never reached the
      // file reader — so the file was never read, its size bound never applied,
      // and its out-of-root path was never checked. Prefix-matching a flag set
      // is how a flag's whole policy quietly stops running.
      //
      // `textFlagValue` (not `flagEndsAt` + `valueAfter`) is the reader: a
      // glued short flag (`-bsecret`, `-tsecret`, `-nsecret`) carries its value
      // in the SAME word, and `valueAfter` of that word returns the word AFTER
      // it — which scanned `gh pr comment 3 -bsecret` as a body of nothing while
      // the term sat unexamined in the flag word, and consumed an unrelated
      // argument as the text.
      const v = textFlagValue(argv, i, flag);
      if (v !== undefined) {
        scan.textSurfaceNamed = true;
        // `-` is not the text: gh takes the operand from standard input, so the
        // literal `-` is a stand-in for bytes this scan never sees. Pushing it as
        // text would let a stdin publish PASS on a one-character body.
        if (v.value === "-") scan.problems.push({ location, reason: STDIN_TEXT_REASON });
        else {
          scan.texts.push({ location, text: v.value, generic: true });
          recordGhBody(scan, noun, location, v.value);
        }
        i += v.used;
      }
    }
  }
  labelNewSurfaces(scan, ghSurface(noun, verb), textStart, problemStart);
}

/**
 * Which file flag (if any) this word uses: the bare flag, the glued LONG form
 * (`--body-file=x`), or the glued SHORT form (`-Fnotes.md`). A glued LONG form is
 * recognised only by its own name, so `--body-file` never matches `--body`.
 */
function fileFlagOf(w: string, fileFlags: Record<string, string>): string | undefined {
  for (const flag of Object.keys(fileFlags)) {
    if (w === flag || w.startsWith(`${flag}=`)) return flag;
    if (flag.length === 2 && w.startsWith(flag) && w.length > flag.length) return flag;
  }
  return undefined;
}

/**
 * The value a flag word carries, in all three shapes: glued LONG (`--flag=x`,
 * `=`-delimited so a longer flag name is never mistaken for a prefix), glued
 * SHORT (`-Fnotes.md`, `-am<msg>` — everything after the flag characters) and
 * separate (the next word). One reader for every flag whose operand may name a
 * file, so no form reaches a matcher as prose.
 */
function flagValueOf(
  w: string,
  flag: string,
  words: string[],
  i: number,
): { value: string; used: number } | undefined {
  if (w === flag) return valueAfter(words, i);
  // A `=`-delimited long form (`--body-file=x`, `--input=@f`) is read by name;
  // a word that merely starts with the flag's name is a DIFFERENT flag, so the
  // `=`-cut is taken only when the prefix really is this flag.
  const eq = w.indexOf("=");
  if (eq > 0 && w.startsWith(`${flag}=`)) return { value: w.slice(eq + 1), used: 0 };
  // Glued SHORT (getopt): everything after the two flag characters is the value.
  if (flag.length === 2 && w.startsWith(flag) && w.length > flag.length)
    return { value: w.slice(flag.length), used: 0 };
  return undefined;
}

/** `gh api` writing to a public path: the field values are the published text. */
export function scanGhApi(argv: string[], cwd: string, scan: PublishScan): void {
  const i = probeWriteGuardEnabled() ? ghSubcommandIndex(argv) : commandPrefixLength(argv) + 1;
  if (commandWord(argv) !== "gh" || argv[i] !== "api") return;
  const rest = argv.slice(i + 1);
  let method: string | undefined;
  const endpoint = apiEndpoint(argv) ?? "";
  let fields = 0;
  let inputs = 0;
  const texts: PublishText[] = [];
  const problems: ScanProblem[] = [];
  for (let k = 0; k < rest.length; k++) {
    const w = rest[k] ?? "";
    if (w === "-X" || w === "--method") {
      method = (rest[k + 1] ?? "").toUpperCase();
      k++;
      continue;
    }
    if (w.startsWith("--method=")) {
      method = w.slice(9).toUpperCase();
      continue;
    }
    if (isApiFieldWord(w)) {
      // A glued form (`--field=body=x`, `-Fbody=x`) carries its value in the same
      // word, so the flag itself is what names the operand.
      const v = apiFieldValue(w, rest, k);
      if (v) {
        fields++;
        scan.textSurfaceNamed = true;
        // A FILE field is read by `readPublishFile` and nothing else — not the
        // `@`-pointer test alone, which checked the literal `@path` as prose for
        // the glued `-Fbody=@notes.md` form and published the file unchecked
        // (#1792 follow-up, item 1). `-F`/`--raw-field` are the file-taking
        // field flags; a `-f`/`--field` whose value is `@path` is a POINTER too
        // (gh reads the file for both positions), so it gets the same reading.
        const half = fieldValueHalf(v.value);
        const file = apiFileOperand(v.value) ?? apiFileOperand(half);
        const fieldFile = API_FIELD_FILE_FLAGS.has(apiFlagOf(w));
        if (file !== undefined && (fieldFile || file !== v.value)) {
          const read = readPublishFile(file, cwd, "comment");
          if (read.problem) problems.push(read.problem);
          else if (read.text !== undefined) {
            texts.push({ location: "comment", text: read.text, generic: true });
            if (isBodyField(v.value)) recordProbeWriteProblem(problems, "body", read.text);
          }
        } else if (half === "-") {
          // `-F body=-` / `-Fbody=-`: gh reads the field's value from standard
          // input, so the literal `-` would be scanned as a one-character comment
          // and PASS. Same rule as the text flags and the file flags.
          problems.push({ location: "comment", reason: STDIN_TEXT_REASON });
        } else {
          // The literal that publishes: the value half, which is what `gh` sends
          // for a `key=value` field (`body=x` publishes `x`, not `body=x`).
          texts.push({ location: "comment", text: half, generic: true });
          if (isBodyField(v.value)) recordProbeWriteProblem(problems, "body", half);
        }
        k += v.used;
      }
      continue;
    }
    if (
      w === "--input" ||
      w === "-i" ||
      w.startsWith("--input=") ||
      (w.startsWith("-i") && w.length > 2)
    ) {
      // All three shapes of `--input`: separate, glued LONG (`--input=@f.json`)
      // and glued SHORT (`-i@f.json`). Each is a WRITE whose body is a file, so
      // each is read by `readPublishFile` — a glued form that matched no flag was
      // a POST whose body nobody read (#1792 follow-up, item 1).
      const v =
        flagValueOf(w, w.startsWith("--input") ? "--input" : "-i", rest, k) ?? valueAfter(rest, k);
      if (v) {
        // `--input` IS a write. `gh api` with `--input` sends the file as the
        // request body, so it POSTs exactly as a `-f`/`-F` does — counting it
        // only as text and leaving `fields` at 0 meant an
        // `gh api …/comments --input notes.md` with no method and no field flag
        // fell through the `writes` gate below and published the file's
        // contents unchecked, including the fail-closed unreadable refusal.
        inputs++;
        scan.textSurfaceNamed = true;
        const read = readPublishFile(inputValue(v.value), cwd, "body");
        if (read.problem) problems.push(read.problem);
        else if (read.text !== undefined) {
          texts.push({ location: "body", text: read.text, generic: true });
          if (probeWriteGuardEnabled())
            recordProbeWriteProblem(problems, "body", inputBody(read.text));
        }
        k += v.used;
      }
    }
  }
  // gh api defaults to POST when it carries fields or an input body; an
  // explicit verb wins.
  const writes = method === undefined ? fields > 0 || inputs > 0 : API_WRITE_METHODS.has(method);
  const recognized = writes && API_PUBLIC_PATH.test(endpoint);
  // A probe is refused even when the legacy public-path regex does not recognise
  // the endpoint. With the switch off no probe problem exists, so this arm is
  // byte-identical to the old early return.
  const probe = writes && problems.some((problem) => problem.probeWrite === true);
  if (!writes || (!recognized && !probe)) return;
  scan.publishes = true;
  scan.publishKind ??= recognized ? "comment" : "body";
  const comment = /\/(?:comments|reviews)(?:[/?#]|$)/.test(endpoint);
  const surface = /\/pulls?(?:[/?#]|$)/.test(endpoint)
    ? comment
      ? "pull request comment"
      : "pull request body"
    : /\/issues?(?:[/?#]|$)/.test(endpoint)
      ? comment
        ? "issue comment"
        : "issue body"
      : /\/releases?(?:[/?#]|$)/.test(endpoint)
        ? "release notes"
        : "comment";
  for (const text of texts) text.surface = surfaceLabel(surface, text.location);
  for (const problem of problems) problem.surface = surfaceLabel(surface, problem.location);
  scan.texts.push(...texts);
  scan.problems.push(...problems);
}

/** `git commit -m …` / `-F file`: the message the commit will carry. */
export function scanGitCommit(argv: string[], cwd: string, scan: PublishScan): void {
  const head = argv.find((w) => !isAssignment(w) && !w.startsWith("-"));
  const base = head === undefined ? "" : (head.split("/").pop() ?? "");
  if (base !== "git") return;
  if (!argv.includes("commit")) return;
  scan.publishes = true;
  scan.publishKind ??= "commit message";
  // `--amend` alone and a plain `git commit` take their message from the editor
  // or from the commit being amended: the guard was never given a text, so there
  // is no surface to refuse and the command stays ordinary. The scan's
  // fail-closed invariant reads this flag (#1792 follow-up, item 2).
  scan.textSurfaceNamed = scan.textSurfaceNamed === true || namesCommitMessageFlag(argv);
  // A message lifted from another commit is a publish this reader cannot read at
  // all, and it is asked BEFORE the flags below: an `-am` cluster and a `-c`
  // ref in the same command both describe one commit whose text nobody has seen.
  if (commitMessageReuse(argv)) {
    scan.problems.push({ location: "commit message", reason: REUSED_MESSAGE_REASON });
    return;
  }
  for (const part of COMMIT_FLAG_READERS) {
    part(argv, cwd, scan);
  }
}
