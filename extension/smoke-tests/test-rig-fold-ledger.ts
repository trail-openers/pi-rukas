#!/usr/bin/env bun
/**
 * test-rig-fold-ledger.ts — the fold cannot be talked into forgiving a row nothing verified (#2875).
 *
 * `lib/rig-fold-ledger.ts` is the sole authority for reddening the run in the suites whose SUBJECT is a
 * guard's refusal: `assert` asks it whether a red row is forgiven, and the importing suite exits on the
 * ledger's balance. So the ledger is the one place a bug turns a red suite green, and it is the place a
 * future suite will reach for when it wants a row to disappear. Both of those are attack surfaces, and
 * neither is a hypothetical: an earlier draft summed releases without a floor, so
 * `foldProvenFailures(99)` drove the balance negative and a genuine refusal printed after it reconciled
 * as `outstanding: 0` — a suite green over a row nothing checked.
 *
 * The rows below hold the ledger to its two claimed properties:
 *
 *   - **release is bounded by what the window forgave.** Surplus is the suite's own defect and has to
 *     stay visible, so it lands in the tally no fold reaches rather than cancelling later rows.
 *     Mutant: drop the clamp and the over-release row goes green.
 *   - **only a tagged row inside a window is forgivable** — the two conditions are independent, and a
 *     fold that reached everything in the file is the way a red suite is made to look green.
 *     Mutant: ignore the tag, or ignore the window, and the matching row goes red.
 *
 * Assertions are this file's own, not `assert-rig`'s: that helper routes its red rows through the very
 * ledger under test, so a suite of rows about the ledger would be a suite whose verdict the ledger
 * decided. Nothing here folds anything, and `foldUnaccounted()` is asserted at the end to prove this
 * file added no red row of its own to the shared tally.
 *
 * The ledger is process-global, so every tag in this file is unique and each block reads the counts it
 * depends off the ledger rather than assuming what the block before it left behind — a fixture whose tag
 * matched another block's window would forgive rows nobody meant to forgive, which is the bug under test
 * appearing inside its own test.
 */

import {
  foldOutstanding,
  foldProvenFailures,
  foldedRedRows,
  foldUnaccounted,
  foldingRows,
  noteFailure,
} from "./lib/rig-fold-ledger.ts";

let exit = 0;
const check = (cond: boolean, msg: string): void => {
  if (cond) console.log("\u2713 " + msg);
  else {
    console.error("\u2717 " + msg);
    exit = 1;
  }
};

/** One red row, printed through the ledger exactly as `assert` prints one. */
const redRow = (msg: string): boolean => noteFailure(msg);

// ── 1. A tagged row inside a window is forgiven; nothing else is. ─────────────────────────────
//
// The tag is a single atomic token (`TOK1`) that also opens each row's text. `noteFailure` matches the
// tag with `includes`, not equality, so a row whose text merely CONTAINS another row's tag is forgiven
// by a window that was never aimed at it — that is the spoof the ledger must survive, and it is why
// every fixture tag below is a token no other row contains.
const unaccountedBefore = foldUnaccounted();
const TOK1 = "tag-token-one";
{
  const untaggedOut = redRow("a plain failure with no tag at all");
  const inside = await foldingRows(TOK1, async () => redRow(`${TOK1} the row the window is aimed at`));
  const taggedOutside = redRow("a row whose own words mention a tag it is not inside");
  check(untaggedOut === false, "a row outside every window is never forgiven");
  check(inside === true, "a row inside a window carrying the window's tag is forgiven");
  check(
    taggedOutside === false,
    "text that merely mentions tags, outside the window, is NOT forgiven — the tag alone is no invitation",
  );
  const spoofed = await foldingRows(TOK1, async () => redRow("unrelated defect with no tag"));
  check(spoofed === false, "a row inside the window WITHOUT the tag is not forgiven either");
  check(
    foldUnaccounted() - unaccountedBefore === 3,
    `and all three of those sit in the tally no fold reaches (${String(foldUnaccounted() - unaccountedBefore)})`,
  );
}

