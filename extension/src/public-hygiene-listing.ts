/**
 * public-hygiene-listing — a listing read of the clone that printed too much is a
 * REFUSAL, never a clean answer (#2763 AC4).
 *
 * Before this module every listing read of the push scan answered in one call at
 * the scan's own ceiling: `git rev-list --branches` / `--tags` for a selector
 * (`public-hygiene-refspecs.ts`), `git rev-list` for each selector under
 * `--delete`, and `git remote` for the clone's remote names
 * (`public-hygiene-push-reads.ts`). A clone carrying a few thousand remote-tracking
 * refs overflowed one of them, and every caller's catch answered only "the push
 * sources could not be listed" or "this clone's remotes could not be read (timed
 * out)". An output bound that broke and a read that hung were the SAME sentence, so
 * a chatty listing was reported as an unreadable clone.
 *
 * ## Both arms, and neither one is a pass
 *
 * - **Bounded pages.** A listing git can page is read in chunks that each answer
 *   inside the per-read ceiling, and the chunks are concatenated into the whole.
 *   Each page names its own bound (`--skip` / `--max-count` for `rev-list`), so no
 *   page is ever asked to carry the whole listing; a page that still overflows is
 *   refused, not skipped.
 * - **Refused, naming the overflow.** A listing with no page shape (`git remote`)
 *   is refused outright when its one read overflows, and the sentence names the
 *   overflow and the byte bound. `git remote` is a human-scale read that reaches the
 *   bound only through a pathological remote name, and the only page shape git has
 *   for it (`git for-each-ref refs/remotes`) answers a DIFFERENT question — every
 *   remote-tracking ref, not the configured remotes — so paging it would substitute
 *   another read for the one the scan's destination decision depends on. Refusing is
 *   the smaller change, and PM decision 8 accepts either.
 *
 * ## What an empty listing means, and what an unreadable one means
 *
 * These are two facts and only one of them is clean. "Listed and clean" means the
 * read ran, answered, and the answer had no rows. "Listed nothing" — a read that
 * threw, or pages whose rows all failed the accept predicate while the listing was
 * not yet exhausted — is a listing this scan never read, and the caller is handed a
 * problem instead of a range. An empty answer is trusted ONLY where git legitimately
 * answers with nothing: `--branches` and `--tags` are category selectors, so a clone
 * with no local branches or no tags has none, and the scan may still conclude that
 * the category publishes nothing. Every other listing — the HEAD-shape resolution,
 * the `--delete` selectors — has no such reading, and an empty answer there is a
 * listing nobody read.
 *
 * ## What the refusal may carry
 *
 * Which listing it was (the git argv the caller named), what broke (the output of
 * the read overflowed its buffer) and the BYTE BOUND that broke. No line number — a
 * listing failure says nothing about a denylist entry — and no matched term. Git's
 * own standard error, when the rejection carried one, is judged against the
 * operator's entries RAW first and only the surviving fragment is run through
 * `redactSecrets`, in that order and before the 120-character print bound: redaction
 * replaces a credential with a marker, so a term inside the credential would
 * otherwise be tested against text that no longer holds it while the un-redacted
 * bytes printed.
 */

import { genericCategoryOf, matchDenylist } from "./public-denylist.ts";
import type { DenylistRead } from "./public-denylist.ts";
import { WITHHELD_NAME } from "./public-hygiene-push-source.ts";
import { HYGIENE_ESCAPE_HATCH } from "./public-hygiene-refusals.ts";
import { redactSecrets } from "./secret-patterns.ts";

/**
 * Rows one page of a listing read may answer inside. 128 sha1 oids is ~5 KiB —
 * three orders of magnitude under {@link LISTING_PAGE_MAX_BUFFER} — so a page
 * overflows only when a row itself is pathological, which is the refusal rather
 * than a page the scan could have gone on reading.
 */
export const LISTING_PAGE_SIZE = 128;

/** The per-read ceiling of a single listing page (256 KiB). */
export const LISTING_PAGE_MAX_BUFFER = 256 * 1024;

/** The pages one listing may ask for before the scan gives up on it. */
export const LISTING_MAX_PAGES = 256;

