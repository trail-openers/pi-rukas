/**
 * The maximality half of the GitLab create-body clip battery.
*
 * The size rows in `glab-create-clip-battery.ts` ask whether the published element
* fits; these ask whether it is the LONGEST thing that would have. They are split out
* because the contract they state is a different one — and because they carry the
* child-process bound a non-converging binary search needs, which the size rows do
* not. Both halves are run by the same two transport tests.
 */

import {
  MAX_ARG_STRLEN,
  clipNote,
  keptOf,
  loneSurrogates,
  type Arm,
  type Assert,
} from "./glab-create-clip-battery.ts";
/**
 * One over-cap body in the maximality battery, and what its rows demand of it.
 *
 * `probe` is the row's own question asked of the shipped clip, so a caller can
 * state the row's evidence (`nextBytes`) as a fact about the fixture rather than
 * a fact about one run. It returns a refusal when the fixture is not the fixture
 * the row believes it is — a body an edit quietly brought under the cap reports
 * itself, because a body the clip never touched passes every maximality row for
 * the wrong reason.
 */
export interface MaximalityFixture {
  label: string;
  body: string;
}

/** Why a maximality fixture is not what the row claims it is; undefined when it is. */
export function maximalityFixtureProblem(body: string, cap: number): string | undefined {
  const bytes = Buffer.byteLength(body, "utf8");
  if (bytes <= cap) return `the body is NOT over the cap (${bytes} bytes) — nothing was clipped`;
  if (bytes >= MAX_ARG_STRLEN * 4) return `the body is absurdly large (${bytes} bytes)`;
  if (loneSurrogates(body) !== 0) return "the fixture itself carries an unpaired surrogate";
  return undefined;
}

/** What one maximality row measures on one clipped element. */
export interface MaximalityProbe {
  /** The cap this element was clipped against, kept so the rows read as one contract. */
  capBytes: number;
  /** Bytes of the whole element the clip published (kept text plus its own note). */
  sentBytes: number;
  /** Bytes of the kept text alone. */
  keptBytes: number;
  /** Bytes the SAME note would cost one code point further in. */
  nextBytes: number;
  /** True when that longer prefix still fits — the clip kept less than it could. */
  longerFits: boolean;
  /** True when the kept text is not the body's own prefix. */
  notAPrefix: boolean;
  /** True when the clip's note is not the one its own window and kept count produce. */
  noteWrong: boolean;
}

/**
 * The two halves of one maximality claim, and why a row needs BOTH.
 *
 * `longerFits` re-measures the element the clip published and the element one code
 * point further in, both with the note the clip itself would have stamped on them.
 * It is exact, and it is blind to the kept count: it compares sizes, so a clip that
 * published a shorter prefix WITHOUT the room to do so leaves that pair unchanged
 * and passes it. Saturation is what catches that — the published element fills the
 * budget to the last byte the note allows, so a search that gave up early leaves
 * bytes on the table and fails. The two rows together are the contract: saturation
 * says nothing was wasted, `longerFits` says nothing impossible was kept. Either
 * alone is a row that survives a class of off-by-one.
 */

/**
 * Ask the one question a maximality row asks, of an element one clip produced.
 *
 * The candidate element is that element's OWN kept text plus the body's next code
 * point, carrying the note the shipped clip words it recomputed for the count
 * keeping one more really leaves — the row never compares a real element against a
 * note of the test's own invention. `maximalityProbe` is called on BOTH sides of
 * the child seam: the child reports its own measures (that is what "answered or
 * was killed" is judged on) and the parent re-measures the bytes the child printed,
 * so a child that printed something other than what it judged cannot pass.
 *
 * A binary-search step that went wrong shows up one of two ways: it shortens the
 * kept prefix, and this probe finds a candidate that fits; or it stops converging,
 * and the child never answers at all — see {@link runClipMaximalityBattery} for
 * why the bound on that has to be a process the parent can stop.
 */
