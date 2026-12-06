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
 * Parse the classic argv and run one classic cycle.
 *
 * The refusal shape is the CLI's own — `{error: {code: "bad-arguments"}}` at
 * exit 40 on stdout — because the classic verb's contract is the one `work` had,
 * and `main` printed that shape for a bad classic argv before this split.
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
