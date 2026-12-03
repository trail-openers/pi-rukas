/**
 * public-hygiene-range — the outgoing patch read, chunked by COMMIT (#2763 AC1).
 *
 * The push scan read a range's whole patch in one call — `git log --patch --format=
 * <srcs> --not --remotes`, under `PUSH_SCAN_MAX_BUFFER` — and a clean range of a few
 * megabytes overflowed that buffer and was refused as unreadable ("the added lines
 * could not be read (ERR_CHILD_PROCESS_STDIO_MAXBUFFER)") while squashing the same
 * range to one commit pushed fine. The bytes are the reason: measured with git 2.53, a
 * touched path costs ~830 bytes of diff header and hunk overhead on top of its content,
 * so a few thousand paths cross 5 MiB long before the net range does. Raising the buffer
 * would only move the cliff.
 *
 * ## Chunk by commit, never by byte
 *
 * The range is LISTED first — one bounded `git rev-list` over the same srcs and the same
 * exclusion, paged by the listing module — and its commits are then read one at a time.
 * A commit is the smallest unit git will print a patch for, so a chunk boundary is
 * always a line boundary: a denylisted line can never be split so both halves pass,
 * which is what a byte-sized window would have risked. Listing commits rather than bytes
 * is also what lets the attribution cursor stay correct across chunks.
 *
 * ## The exclusion is RANGE-WIDE, on every chunk
 *
 * Every chunk carries the caller's exclusion verbatim — the `--not --remotes` of the
 * original read, which subtracts EVERY remote-tracking ref and not only the remote the
 * push names. A commit already public on any remote is published, and a chunk that
 * dropped the modifier would re-scan it and refuse a push that publishes nothing new.
 *
 * ## The cursor is anchored per chunk, not inherited
 *
 * A refusal names the commit and the path an added line sits in. `--format=` prints no
 * `commit <sha>` header, so the chunk's own commit — the revision the chunk was read for —
 * is what anchors the sha, and the path resets with it: a chunk's lines belong to that
 * commit and to the files ITS diff names, never to the commit or the file the previous chunk
 * ended on. Within a chunk the `commit <sha>` line (when git does print one) and each
 * `+++ b/<path>` header still move the cursor, so a multi-file commit attributes per file.
 * Inheriting the cursor across chunks instead stamped the whole range with the first
 * commit's sha, which is the one thing a size refusal has to get right: it tells the
 * operator which commit to push apart.
 *
 * ## Three size facts, and none of them is inferred
 *
 * - **A chunk that breaches the per-read ceiling cannot be chunked further.** It is
 *   refused naming the overflow, the byte bound, the range it belongs to and that
 *   commit's short sha. A read that overflowed is never a read that found nothing.
 * - **The range has a hard cap of {@link PUSH_SCAN_RANGE_MAX_BYTES} of patch text in
 *   total**, counted on the bytes git actually printed as chunks are read. The refusal
 *   names the cap in bytes and the range, and no line number.
 * - **Both arms are classified from the executor's OWN evidence** — the overflow
 *   classifier for a chunk that broke its bound (node's `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`
 *   code or `exec.ts`'s `overflow` stamp, both owned by `public-hygiene-listing.ts`), the
 *   counted total for the cap. A timeout is never read as a size fact: a read the wall
 *   clock killed carries neither stamp, and naming a byte bound for it would describe a
 *   breach that did not happen. It keeps the bare sentence, and the guard's own scan bound
 *   (`boundedScan` in `public-hygiene-guard.ts`) is what refuses it.
 *
 * ## What a refusal may carry
 *
 * Which read broke, the BYTE BOUND that broke it, the range it belongs to, and the short
 * sha when one commit is the thing that is too large. No line number — a size failure
 * says nothing about a denylist entry — and no matched term. Git's own text, when a
 * rejection carried any, goes through the shared judge-then-redact-then-clip clause in
 * `public-hygiene-listing.ts` before it is printed or traced, so the two families of
 * refusal cannot disagree about what may be repeated.
 */

