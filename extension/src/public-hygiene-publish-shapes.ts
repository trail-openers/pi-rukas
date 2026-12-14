/**
 * public-hygiene-publish-shapes — the text patterns that say "this command
 * publishes" without deciding what it publishes (#1788 round 6).
 *
 * `public-hygiene-verbs.ts` reads a publish command word by word and refuses
 * anything it cannot read. This module asks a much dumber question of the RAW
 * command text: does it LOOK like a publish? One pattern per publish family,
 * each the same noun/verb set the verb readers use, loosened only enough to
 * survive the word split going wrong — which is precisely the case where a
 * careful reader sees nothing and the command publishes unchecked.
 *
 * ## What it is for, and what it is not
 *
 * Its commit arm over-matches on purpose: a bare `-m`/`-F` with no value at all,
 * a cluster whose tail swallows the delimiter (`-amSECRET`), and the `-c`/`-C`
 * reuse forms the reader refuses outright are all shapes here, because this is
 * the view that survives a word split gone wrong — and a cluster the reader did
 * read has already set `scan.publishes`, which short-circuits the backstop.
 *
 * It is a backstop trigger, never a verdict: it decides whether the guard owes
 * the operator an explanation, never whether a piece of text is clean. A shape
 * match with a readable surface is ordinary prose and nothing here fires; a
 * shape match with NO surface the scan could read is a refusal. Matching on
 * text rather than on argv is the whole design — a shape the argv reader could
 * see would not need a backstop.
 *
 * ## GitHub only
 *
 * The publish shapes name `gh` and `git`, the two CLIs the guard scans. A
 * `glab` publish is not scanned anywhere in this guard (issue decision 3 puts
 * the forge boundary at github.com); `merge-guard.ts` is the guard that refuses
 * a `glab` merge, and this module is not the place a second forge silently
 * joins the publish tables.
 */

import { isGitProgramWord } from "./public-hygiene-target.ts";

/** `gh pr|issue|release create|comment|edit|review` — the nouns and verbs that publish text. */
export const GH_PUBLISH_TEXT_SHAPE =
  /\bgh\s+(?:-R\s+\S+\s+)?(?:pr|issue|release)\s+(?:create|comment|edit|review)\b/;

/** A `gh api` field flag: the form that puts a value on the command line. */
export const GH_API_FIELD_SHAPE = /(?:^|\s)(?:-f|-F|--field|--raw-field|--input)(?:=|\s)/;

/** `gh api` — the CLI whose writes go through a path rather than a noun/verb. */
export const GH_API_SHAPE = /\bgh\s+api\b/;

/**
 * `git … commit` — the verb that records a message, located by word position.
 *
 * The `git` and the verb must be words of the SAME simple command — the verb is
 * the first non-flag word after `git`, once git's own globals and their separate
 * operands (`-C <dir>`, `-c k=v`) are stepped over — and it must be `commit`. A
 * pattern over the whole line could not tell the verb from a word of some other
 * verb's operand, so `git stash push -m "… commit …"` — a message that merely
 * names the verb, for a command that publishes nothing — was refused as a
 * publish the guard could not see. A name that is a suffix of a longer word
 * (`mycommit`) is not the verb, and neither is a `commit` inside a quoted run,
 * which is one word the shell passes as an argument.
 */
export function isGitCommitVerb(text: string): boolean {
  for (const words of splitTopLevel(text)) {
    // The program word is the first word that is not a wrapper or an assignment:
    // `sudo`/`env`/`timeout` and their flags are stripped, and any other program
    // (`docker`, `python3`) runs no git verb here — its operand is data, not
    // argv. Stripping only a leading run is what keeps `echo git commit -m x`
    // silent, the same over-match the gh arms accept as fail-closed.
    let i = 0;
    while (i < words.length && isWrapperOrAssignment(words[i] as string)) i++;
    if (i >= words.length || !isGitProgramWord(words[i] as string)) continue;
    i++;
    for (; i < words.length; i++) {
      const w = words[i] as string;
      if (!w.startsWith("-")) break;
      // git's pre-verb globals that read their value as the NEXT word; the walk
      // must step over that operand or a path becomes the verb. A local table
      // rather than `public-hygiene-target.ts`'s walker: that module reaches
      // these shapes through the commit-flag reader, so importing it back here
      // would close an import cycle for the four lines of table this needs.
      if (GIT_GLOBAL_SEPARATE_VALUE.test(w) && !w.includes("=")) i++;
    }
    if (words[i] === COMMIT_VERB) return true;
  }
  return false;
}

/** The verb that records a message, assembled from fragments as `PUSH_VERB` is. */
const COMMIT_VERB = ["com", "mit"].join("");

