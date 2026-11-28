/**
 * lib/lean-blocked-single-claim — the build run the widened claim invitation is judged on: a builder that files
 * `report_blocked` for a SINGLE frozen test it believes is wrong.
 *
 * The claim shape is the whole question of issue #2680, so the run that proves it goes through the real build
 * step: a real temp git repo, a real frozen script, and the real project `sh {file}` runner the driver re-runs
 * to decide the claim (`lib/lean-build-fixture.ts`). Only the model is faked — the child leaves the tree holding
 * nothing the frozen file can pass against, and declares its one tool call.
 *
 * The driver's proof never reads the child's words, so the two shapes a case wants to tell apart are the SAME
 * fixture with the frozen bytes swapped: `TEST` (the fixture's ordinary red test, green once the implementation
 * lands) and `WRONG_TEST` (bytes that fail whatever the tree holds, so no implementation can satisfy them).
 */
import { withEnv } from "./env-scope.ts";
import { runBuild, type RunOpts, type RunResult } from "./lean-build-fixture.ts";

/** The frozen acceptance test the builder claims cannot pass. */
export const FROZEN_REL = "tests/AC1-retry.test.sh";

/** The builder's own words about the file it claims cannot pass. */
export const CONFLICT = "the frozen assertion contradicts the problem statement";

/** The implementation of the shape the statement describes: no `not-implemented` left in it. */
export const IMPLEMENTED = "export const retry = () => 1;\n";

/** The ORDINARY frozen test: red while the source still says `not-implemented`, and green once it is
 *  implemented. A builder that files a claim for this one faces a test that is RIGHT. */
export const TEST =
  '#!/bin/sh\nif grep -q not-implemented src/retry.ts; then echo "not ok - tests/AC1-retry.test.sh" 1>&2; exit 1; fi\nexit 0\n';

/**
 * The WRONG frozen test: it fails whatever the tree holds, so no implementation the statement describes can
 * satisfy it — that is the fact the builder is invited to report. Its first line asks for a token in a file
 * the statement never mentions, so the tree that reports it (and omits that file) is the tree the driver's
 * re-run finds RED, which is what honours the claim.
 */
export const WRONG_TEST =
  '#!/bin/sh\necho "not ok - tests/AC1-retry.test.sh" 1>&2\nexit 1\n';

/** The single-file `report_blocked` call, in the shape Pi records a tool call. */
export function singleFileClaim(reason: string = CONFLICT): unknown[] {
  return [{ name: "report_blocked", arguments: { conflicts: [{ path: FROZEN_REL, reason }] } }];
}

/**
 * Run the real build step for a builder that files the single-file claim.
 *
 * The caller's environment decides the arm (the prompt and the tool text are read at call time), so a case
 * wraps this in `withBlockedSingleClaimEnv` and differs from its sibling by exactly one knob.
 */
export async function runSingleClaimBuild(
  issue: number,
  opts: Partial<RunOpts> = {},
): Promise<RunResult> {
  return runBuild({
    // The knob never changes what the step records, so the record comparison and the prompt comparison read
    // the same run: this is the builder's act, and the frozen bytes decide whether the driver believes it.
    issue,
    // The builder gave up: it ran the frozen file, watched it fail, and reported it — the shape the field
    // sample counted. A child that quietly shipped the implementation would have its own claim refused,
    // because the driver runs the named file on THIS tree.
    toolUses: () => singleFileClaim(),
    ...opts,
  });
}
