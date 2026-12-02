import type { PatchCursor } from "./public-hygiene-range.ts";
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

export function parseChunk(
  patch: string,
  out: PublishText[],
  cursor: PatchCursor,
  commit: string,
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
    out.push({
      location: `added lines (${cursor.sha}, ${chunkFile(cursor.file)})`,
      text: line.slice(1),
      // The generic set is applied to nothing read out of git — see the push scan's header
      // for why that split is load-bearing rather than cosmetic.
      generic: false,
    });
  }
}
