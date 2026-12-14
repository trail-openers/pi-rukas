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
 * Its commit arm over-matches within the verb's own words on purpose: a bare
 * `-m`/`-F` with no value at all, a cluster whose tail swallows the delimiter
 * (`-amSECRET`), and the `-c`/`-C` reuse forms the reader refuses outright are all
 * shapes here, because this is the view that survives a word split gone wrong —
 * and a cluster the reader did read has already set `scan.publishes`, which
 * short-circuits the backstop. What it does NOT match is the word `commit` sitting
 * in some other verb's operand (`git stash push -m "… commit …"`), which is
 * decided by git's verb position — see {@link commitVerbAt}.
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
import { commitVerbInCode } from "./script-publish-verbs.ts";
import { isPrefixWord, stripQuotes } from "./script-verb-words.ts";

/** `gh pr|issue|release create|comment|edit|review` — the nouns and verbs that publish text. */
export const GH_PUBLISH_TEXT_SHAPE =
  /\bgh\s+(?:-R\s+\S+\s+)?(?:pr|issue|release)\s+(?:create|comment|edit|review)\b/;

/** A `gh api` field flag: the form that puts a value on the command line. */
export const GH_API_FIELD_SHAPE = /(?:^|\s)(?:-f|-F|--field|--raw-field|--input)(?:=|\s)/;

/** `gh api` — the CLI whose writes go through a path rather than a noun/verb. */
export const GH_API_SHAPE = /\bgh\s+api\b/;

/**
 * `git … commit` — the verb that records a message, anywhere in the line.
 *
 * No consumer reads it: the commit arm of {@link looksLikePublish} is decided by
 * {@link commitVerbAt}, which asks where git reads its verb rather than whether
 * the word appears. Kept as the documented shape it always was, so a future arm
 * that wants the loose test has one to reach for.
 */
export const GIT_COMMIT_SHAPE = /\bgit\b[\s\S]*\bcommit\b/;

/**
 * A `git commit` message flag: the form that carries the message text. The
 * delimited forms (`-m x`, `-m=x`, `-F x`) plus any bundled short cluster
 * containing `m`/`F` (`-am`, `-qmx`, `-aF`), which carries its message with NO
 * delimiter — getopt treats `m` as the last option of the cluster, so `git commit
 * -amSECRET` is a publish and a delimiter-after-`-m` rule never saw it (#1792
 * follow-up).
 *
 * ASKED PER WORD, never across the whole command — the shape `looksLikePublish`
 * asks it with, because a message flag in the words BEFORE the verb belongs to
 * git (`-C <dir>`, `-c k=v`) and not to the commit. Its other consumer,
 * `namesCommitMessageFlag`, hands it one word at a time and must keep answering
 * that question unchanged.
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
 * exactly what the scan cannot reduce to a command, so "is this a `gh pr comment`
 * shape" can only be asked of the text. The commit arm is the exception, and
 * asks WHERE git's verb is: a pattern that matched `git` … `commit` … a message
 * flag anywhere in the line refused `git stash push -m "… commit …"`, where
 * `commit` was a word of the stash message and the command publishes nothing —
 * a refusal with nothing in it to check. Git's own verb position answers that
 * question, so the arm asks `commitVerbAt` and no longer reads words.
 */
export function looksLikePublish(raw: string): boolean {
  if (GH_PUBLISH_TEXT_SHAPE.test(raw)) return true;
  if (GH_API_SHAPE.test(raw) && GH_API_FIELD_SHAPE.test(raw)) return true;
  if (!GIT_COMMIT_MESSAGE_SHAPE.test(raw)) return false;
  // Asked of the WHOLE command, not of one segment. This is a backstop whose
  // entire premise is a command the word readers could not reduce to argv, so it
  // may not depend on a segmenter agreeing with them: `sudo git commit -amTERM`
  // is a publish the readers decline, and a per-segment verb test would have
  // `sudo` in the verb position and go silent. `commitVerbAt` answers the verb
  // question on the text instead — the command whose git really does get
  // `commit` as its verb is the one it fires for, wherever in the line that git
  // sits.
  return commitVerbAt(raw) !== undefined;
}

