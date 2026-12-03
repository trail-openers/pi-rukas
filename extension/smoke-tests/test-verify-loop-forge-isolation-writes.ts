#!/usr/bin/env bun
/**
 * Issue #2787 — the forge-isolation canary, write half: classification does not soften a write.
 *
 * A read becoming hermeticity debt must not cost a write anything. These cases run the
 * shipped gate over every write shape on its own — each fails the run and names its CLI and
 * verb, so a reader can tell `gh pr create` from `gh api -X POST` without opening the log —
 * and then one job that read AND wrote: the write owns the verdict while the reads of the
 * failing job stay tallied in the note.
 *
 * Case 15n closes the family: the note line caps at ten NAMES while still counting every
 * TEST, and a run where nothing read prints no note at all.
 *
 * Kept apart from the read/mutant file because the per-shape write loop is the slowest work
 * the classification family does and the loop's ceiling is per test file; the two are
 * separate claims about one classifier.
 *
 * One of six canary files; the case bodies are shared with its siblings in
 * the `lib/forge-isolation-*-cases.ts` modules.
 */

import { createCanary } from "./lib/forge-isolation-canary-exit.ts";
import {
  classificationNoteCases,
  classificationShippedWriteCases,
} from "./lib/forge-isolation-classification-cases.ts";
import { setCanaryTag } from "./lib/forge-isolation-harness.ts";

const canary = createCanary();
setCanaryTag("classify-write");

await classificationShippedWriteCases(canary.assert);
await classificationNoteCases(canary.assert);

canary.finish();
