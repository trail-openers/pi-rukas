/**
 * headless/work-classic-verb — the `work-classic` verb: the classic driver behind
 * a subcommand key (#2837).
 *
 * Before #2837 the classic driver was reached through `main`'s by-name `work`
 * branch. `work` now means lean, so the classic path needs a key of its own and
 * `main` keeps one dispatch rule per shape: the plain verbs of `SUBCOMMANDS` go
 * through `runSubcommand`, the two lean verbs through `lean-run.ts`, and this
 * bridge through `classicRun`. This module is the smallest wiring that keeps the
 * classic contract byte-for-byte: it parses with `parseHeadlessArgs` (the classic
 * parser, unchanged) and hands the rest to `classicRun`, the same
 * supervise → `withResultGuarantee` → `workPathStdout` composition the lean verbs
 * run, with the guarantee's `work` arm calling `runHeadless` and both projections
 * reading `.pi/work-state/` exactly as before.
 *
 * It is a bridge through 1.0 only: deleted in the first release after 1.0.
 */

import { classicRun } from "./classic-run.ts";
import { parseHeadlessArgs } from "./cli.ts";
import { strayLine } from "./stderr.ts";
import type { VerbContext, VerbOutcome } from "./verb.ts";

/**
 * The document `work-classic` answers with for argv its parser cannot run.
 *
 * The shape is the shared `badArguments` one that every subcommand uses — `error`
 * alone, at the process's own 40 — because the classic verb's contract is the one
 * `work` had before this split, and `main` printed that shape for a bad classic
 * argv. It carries no `schemaVersion` and no `issues[]` for the same reason the
 * plain refusals elsewhere do not: this is not a projected run, and the code the
 * host reads is the process's. The lean verb's multi-issue refusal DOES stamp
 * `schemaVersion` 5 with `issues: []` (`work-answer.ts`), because that refusal is
 * the answer to a run the verb was asked to make; docs/headless.md states both
 * shapes at the two-tier composition, and the two documents are read by different
 * things (`supervise.ts`'s `parseResultLine` accepts either).
 */
export async function runWorkClassicVerb(
  argv: readonly string[],
  ctx: VerbContext,
): Promise<VerbOutcome> {
  const args = parseHeadlessArgs([...argv]);
  if ("error" in args) {
    return {
      exitCode: 40,
      doc: { error: { code: "bad-arguments", message: args.error } },
    };
  }
  const exitCode = await classicRun({
    args: { ...args, repoRoot: ctx.repoRoot },
    // The runner's NDJSON progress stream: the same `log` line shape every
    // other verb's host writes, produced by the one writer `stderr.ts` owns.
    writeNdjson: (line) => process.stderr.write(strayLine(line, "info")),
  });
  return { exitCode };
}
