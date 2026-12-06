#!/usr/bin/env bun
/**
 * #2390 — with `PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD=0` the classifier answers
 * base's verdict, row for row.
 *
 * The off arm's promise is the hard one: `"0"` restores today's behaviour byte for
 * byte, so the comparison cannot be a re-derivation of the same rule (that agrees
 * with itself whatever happens). The promised verdicts are the committed capture in
 * `lib/merge-command-word-off-arm-fixtures.ts`, produced from the pre-#2390
 * classifier — the same idea as `fixtures/forge-read/off-arm-prefix-calls.json`.
 * If a later edit moves the rule and the capture together, the capture has to have
 * been regenerated from base, which is a deliberate act, not a drift.
 *
 * Both arms are measured in one process with `withEnv`, the on arm first as a
 * control: the rows the issue releases must be `none` with the switch unset and
 * base's hold with `"0"`. A run where the on arm also answers base's verdict for
 * every row means the rule is dead, and that is caught here rather than believed.
 */

import type { MergeCommand } from "../src/merge-allowlist.ts";
import { readMergeCommand } from "../src/merge-allowlist.ts";
import { BASE_VERDICTS, NEWLY_RELEASED } from "./lib/merge-command-word-off-arm-fixtures.ts";
import { RELEASED_2390 } from "./lib/merge-2390-released.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const verdict = (m: MergeCommand): ["none" | "refused" | "merge", string?] =>
  m.kind === "refused" ? ["refused", m.reason] : [m.kind];

// ------------------------------------------------------------ the off arm: base's verdict
// `MOVED_ROWS` are the rows this change moves DELIBERATELY and that the switch does
// not govern — the two R11 `timeout` rows (the wrapper is a classifier change, not
// part of the exemption) and the inline-code row whose hold the trigger's code view
// adds in both arms. They are asserted against the on arm, not against base; every
// other row must answer the capture exactly with `"0"`.
const MOVED_ROWS = new Set<string>([
  "timeout 30 gh pr merge 17",
  'python3 -c "import s; s.gh_pr_merge(1)"',
  "timeout 120 gh pr merge 12 --squash --match-head-commit 0123456789abcdef0123456789abcdef01234567",
]);

let released = 0;
await withEnv({ PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD: "0" }, async () => {
  for (const [cmd, kind, reason] of BASE_VERDICTS) {
    if (MOVED_ROWS.has(cmd)) continue;
    const [gotKind, gotReason] = verdict(readMergeCommand(cmd));
    assert(
      gotKind === kind && gotReason === reason,
      `off arm answers base for ${JSON.stringify(cmd.slice(0, 70))}: ${String(gotKind)}${gotReason === undefined ? "" : `/${gotReason}`} vs ${String(kind)}${reason === undefined ? "" : `/${reason}`}`,
    );
  }
});

// ------------------------------------------------------------ the on arm: the released rows
// The same rows with the switch unset. The rows the issue releases must now be
// `none`, and a released row that answers base's verdict in BOTH arms is the rule
// doing nothing — so it is asserted here, not just in the on-arm table.
await withEnv({ PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD: undefined }, async () => {
  for (const cmd of RELEASED_2390) {
    const m = readMergeCommand(cmd);
    assert(m.kind === "none", `on arm releases ${JSON.stringify(cmd.slice(0, 70))} (${String(m.kind)})`);
    released += 1;
  }
});
assert(released === RELEASED_2390.length, `every released row was measured (${String(released)} of ${String(RELEASED_2390.length)})`);

// The control: the rows that must stay held answer base's hold in BOTH arms, so a
// widened exemption cannot hide behind the off arm's agreement. `NEWLY_RELEASED`
// names the rows the issue lists as unheld — the on arm is EXPECTED to differ from
// base for exactly those, and for nothing else.
for (const [cmd, kind, reason] of BASE_VERDICTS) {
  if (kind !== "refused" || NEWLY_RELEASED.includes(cmd) || MOVED_ROWS.has(cmd)) continue;
  const [gotKind, gotReason] = verdict(readMergeCommand(cmd));
  assert(
    gotKind === kind && gotReason === reason,
    `on arm keeps base's hold for ${JSON.stringify(cmd.slice(0, 70))}: ${String(gotKind)}${gotReason === undefined ? "" : `/${gotReason}`} vs ${String(kind)}/${String(reason)}`,
  );
}

console.log(`\n${failures() === 0 ? "off arm green" : "off arm RED"} (${String(failures())} failing)`);
process.exit(failures());
