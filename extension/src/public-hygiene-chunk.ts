import type { PatchCursor } from "./public-hygiene-range.ts";
import { WHOLE_TREE_MATCH } from "./public-hygiene-identity.ts";
/**
 * One patch chunk, read as one commit, attributed through the caller's cursor.
 *
 * A chunk is read PER COMMIT, so the chunk's own commit is what the parser anchors the
 * cursor to before it reads a line. That is what makes the read chunkable at all: a bare
 * `git log --patch --format=` prints no `commit <sha>` header, so a parser that moved the
 * sha only on that header left every chunk after the first stamped with the FIRST commit's
 * sha — every attribution refusal naming the wrong commit, which is the one thing a size
 * refusal has to get right: it tells the operator which commit to push apart. Anchoring on
 * the passed-in commit is also what keeps attribution correct when a chunk's body carries
 * no header the parser would have recognised.
 *
 * A `commit <sha>` line inside the chunk still moves the sha (git prints one whenever
 * `--format` asks for nothing else) and resets the path with it, a `+++ b/<path>` line moves
 * the path, and every other `+` line is content attributed to where the cursor stands. The
 * cursor is the CALLER's object, mutated in place, so the loop and the parser cannot disagree
 * about which commit an added line belongs to — but each chunk re-anchors it, so nothing
 * crosses a chunk boundary. A header line is never content, and a `---` line is skipped
 * before the `+++` rule so a deletion marker cannot become a path.
 */
import type { PublishText } from "./public-hygiene-types.ts";

/**
 * Is this `+` line's text already on the destination? A line under a path the identity
 * read positively answered as unchanged — or under ANY path, once it answered that the
 * commit's whole tree equals the destination's — is re-emitted content, not added text.
 *
 * git prints the new-side header as `b/<path>` and the identity read names paths the way
 * `git diff --name-only` does — without the marker — so both spellings are tested: a
 * comparison that matched only one of them would excuse every path or none, depending on
 * which side printed the marker. A line with no path at all is never excused.
 */
function lineIsExcused(excused: ReadonlySet<string>, file: string): boolean {
  if (file === "") return false;
  if (excused.has(WHOLE_TREE_MATCH)) return true;
  return excused.has(file) || excused.has(file.replace(/^[ab]\//, ""));
}

/** The path an added line gets when no file header has been seen yet. */
const DEFAULT_FILE = "the diff";

/** The short sha a chunk's lines get: the chunk's own commit, trimmed as elsewhere. */
const chunkSha = (commit: string): string => commit.trim().slice(0, 9);

/**
 * The path an added line is attributed to.
 *
 * git prints the new-side header as `b/<path>` and the scan has always named paths the way
 * the operator reads them in `git diff` output, so the a/ b/ marker is dropped when git
 * printed one. A path that carried no header at all keeps {@link DEFAULT_FILE}: the line is
 * still reported, just not pinned to a file nobody named.
 */
function chunkFile(file: string): string {
  if (file === "") return DEFAULT_FILE;
  return file === "/dev/null" ? DEFAULT_FILE : file.replace(/^[ab]\//, "");
}

/**
 * Which added lines of a chunk are text this publish puts in front of the world.
 *
 * `excused` is the identity answer for THIS chunk's commit, from
 * `public-hygiene-identity.ts`: the paths whose content in this commit is byte
 * identical to the destination's tip. A line under one of those paths is NOT a line
 * the push adds — git re-emitted content the remote already holds, which is what a
 * formatter commit plus its revert does to a file it never changed — and reporting it
 * as an added line refused pushes that publish nothing new (#2763 AC2). A commit with
 * no answer, or a path not in the answer, is scanned line by line as before: a doubt
 * never excuses, and the caller passes `undefined` rather than an empty set when it
 * has no answer at all.
 */
export function parseChunk(
  patch: string,
  out: PublishText[],
  cursor: PatchCursor,
  commit: string,
  excused?: ReadonlySet<string>,
): void {
  // THE CHUNK'S OWN COMMIT, at every chunk. `--format=` prints no `commit <sha>` header, so
  // nothing inside a chunk can move the sha; a cursor seeded once and never re-anchored
  // stamped EVERY chunk of the range with the FIRST commit's sha — a refusal then told the
  // operator to push apart a commit that was never the oversized one, and every added line
  // of the scan claimed authorship by a commit that did not write it. The path resets with
  // it: the file the previous chunk last named is not this chunk's either.
  cursor.sha = chunkSha(commit);
  cursor.file = "";
  for (const line of patch.split("\n")) {
    if (line.startsWith("commit ")) {
      cursor.sha = line.slice(7).trim().slice(0, 9);
      // A new commit starts a new set of files: the path the previous one last named is not
      // this one's, and a cursor that carried it over attributed a whole commit's added
      // lines to some earlier commit's file.
      cursor.file = "";
      continue;
    }
    const header = /^\+\+\+ (?:a\/)?(.*)$/.exec(line);
    if (header?.[1] !== undefined && header[1] !== "/dev/null") {
      cursor.file = header[1];
      continue;
    }
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (!line.startsWith("+")) continue;
    // The identity question is asked of the path git NAMED: a line whose file header the
    // chunk never printed has no path to compare, and a text with no path is a text this
    // scan cannot excuse.
    if (excused !== undefined && lineIsExcused(excused, cursor.file)) continue;
    out.push({
      location: `added lines (${cursor.sha}, ${chunkFile(cursor.file)})`,
      text: line.slice(1),
      // The generic set is applied to nothing read out of git — see the push scan's header
      // for why that split is load-bearing rather than cosmetic.
      generic: false,
    });
  }
}
