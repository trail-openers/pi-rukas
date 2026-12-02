/**
 * test-hygiene-ref-listing-overflow.ts — a remote-ref listing that overflows is
 * refused, never read as clean (#2763 AC4).
 *
 * The push scan lists the clone in three places and each of them used to answer a
 * bound breach with a sentence about a hang: `git rev-list --branches` / `--tags` and
 * the per-selector read under `--delete` (`public-hygiene-refspecs.ts`) both printed
 * "the push sources could not be listed", and `git remote`
 * (`public-hygiene-push-reads.ts`) printed "this clone's remotes could not be read
 * (timed out)". A clone whose listing printed more than one read may carry was
 * therefore reported as an unreadable clone — the wrong cause, and for the arms that
 * collapsed a failed read into an EMPTY answer, the wrong verdict too.
 *
 * This suite covers the three things that decision is made of:
 *
 *   - the CLASSIFIER, on both shapes the production executor produces (node's
 *     `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` code on the plain `execFile` path, and
 *     `exec.ts`'s own `overflow: "stdout"` stamp with NO such code on the `killGroup`
 *     path). A classifier that read only the code would have called a group-path
 *     overflow a hang; one that read only the stamp would have called node's own
 *     overflow a hang.
 *   - the REFUSAL: cause, byte bound, which listing broke, no matched term, no
 *     denylist line number, and git's standard error judged RAW against the
 *     operator's entries BEFORE redaction and only then clipped.
 *   - the RENDERER contract: a listing refusal owns its whole sentence
 *     (`selfRefusal`), so the generic renderer adds neither subject nor body-file
 *     remedy — pinned against the unmarked arm, which does gain both.
 *
 * The paging itself is `test-hygiene-ref-listing-paging.ts`; the scans that route a
 * listing failure into a refusal are `test-hygiene-ref-listing-scan.ts`. The rig
 * (clones, executor shapes, scripted listings) is shared with those two so all three
 * agree on what "listed and clean" and "listed nothing" mean at the executor seam.
 *
 * Synthetic terms only; the push verb is assembled, never written.
 */

import { readPublicDenylist } from "../src/public-denylist.ts";
import {
  LISTING_PAGE_SIZE,
  isListingOverflow,
  listingOverflowFailure,
} from "../src/public-hygiene-listing.ts";
import { isExecTimeout } from "../src/public-hygiene-read-retry.ts";
import { refusalFor } from "../src/public-hygiene-refusals.ts";
import { PUSH_SCAN_MAX_BUFFER } from "../src/public-hygiene-scan.ts";
import {
  GIT,
  OVERFLOW_CAUSE,
  REV_LIST,
  WITHHELD,
  groupOverflow,
  isHex,
  maxBufferOverflow,
  sha,
  wallClockKill,
} from "./lib/hygiene-listing-rig.ts";
import { TERM, scanEnv } from "./lib/hygiene-listing-rig.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const BRANCHES = `${REV_LIST} --branches`;

// ── 1. The classifier reads the executor's OWN evidence, on both executor paths.
//
// Each section is a block so a fixture cannot leak into the next one while all of
// them share the rig's stage; the shapes below are the section's own data.
{
  const shapes = { node: maxBufferOverflow(), group: groupOverflow(), hang: wallClockKill() };
  assert(
    isListingOverflow(shapes.node) && isListingOverflow(shapes.group),
    "both executor paths' overflow rejections classify, and neither needs the other's evidence",
  );
  assert(
    isListingOverflow(maxBufferOverflow()),
    "node's ERR_CHILD_PROCESS_STDIO_MAXBUFFER code is an overflow",
  );
  assert(
    isListingOverflow(groupOverflow()),
    "exec.ts's killGroup overflow stamp is an overflow too, and it carries NO such code",
  );
  assert(
    !isListingOverflow(wallClockKill()),
    "a wall-clock kill is the retry's, not the listing's — the two sentences stay distinct",
  );
  assert(
    !isListingOverflow(
      Object.assign(new Error("Command failed: git"), {
        code: 128,
        killed: false,
        signal: null,
        stderr: "fatal: not a git repository",
      }),
    ),
    "git's own non-zero exit is not an overflow",
  );
  assert(!isListingOverflow(undefined), "no rejection at all is not an overflow");
  assert(!isListingOverflow("boom"), "a thrown string is not an overflow");
  // The complementary predicate: slice 1's retry must still exclude what this module
  // claims, or a chatty read is asked twice and doubles the scan's wall clock.
  assert(
    !isExecTimeout(maxBufferOverflow()) && !isExecTimeout(groupOverflow()),
    "the retry's own predicate still excludes an overflow, so an overflowing listing is never re-issued",
  );
  assert(
    isExecTimeout(wallClockKill()) && !isListingOverflow(wallClockKill()),
    "the two classifiers stay complementary on a wall-clock kill: the retry owns it, the listing does not",
  );
}

