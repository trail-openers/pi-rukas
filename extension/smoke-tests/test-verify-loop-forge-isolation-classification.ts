#!/usr/bin/env bun
/**
 * Issue #2787 — the forge-isolation canary, read half: a refused read is debt, not a violation.
 *
 * CI's run 47152802003 flagged 110 test files FORGE-CALL on calls that could not post anything
 * — `gh issue view`, `gh pr list`, the REST form of `gh api` — and the suite passed only
 * because the shim refuses everything anyway. The gate cannot tell a read from a write, so a
 * green suite could not say whether the boundary had been crossed or merely touched. These
 * cases ask for both halves at once: a read-only run is GREEN (hermeticity debt, not a
 * violation) and SAYS which tests accumulated that debt, while every write shape still fails
 * the run and names its CLI and verb.
 *
 * This file runs case 15 (the read-only run is green and names the debt) and case 15m (its
 * red half: the everything-is-a-read classifier mutant, whose own generated shim records a
 * write as a read while the gate degrades itself). The shipped gate on the write shapes,
 * and the capped note line, are the sibling file's claims about the same classifier — the
 * per-shape write loop is the slowest work the family does, and the ceiling is per file.
 *
 * One of six canary files; the case bodies are shared with its siblings in
 * the `lib/forge-isolation-*-cases.ts` modules.
 */

import { createCanary } from "./lib/forge-isolation-canary-exit.ts";
import {
  classificationMutantCases,
  classificationReadCases,
} from "./lib/forge-isolation-classification-cases.ts";
import { setCanaryTag } from "./lib/forge-isolation-harness.ts";

const canary = createCanary();
setCanaryTag("classify-read");

await classificationReadCases(canary.assert);
await classificationMutantCases(canary.assert);

canary.finish();
