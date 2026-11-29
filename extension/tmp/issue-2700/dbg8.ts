import { readCommitOid } from "../../src/git-oid-read.ts";
import { execp } from "../../src/exec.ts";

const wt = process.env.DBG_WT ?? "/mnt/bulk/work/pi-rukas/.worktrees/lean-2700/extension";
for (const ref of ["no-such-branch-anywhere", "feat/two words", "HEAD"]) {
  const r = await readCommitOid(execp, wt, ref, {
    peel: "commit",
    accept: (s: string) => /^[0-9a-f]{40,64}$/.test(s),
    timeoutMs: 5000,
    maxBuffer: 64 * 1024,
  });
  console.log(ref, "=>", JSON.stringify(r));
}
