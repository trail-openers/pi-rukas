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
 * ## Narrowed at git's verb position, and nowhere else
 *
 * A commit arm that matches `git` anywhere before `commit` refused
 * `git stash push -u -m "… commit …"` — a command that publishes nothing — as a
 * publish nobody could see (#2359). Narrowing it is fail-OPEN territory, so the
 * one answer it may give is git's own: when the segmenter can say what verb git
 * would read (`gitVerbAt`, the walker every other reader of this command uses),
 * and that verb is one of git's own that is not `commit`, this is not a commit.
 * Anything else — a program the wrapper table does not strip, an interpreter
 * payload, an unparsable command — gets the text test, so a publish behind
 * `busybox`, `docker`, `flock` or `python3 -c` keeps its refusal.
 *
 * The publish shapes name `gh` and `git`, the two CLIs the guard scans. A
 * `glab` publish is not scanned anywhere in this guard (issue decision 3 puts
 * the forge boundary at github.com); `merge-guard.ts` is the guard that refuses
 * a `glab` merge, and this module is not the place a second forge silently
 * joins the publish tables.
 */

import { publishCommandLines } from "./public-hygiene-command.ts";
import { gitVerbAt, isGitProgramWord } from "./public-hygiene-target.ts";

/** `gh pr|issue|release create|comment|edit|review` — the nouns and verbs that publish text. */
export const GH_PUBLISH_TEXT_SHAPE =
  /\bgh\s+(?:-R\s+\S+\s+)?(?:pr|issue|release)\s+(?:create|comment|edit|review)\b/;

/** A `gh api` field flag: the form that puts a value on the command line. */
export const GH_API_FIELD_SHAPE = /(?:^|\s)(?:-f|-F|--field|--raw-field|--input)(?:=|\s)/;

/** `gh api` — the CLI whose writes go through a path rather than a noun/verb. */
export const GH_API_SHAPE = /\bgh\s+api\b/;

/**
 * `git … commit` — the verb that records a message.
 *
 * The text test, kept deliberately loose: it reads `git` and `commit` as words
 * of the raw line, so a word split gone wrong, an interpreter payload or a
 * program outside the wrapper table still reads as a publish shape and the
 * backstop refuses it. Narrowing it is the fail-OPEN the backstop exists to
 * close, so the only thing allowed to narrow it is git's own verb position
 * ({@link gitCommitsSomethingElse}).
 */
const GIT_COMMIT_SHAPE = /\bgit\b[\s\S]*\bcommit\b/;

/**
 * The same shape asked of ONE simple command's words. `\b` is the separator this
 * test needs, and a word list has no separators of its own, so the words are
 * joined before matching — and a word that IS the word `commit` still counts,
 * which is what `docker run image commit -m x` looks like from the outside.
 */
const segmentCommitShape = (argv: readonly string[]): boolean =>
  GIT_COMMIT_SHAPE.test(argv.join(" "));

/** The verb that records a message, assembled from fragments as `PUSH_VERB` is. */
const COMMIT_VERB = ["com", "mit"].join("");

/**
 * Do some segment's words name a `git commit` publish (the text test) while git's
 * OWN verb for that same segment is something else (the verb test)?
 *
 * `publishCommandLines` gives the words of each simple command with the runner
 * prefixes gone, and `gitVerbAt` gives the verb the way git reads it — stepping
 * over the globals that take their value as a separate word, so
 * `git -C d stash push` answers `stash` rather than `d`. The two tests are asked
 * OF THE SAME SEGMENT, which is the whole point: a `git` in one segment says
 * nothing about another, and a reader that let `stash` answer for the whole line
 * silenced the backstop for `git stash push -m wip && git commit -m <term>`.
 *
 * A segment answers for itself only, so every other answer defers to the text.
 * No git program word means the words may be some other program's operands
 * (`docker run img git commit …`) or prose; no verb at all means nothing
 * terminated the globals. Neither is evidence that no publish happened, and
 * both keep their refusal.
 */
function gitCommitsSomethingElse(text: string): boolean {
  const whole = GIT_COMMIT_SHAPE.test(text) && GIT_COMMIT_MESSAGE_SHAPE.test(text);
  if (!whole) return false;
  try {
    for (const argv of publishCommandLines(text)) {
      // The segment must carry the commit shape AND the message flag itself: a
      // word search would let one segment's `commit` speak for another's verb,
      // which is the disagreement this predicate exists to settle.
      if (!segmentCommitShape(argv) || !argv.some(namesMessageFlag)) continue;
      const at = argv.findIndex(isGitProgramWord);
      if (at < 0) continue;
      const verb = gitVerbAt(argv.slice(at))?.verb;
      if (verb !== undefined && verb !== COMMIT_VERB) return true;
    }
  } catch {
    // A command the segmenter cannot read has no verb position to trust, which
    // leaves the text test as the only view — and the only fail-closed one.
  }
  return false;
}

/** Does this word read as a `git commit` message flag? The shape, word by word. */
function namesMessageFlag(word: string): boolean {
  return GIT_COMMIT_MESSAGE_SHAPE.test(` ${word}`);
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
 * comment` shape" can only be asked of the text. The commit arm asks the same
 * question of the text FIRST and lets only git's own verb position answer it
 * away, per simple command: `commit` as a word of the `stash` verb's message is
 * not a publish, and a commit the guard cannot read still is one.
 */
export function looksLikePublish(raw: string): boolean {
  if (GH_PUBLISH_TEXT_SHAPE.test(raw)) return true;
  if (GH_API_SHAPE.test(raw) && GH_API_FIELD_SHAPE.test(raw)) return true;
  return (
    GIT_COMMIT_SHAPE.test(raw) &&
    GIT_COMMIT_MESSAGE_SHAPE.test(raw) &&
    !gitCommitsSomethingElse(raw)
  );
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
