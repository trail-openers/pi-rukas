/**
 * forge-body-transport — what the forge layer guarantees about a body it is
 * about to publish, and what it demands back after the write.
 *
 * In a self-hosted GitLab field run, comments landed whose entire body was the
 * literal text `@` followed by a file path. The writer that produced them handed
 * a body STRING to a builder whose other arm takes the path of a temp file, and
 * the transport expanded `@path` into whatever that path named — so the note the
 * forge stored was the pointer, never the prose. The writers are fixed; nothing
 * here is about them. What the layer lacked was a rule of its own: every body
 * published through `createForge` goes through `withBodyFile` below, so this is
 * the one place a rule can hold for every writer on both forges, present and
 * future, instead of living as prose in the comment beside the seam.
 *
 * Two guarantees, both cheap and both deterministic:
 *
 *   1. `refusePathTokenBody` REFUSES, before a command is built and therefore
 *      before any network call, a body whose whole text is a single `@`-prefixed
 *      token naming a path. That shape is never prose an author meant and always
 *      the transport's marker — a body that IS a pointer is a body that was lost
 *      upstream of the forge, and posting it files bytes nobody wrote.
 *
 *   2. `readBackStoredText` reads the stored text back from the forge after the
 *      write and compares it with the bytes that were sent (line endings, GitHub's
 *      ASCII control-character removal, and the run of trailing newlines
 *      normalised, because the CLIs and forges differ in how they transport them).
 *      A write the forge did not honour is reported as a failed write naming both
 *      lengths, never as a success — the original defect answered 201 and printed a URL,
 *      so exit status was never the evidence.
 *
 * The read-back's reason to exist is the merge guard's disclosure condition,
 * which decides partly on what a PR comment SAYS:
 * `lensComments.some(c => c.includes(lensResidualsMarker(...)))`. A round-capped
 * merge is licensed by that marker, and a body stored as `@/tmp/…/body.md`
 * contains no marker — so the guard refuses, correctly, for a reason nobody
 * stated. Confirming the stored bytes here names the real cause (the post did not
 * store what was sent) instead of leaving it buried under a disclosure refusal.
 * It also keeps the negative honest: when a body legitimately carries no marker,
 * the read-back has confirmed the forge stored it verbatim, so the absence is the
 * forge's answer and not an artefact of a post that never landed.
 */

import { forgeBodyTransportGuardsEnabled } from "./forge-body-transport-switch.ts";
import type { ForgeType } from "./forge-detect.ts";

/**
 * The shape of the whole rule, spelled once: a leading `@`, then one run of
 * non-whitespace that names a location, and at least one path SEPARATOR among them.
 *
 * The separator is what makes it a location rather than a word. `@all`, `@reviewer`
 * and `@here` are ordinary GitLab/GitHub mentions and an author writes them on
 * purpose; `@/tmp/x` and `@./body.md` name a file and nobody writes a comment whose
 * entire text is one. `.` and `..` are reached through the separator rule too — a
 * relative path is the same lost body as an absolute one. The temp paths the forge
 * layer itself mints are extension-less (`forge-<prefix>-XXXXXX/body.md`), so an
 * extension would be the wrong requirement and any character that can appear in a
 * real path — `:` for a Windows drive, `()`, `[]`, `%` for the names build tools
 * give a directory — has to be allowed.
 *
 * Both separators count. `\` is the Windows one, and a lost body on a Windows host
 * is the same defect as a lost body on a POSIX one (`@C:\Users\x\body.md`, or an UNC
 * pointer `@\\host\share\body.md`): a mention never contains a backslash, so
 * accepting it as a separator costs nothing that the mention exemption protects.
 */
const PATH_TOKEN = /^@([^\s]+)$/;

/**
 * Does the whole text read as one `@`-prefixed path token?
 *
 * WHOLE, and that is the whole of the safety: a body that merely contains such a
 * token is ordinary prose quoting a path (`see @src/foo.ts`) and must post. Only
 * the body that is nothing but the pointer is the transport's own marker shape.
 * Whitespace around it is the same body — both CLIs receive the trimmed value.
 */
export function isPathTokenBody(body: string): boolean {
  const token = PATH_TOKEN.exec(body.trim())?.[1];
  // A name with no separator is a mention, not a file: glab's own `@` convention
  // reads a FILE, and a token that cannot name one cannot have come from it. Both
  // separators name one — see `PATH_TOKEN` for why the backslash is not a mention
  // character. The `??` is for the non-matching case, where there is no token.
  return token?.includes("/") === true || token?.includes("\\") === true;
}

