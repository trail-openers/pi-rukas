#!/usr/bin/env bun
/**
 * #2837 — `work` means lean. The roster, the flags it publishes and the entry it
 * reaches are one contract, and this file pins each of its three parts:
 *
 *   - `SUBCOMMANDS` registers `work`, `work-lean` (the SAME entry, the SAME flags)
 *     and `work-classic` (the classic path `work` ran before this change);
 *   - `--capabilities` publishes the lean flag list for `work` and `work-lean`, the
 *     classic list for `work-classic`, and the version of the capabilities object
 *     moves because a verb key was added;
 *   - the headless verb and the `/work` slash command both reach the lean engine
 *     entry (`runWorkLean`), and the classic slash command is still registered.
 *
 * The flag expectations are derived from the exported constants — never copied
 * literals — because a copied list passes while the published list drifts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CAPABILITIES_VERSION,
  WORK_CLASSIC_FLAGS,
  buildCapabilities,
} from "../src/headless/capabilities.ts";
import { SUBCOMMANDS } from "../src/headless/cli.ts";
import { HEADLESS_FEATURES } from "../src/headless/capabilities.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";
import { WORK_LEAN_FLAGS } from "../src/headless/work-lean.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}
const sorted = (xs: string[]): string[] => [...xs].sort();

// ── The roster: three work verbs, and nothing else gained.
assert(
  Object.hasOwn(SUBCOMMANDS, "work") && Object.hasOwn(SUBCOMMANDS, "work-lean"),
  "SUBCOMMANDS registers both `work` and `work-lean`",
);
assert(Object.hasOwn(SUBCOMMANDS, "work-classic"), "SUBCOMMANDS registers `work-classic`");
assert(
  SUBCOMMANDS.work === SUBCOMMANDS["work-lean"],
  "`work` and `work-lean` dispatch the identical entry",
);

// ── The capabilities table: one key per published verb, flags derived.
const caps = buildCapabilities();
assert(
  JSON.stringify(sorted(Object.keys(caps.verbs))) === JSON.stringify(sorted(Object.keys(SUBCOMMANDS))),
  "`verbs` keys equal SUBCOMMANDS keys as sorted sets",
);
assert(
  JSON.stringify(caps.verbs.work.flags) === JSON.stringify([...WORK_LEAN_FLAGS]),
  "`verbs.work.flags` is the live WORK_LEAN_FLAGS",
);
assert(
  JSON.stringify(caps.verbs["work-lean"].flags) === JSON.stringify([...WORK_LEAN_FLAGS]),
  "`verbs[\"work-lean\"].flags` is the live WORK_LEAN_FLAGS",
);
assert(
  JSON.stringify(caps.verbs["work-classic"].flags) === JSON.stringify([...WORK_CLASSIC_FLAGS]),
  "`verbs[\"work-classic\"].flags` is the live WORK_CLASSIC_FLAGS",
);
assert(
  JSON.stringify([...WORK_CLASSIC_FLAGS]) ===
    JSON.stringify(["--restart", "--continue-pr", "--json", "--timeout"]),
  "WORK_CLASSIC_FLAGS keeps the four values WORK_FLAGS carried",
);
assert(
  CAPABILITIES_VERSION === 3 && caps.schemaVersion === 3,
  `CAPABILITIES_VERSION is 3 for the new verbs key (got ${CAPABILITIES_VERSION})`,
);
const capsSource = readFileSync(
  path.resolve(import.meta.dirname, "..", "src", "headless", "capabilities.ts"),
  "utf8",
);
assert(
  /export const WORK_CLASSIC_FLAGS =/.test(capsSource) &&
    !/export const WORK_FLAGS =/.test(capsSource),
  "the classic constant is named WORK_CLASSIC_FLAGS and no WORK_FLAGS remains",
);
assert(
  /verbs:/.test(capsSource) && /"work-classic":/.test(capsSource),
  "the verbs type and literal carry the `work-classic` key",
);

// ── The lean features are unchanged in meaning (AC5).
assert(
  caps.features.workLeanVerb === true && HEADLESS_FEATURES.workLeanVerb === true,
  "features.workLeanVerb stays true while any verb dispatches the lean engine",
);
assert(
  caps.features.workLeanResultSchema === RESULT_SCHEMA_VERSION &&
    RESULT_SCHEMA_VERSION === 5,
  "features.workLeanResultSchema stays RESULT_SCHEMA_VERSION (5)",
);

// ── The headless verb and the slash command both reach the lean entry.
{
  const cliSource = readFileSync(
    path.resolve(import.meta.dirname, "..", "src", "headless", "cli.ts"),
    "utf8",
  );
  assert(
    /"work":\s*runWorkLeanVerb/.test(cliSource) && /"work-lean":\s*runWorkLeanVerb/.test(cliSource),
    "cli.ts maps `work` and `work-lean` to runWorkLeanVerb",
  );
  assert(
    /"work-classic":\s*runWorkClassicVerb/.test(cliSource),
    "cli.ts maps `work-classic` to the classic verb entry",
  );
  const commandsSource = readFileSync(
    path.resolve(import.meta.dirname, "..", "src", "commands.ts"),
    "utf8",
  );
  assert(
    /runWorkLean/.test(commandsSource),
    "commands.ts reaches the lean engine entry for /work",
  );
  assert(
    /registerWorkClassicCommand/.test(commandsSource),
    "commands.ts registers the classic slash command",
  );
  const leanSource = readFileSync(
    path.resolve(import.meta.dirname, "..", "src", "lean", "command.ts"),
    "utf8",
  );
  assert(
    /registerWorkCommand/.test(leanSource) && /registerWorkClassicCommand/.test(leanSource),
    "lean/command.ts registers /work and /work-classic",
  );
  assert(
    /runWorkDriver/.test(readFileSync(
      path.resolve(import.meta.dirname, "..", "src", "work-entry.ts"),
      "utf8",
    )),
    "the classic driver source is not deleted (work-entry still runs runWorkDriver)",
  );
}

process.exit(exit);
