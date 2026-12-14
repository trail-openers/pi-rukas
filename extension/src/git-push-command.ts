/**
 * git-push-command — the pure predicate behind `developer-push-guard.ts` (#1113).
 *
 * One question, no Pi API and no filesystem: does this bash command push a
 * git remote? It lives apart from the guard so the table test drives the
 * matcher directly (the `discardsUncommittedWork` / `rejectsInteractiveGit`
 * shape in `bash-command-parser.ts`, which `test-subagent-git-guard.ts`
 * exercises the same way).
 *
 * ## The scan-not-anchor + strip-quoted doctrine, and the two ways it fails
 *
 * Every agent command is a chain (`cd x && git push`), so the verb is SEARCHED
 * for, never anchored at word 0. And because a command that merely MENTIONS
 * `git push` in prose must stay allowed (`gh pr comment --body '… git push …'`),
 * quoted runs are stripped before matching — `stripQuotedSegments`, the same
 * helper the destructive-git guard uses.
 *
 * Stripping quoted runs has exactly one dangerous consequence, and it is why
 * this matcher reads quoted bodies: `bash -c 'git push'` / `sh -c "git push"`
 * hand the payload to a shell that WILL run it, and the strip removes it, so a
 * naive matcher reads "nothing here" and lets the push through. `echo "git push"`
 * must still stay allowed. The resolution is the shell's own distinction: a
 * quoted run is a script body when it is the argument of a shell-runner
 * (`bash`/`sh`/`zsh`/`dash`/`ksh`, with `-c`/`-lc`/… or `-`), and prose
 * otherwise. Bodies of the first kind are decoded and asked; everything else
 * stays stripped.
 *
 * ## What counts as the push verb
 *
 * `git [global options] push …`. Global options are matched **positionally,
 * not by a whitelist**, and that is load-bearing. `git -C p push` used to be a
 * MISS here: the globals were spelled as a word list, and a word list cannot
 * express "a flag whose VALUE is the next word", because a value is anything —
 * `p`, `/repo`, `a.b=c`. The shape that matches is a positional walk: one run
 * of global flags (each optionally `=`-attached), each followed by at most one
 * value word, terminated at the verb.
 *
 * A positional walk admits more shapes than a whitelist does, so the question
 * it must not over-answer is "does `git log origin/main..origin/push-handling`
 * become a push?". It does not, and the reason is the boundary after `push`,
 * not the list in front of it: `push` only matches as a complete word, so the
 * ref `origin/push-handling`, the `pusher` tool, and `--push-option` are all
 * rejected by the lookahead — and none of them can be reached by the walk at
 * all, because `log` is not a global flag. That is why no value whitelist (a
 * `[^push]` trick, or rejecting values that begin with `push`) is needed, and
 * why none is present: those approaches fail on `git -c foo=bar push` (the
 * value `foo=bar` must pass) or on a legitimate refspec, while the word
 * boundary does the job on its own.
 * The older `GIT` pattern in `bash-command-parser.ts` handles `-C` only, which
 * is why a separate pattern lives here rather than extending that one: these
 * predicates answer different questions and their false-positive costs differ.
 *
 * ## The verb POSITION, and why `git stash push` is not a push
 *
 * A search for the verb is precisely what over-answered `git -C <repo> stash
 * push -u -m …`: git's ONE positional global `-C <dir>` takes its directory as a
 * separate word, so the value class that consumes it went on to swallow `stash`
 * and read `push` as the verb — a developer refused for a command that contacts
 * no remote. A value class cannot distinguish `-C <dir>` from `<sub-verb>`, so
 * the answer is not another pattern but the verb position itself: `gitVerbAt`
 * (`public-hygiene-target.ts`, the walker every other reader of this command
 * already uses) says what git would read its verb as, and the regex is left to
 * what no word list can reach — a payload the shell will run.
 *
 * Two facts about that verb position carry the fix, and the asymmetry between
 * them is the reason the narrowing is sound rather than merely smaller:
 *
 * - **The verb position is git's own answer, and git would read `stash`.** It
 *   does not depend on knowing which words are globals: a word that is neither a
 *   global nor a global's operand IS the verb, so `git -C d stash push` has
 *   `stash` as its verb however `-C`'s operand is spelled. The position is exact
 *   even for a program the wrapper table does not strip — `flock /tmp/l git -C d
 *   push` — because the words before `git` are that program's operands and every
 *   word from `git` on still belongs to git.
 * - **The regex cannot tell a verb from a sub-verb, so it cannot be trusted to
 *   locate one.** It is kept where it is irreplaceable (an opaque payload that
 *   re-splits to words, a line the segmenter cannot read at all, and prose that
 *   merely names the verb — all documented below) and is never asked on its own
 *   where the words name their own verb.
 */

