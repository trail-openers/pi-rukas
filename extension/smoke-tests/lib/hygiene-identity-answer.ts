/**
 * Which identity answer a fixture's commit got, straight from the module that forms it.
 *
 * The scan-level rows measure what the guard reports; this reports what the rule DECIDED, so
 * a rule that silently stopped excusing anything shows up as an empty answer rather than as a
 * clean-looking scan.
 */
import { PUSH, passThrough, pushCommand, repo } from "./hygiene-range-rig.ts";
import { readRangeIdentity } from "../../src/public-hygiene-identity.ts";
import type { CommitOid, IdentityAnswer } from "../../src/public-hygiene-identity.ts";

/** One commit's identity answer, failing loudly if the scan could not classify the range. */
export async function identityAnswerFor(commit: string): Promise<IdentityAnswer> {
  const answered = await readRangeIdentity({
    command: pushCommand(),
    pushVerb: PUSH,
    remoteNames: ["origin"],
    commits: [commit as CommitOid],
    exec: passThrough,
    cwd: repo,
  });
  if (answered.problem !== undefined) {
    throw new Error(`the identity scan refused to classify the range: ${answered.problem.reason.slice(0, 120)}`);
  }
  const answer = answered.answers?.get(commit as CommitOid);
  if (answer === undefined) throw new Error(`no identity answer was recorded for ${commit.slice(0, 9)}`);
  return answer;
}