import type { DenylistRead } from "./public-denylist.ts";
import { parseChunk } from "./public-hygiene-chunk.ts";
import { codeOf } from "./public-hygiene-files.ts";
import type { CommitOid, IdentityAnswer } from "./public-hygiene-identity.ts";
import {
  LISTING_OVERFLOW_CAUSE,
  carriedGitText,
  isListingOverflow,
  listCommits,
} from "./public-hygiene-listing.ts";
import type { PageAnswer } from "./public-hygiene-listing.ts";
import { HYGIENE_ESCAPE_HATCH } from "./public-hygiene-refusals.ts";
import { PUSH_SCAN_MAX_BUFFER } from "./public-hygiene-scan.ts";
import type { PublishText, ScanProblem } from "./public-hygiene-types.ts";

/**
 * The hard cap on the patch text one outgoing range may carry IN TOTAL (64 MiB),
 * distinct from `PUSH_SCAN_MAX_BUFFER`, which bounds a single read.
 *
 * Chunking removed the per-read ceiling from the patch read, so the range needed a bound
 * of its own: past this much text there is content in the push the guard never looked at,
 * and an unchecked publish is not a clean one. The number is an order of magnitude over
 * the ~7 MB range the field case produced, so no ordinary push reaches it while a
 * pathological range still refuses.
 */
export const PUSH_SCAN_RANGE_MAX_BYTES = 64 * 1024 * 1024;

/** The subcommand that lists the range, as the caller passes it (a word, not a literal here). */
export const RANGE_LIST_SUBCOMMAND = "rev-list";

/** The subcommand that prints the patch, as the caller passes it. */
export const RANGE_PATCH_SUBCOMMAND = "log";

/**
 * The flags of the patch read, as data a row can pin an argv assertion on.
 *
 * `--patch` is the diff and `--format=` suppresses the commit header, so the read carries
 * patch text and nothing else. Both words are part of the read's SHAPE, not decoration, and
 * where they sit is load-bearing too — see {@link chunkArgv}: git's option parser is
 * value-hungry across words, so a `--format=` that is followed by an ordinary flag swallows
 * that flag as its value and the chunk comes back EMPTY. An empty patch parses to no added
 * line, so a publish nobody looked at reports as clean, which is the worst thing this scan
 * can do. That is why the terminator is its own word and why the commit, not a flag, is what
 * follows `--format=`.
 */
export const RANGE_PATCH_FLAGS = ["--patch", "--format="] as const;

/** The clause every refusal opens with, as data; no leading article, which `subject()` adds. */
export const RANGE_READ_SUBJECT = "added lines of the outgoing range";

/** The location a problem of this read carries — the same surface the scan has always named. */
const LOCATION = "added lines";

/** What the caller handed this module. Git words and every bound arrive as data. */
export interface RangeFacts {
  /** The commits the command's own refspecs name — the range a refusal may name. */
  srcs: readonly string[];
  /** The range-wide exclusion, carried verbatim onto the listing and every chunk. */
  exclusion: readonly string[];
  /** The listing subcommand (`rev-list`) and the patch subcommand (`log`), as data. */
  listSubcommand: string;
  patchSubcommand: string;
  /** The executor seam, argv form, and the directory every read runs in. */
  exec: (
    cmd: string,
    opts: { argv: string[]; cwd: string; timeout?: number; maxBuffer?: number },
  ) => Promise<{ stdout: string }>;
  cwd: string;
  /** The per-read ceiling every chunk and every listing page is held to. */
  maxBuffer?: number;
  /** The total cap; defaults to {@link PUSH_SCAN_RANGE_MAX_BYTES}. */
  rangeMaxBytes?: number;
  /** Each read's wall clock, handed to the executor unchanged. */
  timeoutMs?: number;
  /** The operator's entries, for judging anything git printed that gets repeated. */
  denylist?: DenylistRead;
  /** The push's own verb, as data, so the remedy names a command the agent can run. */
  pushVerb?: string;
  /**
   * The per-commit identity answers of `public-hygiene-identity.ts`, keyed by the
   * commit the listing named. The reader APPLIES them and derives nothing: which
   * remote the push writes to and what its tip holds are questions the scan answers,
   * because the scan is what reads the command's words and the clone's remotes. A
   * commit with no entry here is read in full — a missing answer is a doubt, and a
   * doubt scans.
   */
  identity?: ReadonlyMap<CommitOid, IdentityAnswer>;
}

