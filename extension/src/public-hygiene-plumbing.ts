/**
 * public-hygiene-plumbing — the git plumbing verb that writes a COMMIT object,
 * and the message it carries (#2672 slice 2).
 *
 * `git commit-tree <tree> -p <parent> -m <msg>` is how a commit is built without
 * the index or the worktree, and it is the form the driver's own develop,
 * fix-pass and teardown steps run in process. Its message becomes a published
 * commit message the moment anything pushes the object, so it is the same publish
 * surface as `git commit -m`. Until now it was neither: the commit reader declined
 * any argv whose verb word was not exactly `commit` (git's own answer for the
 * plumbing form is `commit-tree`), while the raw-text backstop — whose commit arm
 * is `git` … `commit` … with a message flag — matched it. One command, two
 * opposite answers, and the one a developer actually runs was refused as a publish
 * nobody could see.
 *
 * ## Registered positively, not by loosening the backstop
 *
 * The raw-text commit arm is left exactly as loose as it was. Relaxing it is the
 * fail-OPEN that backstop exists to close: the READER is what has to recognise
 * the verb, and the cluster grammar in `public-hygiene-commit-flags.ts` is what
 * has to read the message. This module owns the verb answer and the message
 * refusal; the flag tables, the cluster reader and the bounded file reader all
 * stay owned by the commit reader's modules.
 *
 * ## The tree operand is never the message
 *
 * `commit-tree`'s first positional argument is a TREE object id, not prose, and a
 * reader that collected the words after the verb as prose would scan a sha and
 * never open the file named by `-F`. This reader therefore takes text from a
 * message flag only (`-m`/`--message`, `-F`/`--file`, their glued and bundled
 * spellings, all owned by the cluster reader) and refuses the shapes whose message
 * it cannot see at all: standard input, and a message taken from another commit.
 *
 * ## A message refusal carries its own whole sentence
 *
 * The generic unreadable remedy appends body-file advice, which is the fix for a
 * `gh` publish and not for this one. A plumbing message problem therefore carries
 * `selfRefusal: true` and prints this module's sentence: the cause, and the
 * denylist LINE NUMBER when a term matched — never the term. The guard's own text
 * pass still decides the ordinary verdict (location plus line number), so nothing
 * here changes what a clean or dirty message prints except by making the message
 * reachable at all.
 *
 * ## Where the denylist match is DECIDED
 *
 * This module matches nothing. It hands the message to the scan's `texts`; the
 * SHARED hit pass — `firstHit()` in `public-hygiene-hit.ts`, which asks
 * `publicTextProblem()` in `public-denylist.ts` (whose `matchDenylist()` line is
 * the one that returns the entry's LINE NUMBER) — decides whether one of the
 * operator's entries sits in it, and that pass is where a dirty message becomes a
 * refusal naming a denylist line. What this module decides is only the SHAPE a
 * plumbing message refusal has: {@link scanCommitTree}'s marking loop is the one
 * line that turns the shared readers' clauses into this module's whole sentence,
 * and {@link selfProblem} is the one problem this module raises itself.
 *
 * So the rows that go red on a mutation of the shared match line
 * (`matchDenylist`'s `return { line: entry.line }`) are the shared pass's own
 * suites, named here rather than re-proved through this verb's renderer:
 * `test-public-denylist.ts` (its `matchDenylist` rows assert the matched ENTRY'S
 * LINE NUMBER, and that a clean text matches nothing), `test-public-hygiene-guard.ts`
 * (the refusal names the denylist line number), `test-public-hygiene-roots.ts` (a
 * read file whose entry fires is cited as `denylist line 2`) and
 * `test-public-hygiene-no-leak.ts` (the denylist refusal names its line). Each
 * prints the denylist LINE NUMBER through that one match line, which is the fact a
 * mutation of it destroys; a fourth copy here would assert the same line through
 * one more verb and could not catch anything those four cannot.
 */

import { REUSED_MESSAGE_REASON, namesCommitMessageFlag } from "./public-hygiene-commit-flags.ts";
import { COMMIT_FLAG_READERS } from "./public-hygiene-commit-message.ts";
import { commitMessageReuseOf } from "./public-hygiene-commit-reuse.ts";
import { isAssignment } from "./public-hygiene-operands.ts";
import type { PublishScan, ScanProblem } from "./public-hygiene-types.ts";

/** The plumbing verb that builds a commit object from a tree, a parent and a message. */
export const COMMIT_TREE_VERB = ["commit", "-", "tree"].join("");

/** The surface every text and problem of this reader is reported under. */
const LOCATION = "commit message";

/**
 * Does this argv run `git commit-tree`?
 *
 * The verb is the FIRST word after `git` and its global options, which is where
 * git reads it. Locating the verb by a word search instead is how
 * `docker run image commit-tree -m x`, or a `git log` whose operand happens to be
 * the word `commit-tree`, would be read as a publish: this reader is a claim about
 * a command that really ran git's plumbing, so it is made only where git itself
 * would run it.
 */