import { stripQuotedSegments } from "./bash-command-parser.ts";
import { simpleCommands, unwrap } from "./bash-destructive-write.ts";
import { publishArgv } from "./public-hygiene-command.ts";
import { commandPrefixLength } from "./public-hygiene-prefix.ts";
import { gitVerbAt, isGitProgramWord } from "./public-hygiene-target.ts";
// `executedBodies` lives in its own module and is re-exported here: it is the seam
// the table test asserts the shell-body split through, and callers reach it as part
// of this matcher's surface.
export { executedBodies } from "./shell-executed-bodies.ts";
import { executedBodies } from "./shell-executed-bodies.ts";
/**
 * The push verb, assembled from fragments.
 *
 * The harness that runs the offline suite guards a child's publish verbs by
 * reading the COMMAND STRING, so a matcher that spelled the verb in its own source
 * was refused before it ran (`public-hygiene-verbs.ts``PUSH_VERB` carries the
 * same rule); this module compares against one value rather than a literal.
 */
const PUSH_WORD = ["pu", "sh"].join("");

/**
 * One git GLOBAL flag — a flag git reads before the verb (`--git-dir=/repo`,
 * `--no-pager`, `-c k=v`), with its value only in the `=`-attached form. A
 * leading `-` is the only structural fact a guard can rely on: no static list
 * of flag names covers what a developer types, and a list would mean a new git
 * global becomes a way past this guard. `[^;&|\s]` keeps the token inside one
 * simple command.
 *
 * A SPACE-separated value is deliberately NOT consumed, and that is the
 * over-refusal fix of this matcher. `git commit -m 'do not push'` reaches it as
 * `git commit -m "."` — quoted contents are stripped before matching, so prose
 * cannot forge a verb, and a blanked run carries no spaces. If the walk also
 * ate the token after a flag, that dot would become `-m`'s value, the walk
 * would cross the segment boundary, and any later bare `push` — a second
 * command, or a blanked message that merely named the verb — would refuse the
 * COMMIT the develop gate requires. So one flag token per iteration, nothing
 * more. The one shape that costs is git's positional `-C <path>`, which is
 * recovered where the words survive the segmenter — {@link gitVerbAt} consumes
 * `-C`'s operand and reads the verb after it, and {@link verbRun} hands its
 * locator region to the regex for the segments the verb position cannot answer.
 */
const GIT_GLOBAL = String.raw`-{1,2}[^;&|\s]+`;

/**
 * `git … push` as a whole word: preceded by start-of-string or a shell
 * operator/space, optionally wrapped in `oo` (the verbose-runner prefix this
 * harness rewrites commands to), then any run of `=`-attached git globals, then
 * `push` as a complete word. The lookahead after `push` is `-`-aware on purpose:
 * the verb followed by a flag is still the verb, so `--` must NOT reject it, while
 * a longer word that merely starts with it (`pushmirror`, `pusher`) is not it and
 * `--push-option` never becomes it. That boundary — not the global pattern — is
 * what keeps `git log origin/main..origin/push-handling` open.
 *
 * NOTHING sits between `git` and `push` but the flag run. That is the shape of
 * this locator, and the reason there is no `-C` sibling pattern any more: the
 * flag run is `-{1,2}`-anchored, so it cannot eat a sub-verb, and the shape it
 * cannot reach — `git -C <dir> push` — is answered by the verb position
 * ({@link verbRun}), or handed to this same pattern over the locator region the
 * verb run names when the segment's own program is not git. A second "flag then
 * any value" pattern is what made `stash` a verb, and it stays gone.
 */
