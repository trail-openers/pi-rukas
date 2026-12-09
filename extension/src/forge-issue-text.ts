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
import { issueText, markedCommentBodies } from "./forge-overflow.ts";
import type { ReadBackRun } from "./forge-read-back.ts";

/** The thread read's bound: the same one the comment confirmation uses. */
const THREAD_MAX_BUFFER = 4 * 1024 * 1024;

/**
 * The issue's description and its author, read apart rather than mapped whole.
 *
 * NOT the adapter's issue mappers: `mapGhIssue`/`mapGlIssue` REQUIRE `state`,
 * `url`/`web_url` (and `iid` for GitLab), and a thread reply — `gh issue view
 * --json comments`, or the notes endpoint — answers the description and the
 * author alone. Mapping such a row whole threw, the throw was swallowed, and the
 * whole text of a compactly filed issue read back as empty: exactly the failure
 * this seam exists to prevent, and invisible to a fake that answers one canned
 * row. What the read needs is the two fields the author rule and the body are
 * made of, so it reads just those. The author is spelled per forge (`login` on
 * GitHub, `username` on GitLab) because that IS the per-forge shape.
 */
function descriptionAndAuthor(
  forge: ForgeType,
  stdout: string,
): { body: string; author: string | undefined } {
  const o = asRecord(stdout);
  const text = forge === "github" ? o.body : o.description;
  const who = o.author as Record<string, unknown> | null | undefined;
  const login = forge === "github" ? who?.login : who?.username;
  return {
    body: typeof text === "string" ? text : "",
    author: typeof login === "string" ? login : undefined,
  };
}

/**
 * The issue's full text: its description plus the marked overflow comments the
 * issue's author posted.
 *
 * Two reads, in the only order that is not two moments of a moving forge
 * presented as one answer: the description is read FIRST, and its author is what
 * the thread rows are compared against. Reading the thread first would let a
 * comment posted between the two reads decide which rows counted.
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
  }).catch(() => "");
  const marked = markedCommentBodies(forge, thread, view?.author);
  // A thread the forge answered with nothing is no thread at all, and one marked
  // row equal to the description is the same bytes twice (a forge that echoes the
  // body into its own first note): the description alone is the answer either way.
  const parts = marked.filter((m) => m !== body);
  return parts.length === 0 ? body : issueText(body, parts);
}