/**
 * Does git read its `commit` verb at some point in this text, with a message
 * flag among the verb's own words? Returns the verb's word index, or undefined.
 *
 * The verb is matched as a complete word that FOLLOWS git and its global
 * options, and the message flag is sought only in the words after it. That
 * boundary is the whole fix: `git stash push -m "… commit …"` has `commit` inside
 * a message that belongs to the `stash` verb, so no verb position ever names it,
 * while `git commit -amSECRET` — the shape this arm exists for — still fires.
 */
export function commitVerbAt(text: string): number | undefined {
  const words = splitTopLevel(text);
  // The program word, as bash would exec it: every word up to the first that is
  // neither a prefix nor a wrapper's own operand. `unwrap` gives the readers the
  // same answer (`sudo`/`env`/`timeout`/`watch` and their operands all vanish), so
  // a publish the readers decline as unreadable cannot be silent here — which is
  // the whole premise of a backstop.
  let i = 0;
  while (i < words.length && !isGitProgramWord(stripQuotes(words[i] as string))) {
    const w = stripQuotes(words[i] as string);
    // A wrapper (`sudo`, `env`, `watch`), its option and the option's operand
    // (`watch -n 1`, `timeout -k 60 5`), or a runner prefix (`oo`, `KEY=value`).
    // Anything else in front of git — `docker`, `run`, `img`, a bare word — means
    // this text runs no git verb here.
    if (isWrapperWord(w)) {
      i += 1;
      // The wrapper's own operands: options and the bare words between them
      // (`watch -n 1`, `timeout -k 60 5`, `timeout 5`) — `unwrap` drops the whole
      // run, and so does this walk.
      while (
        i < words.length &&
        !isGitProgramWord(stripQuotes(words[i] as string)) &&
        isOperandWord(stripQuotes(words[i] as string))
      ) {
        i += 1;
      }
      continue;
    }
    if (!isPrefixWord(words[i] as string)) return undefined;
    i++;
  }
  if (i >= words.length) return undefined;
  // Past the program word this walk reads no more prefixes. An INTERPRETER
  // (`python3 -c "…"`, `node -e "…"`) is the one program whose operand is text the
  // shell will run, so its payload is asked for a git verb the same way the
  // command itself is — the case this backstop exists for, since the argv readers
  // never see inside the operand. Every other program's operand is data, and
  // `docker run img git commit -m x` stays outside this rule.
  const program =
    stripQuotes(words[i] as string)
      .split("/")
      .pop() ?? "";
  if (INTERPRETERS.has(program)) {
    // The payload is SOURCE CODE, not argv: it is quoted exactly as the shell
    // quoted it, and bash gives the interpreter the whole run as ONE argument. So
    // it is asked as one quoted run too — re-quoted and read back through the
    // scan's own segmenter, which unquotes one run and leaves the payload's own
    // quoting intact. `subprocess.run(["git","commit","-am",SECRET])` then arrives
    // at the verb walk as the words the interpreter will act on.
    const rest = words.slice(i + 1).join(" ");
    return commitVerbInCode(`'${rest.replace(/'/g, "'\\''")}'`);
  }
  i++;
  for (; i < words.length; i++) {
    const w = stripQuotes(words[i] as string);
    if (w.startsWith("-")) {
      // A global that reads its value as a SEPARATE word (`-C <dir>`, `-c k=v`)
      // consumes its follower, so a path is never mistaken for the verb. The walk
      // is prefix-shaped and has to stay that way: a global the scan's own
      // segmenter hands to a reader is one the readers already scanned and found
      // unreadable, and if this walk refused to cross it the backstop would go
      // silent on `git --no-pager commit -m SECRET` — a publish that should have
      // been refused would pass.
      if (GIT_GLOBAL_SEPARATE_VALUE.test(w)) i += 1;
      continue;
    }
    // The verb is the first word that is not a flag, and it must be `commit`.
    // A word the scan's segmenter would still split (it carries an operator or a
    // shell keyword: `git log -1 && git commit -m x`) ends THIS walk — the verb of
    // that other command is located by the caller's own pass over the segments,
    // and reading across the boundary is how `git stash push; echo commit -m x`
    // would become a commit. A quoted run is one word bash execs as-is, so it is
    // NOT such a boundary: `python3 -c '… git commit -am SECRET …'` is read here.
    if (w !== "commit" && !isAttachedGlobal(w)) return undefined;
    if (carriesBoundary(words[i] as string)) return undefined;
    return words
      .slice(i + 1)
      .some((word) => GIT_COMMIT_MESSAGE_SHAPE.test(` ${stripQuotes(word)} `))
      ? i
      : undefined;
  }
  return undefined;
}

