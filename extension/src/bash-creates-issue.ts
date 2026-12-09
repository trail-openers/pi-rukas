/**
 * bash-creates-issue — does this bash command create a forge issue?
 *
 * Two doors, both forges, all roles, all modes (#598, widened for the REST door
 * by #2937). The mode-independent issue-creation guard
 * (`issue-creation-guard.ts`, reached by the parent and by both child entry
 * points ahead of every trust/sandbox bypass) consults this and nothing else, so
 * this file is the single place the door is drawn.
 *
 *   - the COMMAND door: `gh issue create …` / `glab issue create …`, bare, behind
 *     the `oo` wrapper, or chained after any other command;
 *   - the REST door: `gh api …` / `glab api …` POSTing to the issues collection,
 *     in every spelling of the method, the body flags and the collection path.
 *     That half is `bash-issues-rest.ts`, and one classifier serves the parent
 *     guard and both child guards because a second copy drifts — which is exactly
 *     what let an ops child file 87 junk issues through `glab api` in a field run.
 *
 * Quoted segments are stripped before either door is judged (see
 * `stripQuotedSegments`), so a command that merely MENTIONS the verb in an
 * argument is not blocked.
 */

import { stripQuotedSegments } from "./bash-command-parser.ts";
import { createsIssueViaRest } from "./bash-issues-rest.ts";

/**
 * Which doors the caller has armed. Both are open by default — the guard asks for
 * nothing — and the escape hatches in `issue-creation-guard.ts` close ONE of them,
 * so a run can arm the REST door alone (`PI_ENSEMBLE_ALLOW_DIRECT_ISSUE_REST=1`)
 * with the verb door still refused. The default is the closed-hatch state, which is
 * the fail-closed direction: a caller that passes nothing gets both doors.
 */
export interface IssueDoors {
  commandDoor?: boolean;
  restDoor?: boolean;
}

export function createsIssue(command: string, doors: IssueDoors = {}): string | undefined {
  // The one cheap guard in front of both doors. The classifier reads command TEXT on
  // every bash tool_call, and its full walk costs a few milliseconds per 100 KB of
  // command; a command that names no forge CLI at all is settled here instead. The
  // fold removes the four bytes whose only job is to quote, so the spellings the
  // tokenizer exists for — `gl''ab`, `g\h`, `$'gh'` — still spell a whole forge word
  // here and are judged exactly as before. Nothing is excused by the bail-out: a
  // command it lets past carries no forge word in any spelling, and neither door has a
  // rule that reads one.
  if (!FORGE_WORD.test(fold(command))) return undefined;
  if (doors.commandDoor !== false) {
    const c = stripQuotedSegments(command);
    // The FOLDED shape is judged as well, because the stripper deletes a quoted run and
    // a run can BE the program word: `gh'' issue create` / `$'glab' issue create` /
    // `g\h issue create` are calls the shell executes and the stripped text does not
    // name a CLI at all (`$ issue create`, `g\h …`). The fold only ARMES a candidate —
    // `foldQuotes` also blanks the verb's own delimiters, so `echo 'gh issue create'`
    // would otherwise read as a call. What has to hold is that the verb is spelled by
    // UNQUOTED bytes (`gh'' issue create`, where `issue create` survives stripping) and
    // the program word is quoted or escaped, so the stripped shape misses it and the
    // folded shape does not.
    const issueCreate =
      COMMAND_DOOR.exec(c) ??
      (VERB_INTACT.test(c) && FOLDED_QUOTED_PROGRAM.test(command)
        ? COMMAND_DOOR.exec(fold(command))
        : null);
    if (issueCreate?.[0]) return issueCreate[0].trim();
  }
  // The REST door's own argv arm is reached through this caller only with
  // `argv === undefined`: the forge exec seam asks `createsIssueViaRest` directly.
  return doors.restDoor === false ? undefined : createsIssueViaRest(command);
}

/**
 * The command with its four quoting bytes folded away.
 *
 * A fold, not a parse: it answers only "could any of these bytes spell a forge word",
 * and every judgement that follows reads the command properly. The bytes are the ones
 * whose sole role is quoting — a single quote, a double quote, a backslash and a dollar
 * — and each of the three tokenizer spellings collapses to what bash hands the CLI.
 */
const fold = (command: string): string => command.replace(/['"\\$]/g, "");

/**
 * A whole `gh`/`glab` word in a command whose quoting bytes are folded.
 * Case-folded, because a doc-pasted command capitalises a program name as often as
 * not; the word boundary is what keeps `--slug` or `loghterm` from arming the door.
 */
const FORGE_WORD = /\b(?:gh|glab)\b/i;

/**
 * The verb door: `gh`/`glab` (bare, behind `oo`, or chained after another command)
 * followed by `issue create`. Hoisted out of the function so the per-call regular
 * expression it used to build on every bash tool call becomes one compile.
 */
const COMMAND_DOOR = new RegExp(
  "(?:^|[;&|]|\\s)(?:oo\\s+)?(?:gh|glab)\\s+issue\\s+create(?:\\s|$)",
);

/**
 * Does the stripped command still carry the quote bytes a program word was hidden in?
 *
 * The gate on the folded re-read. Stripping deleted the run and left its neighbours —
 * `gh''` keeps its letters, `$'glab'` leaves `$`, `g\h` keeps the backslash — so this
 * asks only whether ANY quoted or escaped word sits in the command. It deliberately
 * does not require the quote bytes to touch the forge word: the folded pass has already
 * to name a whole forge word, and the alternative (a byte-position test) is how a door
 * starts reading one guard's stripper as another's fact. A `--body` the user quoted
 * around a whole `gh issue create` phrase is held by the fold; that is an availability
 * cost, never a write that ran, and the verb door has no allowed shape that needs it.
 */
const FOLDED_QUOTED_PROGRAM = /['"\\]|\$\w*|\$'/;

/**
 * The verb spelled by bytes the stripper left in place.
 *
 * The gate on the folded re-read, and the reason a quoted MENTION stays open:
 * `echo 'gh issue create'` loses its whole verb to the stripper, so this fails and the
 * fold is never consulted. A quoted PROGRAM word (`gh'' issue create`, `$'glab' issue
 * create`) keeps its verb — the run that went away was the word before it — so this
 * passes and the fold reads the call the shell would actually execute.
 */
const VERB_INTACT = /(?:^|[;&|]|\s)(?:oo\s+)?\S*\s+issue\s+create(?:\s|$)/;