/** The chunked read's answer: how much was read, or why it was not. */
/**
 * The chunked read's answer, in the two shapes the caller cannot confuse: a read that
 * completed carries no problem, and a read that did not carries one it must raise. An
 * optional problem on a failed read is how a size refusal goes missing in production and
 * the range reads as scanned — so the branch is the type, not a convention.
 */
export type RangePatchResult =
  | { ok: true; chunks: number; totalBytes: number; problem?: undefined }
  | { ok: false; chunks: number; totalBytes: number; problem: ScanProblem };

/** Where the added lines of a chunk came from; re-anchored per chunk by the reading loop. */
export interface PatchCursor {
  /** The short sha of the commit whose content is being read; "" before the first anchor. */
  sha: string;
  /** The path the last `+++ b/<path>` named; "" until this chunk names one. */
  file: string;
}

/**
 * The added lines of an outgoing range, read in per-commit chunks.
 *
 * `emit` is handed each chunk's texts as they are produced, so the caller keeps its own
 * accumulator while this loop keeps the cursor: there is one reading of the cursor and it
 * belongs to the loop that reads the chunks, which is what re-anchors it to each chunk's own
 * commit before the chunk is parsed.
 */
export async function readRangePatch(
  facts: RangeFacts,
  emit: (texts: PublishText[]) => void,
): Promise<RangePatchResult> {
  const maxBuffer = facts.maxBuffer ?? PUSH_SCAN_MAX_BUFFER;
  const cap = facts.rangeMaxBytes ?? PUSH_SCAN_RANGE_MAX_BYTES;
  const listed = await listRangeCommits(facts, maxBuffer);
  if (!listed.ok) return { ok: false, chunks: 0, totalBytes: 0, problem: listed.problem };
  // The listing is the ONLY answer to "what is in this range", and every chunk read is named
  // by one of its rows. So the chunks are read over the rows themselves: a loop that walked
  // some other collection — a caller-supplied source list, a deduplicated or reordered view of
  // the range — would ask git for revisions nobody listed, and a chunk named by something the
  // listing did not answer is a chunk whose lines are attributed to a commit the scan never
  // read. Row 1's argv assertions are what make that visible.
  const commits = listed.rows;
  // One cursor object for the whole scan, so a refusal can be raised off the position the
  // loop stopped at; `parseChunk` anchors it to each chunk's own commit before parsing.
  const cursor: PatchCursor = { sha: "", file: "" };
  let chunks = 0;
  let total = 0;
  for (const commit of commits) {
    chunks++;
    let out: string;
    try {
      out = await ask(facts, chunkArgv(facts, commit), maxBuffer);
    } catch (err) {
      return {
        ok: false,
        chunks,
        totalBytes: total,
        problem: chunkFailureRefusal(err, facts, maxBuffer, commit),
      };
    }
    total += out.length;
    // The cap arm is the COUNTED TOTAL — the number the refusal quotes. An overflow is
    // the other arm, classified from the rejection's own shape above. Neither is decided
    // by how long a read took.
    if (total >= cap) {
      return { ok: false, chunks, totalBytes: total, problem: capRefusal(total, cap, facts) };
    }
    const texts: PublishText[] = [];
    // THE IDENTITY ANSWER FOR THIS COMMIT, if the scan has one. Absent is not "nothing
    // is excused" and not "everything is": it is "this commit is read in full", which
    // is what a doubt must mean.
    parseChunk(out, texts, cursor, commit, facts.identity?.get(commit)?.excusable);
    emit(texts);
  }
  return { ok: true, chunks, totalBytes: total };
}