// ── 2. Release is bounded by what the window forgave. ─────────────────────────────────────────
const forgivenBefore = foldedRedRows();
const unaccountedBeforeB2 = foldUnaccounted();
const TOK2 = "tag-token-two";
/** How many rows block 2 asks to release past what the window forgave — the over-release itself. */
const SURPLUS = 99;
{
  // The ledger is one process-wide tally, so block 1 may have left a row forgiven and unverified. Pay it
  // off first: the over-release below then has exact arithmetic rather than inheriting somebody else's
  // debt, which is the difference between a row that measures the clamp and one that measures the fixture.
  foldProvenFailures(foldOutstanding());
  check(foldOutstanding() === 0, "the block starts from a settled balance");

  await foldingRows(TOK2, async () => {
    redRow(`${TOK2} the first write`);
    redRow(`${TOK2} the second write`);
  });
  check(
    foldedRedRows() - forgivenBefore === 2,
    `the window forgave two rows (${String(foldedRedRows() - forgivenBefore)})`,
  );
  check(foldOutstanding() === 2, "and both are outstanding");

  foldProvenFailures(1);
  check(
    foldOutstanding() === 1,
    `one verified release clears exactly one outstanding row (${String(foldOutstanding())})`,
  );

  // The over-release. A suite that asks to release more rows than exist — through a bug, or on purpose
  // — must not thereby make LATER rows look verified.
  foldProvenFailures(SURPLUS);
  check(foldOutstanding() === 0, "an over-release cannot take the balance below zero");
  // `released` sat at one below `forgiven` (one row released, one still owed), so 98 of the 99 asked for
  // are surplus and land where no fold can reach them.
  check(
    foldUnaccounted() - unaccountedBeforeB2 === SURPLUS - 1,
    `and the surplus is recorded as rows no fold reached, so the suite stays red (${String(foldUnaccounted() - unaccountedBeforeB2)})`,
  );

  // The hole the clamp closes, in the shape the reviewer reproduced: an over-release, then a GENUINE
  // unverified refusal. Without the clamp `released` had run past `forgiven`, this row reconciled as
  // `outstanding: 0`, and the suite went green over a write nothing checked.
  const genuineAfterOverRelease = await foldingRows(TOK2, async () =>
    redRow(`${TOK2} a third write`),
  );
  check(genuineAfterOverRelease === true, "a later genuine refusal is still forgiven by its window");
  check(
    foldOutstanding() === 1,
    `and it is still OWED, not silently paid by the earlier surplus (${String(foldOutstanding())})`,
  );
  // The suite must therefore still exit red: one genuine row is owed and the surplus is unaccounted.
  check(
    foldOutstanding() > 0 || foldUnaccounted() > 0,
    "and either half alone is enough to keep the importing suite off green",
  );
}

// ── 3. Releasing cannot forgive a row no window covered. ───────────────────────────────────
{
  // Block 2 left one genuine row owed. A release pays rows the WINDOW forgave — here it clears that one,
  // and it clears nothing else: `foldedRedRows` never moves, because asking to release is not the same
  // act as being forgiven. A suite cannot manufacture forgiveness by calling the release function.
  const before = foldedRedRows();
  const outstandingBefore = foldOutstanding();
  const unaccountedBeforeB3 = foldUnaccounted();
  check(outstandingBefore === 1, `one genuine row is still owed going in (${String(outstandingBefore)})`);
  foldProvenFailures(5);
  check(
    foldedRedRows() === before,
    `asking to release forgives nothing the window did not already cover (${String(foldedRedRows())})`,
  );
  check(
    foldOutstanding() === 0,
    `and the row the window did cover is paid for (${String(foldOutstanding())})`,
  );
  check(
    foldUnaccounted() - unaccountedBeforeB3 === 4,
    `with nothing left owed, the rest of the request is booked as unaccounted rather than swallowed (${String(foldUnaccounted() - unaccountedBeforeB3)})`,
  );
}

// ── 4. Windows nest, and the inner tag is the inner window's. ─────────────────────────────────
const unaccountedBeforeB4 = foldUnaccounted();
const TOK_INNER = "tag-inner";
const TOK_OUTER = "tag-outer";
{
  const outer = await foldingRows(TOK_OUTER, async () => {
    const inner = await foldingRows(TOK_INNER, async () => redRow(`${TOK_INNER} matched here`));
    const outerRow = redRow(`${TOK_OUTER} matched here`);
    const innerTextUnderOuter = redRow(`${TOK_INNER} matched under the outer window only`);
    return { inner, outerRow, innerTextUnderOuter };
  });
  check(outer.inner === true, "the inner window forgives its own tagged row");
  check(outer.outerRow === true, "and the outer window still forgives its own after the inner closes");
  check(
    outer.innerTextUnderOuter === false,
    "and the OUTER window does not forgive the INNER window's tag — the active tag is the innermost one",
  );
  const afterClose = redRow(`${TOK_INNER} matched but the window has closed`);
  check(afterClose === false, "and once the window closes, its tag forgives nothing");
  check(
    foldUnaccounted() - unaccountedBeforeB4 === 2,
    `so two of block 4's four rows are unaccounted and two are forgiven (${String(foldUnaccounted() - unaccountedBeforeB4)})`,
  );
}

// ── 5. This file put no red row into the shared tally through assert-rig. ──────────────────────
{
  // Every red row above went through `noteFailure` directly, under a window this file controls: three
  // from block 1, the 98-row surplus from block 2, the four unreleasable rows of block 3, and two from
  // block 4. This file never calls `assert`, whose rows would reach the ledger with nobody folding them.
  const expectedDeliberate = 3 + (SURPLUS - 1) + 4 + 2;
  check(
    foldUnaccounted() === unaccountedBefore + expectedDeliberate,
    `every unaccounted row is one this file provoked on purpose (${String(foldUnaccounted())} vs ${String(unaccountedBefore + expectedDeliberate)})`,
  );
  check(
    foldOutstanding() === 2,
    `and exactly the two genuine refusals this file's own windows forgave remain owed at the end (${String(foldOutstanding())})`,
  );
}

process.exit(exit); /* the verdict of every row above */
