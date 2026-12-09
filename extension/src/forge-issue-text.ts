import { authorNameOf } from "./forge-author.ts";
/**
 * forge-issue-text — the ONE read that answers "what text does this issue
 * carry?", implemented per forge behind the adapter's seam.
 *
 * A filing over the byte budget files a compact description and posts the whole
 * drafted spec as the issue's first comment, under a fixed marker. Everything
 * downstream that reads a ticket's contract — lean's direct prompt builder and the
 * direct certificate's spec reader — must then see body + overflow as one text,
 * or a spec split across two writes would parse differently from one written
 * whole. One read per forge, behind one seam, is what keeps them seeing the same
 * bytes; a second reader that reconstructed the text its own way is how two
 * components come to disagree about one ticket.
 *
 * The author check lives in `forge-overflow.ts` and is the whole of the safety:
 * the marker is a fixed string anyone can post, and only a row the FORGE says the
 * issue's author wrote contributes text. A thread the forge would not answer is
 * the body alone — never an empty string, which would read as "the ticket carries
 * nothing".
 */
import * as cmds from "./forge-commands.ts";
import type { ForgeType } from "./forge-detect.ts";
import { asRecord } from "./forge-mapping.ts";
import { issueText, markedCommentBodies, overflowMarker } from "./forge-overflow.ts";
import type { ReadBackRun } from "./forge-read-back.ts";

/** The thread read's bound: the same one the comment confirmation uses. */
const THREAD_MAX_BUFFER = 4 * 1024 * 1024;

/**
 * The issue's description and its author.
 *
 * NOT the adapter's issue mappers, and deliberately so — see the 'Declined with
 * reason' entry in this PR: `mapGhIssue`/`mapGlIssue` REQUIRE `state`, `url`/
 * `web_url` (and `iid` for GitLab), and a thread reply — `gh issue view --json
 * comments`, or the notes endpoint — answers the description and the author alone.
 * Mapping such a row whole threw, the throw was swallowed, and the whole text of a
 * compactly filed issue read back as empty: exactly the failure this seam exists to
 * prevent, and invisible to a fake that answers one canned row. What the read needs
 * is the two fields the body and the author rule are made of, so it reads just
 * those. The AUTHOR, though, comes from the one shared reader (`forge-author.ts`) the
 * thread rows go through as well: the author rule's comparison is only as good as
 * both sides spelling an author the same way, and that half of the duplication is
 * what this module no longer carries.
 */
function descriptionAndAuthor(
  forge: ForgeType,
  stdout: string,
): { body: string; author: string | undefined } {
  const o = asRecord(stdout);
  const text = forge === "github" ? o.body : o.description;
  return {
    body: typeof text === "string" ? text : "",
    author: authorNameOf(forge, o),
  };
}

/**
 * Does this description say its full text lives in the marked first comment?
 *
 * A compact filing's description ends with a pointer line naming the marker, so the
 * description alone is a promise about a comment, not a contract. The check is on
 * the marker text rather than the pointer's prose, because the pointer is written
 * from {@link overflowMarker} and the marker is the only string both sides share.
 */
function pointsAtComment(body: string): boolean {
  return body.includes(overflowMarker());
}

/**
 * The issue's full text: its description plus the marked overflow comment the
 * issue's author posted.
 *
 * Two reads, in the only order that is not two moments of a moving forge
 * presented as one answer: the description is read FIRST, and its author is what
 * the thread rows are compared against. Reading the thread first would let a
 * comment posted between the two reads decide which rows counted.
 *
 * A thread read that FAILS is swallowed ONLY when the description did not point at
 * a comment: an unpointed description is the whole contract, and a thread we cannot
 * read costs nothing. When it DID point at one, the missing half is the contract
 * itself, and returning the description alone would answer a partial text as
 * complete — the builder would then plan from a spec with its criteria cut out.
 * That case throws, so the caller reads an error where a half spec used to read as
 * an answer.
 */
export async function readIssueText(
  forge: ForgeType,
  run: ReadBackRun,
  number: number,
): Promise<string> {
  const view = await run(cmds.issueViewCmd(forge, number), (stdout) => {
    if (stdout.trim() === "") return undefined;
    try {
      return descriptionAndAuthor(forge, stdout);
    } catch {
      return undefined;
    }
  });
  // A description the forge would not answer is no description at all: the thread
  // may still carry the whole contract, and an empty body is the honest answer.
  const body = view?.body ?? "";
  const thread = await run(cmds.issueCommentsCmd(forge, number), (stdout) => stdout, {
    maxBuffer: THREAD_MAX_BUFFER,
  }).catch(() => undefined);
  if (thread === undefined && pointsAtComment(body)) {
    throw new Error(
      `issue ${String(number)}'s description says its full spec is the first comment marked "${overflowMarker()}", but the comment read did not answer — refusing to pass the description alone off as the issue's full text`,
    );
  }
  const marked = markedCommentBodies(forge, thread ?? "", view?.author);
  // A thread the forge answered with nothing is no thread at all, and one marked
  // row equal to the description is the same bytes twice (a forge that echoes the
  // body into its own first note): the description alone is the answer either way.
  const parts = marked.filter((m) => m !== body);
  return parts.length === 0 ? body : issueText(body, parts);
}