/**
 * The chunk argv: ONE commit, then the exclusion in full.
 *
 * The commit comes FIRST and the exclusion LAST because these are revisions, not paths, and
 * git's `--` terminator ends a rev-list rather than extending it: with `--` before the
 * exclusion the `--not --remotes` pair lands on the pathside of the separator, so the range
 * subtracts nothing and the chunk reads as empty. An empty patch is the most dangerous shape
 * this read can produce — it parses to no added line, so a publish that was never looked at
 * reports as clean. The commit-first form keeps the pair on the revision side and the diff in
 * the output, and the row that pins this argv is the only thing standing between a flag
 * reorder and a silent pass.
 */
export function chunkArgv(facts: RangeFacts, commit: string): string[] {
  return [facts.patchSubcommand, ...RANGE_PATCH_FLAGS, commit, ...facts.exclusion];
}

/** The listing argv: the same srcs and the same exclusion, without the patch. */
export function listArgv(facts: RangeFacts): string[] {
  return [facts.listSubcommand, ...facts.srcs, ...facts.exclusion];
}

/**
 * The range's commits, listed in bounded pages.
 *
 * Paging is the listing module's, so a clone carrying thousands of commits does not
 * breach the per-read ceiling on the LIST alone. An empty listing is refused rather than
 * read as "this range adds nothing": this read is asked only for a range the refspec
 * reader already resolved to commits, so an answer of no commit at all is a listing this
 * scan never read.
 */
async function listRangeCommits(
  facts: RangeFacts,
  maxBuffer: number,
): Promise<{ ok: true; rows: string[] } | { ok: false; problem: ScanProblem }> {
  const listed = await listCommits(
    // The page read carries its own credibility check (see `askPage`), so the reader seam is
    // named rather than positional: a killed child, a non-zero exit or words on stderr make
    // the read not an answer, and only an answer can make an EMPTY listing mean "this range
    // publishes nothing".
    (args, pageBuffer) => ask(facts, args, pageBuffer),
    { prefix: listArgv(facts), ordered: true, read: (a, b) => askPage(facts, a, b) },
    isCommitLine,
    // The listing is bounded by the read it belongs to, so its refusal quotes a bound
    // this scan was actually held to rather than the listing module's own page bound.
    { maxBuffer },
  );
  if (!listed.listed) {
    // The listing module's own failure (an overflow, or a listing that never
    // finished) already owns its whole refusal and already names which listing broke.
    // A `git remote`-style listing with no page shape, or a page whose rows were never
    // commits, has no such reading and takes this module's sentence, which names the
    // range it was reading rather than leaving the operator to guess which push broke.
    const reason =
      listed.failure.overflow === undefined
        ? emptyListingRefusal(facts).reason
        : listed.failure.reason;
    return {
      ok: false,
      problem: {
        location: LOCATION,
        reason,
        selfRefusal: listed.failure.selfRefusal,
      },
    };
  }
  // AN EMPTY LISTING IS NOT ALWAYS A REFUSAL, and the two cases must not share a sentence.
  // This range is `srcs` MINUS every remote-tracking ref: when the subtraction accounts for
  // every commit the refspec named, git legitimately answers with no rows at all — that is a
  // push that publishes nothing new, and refusing it would refuse a re-push of a commit the
  // world already has. A listing that answered NO ROWS IS ONLY CREDIBLE if git printed a
  // non-blank line to prove it ran: rows this module accepted, or rows it rejected as
  // non-commits. A read that printed nothing is a read this scan never had — the same shape a
  // git that died quietly, a shim that printed to stderr, or a page flag git did not accept
  // all produce — and a scan that called that clean would check nothing and report success.
  // So the distinction is decided by what git PRINTED, which `listCommits` reports as the
  // rows it saw plus the rows it dropped, and never by the mere absence of rows.
  // AN EMPTY LISTING IS NOT ALWAYS A REFUSAL, and the two cases must not share a sentence.
  // This range is `srcs` MINUS every remote-tracking ref, so when the subtraction accounts for
  // every commit the refspec named, git legitimately answers with nothing: that is a push that
  // publishes no new commit, and refusing it would refuse the re-push of a commit the world
  // already has. But the same empty stdout is also what a git that died quietly, a shim that
  // wrote to stderr, or a page flag git would not accept all produce — and a scan that called
  // THAT clean checks nothing and reports success. What separates them is not the absence of
  // rows but the presence of a page git actually answered: a listing that filled a page and
  // had every row dropped by the accept predicate demonstrably ran, and only such a listing
  // earns the empty verdict. A first page of nothing never ran, and stays a refusal.
  if (listed.rows.length === 0) {
    return listed.pages > 0 && listed.answered
      ? { ok: true, rows: [] }
      : { ok: false, problem: emptyListingRefusal(facts) };
  }
  return { ok: true, rows: listed.rows };
}