export function maximalityProbe(body: string, sent: string, cap: number): MaximalityProbe {
  const kept = keptOf(sent);
  const cps = Array.from(body);
  const keptCount = Array.from(kept).length;
  // The clip's window is `Array.from(body).slice(0, CAP)` and its note counts down
  // from that window's length — so the window is `min(bodyCps, cap)` code points,
  // NOT the body's full code-point count. A multibyte fixture has fewer code points
  // than the cap and the note does not count what lay beyond the window; using the
  // full count here would demand digits the clip never claimed and fail a correct
  // clip. `window - keptCount` is what the clip itself printed, and the candidate
  // one code point further in leaves one fewer to claim.
  const window = Math.min(cps.length, cap);
  const candidate = cps.slice(0, keptCount + 1).join("");
  // The candidate element carries the note the clip would have stamped on THAT
  // prefix — `clipNote(kept)`, the one its own search tested when it considered
  // this count. The clip publishes the kept text together with a note naming the
  // count for that kept text, and it is that element whose size decides whether the
  // prefix fits. Re-deriving the note from the candidate's true dropped count asks
  // for more digits than the shipped clip ever prints, and the row would then demand
  // a longer element than the search was ever allowed to build — true on every
  // correct clip, which is a row that cannot fail and therefore tests nothing.
  const nextElement = `${candidate}\n${clipNote(Math.max(0, window - keptCount))}`;
  return {
    capBytes: cap,
    sentBytes: Buffer.byteLength(sent, "utf8"),
    keptBytes: Buffer.byteLength(kept, "utf8"),
    nextBytes: Buffer.byteLength(nextElement, "utf8"),
    // `candidate === kept` means there was no next code point to add — the clip
    // kept the whole window, so nothing longer exists inside it to have been kept.
    longerFits: candidate !== kept && Buffer.byteLength(nextElement, "utf8") <= cap,
    notAPrefix: !body.startsWith(kept),
    noteWrong: !sent.endsWith(`\n${clipNote(Math.max(0, window - keptCount))}`),
  };
}

/** The wall-clock bound on one maximality child: a converged search costs tens of ms. */
export const CHILD_BOUND_MS = 20_000;

/** What one maximality child reported. */
export interface MaximalityChildReply {
  /** False when the parent killed it — the finding a hang must produce. */
  terminated: boolean;
  /** The element the child's clip built, or undefined when it never answered. */
  sent?: string;
  /** The child's own measures, so the parent can check it judged what it printed. */
  ownProbe?: MaximalityProbe;
  /** Why the parent says no: the kill, or the child's own failure. */
  detail: string;
}

/**
 * Run the maximality battery, one CHILD PER (arm, fixture) pair.
 *
 * The child is the row's bound, not an optimisation. The clip's search loop has no
 * iteration cap of its own, so a search step that stops converging (a `high = mid`
 * on an upward-rounded midpoint is the shape) is an infinite loop INSIDE the test
 * process, and nothing in this file can see a wall clock — the search never returns
 * to the code that would read one. So the row is a process the parent can stop: the
 * child prints its measures and exits, and a child the parent had to kill answers
 * "never terminated", which is a FAILING answer. The alternative — a
 * `while (low < high) { if (++guard > N) … }` in the shipped builder — is production
 * code that exists only for a test, capping a loop whose real bound is log₂(window):
 * sixteen iterations for any body a driver writes.
 *
 * `childRunner` is the seam that runs one child; a test wires it to `spawnSync`
 * over the two real clip modules, and a harness can hand in the path of a copy of
 * one of them with the search step mutated, which is how these rows are shown to
 * be able to fail. The parent never mutates `extension/src`.
 */
