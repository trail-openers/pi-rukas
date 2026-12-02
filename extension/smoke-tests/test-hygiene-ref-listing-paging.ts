/**
 * test-hygiene-ref-listing-paging.ts — a ref listing is read in bounded pages, and
 * an unreadable one is never read as clean (#2763 AC4).
 *
 * `git rev-list` has no cursor: it answers a category listing in one stream, and a
 * clone with thousands of refs can print more than one read may carry. The scan used
 * to ask for the whole thing once and report whatever came back — including nothing,
 * when the read breached its own output bound — as a range it had read. `listCommits`
 * replaces that: every page names its own `--skip` / `--max-count` on argv, and the
 * two facts a caller may not conflate are kept apart —
 *
 *   - **listed and clean**: the read ran, answered, and the answer held rows the
 *     caller's predicate accepted.
 *   - **listed nothing**: the read threw, or answered with nothing where rows were
 *     expected. Never clean; the caller decides whether an empty listing is honest
 *     (a category with no refs) or a failure (a read that was supposed to answer).
 *
 * The paging is asserted on RECORDED ARGV, not on a verdict: a single read asked to
 * carry everything is the shape this module exists to retire, and only argv proves it
 * is gone. The real executor is driven too — one row forces node's own overflow
 * rejection with a tight `maxBuffer` on a clone carrying hundreds of tags — so the
 * evidence is production's rejection, not a fixture's shape.
 *
 * The classification and the sentence are
 * `test-hygiene-ref-listing-overflow.ts`; the scan seams are
 * `test-hygiene-ref-listing-scan.ts`. The rig is shared with both.
 *
 * Synthetic terms only; the push verb is assembled, never written.
 */

import {
  LISTING_PAGE_SIZE,
  listCommits,
  listedAndNonEmpty,
} from "../src/public-hygiene-listing.ts";
import {
  GIT,
  OVERFLOW_CAUSE,
  REV_LIST,
  buildManyRefClone,
  isHex,
  maxBufferOverflow,
  narrowGit,
  rowsOf,
  sha,
} from "./lib/hygiene-listing-rig.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const reader = { prefix: [REV_LIST, "--branches"], ordered: true } as const;
const tagsReader = { prefix: [REV_LIST, "--tags"], ordered: true } as const;

// ── 1. The pages are bounded, and they are the listing.
{
  const total = LISTING_PAGE_SIZE * 2 + 5;
  const calls: string[][] = [];
  const paged = await listCommits(
    async (args) => {
      calls.push([...args]);
      // Row identity is the GLOBAL index (page × size + position), exactly as
      // `rev-list --skip` numbers a listing: a page that replayed its own rows would
      // make the de-duplication row below vacuously true.
      const skipArg = args.find((w) => w.startsWith("--skip=")) ?? "--skip=0";
      const skip = Number(skipArg.slice("--skip=".length));
      // The source is the whole listing, so the page whose rows run past its end
      // answers SHORT — git printing everything it had, which is how the module knows
      // the listing is over.
      return `${rowsOf(Math.min(LISTING_PAGE_SIZE, total - skip), skip)}\n`;
    },
    reader,
    isHex,
  );
  assert(
    paged.listed && paged.rows.length === total,
    `a ${String(total)}-row listing is read in pages and comes back whole (${String(paged.rows.length)})`,
  );
  assert(
    calls.length === 3,
    `and three reads were issued, not one asked to carry the whole listing (${String(calls.length)})`,
  );
  assert(
    calls.every(
      (a) => a.some((w) => w.startsWith("--max-count=")) && a.some((w) => w.startsWith("--skip=")),
    ),
    "every page named its own bound on argv",
  );
  assert(
    calls[0]?.includes("--max-count=128") === true && calls[1]?.includes("--skip=128") === true,
    `and the pages walked the listing (${String(calls[0]?.at(-1))}, then ${String(calls[1]?.at(-2))})`,
  );
  assert(new Set(paged.rows).size === total, "and no row was lost or repeated across the boundary");
}

