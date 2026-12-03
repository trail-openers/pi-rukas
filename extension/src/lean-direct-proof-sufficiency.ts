/**
 * lean-direct-proof-sufficiency — do the witnesses protect what a blocking check is about (#2751)?
 *
 * A witness of one requested behaviour says nothing of another: with an issue that asks for two, a
 * round may undo the one no witness covers, and the blocking check that asserts the old behaviour
 * turns green. So before round 1 the loop asks: for each file the change touched, put that ONE file
 * back at its base in the scratch tree and run the blocking checks. When one passes and every witness
 * passes beside it, the witnesses cannot tell its fix from undoing that file, so the finding has no
 * witness: it stays out of the loop and leads the summary as unfixed.
 *
 * The cost is one run per changed file and blocking check, plus, where one passes, one run per witness
 * until the first that does not pass. Each run has the checks' own timeout and reads the step's clock
 * first; a clock that stops the probe leaves every finding not yet cleared uncovered.
 *
 * What it cannot see: an undo of some hunks of a file, or of several files together, that passes the
 * check where one whole file does not. And it cannot tell a requested change from an accidental one: a
 * regression whose right fix IS putting a whole file back, in a file the issue never needed, has no
 * witness to find, so it is left unfixed and said to be.
 */
import { type RoundCtx, keyOf, passClock } from "./lean-direct-proof-fix-round.ts";
import { type ProofFinding, atBase } from "./lean-direct-proof-review-checks.ts";
import { layChecks } from "./lean-direct-proof-review-tree.ts";
import { gitQuiet } from "./lean/specify-reset.ts";

/** A blocking finding the witnesses do not cover, and how that showed. */
export interface Uncovered {
  finding: ProofFinding;
  why: string;
}

/** The blocking findings `witnesses` do not cover at `head`, with `i.checks` laid. */
export async function uncoveredBy(
  i: RoundCtx,
  head: string,
  blocking: readonly ProofFinding[],
  witnesses: readonly ProofFinding[],
): Promise<Uncovered[]> {
  const base = i.ctx.run.baseSha;
  const { exec } = i.deps;
  const git = (argv: string[]) => gitQuiet(exec, i.scratch, ["--literal-pathspecs", ...argv]);
  const out = new Map<string, Uncovered>();
  const open = (): ProofFinding[] => blocking.filter((f) => !out.has(keyOf(f)));
  const give = (why: string): Uncovered[] => {
    for (const finding of open()) out.set(keyOf(finding), { finding, why });
    return [...out.values()];
  };
  const diff = await git(["diff", "--name-only", "--no-renames", "-z", base, head]);
  if (diff === undefined) return give("the changed files could not be read, so nothing was probed");
  for (const file of diff.stdout.split("\0").filter((f) => f !== "")) {
    if (open().length === 0) break;
    // Laid afresh for each file, so no build output of the run before (a stale `.pyc`) is read.
    const laid = await layChecks(i.deps, i.ctx.repoRoot, i.scratch, head, i.checks);
    const there = (await git(["cat-file", "-e", `${base}:${file}`])) !== undefined;
    const back = there ? ["checkout", "-q", base, "--", file] : ["rm", "-q", "-f", "--", file];
    if (!laid || (await git(back)) === undefined)
      return give(`${file} could not be put back at its base, so the probe is not complete`);
    const ask = (f: ProofFinding) => atBase(i.scratch, f, { env: i.env, clock: passClock(i) });
    let covered: boolean | undefined;
    for (const f of open()) {
      const run = await ask(f);
      if (run.kind === "stopped") return give(`the probe was stopped: ${run.why}`);
      if (run.kind !== "green") continue;
      if (covered === undefined) {
        covered = false;
        for (const w of witnesses) {
          const seen = await ask(w);
          if (seen.kind === "stopped") return give(`the probe was stopped: ${seen.why}`);
          // A round is rejected for a witness that is not green, whatever else it is.
          covered = seen.kind !== "green";
          if (covered) break;
        }
      }
      if (!covered)
        out.set(keyOf(f), {
          finding: f,
          why: `putting ${file} back at its base makes ${f.check} pass and no witness fails`,
        });
    }
  }
  return [...out.values()];
}
