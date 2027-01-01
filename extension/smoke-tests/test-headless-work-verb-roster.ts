#!/usr/bin/env bun
/**
 * #2837 / #2950 — `work` means lean and is the ONLY work verb. The roster, the
 * flags it publishes and the entry it reaches are one contract, and this file
 * pins each of its three parts:
 *
 *   - `SUBCOMMANDS` registers `work` and `work-lean` (the SAME entry, the SAME
 *     flags) and no classic verb: the classic driver is deleted;
 *   - `--capabilities` publishes the lean flag list for `work` and `work-lean`,
 *     no classic verb key, and the exit-code contract no longer publishes 20/21;
 *   - the headless verb and the `/work` slash command both reach the lean engine
 *     entry (`runWorkLean`), and no classic slash command is registered.
 *
 * The flag expectations are derived from the exported constants — never copied
 * literals — because a copied list passes while the published list drifts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CAPABILITIES_VERSION,
  HEADLESS_FEATURES,
  buildCapabilities,
} from "../src/headless/capabilities.ts";
import { SUBCOMMANDS } from "../src/headless/cli.ts";
import { EXIT } from "../src/headless/exit-code.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";
import { WORK_LEAN_FLAGS } from "../src/headless/work-lean.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import {
  installSlashRunForTests,
  registerWorkLeanCommand,
} from "../src/lean/command-work-registration.ts";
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

// ── The roster: the two lean verbs, and no classic verb gained back.
assert(
  Object.hasOwn(SUBCOMMANDS, "work") && Object.hasOwn(SUBCOMMANDS, "work-lean"),
  "SUBCOMMANDS registers both `work` and `work-lean`",
);
assert(
  !Object.hasOwn(SUBCOMMANDS, "work-classic"),
  "SUBCOMMANDS registers no `work-classic` (#2950 — the classic driver is deleted)",
);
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
assert(!("work-classic" in caps.verbs), 'no "work-classic" key in `verbs`');
assert(
  CAPABILITIES_VERSION === 5 && caps.schemaVersion === 5,
  `CAPABILITIES_VERSION is 5 for the merge-audit verb key (got ${CAPABILITIES_VERSION})`,
);
const capsSource = readFileSync(
  path.resolve(import.meta.dirname, "..", "src", "headless", "capabilities.ts"),
  "utf8",
);
assert(
  !/WORK_CLASSIC_FLAGS/.test(capsSource),
  "no WORK_CLASSIC_FLAGS constant remains in capabilities.ts",
);
assert(
  !/work-classic/.test(capsSource),
  "capabilities.ts carries no classic verb key or constant (migration note: CHANGELOG and docs)",
);

// ── The published exit-code set no longer carries the classic signal codes.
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
  assert(
    !("aborted" in EXIT) && !("interrupted" in EXIT),
    "the contract publishes no aborted/interrupted code (20/21 left with the classic driver)",
  );
  assert(
    !Object.values(EXIT).includes(21 as never) && EXIT.unchecked === 20,
    "21 stays unpublished; 20 is merge-audit's unchecked code",
  );
}

// ── The producer of 40 a test can drive — the multi-issue refusal, which names
// only the lean call form and no dead verb.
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
  const message = String((r.doc.error as { message?: string } | undefined)?.message ?? "");
  assert(
    !message.includes("work-classic"),
    `the multi-issue refusal names no dead verb (got ${JSON.stringify(message)})`,
  );
  assert(
    message.includes("once per issue"),
    "the multi-issue refusal names the lean call: run the engine once per issue",
  );
  assert(
    r.doc.schemaVersion === RESULT_SCHEMA_VERSION && Array.isArray(r.doc.issues),
    "the refusal is still a schema-versioned document the supervisor can read",
  );
}

// ── #2982: the two flags the classic verb carried are the lean verb's own.
// They are published in `WORK_LEAN_FLAGS`, and each reaches its OWN path — not
// an unknown-flag refusal. `--restart` reaches the engine (a fresh attempt
// superseding a finished record); `--continue-pr` is the entry path and must NOT
// drive the engine. Observed red: reverting either flag to the unknown-flag
// refusal makes `work 7 --restart` exit 40 with `bad-arguments` and makes
// `--continue-pr` reach the engine, which is the shape these assertions refuse.
{
  assert(
    WORK_LEAN_FLAGS.includes("--restart" as never) &&
      WORK_LEAN_FLAGS.includes("--continue-pr" as never),
    "--restart and --continue-pr are published in WORK_LEAN_FLAGS (#2982)",
  );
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
}

// ── The headless verb and the slash command both reach the lean entry, and no
// classic wiring remains anywhere along the path.
{
  const cliSource = readFileSync(
    path.resolve(import.meta.dirname, "..", "src", "headless", "cli.ts"),
    "utf8",
  );
  assert(
    /work:\s*runWorkLeanVerb/.test(cliSource) && /"work-lean":\s*runWorkLeanVerb/.test(cliSource),
    "cli.ts maps `work` and `work-lean` to runWorkLeanVerb",
  );
  assert(!/work-classic/.test(cliSource), "cli.ts carries no classic verb wiring");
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
  assert(
    !/work-classic/.test(commandsSource),
    "commands.ts registers no classic slash command and carries no classic description",
  );
  const leanSource = readFileSync(
    path.resolve(import.meta.dirname, "..", "src", "lean", "command-work-registration.ts"),
    "utf8",
  );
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
    "the lean work registration registers /work and /work-lean and refuses the removed flags (the rule and the refusal sentence live in lean/classic-flags.ts)",
  );
  assert(
    !/work-classic/.test(classicFlagsSource),
    "the refusal sentence names no dead verb — every refusal names only the lean call",
  );
}

// Both slash entries refuse the headless-only flag instead of silently ignoring it.
{
  const handlers = new Map<string, (args: string, ctx: never) => Promise<void>>();
  const register = (
    name: string,
    command: { handler: (args: string, ctx: never) => Promise<void> },
  ) => {
    handlers.set(name, command.handler);
  };
  registerWorkLeanCommand({ registerCommand: register } as never);
  let engineRan = false;
  installSlashRunForTests(async () => {
    engineRan = true;
    throw new Error("the slash engine must not run for --restart");
  });
  const notices: string[] = [];
  const context = {
    cwd: process.cwd(),
    ui: { notify: (message: string) => notices.push(message) },
  } as never;
  try {
    for (const name of ["work", "work-lean"]) {
      engineRan = false;
      notices.length = 0;
      await handlers.get(name)?.("7 --restart", context);
      assert(
        !engineRan && notices.some((message) => message.includes("--restart no longer exists")),
        `${name} refuses --restart without starting the engine`,
      );
    }
  } finally {
    installSlashRunForTests(undefined);
  }
}

process.exit(exit);
