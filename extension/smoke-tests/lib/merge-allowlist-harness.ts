#!/usr/bin/env bun
/**
 * merge-allowlist-harness — the ONE place the allowlist suite builds a
 * 30 kB command and asserts the hook budget on it (#962 review).
 *
 * A 30 kB command is one `readMergeCommand` call; two tests asking for it is
 * two. The first split of this suite left the perf block duplicated verbatim
 * in `test-merge-guard-allowlist.ts` and its sibling test file, and the
 * duplicated pair drifted on its own (a bound that lives twice is only
 * enforced once). `readMergeCommand` is pure, so calling it here costs
 * microseconds and no fixture.
 */

import { readMergeCommand } from "../../src/merge-allowlist.ts";
import { assert } from "../merge-guard-helpers.ts";

/** The smallest command length the perf block will accept as "big enough". */
const MIN_BIG_COMMAND_CHARS = 30_000;

/** Per-call budget (ms). The hook itself has a 30s budget; analysis is two
 * orders of magnitude inside it, and this asserts it stays that way. */
const PERF_BUDGET_MS = 50;

/**
 * The 30 kB shapes. Each row is a distinct risk the #962 review found: a long
 * accepted merge, a substitution flood, a brace-run flood (the one that WAS
 * quadratic under an unbounded expansion pattern), and a long non-merge the
 * reader never touches as such.
 *
 * #1417 — three things are asserted on each row now, and each one is a
 * separate property that has already drifted once when it was left implicit:
 *
 *   - `kind` — what the row was asserting before the bound existed;
 *   - `code` — WHY it is that kind. A row pinned only by `kind` flips silently
 *     when a bound changes: `refused` for "too long to read" and `refused` for
 *     "outside the grammar" are different decisions, and the #955 failure mode
 *     is precisely a forge command that answered `none` because nobody read it.
 *   - the timing budget, unchanged, which is why these rows exist.
 *
 * The bound now holds merge-bearing commands only, so the rows split cleanly:
 * the merge and the substitution flood spell a merge word and are bounded
 * (`too-large`); the brace flood spells none and answers `none` on its merits
 * while the linear brace pattern runs; the `git commit` names no forge.
 */
const PROSE = "the guard holds gh pr merge when a merge word sits in its arguments. ";
// Prose that spells a bare merge word but no `pr merge` / `mr merge` verb pair, so
// the size-bound rows below differ only in length and not in what triggers them.
const INERT_PROSE = "the guard holds a merge word inside its arguments. ";
const BIG_COMMANDS: Array<
  [string, string, "merge" | "refused" | "none", string | undefined, number?]
> = [
  // Past the bound, so HELD — `kind` alone would pass for the wrong reason,
  // which is why the code is pinned: it must be the bound refusing, not the
  // grammar, and never `none` (the #955 fall-through).
  [
    "30 kB accepted merge",
    `gh pr merge 17 --subject '${"merge ".repeat(5000)}'`,
    "refused",
    "too-large",
  ],
  ["30 kB substitution flood", `gh ${"$(merge ".repeat(5000)}`, "refused", "too-large"],
  // The tehas backend behind the same bound: FORGE_WORD names `tehas-forge`, so
  // a long merge-bearing tehas command is held `too-large` exactly like the gh
  // row above it, and never falls through unbounded.
  [
    "30 kB tehas accepted merge",
    `tehas-forge change merge 17 --subject '${"merge ".repeat(5000)}'`,
    "refused",
    "too-large",
  ],
  // The brace flood spells no merge word, so the bound does not apply and the
  // reader walks the whole 30 kB — which is the quadratic risk this row exists
  // to time. `none` is its honest answer, not an unread pass.
  ["30 kB brace-run flood", `gh {${"a,".repeat(15_000)}`, "none", undefined],
  // No forge word: never bounded, whatever length it reaches.
  ["30 kB non-merge", `git commit -m '${"x".repeat(30_000)}'`, "none", undefined],
  // #2390 R8 / AC4 — the size bound runs BEFORE the exemption (the issue's R3
  // order), so a past-bound prose write is refused `too-large` by the bound and the
  // command-word rule is never asked. That is the documented, accepted limit: the
  // predicate is size-bounded on purpose (R8), so a 40 kB command takes today's
  // path. What the row pins is the CODE — `too-large`, not the grammar, and not the
  // `none` the short form of the same command answers.
  [
    "30 kB prose write (bounded by size)",
    `vipune add "${PROSE.repeat(630)}"`,
    "refused",
    "too-large",
  ],
  // #2390 R8 / AC4 — the same shape under the predicate's 8000-character size bound,
  // so the exemption IS reached and answers `none`: the case the rule exists for. It
  // sits beside the row above to pin the boundary — under 8000 the prose write is
  // excused, over it the bound holds it as `too-large`. The harness asserts every
  // row clears 30 kB to time the pathological inputs, so this row is the one
  // exception, marked by its own length floor in the loop below.
  [
    "7 kB inert prose write (under the bound, exempt)",
    `vipune add "${INERT_PROSE.repeat(128)}"`,
    "none",
    undefined,
    4_000,
  ],
  // #2390 R8 — the shape spelled so a word cannot be excused (`xargs` runs what it
  // is given), past the bound: the bound answers first, whatever the predicate
  // would have said.
  [
    "30 kB non-inert prose write (bounded)",
    `vipune add xargs "${PROSE.repeat(630)}"`,
    "refused",
    "too-large",
  ],
  // #2390 R8 / AC4 — the predicate's own word walk timed. At 30 kB the predicate
  // declines on its size bound (R8) and `analysisBound` answers, so the row beside
  // it is the honest shape: a 30 kB command whose prose spells NO merge verb pair
  // never reaches either, and the reader walks every word of it for the trigger's
  // own scan. The 7 kB row above is where the exemption itself answers `none`.
  [
    "30 kB inert word walk (timed)",
    `vipune search "${INERT_PROSE.repeat(600)}"`,
    "none",
    undefined,
  ],
];

/**
 * Assert every 30 kB command is read as the kind AND the reason it must be,
 * well inside the hook budget. The bound is asserted per command, so one fast
 * row can no longer hide a regression in another.
 */
export function assertBigCommandsInsideBudget() {
  for (const [label, cmd, kind, code, minChars] of BIG_COMMANDS) {
    const t0 = performance.now();
    const m = readMergeCommand(cmd);
    const dt = performance.now() - t0;
    assert(cmd.length >= (minChars ?? MIN_BIG_COMMAND_CHARS) && m.kind === kind, `perf: ${label} → ${kind}`);
    assert(
      kind === "refused" ? m.kind === "refused" && m.reason === code : m.kind === kind,
      `perf: ${label} → ${kind}${code === undefined ? "" : ` as ${code}`} (${JSON.stringify(m).slice(0, 90)})`,
    );
    assert(
      dt < PERF_BUDGET_MS,
      `perf: ${label} analysed in ${dt.toFixed(1)}ms (< ${PERF_BUDGET_MS}ms; hook budget 30s)`,
    );
  }
}