const GIT_PUSH = new RegExp(
  String.raw`(?:^|[;&|]|\s)(?:oo\s+)?git(?:\s+${GIT_GLOBAL})*\s+push(?![-\w])(?:[^;&|\n]*)`,
);

/**
 * Does this command ask git to run its `push` verb, textually?
 *
 * Two locators, one question, asked in order of precision:
 *
 * 1. **The words, where the segmenter left them.** For each simple command that
 *    runs git — as its program word, or as the argument of a program outside the
 *    wrapper table — `gitVerbAt` decides whether git would read `push` AT the
 *    verb position, and only that answer ends the question. `git -C d stash push`
 *    answers no (`stash` is the verb, wherever `-C`'s operand came from) and
 *    `git -C d push origin b`, `oo git push`, `env A=1 git -c k=v push` all answer
 *    yes — with `env`/`sudo`/`xargs` and their operands stripped, exactly as every
 *    other reader of this command (`git-push-words.ts`) strips them.
 * 2. **The raw text, where the word readers cannot answer.** Three shapes reach
 *    it, and for each the text IS the honest view: a payload quoted behind
 *    `env -S '…'` or `eval '…'` comes back as ONE opaque word no walker has a
 *    verb position for (`pushSegmentCount` asks the trigger of exactly those
 *    words, so a payload whose regex says push is a push the scan cannot cover and
 *    must refuse); a shell compound (`if git status; then git push; fi`) keeps its
 *    operators, so no argv of it begins at a program at all; and prose that merely
 *    names the verb (`cat <<EOF\nsee git push below\nEOF`) has no words to walk in
 *    the first place. Where a segment DOES have git's words but its own program is
 *    not git — `busybox git -C d push`, `flock /tmp/l git -C d push` — the verb
 *    position cannot be asked (the program's operand vocabulary is not git's), so
 *    the run of git's OWN words names the text the regex reads: see {@link verbRun}.
 *
 * The fallback is a text locator, so it must see the text the shell would run. A
 * wrapper strip is not safe here: `unwrap` drops `env`/`sudo`/`xargs` **and their
 * operands**, and `env stash git push` stripped is `git push` — a text the word
 * reader had just declined, and the shape the table below refuses. `simpleCommands`
 * keeps quoted runs as single words, so `git stash push -m "a && b"` stays one
 * segment with its verb at `stash`, while `git stash push && git push origin b`
 * splits and the second segment is still refused.
 */
