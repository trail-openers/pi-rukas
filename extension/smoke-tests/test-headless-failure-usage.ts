#!/usr/bin/env bun
/**
 * #1367 / #1368 — `--capabilities` publishes the failure kinds of a headless
 * result (`issues[].failure`) and the two features.
 *
 * Offline and pure.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildCapabilities } from "../src/headless/capabilities.ts";
import { FAILURE_KINDS } from "../src/headless/failure.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// ── --capabilities publishes the kinds and the features.
{
  const caps = buildCapabilities();
  assert(
    JSON.stringify(caps.contracts.resultSchema.failureKinds) === JSON.stringify(FAILURE_KINDS),
    "resultSchema.failureKinds is FAILURE_KINDS",
  );
  const kinds = caps.contracts.resultSchema.failureKinds as readonly string[];
  assert(
    kinds.includes("direct-empty") && !kinds.includes("red-test-gap"),
    "resultSchema.failureKinds lists direct-empty and no longer red-test-gap",
  );
  assert(
    caps.features.failureReason === true && caps.features.usageByRole === true,
    "features.failureReason and features.usageByRole are true",
  );
}

// ── #1702 — a forge refusal is its own kind.
assert(
  (FAILURE_KINDS as readonly string[]).includes("forge-refused"),
  "#1702: `forge-refused` is a published failure kind (additive — a host treats an unknown kind like `cap`)",
);

// ── A refused lean landing has its own published kind and host documentation.
assert(
  (FAILURE_KINDS as readonly string[]).includes("land-refused") &&
    (buildCapabilities().contracts.resultSchema.failureKinds as readonly string[]).includes(
      "land-refused",
    ),
  "land-refused is published by FAILURE_KINDS and --capabilities",
);
const headless = readFileSync(
  path.resolve(import.meta.dirname, "..", "..", "docs", "headless.md"),
  "utf8",
);
assert(
  headless.includes("| `land-refused` |") && headless.includes('"land-refused", "cap"'),
  "docs/headless.md publishes land-refused in the failure table and capabilities example",
);
assert(
  headless.includes("`gates.handback.reason` keeps the handback step's own line"),
  "docs/headless.md distinguishes the handback reason from a refused land reason",
);

process.exit(exit);
