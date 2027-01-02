/** Production dependencies for the direct head's verification gate. */
import { execp } from "./exec.ts";
import { loadWorkConfig } from "./lean/config.ts";
import { fetchIssueBody } from "./lean/io.ts";
import { verifyCmdAtHead } from "./lean/verify-cmd.ts";
import type { VerifyDeps } from "./lean/verify-deps.ts";

export function directVerifyDeps(): VerifyDeps {
  return {
    exec: (cmd, opts) => execp(cmd, opts ?? {}),
    // The base config must not supply its fallback as though it were the
    // verified head's command; the gate reads that file at `head` itself.
    loadConfig: (repoRoot, baseSha) => loadWorkConfig(execp, repoRoot, baseSha, false),
    readVerifyCmd: (wt, head) => verifyCmdAtHead(execp, wt, head),
    fetchIssueBody,
  };
}
