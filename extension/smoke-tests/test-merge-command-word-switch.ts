#!/usr/bin/env bun
/**
 * #2390 — `PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD` is documented, and off ONLY on
 * the literal `"0"`.
 *
 * The three things an operator and a later edit both need, asserted here and
 * nowhere else: the `docs/configuration.md` row (a `HEADLESS_INPUTS` entry nobody
 * can discover is a knob that does not exist — `test-headless-inputs.ts` checks the
 * roster against the readers and never opens `docs/`), the truth table on the
 * exported reader (on for unset, `"1"`, `""` and `"false"`; off for `"0"`), and a
 * row that says what turning it off costs, so the operator who sets `=0` reads from
 * the docs alone that every read-only command whose prose spells the word is held
 * again.
 *
 * The reader is read at CALL time, so every case pins the environment with
 * `withEnv`: a pin that leaked from another file in the same run, or an operator's
 * exported `=0`, would otherwise make the ON cases measure the wrong arm. The
 * classifier-level effect of the off arm — that its verdicts are base's, byte for
 * byte — is pinned by `test-merge-command-word-off-arm.ts`.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { commandWordExemptionEnabled } from "../src/merge-command-word.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const docs = (file: string): string =>
  readFileSync(path.resolve(import.meta.dirname, "..", "..", "docs", file), "utf8");

{
  const doc = docs("configuration.md");
  assert(
    doc.includes("`PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD`"),
    "docs/configuration.md carries a row for PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD",
  );
  // The row has to name what the knob guards and what the off value costs, not
  // just the name: an operator who sets `=0` restores the over-refusal, and should
  // read that from the row.
  assert(
    doc.includes("not-a-forge-command"),
    "and that row names the refusal the off value brings back",
  );
  assert(
    doc.includes("vipune add") && doc.includes("forge-merge.ts"),
    "and that row names the released shapes, so the knob's cost is legible",
  );
  assert(
    doc.includes("commandWordExemptionEnabled") && doc.includes("merge-command-word.ts"),
    "and that row names its reader and its module",
  );
  assert(
    doc.includes("Read at call time"),
    "and that row says the value is read at call time, so an operator does not restart Pi mid-session for it",
  );
}

await withEnv({ PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD: undefined }, async () => {
  const cases: [string | undefined, boolean][] = [
    [undefined, true],
    ["1", true],
    ["", true],
    ["false", true],
    ["0", false],
  ];
  for (const [value, want] of cases) {
    await withEnv({ PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD: value }, async () => {
      assert(
        commandWordExemptionEnabled() === want,
        `PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD=${JSON.stringify(value)} reads ${String(want)}`,
      );
    });
  }
  // The call-time read, pinned in one process: two arms measured back to back with
  // no re-import between them. A module-load read would report the first value for
  // both and the suite would agree with itself.
  await withEnv({ PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD: "0" }, async () => {
    const off = commandWordExemptionEnabled();
    await withEnv({ PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD: undefined }, async () => {
      const on = commandWordExemptionEnabled();
      assert(
        off === false && on === true,
        `the exemption is read at CALL time, not at module load (off arm ${String(off)}, on arm ${String(on)})`,
      );
    });
  });
});

console.log(`\n${failures() === 0 ? "switch green" : "switch RED"} (${String(failures())} failing)`);
process.exit(failures());