export async function runClipMaximalityBattery(
  arms: readonly Arm[],
  fixtures: readonly MaximalityFixture[],
  assert: Assert,
  childRunner: (clipModule: string, body: string, timeoutMs: number) => MaximalityChildReply,
): Promise<void> {
  for (const arm of arms) {
    const L = arm.label;
    for (const fixture of fixtures) {
      const problem = maximalityFixtureProblem(fixture.body, arm.capBytes);
      assert(
        problem === undefined,
        `${L}: ${fixture.label} is the over-cap fixture the row believes (${problem ?? "ok"})`,
      );
      if (problem !== undefined) continue;
      assert(
        arm.clipModule !== undefined && arm.clipModule !== "",
        `${L}: the arm names the module its maximality child imports`,
      );
      const reply = childRunner(arm.clipModule ?? "", fixture.body, CHILD_BOUND_MS);
      assert(
        reply.terminated,
        `${L}: ${fixture.label} — the clip's search terminated within ${CHILD_BOUND_MS}ms (${reply.detail})`,
      );
      if (!reply.terminated) continue;
      // The child's OWN probe carries the verdict: it measured the element its own
      // clip returned, before anything crossed a pipe. The parent then re-measures
      // the bytes the child printed, and a disagreement is its own failure.
      const own = reply.ownProbe;
      assert(
        own !== undefined,
        `${L}: ${fixture.label} — the child reported its own measures (${reply.detail})`,
      );
      if (own === undefined) continue;
      assert(
        !own.notAPrefix,
        `${L}: ${fixture.label} — the kept text is the untouched prefix of the body`,
      );
      assert(
        !own.noteWrong,
        `${L}: ${fixture.label} — the note is the one the clip's own window and kept count produce (${reply.sent?.slice(-52)})`,
      );
      assert(
        own.sentBytes <= arm.capBytes,
        `${L}: ${fixture.label} — the published element is inside the cap (${own.sentBytes})`,
      );
      assert(
        !own.longerFits,
        `${L}: ${fixture.label} — the kept prefix plus the NEXT code point (${own.nextBytes} bytes, its own note included) exceeds the ${arm.capBytes}-byte cap, so no longer prefix fits (clip published ${own.sentBytes}, kept ${own.keptBytes})`,
      );
      // The saturation half of the contract. `longerFits` compares SIZES, so a
      // search that returned a shorter prefix without having to could still print a
      // pair that reads correctly; this row is the one that sees bytes left on the
      // table. It is stated RELATIVE to the clip's own next-prefix step rather than
      // against the raw cap, because `= cap` is unreachable for a body whose code
      // points are all one width: the clip's finest cut is one code point, so a
      // 3-byte CJK body can legitimately sit one byte short and a 4-byte emoji body
      // three. What the search does guarantee is that the leftover slack is smaller
      // than the step to the next prefix — the budget was filled as far as the
      // clip's own granularity allows. A search that backtracked one step too far
      // leaves slack at least a whole step wide and fails here. The step is clamped
      // at a note's digit width because the published note carries the count for the
      // KEPT prefix, so growing the prefix can shorten it by a digit.
      const slack = arm.capBytes - own.sentBytes;
      const nextStep = Math.max(1, own.nextBytes - own.sentBytes);
      assert(
        slack < nextStep,
        `${L}: ${fixture.label} — the element fills the budget as far as one code point allows (${own.sentBytes} of ${arm.capBytes}; ${slack} bytes left, less than the ${nextStep}-byte step to the next prefix, so no shorter prefix was left unkept)`,
      );
      const probe = maximalityProbe(fixture.body, reply.sent ?? "", arm.capBytes);
      assert(
        probe.sentBytes === own.sentBytes &&
          probe.keptBytes === own.keptBytes &&
          probe.nextBytes === own.nextBytes &&
          probe.longerFits === own.longerFits,
        `${L}: ${fixture.label} — the child judged the bytes it printed (child ${own.sentBytes}/${own.keptBytes}/${own.nextBytes}/${own.longerFits}, parent ${probe.sentBytes}/${probe.keptBytes}/${probe.nextBytes}/${probe.longerFits})`,
      );
    }
  }
}