/**
 * The refusal's subject: the seam that was handed the body.
 *
 * One name per writer, not one per noun-per-forge: the reader of a refusal is
 * looking for the post path that lost the body, and a GitLab MR comment and a
 * GitHub PR comment are different commands through different builders even though
 * they are the same seam. `issue create` is its own name rather than a shared
 * "create" because its body reaches the CLI as argv on GitLab and as a file on
 * GitHub, and which of those a reader is chasing is the first thing they need.
 */
export type BodyWriter =
  | "issue comment"
  | "issue create"
  | "issue edit"
  | "pull request comment"
  | "pull request create"
  | "pull request edit"
  | "merge request comment"
  | "merge request create"
  | "merge request edit";

/**
 * The refusal for a path-token body, naming both halves the operator needs: the
 * CAUSE (`glab api`'s `-F/--field` reads the file behind an `@` value, so this
 * body would post the pointer rather than prose) and the WRITER that handed it
 * over, which is where the lost body actually is.
 */
export function pathTokenBodyRefusal(writer: BodyWriter, body: string): string {
  const token = body.trim().slice(0, 120);
  return `forge ${writer}: refusing to post a body that is only the path reference "${token}" — glab api's --field expands a value that starts with @ into the file it names, so this body would store the reference instead of the text; the caller lost the body upstream of the forge (a body it means to publish has no leading @ in it)`;
}

/**
 * Does this body have to be refused? The classifier behind the named mutant switch.
 *
 * One call site for every writer, so `PI_ENSEMBLE_FORGE_BODY_TRANSPORT=0` restores
 * the unguarded path for all of them at once rather than for whichever writer
 * remembered to ask. The switch is what lets the refusal rows be OBSERVED failing —
 * a gate nobody has seen red proves nothing.
 */
export function refusePathTokenBody(body: string): boolean {
  return forgeBodyTransportGuardsEnabled() && isPathTokenBody(body);
}

/**
 * Should this write's stored text be read back and compared? Same switch, separate
 * question: the two guarantees are removed together because the mutant is "the
 * forge layer had no rule about bodies", which is one defect and one baseline.
 */
export function readBackEnabled(): boolean {
  return forgeBodyTransportGuardsEnabled();
}

/**
 * A read-back result: the forge agreed, could not be consulted, or disagreed.
 *
 * `ok` is present on every variant and `undefined` exactly when the forge could
 * not be read, so a caller branches on `ok === false` / `ok === true` and cannot
 * collapse "unconfirmed" into either of the other two. That distinction is the
 * point of the shape: a forge that answers no stored text has NOT confirmed the
 * write, and an absence a caller can read as a pass is how a gate starts reporting
 * a confident wrong answer.
 */
export type ReadBack = {
  ok: true | false | undefined;
  /** Why the write failed, or why it could not be confirmed. Absent on `ok: true`. */
  reason?: string;
};

/** A stored body and the forge row identity needed to distinguish it from a stranger's row. */
export type StoredTextRow = {
  body: string;
  id?: string | number;
  /** Canonical row URL; GitHub GraphQL ids are not always numeric. */
  url?: string;
};

export type StoredTextInput = string | StoredTextRow;
export type StoredTextResult = StoredTextInput | StoredTextInput[];

/**
 * Compare what the forge stores with what was sent.
 *
 * `readStored` is the seam's one forge read — it returns the stored text (or, for a
 * thread read, every text on the page it answered), or throws / rejects. A read the
 * forge would not answer is the forge saying NOTHING, never a failed write. Three
 * outcomes, never a fourth:
 *
 *   - a row equals what was sent after line-ending/trailing-newline normalisation,
 *     or equals the sent text after GitHub's ASCII control removal: `ok`. An exact
 *     row anywhere confirms the write when the post's own row cannot be identified.
 *     When it can be identified, that row decides instead: a foreign matching row
 *     cannot confirm a different post, and the post's stored path remains a failure.
 *   - the stored text is itself a path token: a failed write naming it, because
 *     that is precisely the original defect and a success line would be the lie
 *     this module exists to stop.
 *   - any other difference: a failed write carrying BOTH lengths, so a reader
 *     tells a truncation from a rewrite without fetching the comment again.
 *   - the read itself could not be made: a NAMED SKIP, not a pass and not a
 *     failure. Absence is distinguishable from agreement — the caller reports
 *     that the write is unconfirmed and why — and a forge that cannot be read
 *     must not turn a good post into a failed one.
 *
 * `forge` selects the storage normalisation: GitHub alone drops ASCII controls.
 * The default keeps the existing three-argument read-back call on GitHub; GitLab
 * callers pass their forge so a control removed there remains a disagreement.
 */
