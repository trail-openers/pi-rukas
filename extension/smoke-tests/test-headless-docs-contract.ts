#!/usr/bin/env bun
/**
 * #2837 (B4) — the sentences docs/headless.md makes about the lean work verbs are
 * promises, and prose is the first thing to drift: a host reads the docs and
 * nothing else catches the lie. Each needle here is DERIVED from the live
 * constants the sentence is about — the `SUBCOMMANDS` keys, `EXIT`, and the
 * lean exit-code set the verb's own test publishes — so renaming the bridge verb
 * or moving a code turns its own assertion red rather than certifying a doc that
 * no longer matches the build.
 *
 * Five things are held:
 *
 *   1. the lean verb's published exit-code SET — {0, 10, 11, 30, 40} — whose
 *      members come from the same `EXIT` object `--capabilities` publishes;
 *   2. that exit 20 and 21 are reachable ONLY through the bridge (its code names
 *      are `EXIT`'s, and the exclusive-to sentence names the bridge's own key);
 *   3. the crash projection reads whichever record the issue's engine wrote
 *      (#2836): a lean record that never terminalized, or that cannot be read,
 *      answers `crashed`/30, and only an issue with NO record of either engine
 *      gets the `not-started` answer;
 *   4. the bridge is a bridge through 1.0 only, deleted in the first release
 *      after 1.0 — the operator's decision, stated in the verb reference and the
 *      capabilities row that a host reads before it depends on the verb existing;
 *   5. the four `PI_ENSEMBLE_*` inputs added in 1.1 are named in the document
 *      too (#2983) — the `--capabilities` answer carried them while the doc
 *      lagged it, and a host that reads the document instead of the answer
 *      cannot know an input it may set exists. Each name is cross-checked
 *      against `HEADLESS_INPUTS`, so a name the roster dropped or a rename the
 *      document did not follow is red too.
 *
 * Each is pinned against its own mutant: edit the doc sentence and the row for
 * it goes red, alone.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { EXIT } from "../src/headless/exit-code.ts";
import { SUBCOMMANDS } from "../src/headless/cli.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";

let exit = 0;
function assert(cond: boolean, msg: string, needle?: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${needle === undefined ? "" : ` (needle ${JSON.stringify(needle)})`}`);
    exit = 1;
  }
}

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const headless = readFileSync(path.join(ROOT, "docs", "headless.md"), "utf8");

/** The bridge is the work verb that is NOT the lean entry (`work-lean` is `work`'s
 * own identical second key), so it never survives here as a copied literal. */
const CLASSIC = Object.keys(SUBCOMMANDS).find(
  (v) => v.startsWith("work") && SUBCOMMANDS[v] !== SUBCOMMANDS.work,
);
assert(
  CLASSIC === "work-classic",
  `SUBCOMMANDS names exactly one work verb that is not the lean entry (got ${String(CLASSIC)})`,
);
if (CLASSIC === undefined) throw new Error("no bridge verb to build docs needles from");

/** The lean verb's published set: the machine's three terminal codes, the runner's
 * crash and its refusal. Built from `EXIT`, never spelled as digits. */
const LEAN_EXIT_SET = `{${[
  EXIT.merged,
  EXIT.handoff,
  EXIT.clarification,
  EXIT.crash,
  EXIT.refused,
].join(", ")}}`;

const has = (needle: string, msg: string): void => assert(headless.includes(needle), msg, needle);

// ── 1. The exit-code set the lean verb publishes.
has(
  `**${LEAN_EXIT_SET}**`,
  "docs/headless.md states the lean verb's published exit-code set, built from EXIT",
);
assert(
  LEAN_EXIT_SET === "{0, 10, 11, 30, 40}",
  `the set derived from EXIT is the one decision (i) names (${LEAN_EXIT_SET})`,
);

