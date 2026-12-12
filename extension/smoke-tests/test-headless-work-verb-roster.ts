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
import { HEADLESS_FEATURES } from "../src/headless/capabilities.ts";
import { SUBCOMMANDS, parseHeadlessArgs } from "../src/headless/cli.ts";
import { EXIT } from "../src/headless/exit-code.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";
import { WORK_LEAN_FLAGS } from "../src/headless/work-lean.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import { EXIT_CODES } from "../src/lean/machine.ts";
import { runVerb } from "./headless-verb-harness.ts";
import { REPO } from "./lib/work-lean-verb-fixture.ts";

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
  JSON.stringify(sorted(Object.keys(caps.verbs))) ===
    JSON.stringify(sorted(Object.keys(SUBCOMMANDS))),
  "`verbs` keys equal SUBCOMMANDS keys as sorted sets",
);
assert(
  JSON.stringify(caps.verbs.work.flags) === JSON.stringify([...WORK_LEAN_FLAGS]),
  "`verbs.work.flags` is the live WORK_LEAN_FLAGS",
);
assert(
  JSON.stringify(caps.verbs["work-lean"].flags) === JSON.stringify([...WORK_LEAN_FLAGS]),
  '`verbs["work-lean"].flags` is the live WORK_LEAN_FLAGS',
);
assert(
  JSON.stringify(caps.verbs["work-classic"].flags) === JSON.stringify([...WORK_CLASSIC_FLAGS]),
  '`verbs["work-classic"].flags` is the live WORK_CLASSIC_FLAGS',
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
  caps.features.workLeanResultSchema === RESULT_SCHEMA_VERSION && RESULT_SCHEMA_VERSION === 5,
  "features.workLeanResultSchema stays RESULT_SCHEMA_VERSION (5)",
);

// ── Decision (i): the PUBLISHED exit-code set of `work` is {0,10,11,30,40}.
// 20 and 21 belong to `work-classic` alone until the signal ticket lands, and
// `EXIT_CODES` (lean/machine.ts) is the engine's own table: its three terminal
// codes plus this verb's two refusals and its crash are the whole published set.
{
  const published = Object.values(EXIT_CODES);
  assert(
    JSON.stringify([...published].sort()) === JSON.stringify([0, 10, 11]),
    `the lean engine's own table publishes 0/10/11 (got ${JSON.stringify(published)})`,
  );
  assert(
    EXIT.refused === 40 && EXIT.crash === 30,
    "the verb adds 40 (refusal) and 30 (crash) to the engine's three",
  );
  // 20 (aborted) and 21 (interrupted) come only from `runHeadless`'s signal
  // contract, which the lean verb never calls: the head is that no lean module
  // names either code, and the classic runner is the only producer.
  assert(
    EXIT.aborted === 20 && EXIT.interrupted === 21,
    "exit 20/21 exist in the contract and belong to the classic verb",
  );
  for (const file of ["work-lean.ts", "work-answer.ts", "work-lean-result.ts"]) {
    const src = readFileSync(
      path.resolve(import.meta.dirname, "..", "src", "headless", file),
      "utf8",
    );
    assert(
      !/\bEXIT\.(aborted|interrupted)\b/.test(src),
      `${file} produces no aborted/interrupted code — 20/21 are reachable only through work-classic`,
    );
  }
}

// ── Decision (i): the producer of 40 a test can drive — the multi-issue refusal.
{
  const r = await runVerb("work", ["7", "8"], REPO, (_argv, ctx) =>
    runWorkLeanVerb(["7", "8"], ctx, async () => {
      throw new Error("the engine must not run for a refused argv");
    }),
  );
  assert(r.code === 40, `\`work 7 8\` exits 40 (got ${r.code})`);
  assert(
    (r.doc.error as { code?: string } | undefined)?.code === "bad-arguments",
    `the multi-issue refusal carries error.code bad-arguments (${JSON.stringify(r.doc.error)})`,
  );
  assert(
    String((r.doc.error as { message?: string } | undefined)?.message ?? "").includes(
      "work-classic",
    ),
    "the refusal names work-classic as the verb that takes several issues",
  );
  assert(
    r.doc.schemaVersion === RESULT_SCHEMA_VERSION && Array.isArray(r.doc.issues),
    "the refusal is still a schema-versioned document the supervisor can read",
  );
}