export async function readBackStoredText(
  writer: BodyWriter,
  sent: string,
  readStored: () => StoredTextResult | Promise<StoredTextResult>,
  forge: ForgeType = "github",
  ownRowId?: string | number,
): Promise<ReadBack> {
  let stored: StoredTextResult;
  try {
    stored = await readStored();
  } catch (err) {
    return {
      ok: undefined,
      reason: `forge ${writer}: stored text not confirmed — the read-back could not run (${
        (err as Error)?.message ?? String(err)
      })`,
    };
  }
  const want = normaliseLineEndings(sent);
  const rows = (Array.isArray(stored) ? stored : [stored]).map((row) => ({
    id: typeof row === "string" ? undefined : row.id,
    url: typeof row === "string" ? undefined : row.url,
    body: normaliseLineEndings(typeof row === "string" ? row : row.body),
  }));
  // A page with no text rows is the read saying nothing — not a disagreement with
  // texts that were never there.
  if (rows.length === 0) {
    return {
      ok: undefined,
      reason: `forge ${writer}: stored text not confirmed — the read-back answered no text`,
    };
  }
  // GitHub control removal is one-directional: it can explain bytes GitHub dropped
  // from the sent body, never bytes inserted into the stored body. Prefer an exact
  // match, then its control-normalised form.
  const lastRow = rows[rows.length - 1] ?? { body: "" };
  const wantWithoutControls = forge === "github" ? normaliseStoredText(sent) : want;
  const matches = (row: (typeof rows)[number]) =>
    row.body === want || row.body === wantWithoutControls;
  const matchingRow =
    rows.find((row) => row.body === want) ?? rows.find((row) => row.body === wantWithoutControls);
  const ownRow =
    ownRowId === undefined
      ? undefined
      : rows.find((row) => {
          if (row.id !== undefined && String(row.id) === String(ownRowId)) return true;
          const urlId =
            row.url === undefined
              ? undefined
              : /#(?:issuecomment-|note_)(\d+)(?:\s|$)/.exec(row.url)?.[1];
          return urlId === String(ownRowId);
        });
  const ownMatches = ownRow !== undefined && matches(ownRow);
  const ownPath =
    ownRow !== undefined &&
    isPathTokenBody(forge === "github" ? normaliseStoredText(ownRow.body) : ownRow.body);
  // An identified post is authoritative when another row matches too. With no
  // matching row, retain the newest-row path check and disagreement length.
  const pathRow =
    ownRow !== undefined && (ownMatches || ownPath || matchingRow !== undefined)
      ? ownRow
      : (matchingRow ?? lastRow);
  const comparablePathRow = forge === "github" ? normaliseStoredText(pathRow.body) : pathRow.body;
  if (isPathTokenBody(comparablePathRow)) {
    return {
      ok: false,
      reason:
        `forge ${writer}: write failed — the forge stored the path reference ` +
        `"${comparablePathRow.slice(0, 120)}" instead of the ${sent.length}-character body that was sent ` +
        `(${pathRow.body.length} characters stored)`,
    };
  }
  if (ownRow !== undefined) {
    if (ownMatches) return { ok: true };
    if (matchingRow !== undefined) {
      return {
        ok: false,
        reason:
          `forge ${writer}: write failed — the post's own stored text differs from what was sent ` +
          `(sent ${sent.length} characters, stored ${ownRow.body.length})`,
      };
    }
  } else if (matchingRow !== undefined) {
    return { ok: true };
  }
  return {
    ok: false,
    reason:
      `forge ${writer}: write failed — the stored text differs from what was sent ` +
      `(sent ${sent.length} characters, stored ${lastRow.body.length})`,
  };
}

/**
 * The transport's side of the comparison: line endings, GitHub's ASCII control
 * characters and the run of trailing newlines are transport details, not the author's.
 * Control removal is applied to the SENT baseline for matching; the stored text
 * is not stripped for matching, so an inserted control cannot become a false match.
 *
 * Each CLI is free to add its own line ending to a body it stores, and the two do
 * it differently — one newline or two, LF or CRLF — so a comparison that stripped
 * exactly ONE newline reported a body ending in two as a failed write, and a false
 * failure costs a public post: the retry re-publishes what already landed. GitHub's
 * storage path also drops ASCII control characters (C0 controls plus DEL, including
 * a lone CR), so those bytes cannot be used as evidence of a rewrite. The
 * normalisation remains narrow: tabs, newlines, leading spaces, interior blank lines,
 * trailing spaces and Unicode
 * whitespace are not discarded. A genuine truncation or alteration therefore stays
 * visible.
 */
/** Remove the ASCII controls GitHub drops, without putting them in a regex literal. */
function stripTransportControls(text: string): string {
  let out = "";
  for (const c of text) {
    const code = c.codePointAt(0) ?? 0;
    const control =
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x0d ||
      code === 0x7f;
    if (!control) out += c;
  }
  return out;
}

function normaliseLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\n+$/, "");
}

export function normaliseStoredText(text: string): string {
  return normaliseLineEndings(stripTransportControls(text));
}