/**
 * The whitespace-separated words of `text`, with quoted runs kept as ONE word and
 * `;`/`|`/`&` treated as word boundaries outside quotes.
 *
 * Delimiters are dropped but never crossed into a quote: `git commit -m "a && b"`
 * keeps its message as one word (so the message's own `&&` cannot end the walk),
 * while `git stash push && git commit -m x` splits and the caller's per-segment
 * pass still sees the second command's verb.
 */
function splitTopLevel(text: string): string[] {
  const words: string[] = [];
  let cur = "";
  let quote: string | undefined;
  const flush = (): void => {
    if (cur !== "") words.push(cur);
    cur = "";
  };
  for (const ch of text) {
    if (quote !== undefined) {
      cur += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === ";" || ch === "|" || ch === "&" || ch === "\n" || ch === "(" || ch === ")") {
      flush();
    } else if (/\s/.test(ch)) {
      flush();
    } else {
      cur += ch;
    }
  }
  flush();
  return words;
}

/** Does this word carry an operator or shell keyword outside its quotes? */
function carriesBoundary(w: string): boolean {
  let quote: string | undefined;
  for (const ch of w) {
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === ";" || ch === "|" || ch === "&") return true;
  }
  return false;
}

/**
 * Is this word one of the process wrappers `unwrap` strips?
 *
 * The scan's own boundary (`publishCommandLines` → `unwrap`) drops a wrapper
 * whether or not it carries its option operands, so `watch -n 1 git commit -m x`
 * and `sudo git commit -am x` reach the readers as a plain `git commit`. This walk
 * is the text-level twin of that boundary and has to cross the same two shapes:
 * the bare wrapper, and a wrapper still followed by its own `-n 1` options.
 */
/**
 * Programs whose operand is a SCRIPT the program itself will run — the shape the
 * argv readers cannot reduce to a command, which is exactly what the backstop is
 * for. `bash`/`sh` are not listed: their payload is a command line, and
 * `publishCommandLines` already splits it, so the caller's per-segment pass sees
 * that verb directly.
 */
const INTERPRETERS = new Set(["python", "python3", "perl", "ruby", "node"]);

/**
 * Is this word the operand of a wrapper — an option (`-n`, `--foreground`) or a
 * bare word (`1`, `5`)? A shell operator or a program-shaped word is not: the walk
 * stops rather than stepping into another command's data.
 */
function isOperandWord(w: string): boolean {
  return !carriesBoundary(w) && !/[(){}<>`$|]/.test(w);
}

function isWrapperWord(w: string): boolean {
  const base = w.split("/").pop() ?? "";
  return WRAPPER_WORDS.has(base);
}

/**
 * The process wrappers `unwrap` (`bash-destructive-write.ts`) strips, as a
 * text-level skip list — the same boundary the scan's argv readers see, asked of
 * text that may never have become argv.
 */
const WRAPPER_WORDS = new Set([
  "sudo",
  "env",
  "timeout",
  "nohup",
  "watch",
  "xargs",
  "exec",
  "nice",
  "command",
]);

/**
 * git's pre-verb globals that take their value as a SEPARATE word. The two that
 * collide with `git commit`'s own letters are `-C <dir>` and `-c k=v`; the long
 * forms are the same globals spelled out plus the other operands git reads before
 * the verb. A `=`-attached form carries its own value and consumes nothing.
 *
 * A local table, not the walker in `public-hygiene-target.ts`: that module
 * imports this one through the commit-flag reader, so reaching back for it would
 * build an import cycle for the three lines of table this arm needs.
 */
const GIT_GLOBAL_SEPARATE_VALUE =
  /^(?:-C|-c|--exec-path|--git-dir|--namespace|--super-prefix|--work-tree)$/;

/**
 * The same boundary as a PREFIX rule: any long-form global whose value is glued
 * to it with `=` (`--namespace=ns`), which carries its operand and must not
 * consume the word after it. Short globals are all `-{1,2}`-prefixed, so a token
 * that merely ENDS in `=…` is not a global and is read as the verb it is.
 */
function isAttachedGlobal(w: string): boolean {
  return w.startsWith("--") && /^--[^=\s]+=.+$/.test(w);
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
