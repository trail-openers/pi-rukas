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
import { buildCapabilities } from "../src/headless/capabilities.ts";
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
const troubleshooting = readFileSync(path.join(ROOT, "docs", "troubleshooting.md"), "utf8");
const configuration = readFileSync(path.join(ROOT, "docs", "configuration.md"), "utf8");
const sandbox = readFileSync(path.join(ROOT, "docs", "sandbox.md"), "utf8");

/** The classic verb is deleted (#2950): no work verb besides the lean entry may
 * exist, and no sentence of the runner contract may name it. Both directions are
 * asserted — an absence in SUBCOMMANDS and an absence in the document — so a
 * re-add turns its own row red. */
const CLASSIC = Object.keys(SUBCOMMANDS).find(
  (v) => v.startsWith("work") && SUBCOMMANDS[v] !== SUBCOMMANDS.work,
);
assert(
  CLASSIC === undefined,
  `SUBCOMMANDS names no work verb besides the lean entry (got ${String(CLASSIC)})`,
);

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

// ── 2. 20 and 21 left the published set with the classic driver (#2950), and
// the document carries neither code nor the verb that produced them. Both
// directions are pinned: the contract publishes neither code, and the docs
// carry no row that does.
assert(
  !("aborted" in EXIT) && !("interrupted" in EXIT),
  "EXIT publishes neither aborted nor interrupted",
);
assert(
  !LEAN_EXIT_SET.includes("20") && !LEAN_EXIT_SET.includes("21"),
  "the lean verb's published set holds neither signal code",
);
assert(!headless.includes("| 20 | `aborted`"), "the exit-code table carries no aborted row");
assert(
  !headless.includes("| 21 | `interrupted`"),
  "the exit-code table carries no interrupted row",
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

// ── 4. The classic verb is deleted, and the document carries no trace of it.
has(
  "classic driver is deleted",
  "docs/headless.md states the classic driver is deleted",
);
assert(!headless.includes("work-classic"), "docs/headless.md names no classic verb");
assert(
  SUBCOMMANDS.work === SUBCOMMANDS["work-lean"],
  "the two work keys are the single lean entry — there is no third verb",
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

// ── 6. Plan child timing schema and the operator-facing model warning.
for (const field of ["childDurations", "durationMs", "model", "round", "retry", "replayed"]) {
  has(field, `docs/headless.md names the additive plan ${field} field`);
}
assert(
  troubleshooting.includes("=== CHILD DURATIONS ===") &&
    troubleshooting.includes("89 barrier groups and 320 investigation children") &&
    troubleshooting.includes("67 percent") &&
    troubleshooting.includes("3.6 minutes") &&
    troubleshooting.includes("8.8 minutes") &&
    troubleshooting.includes("664/1014 seconds") &&
    troubleshooting.includes("measurements, not targets"),
  "docs/troubleshooting.md pins the child section and measured timing baseline",
);
assert(
  configuration.includes("PI_ENSEMBLE_MODEL_ADVERSARIAL_DEVELOPER") &&
    configuration.includes("PI_ENSEMBLE_SUBAGENT_MODEL") &&
    configuration.includes("moves BOTH the plan gap gate and the work adversarial reviewer") &&
    configuration.includes("weaker model"),
  "docs/configuration.md warns that the adversarial model knob moves both reviewers",
);

// ── 7. The transcript runs root has one operator-facing contract.
const runsInput = buildCapabilities().inputs.find((entry) => entry.name === "PI_ENSEMBLE_RUNS_DIR");
assert(runsInput?.type === "path", "the headless inventory lists RUNS_DIR as a path");
assert(
  runsInput?.default === "~/.pi/agent/ensemble-runs",
  "the headless inventory keeps the conventional unset RUNS_DIR default",
);
for (const [name, text] of [
  ["headless docs", headless],
  ["configuration docs", configuration],
  ["sandbox docs", sandbox],
] as const) {
  assert(
    text.includes("PI_ENSEMBLE_RUNS_DIR") && text.includes("writes and reads"),
    `${name} says RUNS_DIR relocates both transcript writes and reads`,
  );
  assert(
    text.includes("<PI_AGENT_DIR>/ensemble-runs") &&
      text.includes("~/.pi/agent/ensemble-runs"),
    `${name} states the conventional and PI_AGENT_DIR unset defaults`,
  );
}
assert(
  sandbox.includes("mounted agent directory"),
  "sandbox docs require a relocated RUNS_DIR inside the mounted agent directory",
);
const runsDescription = runsInput?.description ?? "";
assert(
  runsDescription.includes("writes and reads") &&
    runsDescription.includes("PI_ENSEMBLE_RUNS_DIR") &&
    runsDescription.includes("<PI_AGENT_DIR>/ensemble-runs") &&
    runsDescription.includes("mounted agent directory"),
  "the serialized headless RUNS_DIR inventory states relocation, its fallback, and the sandbox constraint",
);

process.exit(exit);