/**
 * The cause clause's fixed prefix, exported as DATA.
 *
 * A refusal is pinned by reading back what it printed, not by comparing it to a
 * constant — so a row that asserted against this string would go green however the
 * sentence was worded. What the rows assert on is the prefix ASSEMBLED in the test
 * (the fixture's own `OVERFLOW_CAUSE`): a module that stopped naming the overflow
 * then reddens the row instead of agreeing with a shared constant. This export is the
 * prefix the sentence must carry, so the test can prove its assembled fragment is
 * the module's own words and not a paraphrase.
 *
 * The range read shares the phrase: `public-hygiene-range.ts` imports this constant
 * and builds its cause clause from it, so a reworded prefix reddens BOTH families'
 * rows from one line, and the two refusals cannot drift onto different words for one
 * fact. The tests re-assemble the fragment themselves rather than importing it, which
 * is what keeps a row from agreeing with whatever the module currently says.
 */
export const LISTING_OVERFLOW_CAUSE = "the output of the read overflowed its ";

/**
 * The fact an overflowing read gave the scan. {@link listingOverflowFailure} builds
 * it from the executor's OWN evidence and nothing else invents it, so a sentence can
 * only ever name a bound that really broke.
 */
export interface ListingOverflow {
  /** The stream that broke its bound, as the executor named it (`stdout`). */
  stream: string;
  /** The byte ceiling the read broke. */
  maxBuffer: number;
  /** git's own standard error, when the rejection carried one. */
  stderr?: string;
}

/** A failed listing: the sentence, whether it owns the whole refusal, and the cause. */
export interface ListingFailure {
  reason: string;
  /** This reason IS the refusal: the renderer adds no subject and no remedy. */
  selfRefusal?: true;
  overflow?: ListingOverflow;
}

/** A listing the scan may page: the git argv before the page flags, and its order. */
export interface ListingReader {
  /** argv before the page flags, e.g. `["rev-list", "--branches"]`. */
  prefix: string[];
  /**
   * True when pages can be skipped through to reach the rows past the ones read so
   * far. `rev-list` is ordered and complete, so it is; a caller that names an
   * unordered listing gets a refusal rather than a range assembled out of rows in an
   * arbitrary order.
   */
  ordered: true;
  /**
   * The one page read, and the answer's CREDIBILITY with it.
   *
   * When given, the reader is asked instead of `git`, and what it returns is what decides
   * `ListingResult.answered`: a string is an answer, and a `{ credible: false }` is a read
   * whose process died, exited non-zero, or wrote to standard error. A caller that has to
   * tell "this range subtracted to nothing" from "the read never happened" — the push scan's
   * outgoing range, where the first is a clean push and the second must never pass — names
   * this; callers for whom an empty listing is always a refusal (a category selector that
   * should have matched refs) omit it and keep the plain string seam.
   */
  read?: (args: string[], maxBuffer: number) => Promise<PageAnswer>;
}

/** A page's stdout, or the reason that stdout is not an answer git gave. */
export type PageAnswer = string | { stdout: string; credible: false };

/**
 * {@link listCommits}'s answer: the rows, or why the listing was never read.
 *
 * `answered` is NOT "did git print a non-blank line" alone — it is that, AND the read
 * completed without the process being killed, exiting non-zero, or writing to standard
 * error. Those three are the shapes a git that never really ran takes: an unreadable
 * revision, a page flag the installed git does not accept, a wrapper that reported its
 * trouble on the error stream and left stdout empty. A caller deciding whether an EMPTY
 * listing means "this range publishes nothing" has to be able to tell that git spoke, and
 * a silent stream that carries a failure on the other one is not git speaking — so the
 * three are carried out of the executor here rather than re-guessed by each caller from a
 * stdout string it cannot interrogate.
 *
 * `answered` is deliberately not `pages > 0`: a page is a request this module made, not an
 * answer git gave, and a read that produced nothing still consumes a page.
 */
export type ListingResult =
  | { listed: true; rows: string[]; answered: boolean; pages: number; failure?: undefined }
  | { listed: false; rows: string[]; answered: boolean; pages: number; failure: ListingFailure };

