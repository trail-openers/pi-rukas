#!/usr/bin/env bun
/**
 * test-lean-direct-own-gate-fix-mutants — the fix round's four load-bearing decisions, each removed
 * from a COPY of the source and observed (#2989 AC6).
 *
 * `test-lean-direct-own-gate-fix-round.ts` shows the shipped step refusing, buying, and re-gating. A
 * passing row proves the site is reachable, not that anything behind it was stopped, so these rows take
 * ONE decision out of a copy of `extension/src` and report what the unguarded step did:
 *
 *   - `accept-tier-only` — the record's own newly-failing set withheld AND the rule that reads it away,
 *     so the step buys a round on a red nobody can charge the run, briefed on an empty list. Shipped,
 *     the same red buys nobody (`test-lean-direct-own-gate-fix-round.ts` (4a)); the pair is the evidence.
 *   - `skip-the-round` — the bound forced to zero, so the run's own red ships with no round bought.
 *   - `keep-stale-record` — the re-gate after the fold gone, so the record the certificate, publish and
 *     review act on is the verdict of a commit the branch no longer holds.
 *   - `drop-tier-disjunct` — the tier half of the skip's test gone, so the tier the base passed no longer
 *     buys the round (`test-lean-direct-own-gate-fix-tier.ts` says shipped it does).
 *
 * A new gate must be seen failing on a deliberate mutant, so these rows are the observation.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  assertMutantsBehave,
  reportLines,
  runAllMutants,
} from "./lib/lean-direct-fix-mutants.ts";

const { assert, failures } = makeAssert();

const reports = await runAllMutants();
for (const line of reportLines(reports)) console.log(line);

assert(
  Object.keys(reports).length === 4,
  `(m0) four mutants ran (${Object.keys(reports).join(", ")})`,
);
assertMutantsBehave(reports, assert);

process.exit(failures() === 0 ? 0 : 1);
