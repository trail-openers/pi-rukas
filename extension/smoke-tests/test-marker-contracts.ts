#!/usr/bin/env bun
/**
 * MARKER_CONTRACTS — the declared prose-marker registry stays true.
 *
 * Every marker bug in this repo's history (#397 dual verdicts, #404
 * heading forms, #408's four fixed sites, the DUPLICATE_RISK template
 * echo, the gap-gate fail-open) lived on the same axis: a consumer's
 * behavior on absence/malformed drifting silently. The registry
 * (reply-markers.ts) declares token → values → consumer → on-absence;
 * this gate enforces the registry against the source:
 *
 *   1. every row's consumer file exists and contains the token,
 *   2. every enum value appears in the consumer's source (the table
 *      cannot drift from the code),
 *   3. every known marker-consuming module appears in the registry (a
 *      new hand-rolled parser fails here),
 *   4. the intent gate's weaker private `readToken` duplicate stays dead —
 *      the shared reader (last-match, colon-optional, bold-tolerant,
 *      heading-form) is the only prose-marker parser,
 *   5. a `retired` row is genuinely unread — no module passes its token to
 *      `readEnumMarker` — and says why (#1847: the retired `Skill Load Status`
 *      row pointed its consumer at reply-markers.ts, the registry's own module,
 *      so the existence-and-token check passed on the row's own declaration).
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { MARKER_CONTRACTS } from "../src/reply-markers.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const SRC = path.resolve(import.meta.dirname, "..", "src");
const read = (f: string) => readFileSync(path.join(SRC, f), "utf8");

/** Every .ts under src/ (recursive), as paths relative to it. Used by the
 * retired-row check, which has to look at ALL consumers rather than one. */
function listSrcFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...listSrcFiles(path.join(dir, entry.name), `${prefix}${entry.name}/`));
    else if (entry.name.endsWith(".ts")) out.push(`${prefix}${entry.name}`);
  }
  return out;
}

// 1 + 2 — each row's consumer exists, names the token, and carries every value.
// A RETIRED row is checked by the opposite rule below, and is skipped here:
// naming a consumer for a marker nothing reads would have the canary assert
// "the file contains the token" about a file whose only occurrence of it is the
// registry row declaring the retirement — the gate quoting its own entry.
for (const c of MARKER_CONTRACTS) {
  if (c.retired) continue;
  let source = "";
  try {
    source = read(c.consumer);
  } catch {
    assert(false, `contract ${c.token}: consumer ${c.consumer} does not exist`);
    continue;
  }
  assert(source.includes(c.token), `contract ${c.token}: token appears in ${c.consumer}`);
  if (Array.isArray(c.values)) {
    const missing = c.values.filter((v) => !source.toLowerCase().includes(v.toLowerCase()));
    assert(
      missing.length === 0,
      `contract ${c.token}: every declared value appears in ${c.consumer}${missing.length ? ` (missing: ${missing.join(", ")})` : ""}`,
    );
  }
  assert(c.onAbsence.length > 10, `contract ${c.token}: on-absence policy is stated`);
}