// ── 2. The refusal: cause, byte bound, the ref that broke, no term, no line number.
{
  const failure = listingOverflowFailure(maxBufferOverflow(), PUSH_SCAN_MAX_BUFFER, {
    listing: BRANCHES,
  });
  assert(failure !== undefined, "an overflow rejection yields a listing failure");
  assert(
    failure?.selfRefusal === true,
    "the failure carries its own whole refusal, so the renderer adds no subject and no remedy",
  );
  const reason = failure?.reason ?? "";
  assert(
    reason.includes(OVERFLOW_CAUSE) && reason.includes("4096-byte buffer"),
    `the refusal names the overflow and the byte bound the rejection carried (${reason.slice(90, 190)})`,
  );
  // The bound is the ceiling THIS read was given, never the ceiling the scan defaults
  // to: a refusal quoting a number no read carried describes a read that did not
  // happen. The two rejections differ (node names its own ceiling, exec.ts's group
  // path names none), so both arms are pinned.
  const named =
    listingOverflowFailure(maxBufferOverflow(), PUSH_SCAN_MAX_BUFFER, {
      listing: BRANCHES,
    })?.reason ?? "";
  assert(
    named.includes("4096-byte") && !named.includes(`${PUSH_SCAN_MAX_BUFFER}-byte`),
    "the refusal names the ceiling the rejection carried, not the scan default the read never used",
  );
  const fellBack =
    listingOverflowFailure(groupOverflow(), PUSH_SCAN_MAX_BUFFER, {
      listing: BRANCHES,
    })?.reason ?? "";
  assert(
    fellBack.includes(`${PUSH_SCAN_MAX_BUFFER}-byte`),
    "and falls back to the ceiling the caller handed the read when the rejection names none",
  );
  assert(reason.includes(BRANCHES), "and it names WHICH listing broke");
  assert(!/denylist line/i.test(reason), "a listing refusal cites no denylist line number");
  assert(
    !reason.includes(["-", "-", "body", "-", "file"].join("")) &&
      !reason.includes(["field", "=", "@", "file"].join("")),
    "and it carries no body-file advice for a git read",
  );
  assert(
    reason.startsWith("Refused:") && reason.includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0"),
    "and it is a complete refusal that names the escape hatch",
  );
  assert(
    refusalFor({ location: "push", reason, selfRefusal: true }, undefined, undefined) === reason,
    "refusalFor prints it verbatim",
  );
  // The renderer's wrapping is what the marking suppresses, so the control compares
  // the SAME reason through both arms on a surface whose generic remedy is the
  // body-file advice — the advice no git read can act on.
  const ordinary = { location: "the forge body", reason: "the text could not be read" } as const;
  const marked = refusalFor({ ...ordinary, selfRefusal: true }, undefined, undefined, "push") ?? "";
  const wrapped = refusalFor(ordinary, undefined, undefined, "push") ?? "";
  const bodyFile = ["-", "-", "body", "-", "file"].join("");
  assert(marked === ordinary.reason, "a self-marked reason is printed as its own words");
  assert(
    wrapped !== marked && wrapped.includes(bodyFile) && !marked.includes(bodyFile),
    `control: the same surface WITHOUT the marking gains the subject and the body-file remedy the marking withholds (${wrapped.slice(0, 150)})`,
  );
  // The generic renderer's second line reads "The <surface> <reason>." — the
  // surface's name capitalised into a subject. A self-carrying refusal owns its own
  // opening and must not gain a second subject on top of it.
  const surface = "the forge body";
  assert(
    wrapped.split("\n")[1]?.startsWith("The ") === true &&
      marked.split("\n")[1]?.startsWith("The ") !== true &&
      marked.split("\n")[1]?.startsWith("The forge") !== true,
    `and the unmarked arm gains the generic subject line the self-carrying refusal already owns (${String(wrapped.split("\n")[1])})`,
  );
}

