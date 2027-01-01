/** Clean up a direct visit whose developer report was refused. */
import type { DirectVerdict } from "./lean-direct-types.ts";
import type { RequiredOutputTracker } from "./lean-required-outputs.ts";
import type { BuildExec } from "./lean/build-types.ts";
import { saveWork } from "./lean/keep-work.ts";
import { resetWorktreeToBase } from "./lean/specify-reset.ts";

export async function refuseDirectReport(
  exec: BuildExec,
  wt: string,
  base: string,
  branch: string,
  issue: number,
  required: RequiredOutputTracker,
  fell: (reason: string) => DirectVerdict,
  died?: Error,
): Promise<DirectVerdict> {
  const verdict =
    died === undefined ? fell(required.fellReason) : { ...fell(required.fellReason), died };
  // Save before the reset: the private ref survives a clean tree and a later visit can restore it.
  await saveWork(exec, wt, issue, base);
  await resetWorktreeToBase(exec, wt, base, branch);
  return { ...verdict, preserveWork: true };
}
