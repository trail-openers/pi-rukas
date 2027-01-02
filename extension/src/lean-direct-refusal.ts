import type { DirectVerdict } from "./lean-direct-types.ts";
import type { BuildExec } from "./lean/build-types.ts";
import { saveWork } from "./lean/keep-work.ts";
import { resetWorktreeToBase } from "./lean/specify-reset.ts";

/** Save a refused direct visit's work before restoring its base tree. */
export async function refuseDirectReport(
  exec: BuildExec,
  wt: string,
  base: string,
  branch: string,
  issue: number,
  fell: () => DirectVerdict,
  died?: Error,
): Promise<DirectVerdict> {
  const verdict = died === undefined ? fell() : { ...fell(), died };
  await saveWork(exec, wt, issue, base);
  await resetWorktreeToBase(exec, wt, base, branch);
  return { ...verdict, preserveWork: true };
}