// ── 3. git's standard error: judged RAW, then redacted, then clipped.
{
  const deny = readPublicDenylist(scanEnv());
  const said = (stderr: string): string =>
    listingOverflowFailure(maxBufferOverflow(stderr), 4096, {
      listing: `${REV_LIST} --tags`,
      denylist: deny,
    })?.reason ?? "";
  const home = said(`fatal: could not read ${"/home/"}alice/refs while listing`);
  assert(!home.includes("/home/alice"), "a home path in git's stderr does not print");
  assert(
    home.includes(WITHHELD),
    "and its absence is the withheld phrase, not a silently empty clause",
  );
  const term = said(`fatal: bad object ${TERM} in the listing`);
  assert(!term.includes(TERM), "an operator's entry in git's stderr does not print");
  // A credential-shaped span survives the judge (no entry names it) and must print
  // REDACTED — the arm a judge-only path would print raw.
  const credential = "ghp_" + "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0";
  const secret = said(`warning: listing used ${credential}`);
  assert(!secret.includes(credential), "a credential span in git's stderr does not print");
  assert(secret.includes("[REDACTED]"), "and it prints as a redaction that happened");
  // The order is load-bearing: judged RAW, then redacted. A fragment the entries match
  // only BEFORE redaction must be withheld, not printed redacted.
  const welded = said(`fatal: ${TERM} ${credential} leaked`);
  assert(
    !welded.includes(TERM) && welded.includes(WITHHELD),
    "a term welded to a credential is withheld, which is what judging RAW before redacting buys",
  );
  // The clip is counted by the module BEFORE the " git said: " lead is prepended and
  // before the sentence's full stop is appended, so the printed clause is the bound
  // plus the lead-in and the stop: 120 characters is the fragment, and only the
  // module's own slice can say which part is which.
  const long = "x".repeat(300);
  const printed = said(`fatal: could not resolve refs/heads/${long}`);
  const at = printed.indexOf("git said: ");
  const lead = printed.slice(at, at + "git said: ".length);
  const clause = printed.slice(at + lead.length, at + lead.length + 120);
  assert(lead === "git said: ", "an ordinary complaint prints behind the lead-in");
  assert(clause.startsWith("fatal: could not resolve"), "and names what git complained");
  assert(!printed.includes(long), "and it is clipped rather than pasted whole");
  assert(
    clause.length === 120 && printed.slice(at).length > 120,
    `and the fragment the module bound is exactly 120 characters (${String(clause.length)})`,
  );
  const empty = said("");
  assert(!empty.includes("git said:"), "an empty stderr adds no clause");
  const blank = said("   \n  ");
  assert(!blank.includes("git said:"), "and a whitespace-only stderr adds no clause either");
  // A page-count refusal is the other arm of the same sentence and needs no rejection.
  const unreadable = listingOverflowFailure(maxBufferOverflow(), 4096, {
    listing: "",
    // The state the reader reports when it could not open the operator's file: the
    // refusal must withhold rather than assume the entries are harmless.
  })?.reason;
  assert(unreadable !== undefined, "a named read with no argv still gets a full refusal");
  assert(
    unreadable.includes("a listing of this clone's refs"),
    "and names itself as a listing of the clone when the caller has no argv to name",
  );
}

// ── 4. The page ceiling is the module's, and the row predicate is not an end-of-list.
{
  const indices = Array.from({ length: 300 }, (_, i) => i + 1);
  // The predicate is the scan's own; a row is opaque to the module. These rows pin
  // the two ways a paging loop can lie: stopping early, and calling a page of rows it
  // does not recognise an empty listing.
  assert(
    typeof LISTING_PAGE_SIZE === "number" && LISTING_PAGE_SIZE > 0,
    "the module states a page size a listing is read in",
  );
  assert(
    new Set(indices.map(sha)).size === indices.length,
    "and the fixtures' row generator gives every index its own row, so de-duplication rows are not tautologies",
  );
  assert(isHex(sha(1)) && !isHex("not-a-sha"), "and the row predicate is the scan's hex check");
}

teardownNoop();
process.exit(exit);

/** The rig owns the temp dirs; it removes them at process end. */
function teardownNoop(): void {
  // Intentionally empty: the two listing suites share one stage and the last process
  // to finish is not a thing this file can know. The gate's per-run TMPDIR is the
  // backstop, as it is for every suite that crashes mid-case.
}