export function isCommitTreeArgv(argv: readonly string[]): boolean {
  let i = 0;
  while (i < argv.length && isAssignment(argv[i] ?? "")) i++;
  const program = argv[i] ?? "";
  if (program === "" || program.includes(" ")) return false;
  if ((program.split("/").pop() ?? "") !== "git") return false;
  i++;
  while (i < argv.length) {
    const w = argv[i] ?? "";
    if (w === "") {
      i++;
      continue;
    }
    if (w.startsWith("-")) {
      // Only git's two pre-verb globals take their value as a SEPARATE word; an
      // unknown flag that consumed its follower would move the verb off the word
      // git reads it at, and a `--git-dir`/`--work-tree` push is refused elsewhere.
      i += w === "-C" || w === "-c" ? 2 : 1;
      continue;
    }
    return w === COMMIT_TREE_VERB;
  }
  return false;
}

/**
 * The refusal for a `commit-tree` message this guard could not read, or for one
 * that matched the operator's list.
 *
 * The renderer's two defaults do not fit this surface: the generic unreadable
 * remedy appends body-file advice a `commit-tree` has no use for, and the
 * backstop's sentence says the guard could not see the publish — untrue here, where
 * the verb, the flags and the operand were all read. So the sentence is owned
 * here, and it names a cause and a line number rather than a term.
 */
export function commitTreeMessageReason(cause: string, line?: number): string {
  // The subject is this module's own, because the renderer prints a self-refusal
  // verbatim and adds none: a sentence that named no verb told the operator the
  // commit message was unreadable without saying which command's message it was.
  const subject = `The ${LOCATION} of the ${COMMIT_TREE_VERB}`;
  const what =
    line === undefined
      ? `${subject} ${cause.trim().replace(/\.$/, "")}.`
      : `A private-denylist entry matched ${subject.toLowerCase()} (denylist line ${line}).`;
  const fix =
    line === undefined
      ? "Fix why the message could not be read and run the command again \u2014 pass it with -m on the command line or -F <message-file>."
      : "Rewrite the message without that term, then run the command again.";
  return [
    "Refused: this publish could not be checked, and an unchecked publish is not a clean one.",
    what,
    `${fix} The term itself is deliberately not repeated here, because this message reaches the transcript and the run log. If this publish is genuinely fine, an operator can set PI_ENSEMBLE_PUBLIC_HYGIENE=0.`,
  ].join("\n");
}

/**
 * Read the message of a `git commit-tree` into the scan; returns whether this argv
 * is the plumbing verb, so the caller has nothing else to ask when it is not.
 *
 * Like every other verb reader, `publishes` and `publishKind` are set BEFORE any
 * operand is read: the scan's substitution rule and its fail-closed invariant need
 * a surface to name even when the word splitter cut an operand in half.
 */
export function scanCommitTree(argv: string[], cwd: string, scan: PublishScan): boolean {
  if (!isCommitTreeArgv(argv)) return false;
  scan.publishes = true;
  scan.publishSurface = LOCATION;
  scan.publishKind ??= LOCATION;
  // A message lifted from another commit (`-c`/`-C`, `--reuse-message`) is text
  // this reader cannot reach at all, and the reason is the commit reader's own
  // constant so the two verbs cannot drift on what reuse means. Asked of the
  // verb's OWN words (see `commitMessageReuseOf`): a `-p <commit>` parent is not a
  // reuse flag, and the driver's own plumbing calls all carry one — reading the
  // whole argv would refuse every one of them as "message comes from another
  // commit" while git writes the `-m` text the command plainly carries.
  if (commitMessageReuseOf(argv, COMMIT_TREE_VERB)) {
    scan.problems.push(selfProblem(LOCATION, REUSED_MESSAGE_REASON));
    return true;
  }
  // A message flag anywhere in the argv NAMES the surface, which is what the
  // scan's fail-closed invariant reads: a command that names a message flag the
  // readers below cannot parse must be refused rather than pass with no text.
  scan.textSurfaceNamed = scan.textSurfaceNamed === true || namesCommitMessageFlag(argv);
  // The SAME three readers `git commit` runs, in the same order: the bundled
  // clusters, the text flags, the file flags. They are handed the whole argv on
  // purpose - each recognises only its own word shapes and ignores every other,
  // so the tree and parent operands contribute nothing, which is the requirement
  // that a `<tree>` is never read as the message. A second flag grammar here would
  // drift from the first, and the two verbs would then disagree on one spelling of
  // one flag.
  const before = scan.problems.length;
  for (const part of COMMIT_FLAG_READERS) {
    part(argv, cwd, scan);
  }
  // A problem the shared reader pushed is a plain problem, and the renderer would
  // append body-file advice to it - `gh`'s remedy, which no `commit-tree` has. The
  // problems this verb reports are this module's sentence, so they are marked here,
  // where the shared readers' output becomes this verb's verdict.
  //
  // The `=== true` test is the marking itself, and it is what makes the sentence
  // this verb owns be the one printed: `refusalFor()` reads the flag, and without
  // it the renderer wraps the clause in its own subject and appends the body-file
  // remedy, which is the advice this module exists to withhold.
  for (const problem of scan.problems.slice(before)) {
    if (problem.selfRefusal === true) continue;
    problem.reason = commitTreeMessageReason(problem.reason);
    problem.selfRefusal = true;
  }
  return true;
}

/** A problem this verb reports with its own whole sentence, so the renderer appends nothing. */
function selfProblem(location: string, reason: string): ScanProblem {
  return { location, reason: commitTreeMessageReason(reason), selfRefusal: true };
}