// ── 2. 20 and 21 belong to the bridge alone. Both halves: the digits as this
// build publishes them, and the exclusivity sentence naming the bridge's key.
has(
  `Exit **${EXIT.aborted}** (` +
    "`aborted`" +
    `) and **${EXIT.interrupted}** (` +
    "`interrupted`" +
    `)`,
  "docs/headless.md names the two signal codes by the values EXIT publishes",
);
has(
  `stay exclusive to \`${CLASSIC}\``,
  `docs/headless.md says the signal codes are exclusive to the bridge verb`,
);
has(
  `| ${EXIT.aborted} | \`aborted\` | Aborted — reachable only through \`${CLASSIC}\``,
  `the exit-code table's ${EXIT.aborted} row names ${CLASSIC} as the only way to reach it`,
);
has(
  `| ${EXIT.interrupted} | \`interrupted\` | Interrupted by a signal (SIGINT/SIGTERM) — reachable only through \`${CLASSIC}\``,
  `the exit-code table's ${EXIT.interrupted} row names ${CLASSIC} as the only way to reach it`,
);
// The claim the sentence rests on, checked against the code rather than asserted
// in prose: the codes are `EXIT`'s, and the lean verb never produces them.
assert(
  EXIT.aborted === 20 && EXIT.interrupted === 21,
  `EXIT publishes ${EXIT.aborted} as aborted and ${EXIT.interrupted} as interrupted`,
);
assert(
  !LEAN_EXIT_SET.includes(String(EXIT.aborted)) &&
    !LEAN_EXIT_SET.includes(String(EXIT.interrupted)),
  "the lean verb's published set holds neither signal code",
);

// ── 3. The lean crash projection reads the lean record (#2836). Both halves are
// held: the crash for a record that exists, and the not-started answer for the
// one arm that may still give it. A host reads these before it trusts a
// projection it cannot reproduce.
has(
  "a record that is not terminal — the write-ahead a kill leaves mid-step — is `crashed`/30",
  "docs/headless.md states the lean crash projection is crashed/30 read from the lean record",
);
has(
  "a record that cannot be read at all (garbage JSON, or one the loader's schema check refuses) gets that same crashed/30",
  "docs/headless.md says an unreadable lean record is the same crash, never not-started",
);
has(
  "an issue with a classic record AND a lean record is crashed/30 naming both paths",
  "docs/headless.md states the both-records answer names both paths",
);
has(
  `existing \`not-started\` answer at exit ${EXIT.crash}`,
  `the two-tier section gives the no-record projection's code as ${EXIT.crash}`,
);
assert(
  RESULT_SCHEMA_VERSION === 5,
  `the projection the docs promise stamps schemaVersion ${RESULT_SCHEMA_VERSION}`,
);

// ── 4. The bridge is temporary, and the docs say when it goes.
has(
  "It is a bridge through 1.0 only and is deleted in the first release after 1.0.",
  `docs/headless.md states the bridge's retirement in its own verb entry`,
);
has(
  `the bridge is deleted in the first release after 1.0`,
  `the capabilities row a host reads before depending on \`${CLASSIC}\` repeats its retirement`,
);
// The lean verbs are the opposite promise, and the two sentences must not be
// confusable: the bridge is named as a distinct verb, not as `work`.
assert(
  SUBCOMMANDS.work !== SUBCOMMANDS[CLASSIC],
  "`work` and the bridge are different entries, so the retirement sentence cannot be about `work`",
);

// ── 5. The four inputs 1.1 added are named in the runner contract, not only
// in the capabilities answer (#2983). A host that reads the document instead
// of the `--capabilities` JSON cannot set what it does not see, so the names
// live in both places. Each is cross-checked against `HEADLESS_INPUTS` — a
// name the roster dropped, or a rename the document did not follow, fails here
// too rather than silently.
for (const suffix of [
  "FORGE_BODY_TRANSPORT",
  "PLAN_BODY_BYTES",
  "REVIEW_REPEAT_KILL_TURNS",
  "REVIEW_REPEAT_STEER_TURNS",
]) {
  const name = `PI_ENSEMBLE_${suffix}`;
  assert(HEADLESS_INPUTS.some((e) => e.name === name), `HEADLESS_INPUTS lists ${name}`);
  has(name, `docs/headless.md names ${name}, so the contract lists the input too`);
}

process.exit(exit);
