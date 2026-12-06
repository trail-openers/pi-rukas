#!/usr/bin/env bun
/**
 * lean: the verified handback (#2242) — the RULE, i.e. which step log says a handback is
 * standing over bytes no gate certified, and which head it should ship.
 *
 * The route is direct-only: a delivered direct head reaches review with no decided
 * `verify` behind it, so the rule's direct arm is the one that fires, and it ships the
 * direct head as its fallback, unverified. The cases drive the engine to that review
 * (lib/lean-verified-handback-fixture) and ask `handbackHeads` what the log says:
 *
 *   (a) a `fixed` review of a direct head → applies, ships the direct head, and says no
 *       verify judged it;
 *   (b) a clean `done` review of a direct head → applies the same way: the direct head is
 *       still unverified, whatever the review decided;
 *   (c) a review entry the drive never answered → the rule is silent, because the newest
 *       decided work step is the publish, which named no head to ship.
 *
 * What the step RECORDS and PRINTS from the rule's answer is
 * `test-lean-verified-handback-report.ts`; what the rewind leaves origin holding is
 * `test-lean-verified-handback-rewind.ts`.
 */

import { rmSync } from "node:fs";
import { handbackHeads } from "../src/lean/handback-heads.ts";
import {
  FAKE_VERIFIED,
  ROOTS,
  fixedReviewLog,
  reviewDoneLog,
  unaskedReviewLog,
} from "./lib/lean-verified-handback-fixture.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// ── (a) a `fixed` review of a direct head ───────────────────────────────────
{
  const heads = handbackHeads(await fixedReviewLog());
  assert(heads.applies, "(a) the rule applies to a log whose newest work step is review:fixed");
  assert(
    heads.fallbackHead === FAKE_VERIFIED,
    `(a) the head it ships is the direct head (${String(heads.fallbackHead)})`,
  );
  assert(
    (heads.reason ?? "").includes("no `verify` step judged"),
    `(a) the reason says no verify judged the direct head (${String(heads.reason)})`,
  );
}

// ── (b) a clean review of a direct head is still unverified ─────────────────
{
  const heads = handbackHeads(await reviewDoneLog());
  assert(heads.applies, "(b) a clean review of a direct-only run still applies the rule");
  assert(
    heads.fallbackHead === FAKE_VERIFIED,
    `(b) and it ships the same direct head (${String(heads.fallbackHead)})`,
  );
}

// ── (c) a review that never answered names no head ──────────────────────────
{
  const heads = handbackHeads(unaskedReviewLog());
  assert(
    !heads.applies,
    `(c) a log whose review never answered is not the rule's (${JSON.stringify(heads)})`,
  );
}

for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
process.exit(exit);