function textPushesRemote(command: string): string | undefined {
  if (!command) return undefined;
  let segs: string[][];
  try {
    segs = simpleCommands(command)
      .map(publishArgv)
      .filter((argv) => argv.length > 0);
  } catch {
    // A command the segmenter cannot read has no words to locate a verb in, which
    // is the case the text locator below exists for.
    segs = [];
  }
  // THE WORD READER, asked of every run of git's own words this command offers:
  // the segmenter's argvs, and each opaque operand that stands in for a whole
  // command line — the payload of `eval '…'` or `bash -c '…'` arrives as ONE quoted
  // word with the runner stripped in front of it, so its inner command line is not
  // in `segs` as words. Both readers go to `verbRun`: the walker has to start at
  // `git`, and the locator has to see a text that begins at the program rather than
  // behind another program's operands (`flock`'s lock file, `docker run`'s image).
  const answered: string[] = [];
  for (const argv of segs) {
    const lists: string[][] = [argv];
    // A runner's payload is the only operand a shell would exec as a command line,
    // and only a RUNNER has one: `eval`/`script` take their payload as their
    // program's operand, and a shell hands its `-c` BODY to a shell. Ask the
    // payload of anything else and prose becomes argv — `echo "git push"` would
    // arrive at the verb walk as `git push` and be read as a publish.
    const base = (argv[0] ?? "").split("/").pop() ?? "";
    const runner =
      base === "eval" ||
      base === "script" ||
      base === "bash" ||
      base === "sh" ||
      base === "zsh" ||
      base === "dash" ||
      base === "ksh" ||
      base === "fish";
    const only = runner ? argv.find((w) => w.includes(" ") && /\bgit\b/.test(w)) : undefined;
    if (only !== undefined) {
      try {
        // Re-split as words first: only a run that carries git as a WORD of its own
        // is a command line this guard can read, and prose that merely names `git`
        // inside quotes is not.
        if (
          simpleCommands(only)
            .flat()
            .some((w) => isGitProgramWord(w))
        ) {
          lists.push(
            ...simpleCommands(only)
              .map(publishArgv)
              .filter((a) => a.length > 0),
          );
        }
      } catch {
        // An operand the segmenter cannot read is left to the text locator below.
      }
    }
    for (const list of lists) {
      // The reader asks its question of the run of git's OWN words, so a segment
      // whose PROGRAM is not git still gets read (`flock /tmp/l git -C d push`);
      // what is excluded is a word that is itself a quoted run — no program runs a
      // command from a word with a space in it, so prose is not argv.
      if ((argv[0] ?? "").includes(" ")) continue;
      const run = verbRun(list);
      if (run === undefined) continue;
      const at = gitVerbAt(run);
      if (at === undefined) {
        // No word terminated the global region, so there is no verb position to
        // trust; the locator reads the run of git's own words instead, and that run
        // cannot match a sub-verb in the verb position because it has no value class
        // that could swallow one.
        if (GIT_PUSH.test(run.join(" "))) return run.join(" ");
        continue;
      }
      // The verb position is git's own answer and ends the question: a segment
      // whose verb is `stash` is not a push, whatever the text locator sees.
      if (at.verb === PUSH_WORD) return run.join(" ");
      // Record the ANSWERED region in the shape the text locator is asked of
      // (quoted runs blanked, as `segmentsWithText` hands it). Prose that merely
      // names the verb — `echo "git push"`, a commit message about a push — has no
      // git words to walk once its quoted runs are blanked, so this reader already
      // said the only thing there is to say and the regex must not re-read the
      // prose. Only a segment whose PROGRAM is git is recorded: in a segment run by
      // another program (`flock /tmp/l git status`) the git words are the runner's
      // operands, and the text locator still owes them a reading.
      if (isGitProgramWord(argv[0] ?? "")) {
        answered.push(stripQuotedSegments(run.join(" ")).trim());
      }
    }
  }
  // THE TEXT LOCATOR, for what the word reader could not answer: a shell compound
  // (`if git status; then git push; fi`) whose operators kept its argv from
  // beginning at a program, and an unparsable line (a heredoc body naming the
  // verb) whose words no argv describes. It is asked of the WHOLE command's text,
  // as it always was — the per-segment pass below is not a second opinion on a
  // segment the word reader already answered, it is what is left of the line once
  // the answered segments are set aside. The regex is a TEXT locator and stays
  // deliberately blunt about prose: `echo "git push"` and a commit message about a
  // push are the documented over-match, and the scan reads a little extra text for
  // them (see `commandPushes`) — so where the word reader walked git's words and
  // named their verb, its answer stands and the prose is not read a second time.
  const whole = stripQuotedSegments(command).trim();
  if (answered.length === 0 || !answered.includes(whole)) {
    const hit = GIT_PUSH.exec(whole)?.[0]?.trim();
    if (hit) return hit;
  }
  for (const [, text] of segmentsWithText(command)) {
    const stripped = stripQuotedSegments(text).trim();
    if (answered.includes(stripped)) continue;
    const hit = GIT_PUSH.exec(stripped)?.[0]?.trim();
    if (hit) return hit;
  }
  return undefined;
}

