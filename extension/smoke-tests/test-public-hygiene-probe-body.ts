#!/usr/bin/env bun
/**
 * #2348 — a degenerate forge body is a probe, not a body to publish.
 *
 * The guard is driven through `inspectCommand` with an absent denylist and an
 * injected visibility answer, so these are offline tests of the real command
 * readers. The payload is synthetic and no forge command is executed.
 * The deliberate `return false` predicate mutant makes this file exit 1; the
 * shipped predicate is what the refusal rows below require.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readDollarQuote } from "../src/bash-ansi-c.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { probeWriteGuardEnabled } from "../src/public-hygiene-config.ts";
import { isDegenerateProbeBody, readPublishFile } from "../src/public-hygiene-files.ts";
import {
  inspectCommand,
  registerPublicHygieneGuard,
  resetPublicHygieneRegistrationForTests,
} from "../src/public-hygiene-guard.ts";
import { resetVisibilityCacheForTests } from "../src/public-hygiene-visibility.ts";
import type { RepoTarget } from "../src/public-hygiene-visibility.ts";
import { withEnv } from "./lib/env-scope.ts";
import { LIVE_INPUTS } from "./lib/headless-live-inputs.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const dir = mkdtempSync(path.join(tmpdir(), "hygiene-probe-body-"));
const bodyFile = path.join(dir, "body.md");
const inputFile = path.join(dir, "input.json");
const payload = "Q".repeat(200);
writeFileSync(bodyFile, payload, "utf8");
writeFileSync(inputFile, JSON.stringify({ body: payload }), "utf8");

const target = (repo: string): RepoTarget => ({
  owner: "example",
  repo,
  host: "github.com",
});

async function inspect(
  command: string,
  opts: { private?: boolean; probe?: string | undefined; calls?: string[] } = {},
) {
  resetDenylistCacheForTests();
  resetVisibilityCacheForTests();
  return withEnv(
    { PI_ENSEMBLE_PROBE_WRITE_GUARD: opts.probe },
    async () =>
      await inspectCommand(command, dir, undefined, () => ({ state: "absent" }), {
        target: target(opts.private === true ? "private" : "public"),
        visibility: async (repo) => {
          opts.calls?.push(repo.repo);
          return opts.private === true;
        },
      }),
  );
}

// The predicate is total at its boundaries and has no short-body floor.
assert(!isDegenerateProbeBody(""), "empty input is not a probe");
assert(!isDegenerateProbeBody("\uD800"), "a lone surrogate is safe input");
assert(isDegenerateProbeBody("\uD800".repeat(8)), "repeated lone surrogates are total input");
assert(!isDegenerateProbeBody(undefined), "an unreadable value is not thrown on");
assert(isDegenerateProbeBody(` \n${"Q".repeat(8)}\t`), "trimming precedes the repeated check");
assert(!isDegenerateProbeBody("Q".repeat(7)), "seven repetitions are not refused");
assert(!isDegenerateProbeBody("Fixes #123"), "a real short body passes");
assert(
  readPublishFile(path.join(dir, "missing.md"), dir, "body").problem !== undefined,
  "an unreadable body file retains its fail-closed problem",
);

const ansiText = (source: string): string | undefined => {
  const quoted = readDollarQuote(source, 0);
  return quoted?.kind === "ansi" ? quoted.text : undefined;
};
for (const [source, expected] of [
  ["$'\\x31'", "1"],
  ["$'\\061'", "1"],
  ["$'\\u0031'", "1"],
  ["$'\\U00000031'", "1"],
  ["$'\\t'", "\t"],
  ["$'\\cA'", "\u0001"],
  ["$'\\q'", "\\q"],
  ["$'\\c'", "\\c"],
  ["$'\\U00110000'", "\uFFFD"],
  ["$'\\x'", "\\x"],
] as const) {
  assert(ansiText(source) === expected, `ANSI-C escape ${JSON.stringify(source)}`);
}
assert(readDollarQuote('$"11111111"', 0)?.kind === "locale", "locale quote is recognized");
assert(readDollarQuote("$'unterminated", 0) === undefined, "unterminated quote is total");

function expectProbe(decision: Awaited<ReturnType<typeof inspect>>, label: string): void {
  assert(decision !== undefined, `${label}: refused`);
  assert(
    decision?.verdict.kind === "probe-write",
    `${label}: has the distinct probe-write verdict (got ${decision?.verdict.kind ?? "none"})`,
  );
  assert(
    (decision?.reason ?? "").includes("stage the real body and retry, or stop and report"),
    `${label}: refusal says what to do`,
  );
}

// The refused shape is content-based, not a minimum-length rule.
for (const isPrivate of [false, true]) {
  const visibility = isPrivate ? "private" : "public";
  expectProbe(
    await inspect(`gh issue edit 1 --body "${payload}"`, { private: isPrivate }),
    `${visibility} inline issue body`,
  );
  expectProbe(
    await inspect(`gh pr create --title t --body-file ${bodyFile}`, { private: isPrivate }),
    `${visibility} PR body file`,
  );
  expectProbe(
    await inspect(`gh pr comment 1 --body "${payload}"`, { private: isPrivate }),
    `${visibility} inline PR comment`,
  );
  expectProbe(
    await inspect(`gh api -X PATCH repos/example/public/issues/1 -f body=${payload}`, {
      private: isPrivate,
    }),
    `${visibility} gh api -f body`,
  );
  expectProbe(
    await inspect(`gh api -X PATCH repos/example/public/issues/1 -F body=@${bodyFile}`, {
      private: isPrivate,
    }),
    `${visibility} gh api -F body file`,
  );
  expectProbe(
    await inspect(`gh api -X PATCH repos/example/public/issues/1 --input ${inputFile}`, {
      private: isPrivate,
    }),
    `${visibility} gh api --input body`,
  );
}

// ANSI-C and locale quotes are decoded before the body predicate sees them.
for (const isPrivate of [false, true]) {
  const visibility = isPrivate ? "private" : "public";
  const escapedAnsi = `$'${"\\x31".repeat(8)}'`;
  for (const [label, body] of [
    ["ANSI-C", "$'11111111'"],
    ["escaped ANSI-C", escapedAnsi],
    ["locale", '$"11111111"'],
  ] as const) {
    expectProbe(
      await inspect(`gh issue edit 1 --body ${body}`, { private: isPrivate }),
      `${visibility} ${label} inline issue body`,
    );
  }
}

// A probe refusal does not wait for, or depend on, the visibility answer.
{
  let visibilityCalls = 0;
  resetVisibilityCacheForTests();
  const decision = await withEnv({ PI_ENSEMBLE_PROBE_WRITE_GUARD: "1" }, async () =>
    inspectCommand(
      `gh issue edit 1 --body "${payload}"`,
      dir,
      undefined,
      () => ({ state: "absent" }),
      {
        target: target("private"),
        visibility: async () => {
          visibilityCalls += 1;
          return true;
        },
      },
    ),
  );
  expectProbe(decision, "visibility-independent private probe");
  assert(visibilityCalls === 0, "the probe refusal returns before the visibility lookup");
}

// The same predicate covers the other verb and glued-flag spellings.
for (const [index, command] of [
  `gh issue create --body-file ${bodyFile}`,
  `gh pr edit 1 --body="${payload}"`,
  `gh issue comment 1 -F${bodyFile}`,
  `gh api -X PATCH repos/example/public/issues/1 -Fbody=@${bodyFile}`,
  `gh api -X PATCH repos/example/public/issues/1 --input=${inputFile}`,
].entries()) {
  expectProbe(await inspect(command), `additional refused form ${index + 1}`);
}

// The probe arm is not limited to the legacy public-path endpoint regex.
// A second publish must not make an unrecognised gh api body write disappear.
for (const [index, command] of [
  `gh api -X PATCH repos/example/repo -F body=${payload}`,
  `gh issue edit 1 --body clean && gh api -X PATCH repos/example/repo -F body=${payload}`,
  `gh issue edit 1 --body clean && gh api -X PATCH repos/example/repo --input ${inputFile}`,
].entries()) {
  expectProbe(await inspect(command), `api endpoint independent probe ${index + 1}`);
  expectProbe(
    await inspect(command, { private: true }),
    `private api endpoint independent probe ${index + 1}`,
  );
}

// Global gh flags before api do not hide a body write from the scanner.
for (const isPrivate of [false, true]) {
  expectProbe(
    await inspect(
      `gh -R example/repo api -X PATCH repos/example/repo/issues/1 -f body=${payload}`,
      { private: isPrivate },
    ),
    `${isPrivate ? "private" : "public"} gh global-flag api body`,
  );
}

// Real short bodies and a driver-style handoff are not probes.
for (const [index, command] of [
  'gh pr create --body "Fixes #123"',
  'gh issue edit 1 --body "Fix typo"',
  'gh issue edit 1 --body "QQQQQQQ"',
  'gh issue edit 1 --title "QQQQQQQQ"',
  `gh api -X PATCH repos/example/public/issues/1 -F title=${payload}`,
  `git commit -m "${payload}"`,
].entries()) {
  assert((await inspect(command)) === undefined, `passes non-probe form ${index + 1}`);
}
const handoff = path.join(dir, "handoff.md");
writeFileSync(
  handoff,
  "# Handoff\n\n- branch: feature/example\n- tests: offline smoke passed\n",
  "utf8",
);
assert(
  (await inspect(`gh pr create --title t --body-file ${handoff}`)) === undefined,
  "a driver-style handoff body file passes",
);

// Only the literal 0 disables the new arm; the rest of the hygiene guard stays on.
for (const value of [undefined, "", "false", "off", "1", "00"] as const) {
  expectProbe(
    await inspect(`gh issue edit 1 --body "${payload}"`, { probe: value }),
    `probe switch ${String(value)}`,
  );
}
assert(
  (await inspect(`gh issue edit 1 --body "${payload}"`, { probe: "0" })) === undefined,
  "PI_ENSEMBLE_PROBE_WRITE_GUARD=0 disables only the probe-write arm",
);

// The inventory and the live-default reader carry the same switch and default.
const input = HEADLESS_INPUTS.find((row) => row.name === "PI_ENSEMBLE_PROBE_WRITE_GUARD");
assert(
  input?.type === "boolean" && input.default === true,
  "HEADLESS_INPUTS lists the probe-write switch as a default-on boolean",
);
assert(
  LIVE_INPUTS.some(([name]) => name === "PI_ENSEMBLE_PROBE_WRITE_GUARD"),
  "LIVE_INPUTS lists the probe-write switch",
);
for (const [value, expected] of [
  [undefined, true],
  ["0", false],
  ["", true],
  ["false", true],
  ["off", true],
  ["1", true],
  ["00", true],
] as const) {
  await withEnv({ PI_ENSEMBLE_PROBE_WRITE_GUARD: value }, async () => {
    assert(
      probeWriteGuardEnabled() === expected,
      `truth table ${String(value)}: ${expected ? "on" : "off"}`,
    );
  });
}
await withEnv({ PI_ENSEMBLE_PROBE_WRITE_GUARD: undefined }, async () => {
  const live = LIVE_INPUTS.find(([name]) => name === "PI_ENSEMBLE_PROBE_WRITE_GUARD")?.[1];
  assert(live?.() === true, "the live reader has the default-on answer");
});

// The new switch does not disarm the pre-existing denylist check.
{
  resetVisibilityCacheForTests();
  const decision = await withEnv({ PI_ENSEMBLE_PROBE_WRITE_GUARD: "0" }, async () =>
    inspectCommand(
      `gh issue edit 1 --body "${payload}"`,
      dir,
      undefined,
      () => ({
        state: "ok",
        entries: [{ line: 1, kind: "literal", test: (text) => text.includes("Q") }],
      }),
      {
        target: target("public"),
        visibility: async () => false,
      },
    ),
  );
  assert(decision?.verdict.kind === "denylist", "the off switch leaves denylist refusals armed");
}

// With the switch off, the decision and the visibility calls are the old ones.
for (const isPrivate of [false, true]) {
  const calls: string[] = [];
  resetVisibilityCacheForTests();
  const decision = await withEnv({ PI_ENSEMBLE_PROBE_WRITE_GUARD: "0" }, async () =>
    inspectCommand(
      `gh issue edit 1 --body "${payload}"`,
      dir,
      undefined,
      () => ({ state: "absent" }),
      {
        target: target(isPrivate ? "private" : "public"),
        visibility: async (repo) => {
          calls.push(repo.repo);
          return isPrivate;
        },
      },
    ),
  );
  assert(
    decision === undefined,
    `off state decision is unchanged (${isPrivate ? "private" : "public"})`,
  );
  assert(
    JSON.stringify(calls) === JSON.stringify([isPrivate ? "private" : "public"]),
    `off state recorded visibility calls are unchanged (${isPrivate ? "private" : "public"})`,
  );
}

// Global-flag parsing is part of the new arm, not a legacy off-state change.
{
  const calls: string[] = [];
  const decision = await inspect(
    `gh -R example/repo api -X PATCH repos/example/repo/issues/1 -f body=${payload}`,
    { probe: "0", calls },
  );
  assert(decision === undefined, "the off state keeps the global-flag api decision");
  assert(JSON.stringify(calls) === "[]", "the off state makes no new visibility call");
}

// Decoding is gated too: an escaped body must not newly match the denylist at 0.
{
  resetDenylistCacheForTests();
  resetVisibilityCacheForTests();
  const decision = await withEnv({ PI_ENSEMBLE_PROBE_WRITE_GUARD: "0" }, async () =>
    inspectCommand(
      `gh issue edit 1 --body $'${"\\x51".repeat(8)}'`,
      dir,
      undefined,
      () => ({
        state: "ok",
        entries: [{ line: 1, kind: "literal", test: (text) => text.includes("Q") }],
      }),
      {
        target: target("public"),
        visibility: async () => false,
      },
    ),
  );
  assert(decision === undefined, "the off state keeps the legacy escaped-body decision");
}

// The off arm keeps the legacy verdict and visibility-call record for the
// endpoint shapes above, including when another publish is in the command.
for (const isPrivate of [false, true]) {
  for (const [command, expected] of [
    [`gh api -X PATCH repos/example/repo -F body=${payload}`, "unreadable"],
    [
      `gh issue edit 1 --body clean && gh api -X PATCH repos/example/repo -F body=${payload}`,
      "none",
    ],
    [
      `gh issue edit 1 --body clean && gh api -X PATCH repos/example/repo --input ${inputFile}`,
      "none",
    ],
  ] as const) {
    const calls: string[] = [];
    const decision = await inspect(command, { private: isPrivate, probe: "0", calls });
    assert(
      (decision?.verdict.kind ?? "none") === expected,
      `off arm legacy verdict ${expected} (${isPrivate ? "private" : "public"})`,
    );
    const expectedCalls = expected === "unreadable" ? [] : [isPrivate ? "private" : "public"];
    assert(
      JSON.stringify(calls) === JSON.stringify(expectedCalls),
      `off arm recorded visibility calls ${JSON.stringify(expectedCalls)}`,
    );
  }
}

// The registered hook (including the PM/child entry point) emits the distinct verdict.
{
  const handlers: ((event: unknown, ctx: unknown) => unknown)[] = [];
  const pi = {
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown) {
      if (event === "tool_call") handlers.push(handler);
    },
  } as unknown as ExtensionAPI;
  resetPublicHygieneRegistrationForTests();
  await withEnv(
    { PI_ENSEMBLE_PUBLIC_HYGIENE: "1", PI_ENSEMBLE_PROBE_WRITE_GUARD: "1" },
    async () => {
      registerPublicHygieneGuard(pi, {
        readDenylist: () => ({ state: "absent" }),
        visibility: async () => false,
        target: target("public"),
      });
      const traces: string[] = [];
      const write = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((chunk: string | Uint8Array) => {
        traces.push(String(chunk));
        return true;
      }) as typeof process.stderr.write;
      let blocked: { block?: boolean; reason?: string } | undefined;
      try {
        for (const handler of handlers) {
          blocked = (await handler(
            { toolName: "bash", input: { command: `gh issue edit 1 --body "${payload}"` } },
            {},
          )) as { block?: boolean; reason?: string } | undefined;
        }
      } finally {
        process.stderr.write = write;
      }
      assert(blocked?.block === true, "the registered hook refuses the probe body");
      assert(
        traces.join("").includes("BLOCKED publish probe-write"),
        "the registered hook traces the distinct probe-write verdict",
      );
    },
  );
  resetPublicHygieneRegistrationForTests();
}

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
