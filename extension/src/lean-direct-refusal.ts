/** Clean up a direct visit whose developer report was refused. */
import type { DirectVerdict } from "./lean-direct-types.ts";
import type { RequiredOutputTracker } from "./lean-required-outputs.ts";
import type { BuildExec } from "./lean/build-types.ts";
import { resetWorktreeToBase } from "./lean/specify-reset.ts";

export async function refuseDirectReport(
  exec: BuildExec,
  wt: string,
  base: string,
  branch: string,
  required: RequiredOutputTracker,
  fell: (reason: string) => DirectVerdict,
  died?: Error,
): Promise<DirectVerdict> {
  // A refused report must not leave a durable commit for a later visit to consume.
  await resetWorktreeToBase(exec, wt, base, branch);
  return died === undefined ? fell(required.fellReason) : { ...fell(required.fellReason), died };
}
