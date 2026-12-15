#!/usr/bin/env bun
/**
 * #2929 AC6 — each adoption guard is observed failing on a mutant.
 *
 * AC6 asks for the rows that a guard merely passing cannot satisfy: the adoption edge keeping an
 * adopted walk out of `direct` (whose handler resets the worktree and would throw the adopted bytes
 * away — AC3), and the loader's ownership refusal of a forged `adoptedHead` (the shape a caller-
 * supplied certificate arrives in — AC2). Each row here runs against a COPY of the source with ONE
 * guard removed (`lib/lean-adopt-mutants.ts`, the same discipline as `lean-direct-branch-mutants.ts`),
 * and the report is what the unguarded code DID — the state the table routes to, the answer the loader
 * gives — never what the guard says it prevented. The shipped controls run through the same child
 * path, so a control passing while its mutant also passes says the mutation reached nothing.
 *
 * The rows complement, not replace: `test-lean-adopt-head-survives.ts` (1)+(2) pins the shipped
 * behaviour (no direct entry, tree untouched); these rows pin that those behaviours are the edge's
 * doing. The (2) land row of that file additionally needs the land gate to name an adopted head,
 * which the certificate rules keep out of reach (a seeded run has no direct-step gate record, and
 * `directLandEarned` withholds); the land rows here judge what the shipped gates answer, read from
 * the same copy path — `landableHead` on an adoption's log with the switch on and off.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  adoptMutants,
  adoptReportLines,
  assertAdoptMutantsBehave,
} from "./lib/lean-adopt-mutants.ts";

const { assert, failures } = makeAssert();
const SELF = "test-lean-adopt-mutants.ts";
const check = (cond: boolean, msg: string): void => assert(cond, `${SELF}: ${msg}`);

const reports = await adoptMutants();
for (const line of adoptReportLines(reports)) console.log(line);

// The four rows are present and none died in its child — a missing report is never a pass.
for (const key of ["clean-edge", "clean-ownership", "edge-to-direct", "ownership-relaxed"]) {
  const row = reports[key] ?? "";
  check(!row.includes("produced no reply") && !row.includes("unreadably"), `${key}: its child answered (${row.slice(0, 160)})`);
}

assertAdoptMutantsBehave(reports, (cond, msg) => check(cond, msg));

console.log(`\nexit ${failures() > 0 ? 1 : 0}`);
process.exit(failures());