// 1b — a retired row must (a) say why, and (b) be genuinely unread: no module
// under src/ passes its token to the shared reader. Without (b) the flag is a
// comment, and a marker someone re-started reading would still be declared dead
// — the exact silent-divergence this registry exists to prevent, in costume.
{
  const retired = MARKER_CONTRACTS.filter((c) => c.retired);
  assert(retired.length > 0, "the registry has at least one retired row to exercise this path");
  const srcFiles = listSrcFiles(SRC);
  const readers = srcFiles.filter((f) => /readEnumMarker\s*\(/.test(read(f)));
  for (const c of retired) {
    assert(
      !!c.retiredReason && c.retiredReason.length > 40,
      `retired contract ${c.token}: states why nothing reads it and where the fact comes from now`,
    );
    // The token must not be an argument to a reader call anywhere. Each reader
    // call site is inspected rather than the whole file, so a prose comment
    // mentioning the token does not fail the retirement.
    const stillRead = readers.filter((f) =>
      [...read(f).matchAll(/readEnumMarker\s*\(([^;]*?);/gs)]
        .map((m) => m[1] ?? "")
        .some((call) => call.includes(`"${c.token}"`) || call.includes(`'${c.token}'`)),
    );
    assert(
      stillRead.length === 0,
      `retired contract ${c.token}: no module reads it with readEnumMarker${stillRead.length ? ` (still read in ${stillRead.join(", ")})` : ""}`,
    );
  }
}

// 3 — the known marker-consuming modules all appear as consumers. Adding a
// prose-marker parser to a NEW module requires registering it here and in
// MARKER_CONTRACTS — that is the point.
{
  const KNOWN_CONSUMERS = [
    // The loop's VERDICT row points at the module that HOLDS the candidate rule
    // (`adversarial-verdict-read.ts`, added to this list by that change), not at
    // `adversarial-verdict.ts`: since #2312 that module no longer reads the token
    // itself — it asks the reader — and a row may not name a file that merely
    // calls the one which decides.
    "adversarial-verdict-read.ts",
    "review-bounds-verdict.ts",
    "plan-investigate.ts",
    "plan-gaps.ts",
    "research-verify.ts",
  ];
  const registered = new Set(MARKER_CONTRACTS.map((c) => c.consumer));
  for (const f of KNOWN_CONSUMERS) {
    assert(registered.has(f), `known marker consumer ${f} is registered in MARKER_CONTRACTS`);
  }
}

// 4 — the intent gate's shared reader survives, and its weaker duplicate stays
// dead. The parser that used the reader went with the classic driver; what this
// gate pins is that the shared reader keeps the semantics the migration relied
// on, and that no module reintroduces a private `readToken`.
{
  const markers = read("reply-markers.ts");
  const srcFiles = listSrcFiles(SRC);
  const dupSites = srcFiles.filter(
    // Scoped to the prose-marker family: `review-store-locator.ts` exports an unrelated
    // `readToken(tokenFile)` that reads a store token, not a reply marker.
    (f) => /function readToken\(\s*text/.test(read(f)) && /INTENT-VERDICT|PARK-REASON/.test(read(f)),
  );
  assert(
    dupSites.length === 0,
    `the private readToken duplicate stays deleted from every module${dupSites.length ? ` (found in ${dupSites.join(", ")})` : ""}`,
  );
  assert(
    /readMarker\(text: string, token: string, value: RegExp\)/.test(markers),
    "the shared reply-markers.readMarker stays exported with its semantics (last-match, colon-optional, bold-tolerant) — the reader the deleted duplicate was replaced by",
  );
}

// 5 — the PARK-REASON registry row lists exactly the park reasons the shared
// contract admits, in the same order, so the contract cannot drift.
{
  const parkRow = MARKER_CONTRACTS.find((c) => c.token === "PARK-REASON");
  assert(parkRow !== undefined, "PARK-REASON registry row exists");
  // The row is a literal, not a reference; the shared contract is the source
  // it is compared against here.
  const registered: readonly string[] | undefined = Array.isArray(parkRow?.values)
    ? parkRow.values
    : undefined;
  assert(
    registered !== undefined &&
      JSON.stringify(registered) ===
        JSON.stringify([
          "underspecified",
          "contradicted-by-code",
          "already-implemented",
          "too-large",
          "premise-unsound",
          "unresolved-critical-open-point",
          "blank-issue-body",
        ]),
    `PARK-REASON contract values match the shared park-reason vocabulary (registry: ${JSON.stringify(parkRow?.values)})`,
  );
}

// The shared reader semantics the migration relies on (last match wins) —
// pinned here against the LIVE reader so the migration's premise cannot rot.
{
  const { readMarker } = await import("../src/reply-markers.ts");
  const musing =
    "If the code contradicts the issue I will answer INTENT-VERDICT: park.\n\nINTENT-VERDICT: proceed";
  assert(
    readMarker(musing, "INTENT-VERDICT", /(proceed-with-assumptions|proceed|park)/) === "proceed",
    "last-match wins: a resolver's musing about a verdict is not its verdict (the exact defect the old first-match readToken had)",
  );
  assert(
    readMarker("INTENT-VERDICT **park**", "INTENT-VERDICT", /(proceed|park)/) === "park",
    "colon-optional + bold-tolerant (wider than the deleted duplicate on every axis)",
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