// ── #2982: the two flags `work-classic` carried are now the lean verb's own.
// They are published in `WORK_LEAN_FLAGS`, and each reaches its OWN path — not
// the classic parser and not an unknown-flag refusal. `--restart` reaches the
// engine (a fresh attempt superseding a finished record); `--continue-pr` is the
// entry path and must NOT drive the engine. Observed red: reverting either flag
// to the old unknown-flag refusal makes `work 7 --restart` exit 40 with
// `bad-arguments` and makes `--continue-pr` reach the engine, which is the shape
// these assertions exist to refuse.
{
  assert(
    WORK_LEAN_FLAGS.includes("--restart" as never) &&
      WORK_LEAN_FLAGS.includes("--continue-pr" as never),
    "--restart and --continue-pr are published in WORK_LEAN_FLAGS (#2982)",
  );
  // `--restart` reaches the engine: a run started (no record) and stamped its code.
  let restartReached = false;
  const rr = await runVerb("work", ["7", "--restart"], REPO, (argv, ctx) =>
    runWorkLeanVerb(argv, ctx, async () => {
      restartReached = true;
      return {
        summary: "work-lean #7: handed-back",
        result: {
          code: 10,
          state: "handed-back" as const,
          run: {
            schema: 1 as const,
            issue: 7,
            version: "0.0.0-test",
            models: {},
            baseSha: "feedbeef1234567890feedbeef1234567890abcd",
            branch: "",
            state: "handed-back" as const,
            counters: { buildAttempts: 0, reviewDone: false, draft: false },
            steps: [],
            result: { code: 10, reason: "handed back" },
          },
        },
      };
    }),
  );
  assert(
    restartReached && rr.code === 10,
    `\`work 7 --restart\` reaches the engine and takes its code (reached=${String(restartReached)}, code ${rr.code})`,
  );
  // `--continue-pr` is the entry path: the engine is NOT driven; the refresh's own
  // document answers. A stubbed adopt returns a landed refresh.
  let cpEngineRan = false;
  let cpDoc: Record<string, unknown> | undefined;
  {
    const r = await runWorkLeanVerb(
      ["7", "--continue-pr"],
      { repoRoot: REPO, host: { sendUserMessage: () => {} } as never },
      async () => {
        cpEngineRan = true;
        throw new Error("the engine must not run for --continue-pr");
      },
      async () => ({
        ok: true as const,
        prUrl: "https://github.com/o/r/pull/7",
        branch: "lean/issue-7",
        head: "feedbeef1234567890feedbeef1234567890abcd",
        verifyVerdict: "green" as const,
      }),
    );
    cpDoc = r.doc;
    assert(
      !cpEngineRan && r.exitCode === 0,
      `\`work 7 --continue-pr\` skips the engine and exits 0 on a landed refresh (ran=${String(cpEngineRan)}, code ${r.exitCode})`,
    );
  }
  const cpEntry = (cpDoc?.issues as { continuedPr?: unknown }[] | undefined)?.[0];
  assert(
    cpEntry !== undefined && cpEntry.continuedPr !== undefined,
    "the --continue-pr answer carries the additive continuedPr field",
  );
  // The bridge still parses both classic flags.
  const classic = parseHeadlessArgs(["7", "--restart", "--continue-pr"]);
  assert(
    !("error" in classic) && classic.restart && classic.continuePr && classic.issues[0] === 7,
    `\`work-classic 7 --restart --continue-pr\` still parses (got ${JSON.stringify(classic)})`,
  );
}

// ── The headless verb and the slash command both reach the lean entry.
{
  const cliSource = readFileSync(
    path.resolve(import.meta.dirname, "..", "src", "headless", "cli.ts"),
    "utf8",
  );
  assert(
    /work:\s*runWorkLeanVerb/.test(cliSource) && /"work-lean":\s*runWorkLeanVerb/.test(cliSource),
    "cli.ts maps `work` and `work-lean` to runWorkLeanVerb",
  );
  assert(
    /"work-classic":\s*runWorkClassicVerb/.test(cliSource),
    "cli.ts maps `work-classic` to the classic verb entry",
  );
  // The dispatch shape is part of the roster: the two lean verbs go to the lean
  // composition and NOTHING else may go through it, or a plain verb would gain
  // a supervisor no one asked for. The roster test for the arms themselves is
  // `test-headless-lean-supervision.ts`; this pins the wiring in the dispatcher.
  assert(
    /verb === "work" \|\| verb === "work-lean"/.test(cliSource) &&
      /return runLeanVerb\(/.test(cliSource),
    "cli.ts routes only `work` and `work-lean` through the supervised lean composition",
  );
  assert(
    /const LEAN_VERBS = \["work", "work-lean"\] as const/.test(cliSource) &&
      /if \(!\(LEAN_VERBS as readonly string\[\]\)\.includes\(verb\)\)/.test(cliSource),
    "the lean composition itself refuses any other verb name (a guard, not a hint)",
  );
  const commandsSource = readFileSync(
    path.resolve(import.meta.dirname, "..", "src", "commands.ts"),
    "utf8",
  );
  const leanSource = readFileSync(
    path.resolve(import.meta.dirname, "..", "src", "lean", "command-work-registration.ts"),
    "utf8",
  );
  // #2932 — the classic-flag rule moved to the leaf both lean entries share
  // (`lean/classic-flags.ts`), so the agent-callable start judges its arguments
  // by the same list and answers with the same sentence. Two copies of the list
  // is how one entry began accepting what the other refused.
  const classicFlagsSource = readFileSync(
    path.resolve(import.meta.dirname, "..", "src", "lean", "classic-flags.ts"),
    "utf8",
  );
  assert(
    /pi\.registerCommand\("work"/.test(leanSource) &&
      /pi\.registerCommand\("work-lean"/.test(leanSource) &&
      /import \{ classicFlagRefusal, classifyWorkArgs \} from "\.\/classic-flags\.ts"/.test(
        leanSource,
      ) &&
      /const CLASSIC_ONLY = \["--restart", "--merge", "--allow-protected"\]/.test(
        classicFlagsSource,
      ),
    "the lean work registration registers /work and /work-lean and refuses the classic flags (the rule and the refusal sentence live in lean/classic-flags.ts)",
  );
  assert(
    /name === "work-classic"/.test(commandsSource) && /case "work-classic":/.test(commandsSource),
    "commands.ts registers the classic slash command and its own description",
  );
  assert(
    /runWorkDriver/.test(
      readFileSync(path.resolve(import.meta.dirname, "..", "src", "work-entry.ts"), "utf8"),
    ),
    "the classic driver source is not deleted (work-entry still runs runWorkDriver)",
  );
}

process.exit(exit);