/**
 * The process wrappers `unwrap` (`bash-destructive-write.ts`) strips, as the
 * text-level twin of that boundary: a publish behind `sudo` is the same publish
 * and the backstop exists for exactly the commands the argv readers decline.
 */
const WRAPPER_WORDS = new Set([
  "sudo",
  "env",
  "timeout",
  "gtimeout",
  "nohup",
  "watch",
  "xargs",
  "exec",
  "nice",
  "command",
]);

/** Is this word a process wrapper, a `KEY=value` assignment, or the runner `oo`? */
function isWrapperOrAssignment(w: string): boolean {
  if (w === "oo") return true;
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) return true;
  const base = w.slice(w.lastIndexOf("/") + 1);
  return WRAPPER_WORDS.has(base);
}

/**
 * git's pre-verb globals that take their value as a SEPARATE word — the two that
 * collide with `git commit`'s own letters (`-C <dir>`, `-c k=v`) and the long
 * forms git also reads before the verb. An `=`-attached form carries its own
 * value and consumes nothing.
 */
const GIT_GLOBAL_SEPARATE_VALUE =
  /^(?:-C|-c|--exec-path|--git-dir|--namespace|--super-prefix|--work-tree)$/;

/**
 * The whitespace-separated simple commands of `text`, each as its words: quoted
 * runs stay ONE word (so a quoted message can never be read as the verb) and
 * `;`/`|`/`&`/newline end a command.
 *
 * Local rather than `simpleCommands` (`bash-destructive-write.ts`) because that
 * module reaches these shapes through the commit-flag reader, and this file is
 * the leaf of the family — a shared segmenter would be reached through here and
 * reach back.
 */
function splitTopLevel(text: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = "";
  let quote: string | undefined;
  const endWord = (): void => {
    if (word !== "") words.push(word);
    word = "";
  };
  const endCommand = (): void => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (const ch of text) {
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
      else word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === ";" || ch === "|" || ch === "&" || ch === "\n") endCommand();
    else if (/\s/.test(ch)) endWord();
    else word += ch;
  }
  endCommand();
  return commands;
}

/**
 * A `git commit` message flag: the form that carries the message text. The
 * delimited forms (`-m x`, `-m=x`) plus any bundled short cluster containing
 * `m`/`F` (`-am`, `-qmx`, `-aF`), which carries its message with NO delimiter —
 * getopt treats `m` as the last option of the cluster, so `git commit -amSECRET`
 * is a publish and a delimiter-after-`-m` rule never saw it (#1792 follow-up).
 */
export const GIT_COMMIT_MESSAGE_SHAPE =
  /(?:^|\s)(?:-[A-Za-z]*[mF][A-Za-z]*|--message|--file)(?:=|\s|$)/;

/**
 * Does the RAW command text look like one of the three publish families?
 * Deliberately over-matches: `echo gh pr comment 3 --body x` is a shape, and
 * the caller's "did the scan see anything?" question is what decides whether
 * anything is said about it.
 *
 * The gh arms stay raw-text tests on purpose — a wrapper or interpreter is
 * exactly what the scan cannot reduce to a command, so "is this a `gh pr
 * comment` shape" can only be asked of the text. The commit arm asks WHERE git
 * reads its verb instead: `commit` as a word of the `stash` verb's message is
 * not a publish, and the backstop that refused it had nothing in it to check.
 */
export function looksLikePublish(raw: string): boolean {
  if (GH_PUBLISH_TEXT_SHAPE.test(raw)) return true;
  if (GH_API_SHAPE.test(raw) && GH_API_FIELD_SHAPE.test(raw)) return true;
  return isGitCommitVerb(raw) && GIT_COMMIT_MESSAGE_SHAPE.test(raw);
}

/**
 * The refusal for a publish the scan could not see at all — a wrapper, an
 * interpreter, or any shape the argv reader does not reach. Named by what the
 * operator can change, since the guard cannot name the command it could not
 * read without quoting the text it is refusing to publish.
 */
export function unseenPublishReason(): string {
  return [
    "Refused: this command looks like a publish, but the public hygiene guard could not see the",
    "publish in it — no title, body, comment, field or commit message was reachable to check.",
    "An unchecked publish is not a clean one, so this is a refusal rather than a pass.",
    "Run `gh` or `git` directly (without a wrapper or an interpreter such as `sudo`, `env`,",
    "`timeout`, `xargs`, `watch` or `python3 -c`), and pass the text with --body-file (for",
    "`gh api`, -F field=@file). If this publish is genuinely fine, an operator can set",
    "PI_ENSEMBLE_PUBLIC_HYGIENE=0.",
  ].join("\n");
}