/** A `rev-list` row is a commit object id and nothing else. */
function isCommitLine(row: string): boolean {
  return /^[0-9a-f]{40,64}$/.test(row);
}

/** One read, argv form, under the caller's own bounds. */
/**
 * One listing page, with the evidence that the read actually ran.
 *
 * The scan has to tell "git listed this range and every commit was already on a remote" from
 * "the read never happened", and both leave stdout empty. What separates them is what the
 * executor knows and a stdout string does not: a child that was killed, one that exited
 * non-zero, and one that wrote to standard error are all reads that did not answer, whatever
 * they left on the out stream. So the page read reports its stdout AND its credibility, and
 * the empty-listing rule is decided on the second, not on the absence of the first.
 */
async function askPage(facts: RangeFacts, argv: string[], maxBuffer: number): Promise<PageAnswer> {
  // No try/catch: a rejection from the executor must reach the caller unhandled so the listing
  // module can classify it (an overflow is a refusal naming its bound, a kill one that names
  // none). An empty stdout from a read that THREW is not an empty range.
  const out = await facts.exec("git", {
    argv,
    cwd: facts.cwd,
    timeout: facts.timeoutMs,
    maxBuffer,
  });
  const stderr = (out as { stderr?: unknown }).stderr;
  const noisy = typeof stderr === "string" && stderr.trim() !== "";
  // A child the executor reports as signalled never answered, however clean its stdout
  // looks: this is the shape of a git killed at its bound with a partial line left behind.
  const signalled =
    (out as { killed?: unknown; signal?: unknown }).killed === true ||
    ((out as { signal?: unknown }).signal !== undefined &&
      (out as { signal?: unknown }).signal !== null);
  return noisy || signalled ? { stdout: out.stdout, credible: false } : out.stdout;
}

function ask(facts: RangeFacts, argv: string[], maxBuffer: number): Promise<string> {
  return facts
    .exec("git", { argv, cwd: facts.cwd, timeout: facts.timeoutMs, maxBuffer })
    .then((r) => r.stdout);
}

/**
 * The refusal of the chunk that broke its own read.
 *
 * An overflow is the arm this module exists for, and it is classified from the rejection's
 * own shape (`isListingOverflow`). Anything else — a read the wall clock killed, git's own
 * exit, a spawn failure — keeps the bare sentence and names no bound it never broke:
 * naming bytes for a killed read would describe a breach that did not happen, and the
 * guard's scan bound already refuses it with the time-limit sentence. A single commit
 * cannot be split further, so the overflow sentence names its short sha: that commit is
 * what the operator has to push apart from the range.
 */
function chunkFailureRefusal(
  err: unknown,
  facts: RangeFacts,
  maxBuffer: number,
  commit: string,
): ScanProblem {
  if (!isListingOverflow(err)) {
    // A read the wall clock killed, git's own exit, or a spawn failure: none of them
    // broke a byte bound, so none may name one — the clause stays bare and the
    // renderer supplies its usual subject and remedy.
    return {
      location: LOCATION,
      reason: `the ${RANGE_READ_SUBJECT} could not be read (${codeOf(err)})`,
    };
  }
  const bound = boundOf(err, maxBuffer);
  return selfRefusal([
    `${subject()} could not be read: ${LISTING_OVERFLOW_CAUSE}${bound}-byte buffer for commit ${shortOf(commit)} of the range ${namedRange(facts)} — one commit is the smallest piece this scan can read, so it cannot be split further.`,
    `${carryClause(err, facts)}${remedy(facts)}`,
  ]);
}

