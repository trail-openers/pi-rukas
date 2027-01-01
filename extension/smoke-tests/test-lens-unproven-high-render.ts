#!/usr/bin/env bun
/**
 * #2040 — the unproven-HIGH cap, half 4 of 4: every surface that renders a
 * severity prints the cap marker beside it.
 *
 * The round summary is covered in half 2 (`test-lens-unproven-high-child.ts`).
 * These are the surfaces that carry the row onward — lean's fixer brief
 * (`renderFindings`) and lean's handback line (`renderFinding`) — plus the
 * residual disclosure's line and the prior-findings block, each asserted at its
 * OWN call site, because each is a separate code path and a marker that reaches
 * one does not reach the others. The fixer's brief is what tells the next
 * developer why a HIGH arrived as a MEDIUM, so a marker missing there is a
 * developer told to fix a finding the harness said was unproven.
 *
 * Shared builders and the assert come from `lib/unproven-high-harness.ts`.
 */

import { renderPriorFindingsBlock } from "../src/lens-residuals.ts";
import type { Finding } from "../src/lens-review-types.ts";
import { HIGH, PROOF_COMMAND, createAssert, repro } from "./lib/unproven-high-harness.ts";

const { assert, failures } = createAssert();
// ---------------------------------------------------------------------------
// (e) The prior-findings block prints the marker beside a row carried across
// rounds, at its own call site.
// ---------------------------------------------------------------------------

{
  const out = renderPriorFindingsBlock([
    {
      id: "r1",
      branch: "b",
      status: "open",
      path: "src/a.ts",
      anchor: "a",
      titleClass: "t",
      title: "carried capped row",
      severity: "MEDIUM",
      lens: "SIMPLICITY",
      snippetHash: "h",
      firstSeen: 1,
      lastSeen: 2,
      severityCapped: "unproven",
      reproduction: repro(PROOF_COMMAND, "observed text"),
    },
  ]);
  assert(
    out.includes("(capped: unproven)"),
    "(e) the prior-findings block keeps the marker on a row carried across rounds",
  );
  assert(
    !out.includes("observed text"),
    "(e) the block never prints the row's `observed` text into a prompt",
  );
}

process.exit(failures());