// ── 2. A page that overflows, and a listing that never ends, are both refusals.
{
  const broke = await listCommits(
    async (args) => {
      if (args.some((w) => w === "--skip=0")) return `${rowsOf(LISTING_PAGE_SIZE)}\n`;
      throw maxBufferOverflow();
    },
    reader,
    isHex,
  );
  assert(
    !broke.listed && broke.failure.reason.includes(OVERFLOW_CAUSE),
    "a page that overflows refuses naming the overflow",
  );
  assert(broke.failure.selfRefusal === true, "and the page failure owns its whole refusal");

  const endless = await listCommits(async () => `${rowsOf(LISTING_PAGE_SIZE)}\n`, reader, isHex, {
    maxPages: 3,
  });
  assert(
    !endless.listed && endless.failure.reason.includes("3 pages"),
    "a listing past the page ceiling is refused naming the ceiling",
  );
  assert(endless.rows.length === 3 * LISTING_PAGE_SIZE, "and its rows do not make it clean");

  // A caller may not raise the ceiling it was handed: the page size is the module's,
  // because the module is the code that knows what a page has to fit into.
  const greedy: string[][] = [];
  await listCommits(
    async (args) => {
      greedy.push([...args]);
      return `${rowsOf(LISTING_PAGE_SIZE)}\n`;
    },
    reader,
    isHex,
    { pageSize: LISTING_PAGE_SIZE * 4, maxPages: 2 },
  );
  assert(
    greedy.every((a) => a.includes(`--max-count=${LISTING_PAGE_SIZE}`)),
    "and a caller asking for four times the page size still gets the module's page size",
  );
}

// ── 3. "Listed and clean" against "listed nothing", on one executor shape each.
{
  const nothing = await listCommits(async () => "", reader, isHex);
  assert(nothing.listed && nothing.rows.length === 0, "an executor answering empty is LISTED");
  const failed = await listCommits(
    async () => {
      throw maxBufferOverflow();
    },
    reader,
    isHex,
  );
  assert(!failed.listed, "an executor that throws is NOT listed");
  assert(
    !listedAndNonEmpty(nothing) && !listedAndNonEmpty(failed),
    "the rows-expected rule refuses both an empty listing and a failed one",
  );
  const one = await listCommits(async () => `${sha(1)}\n`, reader, isHex);
  assert(listedAndNonEmpty(one), "and only a listing that answered rows reads as clean");

  // The trap this row exists for: a FULL page whose rows all fail the predicate is not
  // an empty listing — the next page is asked. Stopping here would report "listed and
  // clean, no rows" for a listing that answered in full.
  const noise = await listCommits(
    async (args) =>
      args.some((w) => w === "--skip=0")
        ? Array.from({ length: LISTING_PAGE_SIZE }, () => "not-a-sha").join("\n")
        : `${sha(7)}\n`,
    reader,
    isHex,
  );
  assert(
    noise.listed && noise.rows.join() === sha(7),
    "a full page of unrecognised rows is chased to the next page, not reported as an empty listing",
  );
}

// ── 4. The REAL executor's own rejection, on a clone with hundreds of refs.
{
  // node's `execFile` rejects this read itself; no scripted error is involved, so the
  // classification is proven against the shape production produces.
  const many = await buildManyRefClone();
  assert(
    many.rows > LISTING_PAGE_SIZE,
    `the clone really lists ${String(many.rows)} tag rows, so a row that stopped overflowing reddens rather than passing vacuously`,
  );

  // Smaller than the whole listing (about 9 KiB at 400 tags) and larger than a page
  // of 40 rows (about 1.7 KiB): the paging is the only difference between the read
  // that answers and the read that breaches.
  const tiny = 2048;
  const read = (args: string[], maxBuffer: number): Promise<string> =>
    narrowGit(tiny)(GIT, { argv: args, maxBuffer }).then((r) => r.stdout);

  // The bound the refusal quotes is the one THIS read was given — and it is smaller
  // than the module's page bound, so the module's own default could not supply the
  // number the sentence prints: a row that lost the read's bound prints the page
  // bound instead and goes red.
  const paged = await listCommits((args) => read(args, tiny), tagsReader, isHex, {
    pageSize: 40,
    maxPages: 20,
  });
  assert(
    paged.listed && paged.rows.length === many.rows,
    `the real executor answers a ${String(many.rows)}-row listing in pages (${String(paged.rows.length)} rows)`,
  );

  const whole = await listCommits(
    // The page flags are dropped so git answers the whole listing at once and
    // breaches the ceiling: the single-read shape this module exists to retire.
    (args) =>
      read(
        args.filter((w) => !w.startsWith("--max-count") && !w.startsWith("--skip=")),
        tiny,
      ),
    tagsReader,
    isHex,
    { maxBuffer: tiny },
  );
  assert(
    !whole.listed && whole.failure.reason.includes(OVERFLOW_CAUSE),
    "the same clone, read as one page, refuses on the REAL executor's overflow rejection",
  );
  assert(
    whole.failure.reason.includes(`${tiny}-byte`),
    `and names the bound the read actually carried (${whole.failure.reason.slice(90, 200)})`,
  );
}

process.exit(exit);
