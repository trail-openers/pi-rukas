/**
 * lib/rig-fold-ledger.ts — forgiving red rows a suite provoked on purpose, and only those (#2875).
 *
 * `lib/assert-rig.ts` reddens the run the moment a row fails, and the bit is one-way. That is right for
 * every suite whose rows are claims, and wrong for the one shape this family has: a suite whose SUBJECT
 * is a guard's refusal. The fence's suite drives the hygiene rigs into refusing config writes so it can
 * watch what they print and check the enclosing repository's config afterwards. Those refusals are
 * genuine `assert(false)` rows, and a suite that could not discount them would either report its own
 * passing evidence as a broken run, or — the failure this module exists to prevent — ignore the tally
 * altogether and go green over a real defect.
 *
 * So a fold, with the honesty enforced by construction rather than by the caller's good intentions.
 * A red row is forgivable only when BOTH hold:
 *
 *   - it printed inside a `foldingRows(tag, …)` window, and
 *   - its message contains that window's `tag`.
 *
 * Nothing else. A row outside the window, or inside it without the tag, is an ordinary failure that no
 * fold can reach — the two conditions together are what a single counter cannot provide. Measured:
 *
 *   - a genuine row outside every window exits RED;
 *   - a row inside the window whose text merely SPOOFS the tag is still counted as forgiven-but-
 *     unverified, and the balance row below reddens the run on it.
 *
 * Which is why the count lives here and not in the caller: the earlier design forgave rows the suite
 * ASSERTED it had provoked, so a suite could forgive anything by naming it. Here the tally is the
 * ledger; a suite can only release rows the window already covered, after verifying each one against
 * something outside the guard (for the fence, git's own read-back).
 *
 * Lives in its own module because assert-rig is shared by every suite in the directory and this shape
 * belongs to one, and because the ledger is the kind of thing a reader should not have to find inside a
 * three-line assertion helper.
 */

let inFoldGroup = false;
let foldTag = "";
/** Red rows the window forgave. */
let forgiven = 0;
/** Rows the suite verified and released. */
let released = 0;
/** Red rows no fold was entitled to forgive. */
let unaccounted = 0;

/** Red rows forgiven and not yet verified — a suite must exit red while this is non-zero. */
export function foldOutstanding(): number {
  return Math.max(0, forgiven - released);
}
/** Red rows the window forgave in total: the ledger the suite's own count must equal. */
export function foldedRedRows(): number {
  return forgiven;
}
/** Red rows that failed outside the fold's entitlement — a suite must exit red on any of these. */
export function foldUnaccounted(): number {
  return unaccounted;
}

/**
 * Run `body` with its tagged failures forgiven, and nothing else's.
 *
 * The window is lexical on purpose: a fold that reached every red row in a file would be a way to make a
 * red suite look green. The tag should be the guard's OWN sentence, read back out of the guard's source
 * rather than hard-coded, so a guard that stopped refusing in that shape leaves the tag matching
 * nothing — nothing folds, and the suite goes red. Silently forgiving a refusal the guard no longer
 * makes is the alternative, and it is worse.
 */
export async function foldingRows<T>(tag: string, body: () => Promise<T>): Promise<T> {
  const was = inFoldGroup;
  const wasTag = foldTag;
  inFoldGroup = true;
  foldTag = tag;
  try {
    return await body();
  } finally {
    inFoldGroup = was;
    foldTag = wasTag;
  }
}

/** Called by `assert` through `noteFailure`; reports whether the row was forgiven. */
export function noteFailure(msg: string): boolean {
  if (inFoldGroup && foldTag !== "" && msg.includes(foldTag)) {
    forgiven++;
    return true;
  }
  unaccounted++;
  return false;
}

/**
 * Release `n` forgiven rows, once the caller has VERIFIED each of them from outside the guard.
 *
 * Verification means proved by something other than the guard's own account — for the fence's suite,
 * that the write landed nowhere, read back from git. Releasing can only move a row from "forgiven,
 * unverified" to "forgiven, verified"; it cannot forgive a row the window's tag did not already cover.
 *
 * The release is clamped to what the window actually forgave, and that clamp is load-bearing rather
 * than tidy. Without it an over-release — a buggy or deliberate `foldProvenFailures(99)` — drove the
 * balance negative, and a genuine refusal printed later still reconciled as `outstanding: 0`, so the
 * suite went green over a row nothing verified. An over-release is the suite's OWN defect and has to
 * stay visible: the surplus lands in the unaccounted tally, which no fold reaches and which every
 * importing suite already exits red on. See `test-rig-fold-ledger.ts`.
 */
export function foldProvenFailures(n: number): void {
  const surplus = Math.max(0, released + n - forgiven);
  released = Math.min(forgiven, released + n);
  unaccounted += surplus;
}