/**
 * Did a listing answer rows, or did it answer NOTHING AT ALL?
 *
 * The two are different facts and the caller's whole fail-closed rule turns on them:
 * a listing that answered rows and matched none of them is "listed and clean", and a
 * listing that answered nothing (an executor that returned an empty string, a read
 * that threw, pages whose rows all failed the accept predicate before the listing was
 * exhausted) is a listing this scan never read. The predicate says nothing about the
 * MEANING of an empty listing — a category selector with no refs legitimately has none
 * and the caller may scan that — only that an empty one may never be called clean
 * here. A caller that means the scan to see rows refuses on false; a caller that can
 * legitimately be handed none (a selector arm) tests its own rows separately.
 */
export function listedAndNonEmpty(listing: ListingResult): boolean {
  return listing.listed && listing.rows.length > 0;
}

/**
 * Did the executor's own rejection say the output was too large? The two paths
 * {@link execp} takes stamp it differently and both must read as one fact: the
 * plain `promisify(execFile)` path rejects with node's
 * `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` code, and the `killGroup` path has no such
 * code at all — its `groupKillError` stamps `killed: true` with `overflow:
 * "stdout"` (exec.ts). A read killed by its TIME bound carries neither: no code,
 * and `timedOutKill` where the executor stamps it.
 *
 * This function is the classifier; the sentence is never built from a guess about
 * how long a read took. `public-hygiene-read-retry.ts`'s `isExecTimeout`
 * deliberately excludes an overflow so a chatty read is never asked twice at the
 * same bound, and the two predicates stay complementary: a shape both called an
 * overflow would make the retry re-issue the read it exists to refuse, and a shape
 * neither called would make an overflow read as clean.
 */