/** The refusal of a range whose counted patch text reached the stated cap. */
function capRefusal(total: number, cap: number, facts: RangeFacts): ScanProblem {
  return selfRefusal([
    `${subject()} could not be checked: the range ${namedRange(facts)} printed ${total} bytes of patch text, at or past the ${cap}-byte cap on one push.`,
    remedy(facts),
  ]);
}

/** The refusal of a listing that answered no commit at all. */
function emptyListingRefusal(facts: RangeFacts): ScanProblem {
  return selfRefusal([
    `${subject()} could not be read: the \`git ${facts.listSubcommand}\` listing of the range ${namedRange(facts)} answered no commit, which is a listing this scan never read rather than a range that adds nothing.`,
    remedy(facts),
  ]);
}

/** The clause every refusal of this read opens with; the subject appears exactly once. */
function subject(): string {
  return `The ${RANGE_READ_SUBJECT}`;
}

/**
 * The range, as the refusal may name it: the commit words the refspec reader resolved.
 *
 * The sources are agent-authored text — a refspec is what the operator typed — so they
 * reach the sentence only through the shared judged clause, exactly as the listing
 * refusal judges the argv it names. A range whose name carries a private entry is printed
 * as the withheld phrase rather than repeated into the transcript.
 */
function namedRange(facts: RangeFacts): string {
  const named = facts.srcs.join(" ");
  if (named === "") return "(this clone's HEAD)";
  return carriedGitText(named, facts.denylist);
}

/** The "Git said: …" clause, or "" when the rejection carried no standard error. */
function carryClause(err: unknown, facts: RangeFacts): string {
  const stderr = stderrOf(err);
  if (stderr === undefined) return "";
  const fragment = carriedGitText(stderr, facts.denylist);
  return fragment === "" ? "" : `Git said: ${fragment}. `;
}

/** The remedy this read gives: split the range, never rewrite history. */
function remedy(facts: RangeFacts): string {
  const verb = facts.pushVerb === undefined || facts.pushVerb === "" ? "" : ` ${facts.pushVerb}`;
  const dryRun = ["--", "dry-run"].join("");
  // Whole sentences, one entry each: a clause that could be dropped is a clause that
  // will be, and the two arms of this remedy — split the range, never rewrite history —
  // are both required advice.
  return [
    `Push it in smaller ranges so each range is scanned on its own, and check what each one publishes with \`git${verb} ${dryRun}\` and \`git log -1 <source>\`.`,
    `Do not rewrite the history to make it fit: a squash or a rebase moves the commit shas a review is keyed to. If this publish is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`,
  ].join(" ");
}

/**
 * A problem that owns its WHOLE refusal: the renderer prints these words verbatim and
 * adds neither its `The push …` subject nor the body-file remedy, neither of which
 * belongs on a sentence about a size bound.
 */
function selfRefusal(body: readonly string[]): ScanProblem {
  return {
    location: LOCATION,
    reason: [
      "Refused: this publish could not be checked, and an unchecked publish is not a clean one.",
      ...body,
    ].join("\n"),
    selfRefusal: true,
  };
}

/** A chunk's commit, in the form a refusal may name it. */
function shortOf(commit: string): string {
  return commit.slice(0, 9);
}

/**
 * The byte ceiling the rejection named, or the ceiling the read was given.
 *
 * `exec.ts`'s group-kill stamp carries `maxBuffer` as a STRING, while node's own overflow
 * rejection carries a number; a reader that accepted only the number would print
 * `undefined-byte` on one of the two shapes, so both are read.
 */
function boundOf(err: unknown, asked: number): number {
  const named = (err as { maxBuffer?: unknown } | null)?.maxBuffer;
  const n = typeof named === "string" ? Number(named) : named;
  return typeof n === "number" && n > 0 ? n : asked;
}

/** git's standard error, when the rejection carried one as text. */
function stderrOf(err: unknown): string | undefined {
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  if (typeof stderr !== "string") return undefined;
  const trimmed = stderr.trim();
  return trimmed === "" ? undefined : trimmed;
}