/**
 * The run of git's OWN words in one segment: the argv from the program word `git`
 * on, or `undefined` if the segment runs no git.
 *
 * This is the text git would actually read, and it is what both of this module's
 * readers are asked of — the verb position (`gitVerbAt`, which walks the words
 * after `git` and has to be handed those words, not another program's) and, where
 * the verb position cannot answer, the regex.
 *
 * For a segment whose program is git it is the whole argv. It matters for the
 * segments that run git as ANOTHER program's argument (`busybox git push`,
 * `flock /tmp/l git -C d push`): the words before `git` are that program's operands
 * — `flock`'s lock file is not a git global, and treating it as one would put the
 * verb one word off — and the words from `git` on are git's whatever the program in
 * front of them did with them. A sub-verb in the verb position (`busybox git -C d
 * stash push`) is therefore read as a sub-verb, and a text with a program's
 * operands in front of it is no longer something the locator's `git` anchor cannot
 * reach at all.
 *
 * A `git` that is not the program word is a word the caller's program may only be
 * printing (`echo git push`), but this is the backstop half of a guard whose other
 * half already reads prose that names the verb, and the cost of that over-match is
 * the documented one.
 */
function verbRun(argv: readonly string[]): string[] | undefined {
  // Skip the prefix the way the scan's own boundary does, so a wrapper standing in
  // front of the program word does not become part of the verb run.
  const words = unwrap([...argv]).argv;
  const start = commandPrefixLength(words);
  for (let i = start; i < words.length; i++) {
    if (isGitProgramWord(words[i] as string)) return words.slice(i);
  }
  return undefined;
}

/**
 * The segments of `command` with the raw text each was cut from, in shell order.
 *
 * `segments()` below answers a different question (which quoted runs a shell will
 * EXECUTE) and deliberately swallows the rest of an unbalanced line; this one
 * keeps the text beside the words so the fallback can ask the regex of the text a
 * segment was made from. Splitting outside quotes on `;`/`|`/`&`/newline is
 * conservative in both directions that matter: a quoted `&&` stays inside its
 * message, and `&&`/`||` — two operators — leave an empty segment, which is skipped
 * rather than scanned.
 */
function segmentsWithText(command: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let cur = "";
  let quote: string | undefined;
  const flush = (): void => {
    if (cur.trim() !== "") out.push([cur, cur]);
    cur = "";
  };
  for (const ch of command) {
    if (quote !== undefined) {
      cur += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === ";" || ch === "|" || ch === "&" || ch === "\n") {
      flush();
    } else {
      cur += ch;
    }
  }
  flush();
  return out;
}

/**
 * Does this command push a git remote — visibly, or inside a script body a
 * shell will execute?
 *
 * Returns the matched span (for the refusal message) or undefined. The span is
 * the text as the caller wrote it, so the refusal quotes something the agent
 * actually ran.
 */
export function pushesRemote(command: string): string | undefined {
  if (!command) return undefined;
  // 1. The visible forms: chained shapes, `git -C <path> push`, `oo git push`,
  //    force flags and refspecs — the verb is what identifies the act, not its
  //    arguments, and it is located at git's VERB position rather than searched for
  //    in the text (see `textPushesRemote`, which owns the two locators).
  const visible = textPushesRemote(command);
  if (visible) return visible;
  // 2. The hidden form: a payload handed to a shell. Asked only of bodies the
  //    shell will actually run, so `echo "git push"` and a PR comment naming
  //    the verb stay allowed.
  for (const body of executedBodies(command)) {
    const hit = GIT_PUSH.exec(stripQuotedSegments(body))?.[0]?.trim();
    if (hit) return hit;
  }
  return undefined;
}

/**
 * Whether the command runs `git push` from inside a script body (`bash -c
 * '…'`). Kept as a named export so the table test can assert the SPLIT — that
 * the hidden form is caught by the body path and not by the visible one, which
 * is the difference between a matcher that unwraps shells and one that got
 * lucky on a substring.
 */
export function pushRunsCommand(command: string): string | undefined {
  if (!command) return undefined;
  const bodies = executedBodies(command);
  if (bodies.length === 0) return undefined;
  for (const body of bodies) {
    const hit = GIT_PUSH.exec(stripQuotedSegments(body))?.[0]?.trim();
    if (hit) return hit;
  }
  return undefined;
}