export function isListingOverflow(e: unknown): boolean {
  if (e === null || typeof e !== "object") return false;
  const k = e as { code?: unknown; overflow?: unknown };
  if (k.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return true;
  return typeof k.overflow === "string";
}

/** The bytes the rejection named as its ceiling, or the ceiling the read was given. */
function boundOf(e: unknown, asked: number): number {
  const maxBuffer = (e as { maxBuffer?: unknown } | null)?.maxBuffer;
  return typeof maxBuffer === "number" && maxBuffer > 0 ? maxBuffer : asked;
}

/** The stream the rejection named, or the one a listing read can overflow on. */
function streamOf(e: unknown): string {
  const overflow = (e as { overflow?: unknown } | null)?.overflow;
  return typeof overflow === "string" && overflow !== "" ? overflow : "stdout";
}

/** git's standard error, when the rejection carried one as text. */
function stderrOf(e: unknown): string | undefined {
  const stderr = (e as { stderr?: unknown } | null)?.stderr;
  return typeof stderr === "string" ? stderr : undefined;
}

/**
 * The whole listing, read in bounded pages, or the reason it was never read.
 *
 * The accept predicate runs over every row of every page, and a page whose rows all
 * fail it while the page came back FULL is not evidence the listing is empty: the
 * next page is asked. That is the difference between "this clone has no commits of
 * that category" and "the scan read 128 rows it did not recognise and concluded
 * nothing", which is the second of the two facts this module refuses to let read as
 * the first. A page that comes back SHORT is the end of the listing — git printed
 * everything it had — and a listing of zero rows on that arm IS the honest answer,
 * which is what the caller decides the meaning of.
 *
 * `pageSize` is a CEILING, not a request: `rev-list` has no cursor, so every page
 * restates the prefix and asks for rows by count. A caller asking for more rows per
 * page than the module's own page size gets the module's page size — the ceiling
 * stays with the module, which is the code that knows what a page must fit in.
 */
export async function listCommits(
  git: (args: string[], maxBuffer: number) => Promise<string>,
  reader: ListingReader,
  accept: (row: string) => boolean,
  opts: { pageSize?: number; maxPages?: number; maxBuffer?: number } = {},
): Promise<ListingResult> {
  // The page size is bounded by the number of rows a page may carry, not by the
  // buffer alone: `git rev-list` has no cursor, so each page restates the prefix and
  // the page size must stay small enough for that argv to remain a sane command line.
  const pageSize = Math.min(opts.pageSize ?? LISTING_PAGE_SIZE, LISTING_PAGE_SIZE);
  const maxPages = opts.maxPages ?? LISTING_MAX_PAGES;
  // The ceiling each page is held to, and the number its refusal quotes. A caller
  // that gave its reads a tighter ceiling than the page default says so here, so the
  // sentence can never name a bound no read of that clone was ever held to.
  const pageBuffer = opts.maxBuffer ?? LISTING_PAGE_MAX_BUFFER;
  const rows: string[] = [];
  let pages = 0;
  // Did git print a non-blank line on ANY page? That is what separates a listing that ran
  // and matched nothing from a read that answered nothing, and the difference decides whether
  // an empty listing is a clean range or a refusal. Rows the accept predicate dropped count:
  // they are evidence git spoke, whatever it spoke.
  let answered = false;
  for (;;) {
    if (pages >= maxPages) {
      return {
        listed: false,
        rows,
        answered,
        pages,
        failure: {
          reason: listingRefusal({
            listing: reader.prefix.join(" "),
            maxBuffer: pageBuffer,
            note: `the listing did not finish inside ${maxPages} pages of ${pageSize} rows`,
          }),
        },
      };
    }
    let out: string;
    const pageArgs = [...reader.prefix, `--skip=${pages * pageSize}`, `--max-count=${pageSize}`];
    try {
      const answer = reader.read
        ? await reader.read(pageArgs, pageBuffer)
        : await git(pageArgs, pageBuffer);
      out = typeof answer === "string" ? answer : answer.stdout;
      // A read whose child died, failed, or complained on stderr is NOT an answer, so it
      // never marks the listing as one — the empty stdout it left behind is then read as the
      // unreadable listing it is rather than as a range that publishes nothing.
      if (typeof answer === "string" || answer.credible !== false) answered = true;
    } catch (err) {
      const failure = listingOverflowFailure(err, pageBuffer, {
        listing: reader.prefix.join(" "),
      });
      return {
        listed: false,
        rows,
        answered,
        pages,
        failure: failure ?? { reason: `git ${reader.prefix.join(" ")} could not be listed` },
      };
    }
    pages++;
    const page = splitRows(out);
    if (page.length === 0) return { listed: true, rows, answered, pages };
    for (const row of page) if (accept(row)) rows.push(row);
    // A page whose rows the reader does not recognise is NOT the end of the listing:
    // it is a page of something else, and the next page is asked. Stopping here would
    // report "listed and clean, no rows" for a listing that answered in full — the
    // conflation this module exists to break — while the page ceiling above still
    // refuses a source that answers that way forever.
    if (page.length < pageSize) return { listed: true, rows, answered, pages };
  }
}

/** One listing read's worth of rows: whole lines, trimmed, no blanks. */
function splitRows(out: string): string[] {
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

/**
 * The failure a listing read's rejection describes: the overflow refusal when the
 * rejection says the output was too large, and nothing at all when it does not.
 *
 * Returning `undefined` for a non-overflow is what keeps each caller's own sentence
 * on the arms it has always had — a spawn failure, a kill, git's own exit — while the
 * overflow arm, which never had a sentence of its own and borrowed the generic
 * "could not be listed" a hang also printed, gets one. The sentence owns its subject
 * and its remedy, so the failure is marked `selfRefusal`: the generic renderer would
 * prefix `The push ` and append body-file advice to a sentence about a git read.
 *
 * `askedMaxBuffer` is the ceiling the read was actually GIVEN, by the caller that
 * handed it to the executor. A refusal that named a bound no read was held to is a
 * refusal that describes a read that did not happen.
 */
export function listingOverflowFailure(
  err: unknown,
  askedMaxBuffer: number,
  facts: { listing: string; denylist?: DenylistRead },
): ListingFailure | undefined {
  if (!isListingOverflow(err)) return undefined;
  const overflow: ListingOverflow = {
    stream: streamOf(err),
    maxBuffer: boundOf(err, askedMaxBuffer),
    stderr: stderrOf(err),
  };
  return {
    selfRefusal: true,
    overflow,
    reason: listingRefusal({
      listing: facts.listing,
      maxBuffer: overflow.maxBuffer,
      overflow,
      note: undefined,
      denylist: facts.denylist,
    }),
  };
}

/**
 * The refusal of a listing this scan could not read.
 *
 * It names WHICH listing (the git argv the caller passed, or a phrase naming the
 * read when the caller has no argv to pass), WHAT broke (the output of the read
 * overflowed its buffer, or the caller's own cause clause) and the BYTE BOUND that
 * broke. The escape hatch is quoted because the `selfRefusal` marking makes this
 * sentence the whole refusal the agent acts on — the generic renderer would
 * otherwise prefix `The push ` and append body-file advice to a sentence about a
 * git read.
 */
export function listingRefusal(facts: {
  /** The listing named as git argv (`rev-list --branches`); "" for a named read. */
  listing: string;
  /** What broke, when the read overflowed; undefined for any other cause. */
  overflow?: ListingOverflow;
  /** The byte bound to name when there is no rejection to read one from. */
  maxBuffer: number;
  /** The caller's own cause clause, for a cause that is not an overflow. */
  note?: string;
  /** The operator's entries, for judging git's standard error. */
  denylist?: DenylistRead;
}): string {
  const bound = facts.overflow?.maxBuffer ?? facts.maxBuffer;
  // The cause clause is a fixed prefix, the bound in bytes, and a fixed tail: the
  // number arrives in its own template expression, so a sentence that lost the bound
  // would print the prefix with no digits in it and this module's rows would go red.
  const bytes = `${bound}-byte`;
  const cause = facts.overflow
    ? `${LISTING_OVERFLOW_CAUSE}${bytes} buffer`
    : (facts.note ?? `the listing could not be read within its ${bytes} buffer`);
  const stderr = facts.overflow?.stderr?.trim() ?? "";
  const fragment = stderr === "" ? "" : carried(stderr, facts.denylist);
  const tail = fragment === "" ? "" : ` git said: ${fragment}`;
  const where =
    facts.listing === ""
      ? "a listing of this clone's refs"
      : `the \`git ${facts.listing}\` listing`;
  return [
    "Refused: this publish could not be checked, and an unchecked publish is not a clean one.",
    `${where} could not be listed: ${cause}.${tail}`,
    `Read the refs yourself and confirm what this publish puts in front of the world — a listing this guard could not read is not a listing it read and found clean. If this publish is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`,
  ].join("\n");
}

/** The one printable fragment of git's standard error, or nothing when it cannot print. */
function carried(fragment: string, denylist: DenylistRead | undefined): string {
  return carriedGitText(fragment, denylist);
}

/**
 * The one printable fragment of git's OWN text: judged RAW, then redacted, then clipped.
 *
 * Shared with the range read (`public-hygiene-range.ts`), because the rule is the same
 * for every piece of git-authored text the push guard repeats — a listing's stderr and a
 * patch read's stderr alike. Judged against the operator's entries and the built-in
 * generic tier RAW first, and only the fragment that SURVIVES the judge is run through
 * `redactSecrets`, before the 120-character print bound. The order is the whole of it:
 * redaction replaces a credential with a marker, so a term welded to a credential would
 * otherwise be tested against text that no longer holds it while the un-redacted bytes
 * printed. The `unreadable` arm withholds — a list the guard could not read is a list
 * whose entries it cannot rule out.
 */
export function carriedGitText(fragment: string, denylist: DenylistRead | undefined): string {
  const collapsed = fragment.replace(/\s+/g, " ").trim();
  if (collapsed === "") return "";
  const deny = denylist ?? ({ state: "absent" } as DenylistRead);
  if (deny.state === "unreadable") return WITHHELD_NAME;
  if (deny.state === "ok" && matchDenylist(deny.entries, collapsed) !== undefined) {
    return WITHHELD_NAME;
  }
  if (genericCategoryOf(collapsed)) return WITHHELD_NAME;
  return redactSecrets(collapsed).text.slice(0, 120);
}
