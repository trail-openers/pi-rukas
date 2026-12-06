#!/usr/bin/env bun
/**
 * #2390 — the merge guard holds on the COMMAND WORD, not on argument text.
 *
 * The incident: `vipune add "… merge …"` was refused as `not-a-forge-command`
 * with "the command word is `vipune`, not `gh` or `glab`". The trigger reads the
 * raw text, so a merge word in a quoted memory argument started the whole
 * pipeline and the fallback then refused any command whose first word was not a
 * forge CLI. Branch names, file paths (`forge-merge.ts`), test paths
 * (`bun run smoke-tests/test-merge-guard.ts`) and `--why` prose hit the same
 * wall, and the workaround was wrapper scripts — the opacity a guard should not
 * reward.
 *
 * So the classifier gets one more answer ahead of the fallback: a command is not
 * held for a merge word in its ARGUMENTS when every simple command in it, after
 * `env`/`sudo`-style prefixes are seen through, is a literally readable word that
 * cannot reach a forge (`merge-command-word.ts`). Everything the guard holds
 * today for an unreadable command word stays held, and every shape that can still
 * run a forge merge — inline code, a runner, a chain, a substitution — stays
 * held.
 *
 * The first half below pins the not-held half at the CLASSIFIER and through the
 * real hook with zero execs (a false hold is only fixed if the hook stops asking
 * about it, and a hold that merely stopped logging would still be a hold). The
 * second half pins the exemption is not a way round the guard: every shape that
 * can still reach a forge is refused. The #962 refusal table in
 * test-merge-guard-allowlist.ts covers the rest, and
 * test-merge-command-word-off-arm.ts pins the switch's `"0"` arm.
 */

import type { MergeCommand } from "../src/merge-allowlist.ts";
import { readMergeCommand } from "../src/merge-allowlist.ts";
import { isCommandWordExempt } from "../src/merge-command-word.ts";
import { LAUNCHING_HEADS } from "../src/merge-command-words.ts";
import { HELD, INERT, OVERHOLD_NOT_PROVEN } from "./lib/merge-inert-command-fixtures.ts";
import { REFUSED } from "./lib/merge-allowlist-fixtures.ts";
import {
  GOOD_ENTRIES,
  assert,
  exit,
  hookDecision,
  setupLedgerPath,
  teardownLedger,
} from "./merge-guard-helpers.ts";

const show = (m: MergeCommand) => JSON.stringify(m).slice(0, 160);

// ------------------------------------------------------------ the incident shapes
for (const cmd of INERT) {
  const m = readMergeCommand(cmd);
  assert(m.kind === "none", `not held on command words: ${JSON.stringify(cmd.slice(0, 70))} (${show(m)})`);
  assert(
    isCommandWordExempt(cmd),
    `the command-word predicate proves it inert: ${JSON.stringify(cmd.slice(0, 70))}`,
  );
}
assert(!isCommandWordExempt(""), "an empty command proves nothing and is not excused");

// The bound the predicate imposes on itself (R8, reading `MERGE_COMMAND_SIZE_BOUND`):
// past 8000 characters the predicate declines and the classifier's size bound
// answers, so a long prose write is held exactly as it was before this rule.
const longProse = `vipune add "${"run gh pr merge after the guard review. ".repeat(280)}"`;
assert(longProse.length > 8000, `the long prose write is past the bound (${longProse.length})`);
assert(!isCommandWordExempt(longProse), "a past-bound command is not excused by the predicate (R8)");
assert(
  readMergeCommand(longProse).kind === "refused",
  "a past-bound prose write is still held, by the size bound as before (R3/R8)",
);
const shortProse = `vipune add "${"the merge guard holds a merge word in its arguments. ".repeat(100)}"`;
assert(shortProse.length <= 8000, `the short prose write is under the bound (${shortProse.length})`);
assert(
  readMergeCommand(shortProse).kind === "none",
  "the same command under the bound is excused — the boundary is the predicate's size, not the shape",
);

// ------------------------------------------------------------ not a way round the guard
// The launching heads are a DENY list, so the list itself is pinned: a row whose
// head is not on it means the table and the vocabulary drifted apart, and a
// deleted entry would otherwise be invisible to the rows below (each row still
// holds through some other rule, or it would not be a row).
for (const cmd of HELD) {
  const head = (cmd.trim().split(/\s+/)[0] ?? "").toLowerCase();
  if (!/^(ssh|docker|kubectl|su|tmux|flock|nsenter|chroot)\b/.test(head)) continue;
  assert(
    LAUNCHING_HEADS.has(head),
    `the held launching row \`${cmd.slice(0, 40)}\` names a word on LAUNCHING_HEADS`,
  );
}

for (const cmd of HELD) {
  if (OVERHOLD_NOT_PROVEN.includes(cmd)) continue; // pinned below, for a narrower claim
  assert(!isCommandWordExempt(cmd), `not exempt: ${JSON.stringify(cmd.slice(0, 70))}`);
  const m = readMergeCommand(cmd);
  assert(m.kind === "refused", `still held: ${JSON.stringify(cmd.slice(0, 70))} (${show(m)})`);
}

// #2390 fix wave 2 — the accepted over-holds. These two rows spell no forge and no
// merge verb pair, so the trigger never fires and the classifier answers `none` for
// them anyway; the claim pinned here is the narrower one the guard actually makes —
// the command-word predicate declines to PROVE them inert, because a runner word
// (`bash`) beside a quoted multi-word string, and a long code-option NAME with its
// payload glued after `=`, are the shapes of a hand-off the guard cannot rule out.
// Releasing either would release `bash "…"` and `vim --cmd=…` with it, and hold wins.
for (const cmd of OVERHOLD_NOT_PROVEN) {
  assert(!isCommandWordExempt(cmd), `over-hold: the predicate declines to excuse ${JSON.stringify(cmd)}`);
  assert(
    HELD.includes(cmd),
    `every over-hold row is also a HELD row: ${JSON.stringify(cmd)}`,
  );
}

