#!/usr/bin/env bun
/** The derive guard ceiling is a refusal, never a slice-to-fit or a de-duplication. */
import { defaultConfig } from "../src/lean/config.ts";
import { GUARD_MAX } from "../src/lean/derive-guards.ts";
import { SpecDeriveError, deriveSpec } from "../src/lean/spec-derive.ts";
import { contractOf } from "../src/lean/spec-intake.ts";
import { CRITERION_MAX_CHARS } from "../src/pi-spec-map.ts";
import type { DispatchResult } from "../src/types.ts";
import { deriveReply } from "./lib/lean-spec-intake-fixtures.ts";

let failed = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    failed = 1;
    console.error(`✗ ${message}`);
  }
}

function reply(text: string): DispatchResult {
  return { role: "explore", ok: true, text, toolUses: [], exitCode: 0, ms: 1 };
}

async function deriveError(text: string): Promise<unknown> {
  try {
    await deriveSpec({ title: "t", body: "b" }, () => Promise.resolve(reply(text)));
    return undefined;
  } catch (error) {
    return error;
  }
}

const valid = await deriveSpec({ title: "t", body: "b" }, () =>
  Promise.resolve(reply(deriveReply(["new behaviour"], "p", ["the existing checks still pass"]))),
);
assert(valid.guards?.length === 1, "a guard within the ceiling still derives");

const duplicated = await deriveSpec({ title: "t", body: "b" }, () =>
  Promise.resolve(
    reply(
      deriveReply(["new behaviour", "the existing checks still pass"], "p", [
        "the existing checks still pass",
      ]),
    ),
  ),
);
assert(
  duplicated.guards?.length === 1,
  "the same guard listed in both fields is counted once within the ceiling",
);

for (const [label, guards] of [
  [
    "distinct guards",
    Array.from({ length: GUARD_MAX + 1 }, (_, i) => `the existing check ${i + 1} still passes`),
  ],
  [
    "duplicate guards",
    Array.from({ length: GUARD_MAX + 1 }, () => "the existing checks still pass"),
  ],
  ["empty guards", Array.from({ length: GUARD_MAX + 1 }, () => "")],
  ["non-string guards", Array.from({ length: GUARD_MAX + 1 }, () => null)],
] as const) {
  const thrown = await deriveError(deriveReply(["new behaviour"], "p", guards));
  const message = thrown instanceof Error ? thrown.message : "";
  assert(
    thrown instanceof SpecDeriveError &&
      message.includes(`derivedSpec.guards must be 1 to ${String(GUARD_MAX)} guards`),
    `${label}: an over-ceiling guard list is refused by name (got ${JSON.stringify(message).slice(0, 180)})`,
  );
  assert(
    !message.includes("size L") && !message.includes("truncat"),
    `${label}: the refusal is not the size-L or a silent-truncation outcome`,
  );
}

{
  const guards = Array.from(
    { length: GUARD_MAX + 1 },
    (_, i) => `the existing check ${i + 1} still passes`,
  );
  const thrown = await deriveError(deriveReply(["new behaviour", ...guards]));
  const message = thrown instanceof Error ? thrown.message : "";
  assert(
    thrown instanceof SpecDeriveError &&
      message.includes(`derivedSpec.guards must be 1 to ${String(GUARD_MAX)} guards`),
    `combined regression-guard criteria cannot be de-duplicated below the ceiling (got ${JSON.stringify(message).slice(0, 180)})`,
  );
}

for (const [label, criteria] of [
  [
    "duplicate regression-guard criteria",
    ["new behaviour", ...Array.from({ length: GUARD_MAX + 1 }, () => "the existing checks still pass")],
  ],
  [
    "duplicate rows representing distinct guards",
    [
      "new behaviour",
      ...Array.from({ length: GUARD_MAX + 1 }, (_, i) =>
        i < 2 ? "the existing checks still pass" : `the existing check ${i + 1} still passes`,
      ),
    ],
  ],
] as const) {
  const thrown = await deriveError(deriveReply(criteria));
  const message = thrown instanceof Error ? thrown.message : "";
  assert(
    thrown instanceof SpecDeriveError &&
      message.includes(`derivedSpec.guards must be 1 to ${String(GUARD_MAX)} guards`),
    `${label}: raw over-ceiling rows are refused before de-duplication (got ${JSON.stringify(message).slice(0, 180)})`,
  );
}

{
  const thrown = await deriveError(deriveReply(["new behaviour"], "p", [""]));
  const message = thrown instanceof Error ? thrown.message : "";
  assert(
    thrown instanceof SpecDeriveError && message.includes("not one bounded line"),
    `an empty guard within the ceiling is not dropped (got ${JSON.stringify(message).slice(0, 180)})`,
  );
}

{
  const overBound = `the existing check ${"x".repeat(CRITERION_MAX_CHARS)} still passes`;
  const thrown = await deriveError(deriveReply(["new behaviour"], "p", [overBound]));
  const message = thrown instanceof Error ? thrown.message : "";
  assert(
    thrown instanceof SpecDeriveError && message.includes("not one bounded line"),
    `an over-bound guard is refused rather than silently clipped (got ${JSON.stringify(message).slice(0, 180)})`,
  );
}

{
  const guards = Array.from(
    { length: GUARD_MAX + 1 },
    (_, i) => `the existing check ${i + 1} still passes`,
  );
  const contract = await contractOf(
    "/nonexistent",
    7,
    "prose ticket",
    { baseSha: "b", specIntake: "derive" },
    defaultConfig(),
    {
      issueTitle: async () => "t",
      loadConfig: async () => defaultConfig(),
      dispatch: async () => reply(deriveReply(["new behaviour"], "p", guards)),
    },
  );
  assert(
    "rule" in contract &&
      contract.infra === true &&
      contract.rule.includes(`derivedSpec.guards must be 1 to ${String(GUARD_MAX)} guards`),
    "the intake path refuses an over-ceiling guard list instead of persisting a shortened one",
  );
}

process.exit(failed);