// The exemption is one answer in the classifier, not a new gate: no #962 bypass
// shape may be excused by it (the same cross-check
// test-merge-guard-inert-write-1559.ts runs against the inert-write seam).
for (const cmd of REFUSED) {
  assert(
    !isCommandWordExempt(cmd) || readMergeCommand(cmd).kind !== "none",
    `no #962 refused shape is excused by the command word: ${JSON.stringify(cmd.slice(0, 70))}`,
  );
}

// The commands the guard holds for an unreadable command word stay held whatever
// the argument words look like (the PM decision that keeps `expansion-command-
// word` firing first — R5).
// `vipune add $((1+1)) merge` is deliberately NOT one of these: the shared lexer
// mis-segments an arithmetic expansion (merge-command-word.ts, ARITHMETIC), so the
// command is not excusable on words and the trigger plus the fallback hold it, as
// they do at base. The rows below are the shapes that hold FOR THEIR WORDS, with
// nothing unreadable in the command position to hold them for.
for (const cmd of [
  '"$GH" pr merge 17',
  'g"h" pr merge 17',
  "$G api repos/o/r/pulls/17/merge -X PUT",
]) {
  const m = readMergeCommand(cmd);
  assert(m.kind === "refused", `unreadable command word stays held: ${JSON.stringify(cmd)}`);
}

// ------------------------------------------------------------ the accepted merge grammar
// The widening must never make a real merge answer `none`, or the agents.json
// grant check in test-merge-guard-allowlist.ts would pass on nothing.
for (const cmd of [
  "gh pr merge 17",
  "gh pr merge 17 --squash --delete-branch",
  "glab mr merge 12 --auto-merge=false",
  "gh pr merge 326 --squash",
]) {
  assert(!isCommandWordExempt(cmd), `a real merge is never exempt: ${cmd}`);
  assert(readMergeCommand(cmd).kind === "merge", `a real merge still reads as a merge: ${cmd}`);
}

// ------------------------------------------------------------ R11: a leading timeout
// The field row: `timeout 120 gh pr merge 12 --squash --match-head-commit <sha>`
// was held as `not-a-forge-command` because the guard required `gh` to be the
// first word. A leading `timeout` is transparent for the bare merge form only:
// the wrapped sanctioned command is recognised, the wrapped unsanctioned one is
// refused exactly as unwrapped, and a `timeout` wrapping anything else keeps
// today's verdict. Only `timeout` is admitted — `env`/`nice`/`sudo` keep theirs.
assert(
  readMergeCommand(
    "timeout 120 gh pr merge 12 --squash --match-head-commit 0123456789abcdef0123456789abcdef01234567",
  ).kind === "merge",
  "a timeout-wrapped sanctioned merge is recognised",
);
assert(
  readMergeCommand("timeout 30 gh pr merge 17 --admin").kind === "refused",
  "a timeout-wrapped merge the grammar refuses is refused exactly as unwrapped",
);
assert(
  readMergeCommand("gh pr merge 17 --admin").kind === "refused",
  "…and the unwrapped form is refused too — the wrapper changes nothing about the verdict",
);
assert(
  readMergeCommand("timeout 30 gh pr merge 17").kind === "merge",
  "a wrapped bare merge is recognised, exactly as the unwrapped bare form is",
);
assert(
  readMergeCommand("timeout 5 bash -c 'gh pr merge 1'").kind === "refused",
  "a timeout that wraps a shell keeps today's verdict",
);
assert(
  readMergeCommand("env timeout 5 gh pr merge 17").kind === "refused",
  "only timeout is transparent — an env-prefixed merge stays held",
);

// ------------------------------------------------------------ through the real hook
// The claim the operator sees: no block, no exec, and no `merge-guard: HELD`
// trace line. A classifier that answered `none` while the hook still held would
// be the same bug from the other side.
await setupLedgerPath();
for (const cmd of INERT) {
  const r = await hookDecision(cmd, []);
  assert(
    !r.block && r.calls.length === 0 && r.traces.length === 0,
    `hook runs an inert command untouched: ${JSON.stringify(cmd.slice(0, 60))} (block=${String(r.block)}, calls=${String(r.calls.length)}, traces=${JSON.stringify(r.traces)})`,
  );
}
for (const cmd of [
  'vipune add "the merge guard holds merge"',
  'vipune add "run gh pr merge 12 once CI is green" --memory-type guard',
  "git checkout -b fix/forge-merge-x",
  "ls extension/src/forge-merge.ts",
  "bun run smoke-tests/test-merge-guard.ts",
  'python3 script.py --why "the merge guard holds merge words"',
]) {
  const r = await hookDecision(cmd, []);
  assert(
    !r.block && r.calls.length === 0,
    `the reported commands reach the hook's none-return with zero forge calls: ${JSON.stringify(cmd.slice(0, 60))}`,
  );
  assert(
    !r.traces.some((l) => l.includes("merge-guard: HELD")),
    `…and log no hold: ${JSON.stringify(cmd.slice(0, 60))}`,
  );
}
// A merge hidden in a chain beside an inert command is still held by the hook.
for (const cmd of ["ls extension/src/forge-merge.ts; gh pr merge 1", 'vipune add "$(gh pr merge 12)"']) {
  const r = await hookDecision(cmd, GOOD_ENTRIES);
  assert(r.block === true, `hook still holds a merge beside an inert command: ${JSON.stringify(cmd)}`);
}
teardownLedger();

console.log(`\nexit ${exit}`);
process.exit(exit);
