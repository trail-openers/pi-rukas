import path from "node:path";
import {
  PUSH,
  ScanEnv,
  cleanup,
  exec,
  fixtureRoot,
  git,
  gitIn,
  pushGitCwd,
  repo,
  reset,
} from "../../smoke-tests/lib/push-fixture.ts";
import { inspectCommand } from "../../src/public-hygiene-guard.ts";
import { readPublicDenylist } from "../../src/public-denylist.ts";

const env = ScanEnv.env();
const wtDir = path.join(fixtureRoot, "wt-dbg2");
await reset();
await git("worktree", "add", "-q", "-b", "wt-dbg2-branch", wtDir);
const cmd = `git -C ${wtDir} ${PUSH} origin no-such-branch-anywhere`;
const hit = await inspectCommand(cmd, pushGitCwd(repo, cmd), exec, () =>
  readPublicDenylist(env),
);
const r = hit?.reason ?? "";
console.log("VERDICT", JSON.stringify(hit?.verdict));
console.log("Doubled subject present:", r.includes("The push Refused"));
console.log("Body-file tail present:", r.includes("--body-file"));
console.log("Escape hatch present:", r.includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0"));
console.log("Source named:", r.includes("no-such-branch-anywhere"));
console.log("---REASON---");
console.log(r);
console.log("---END---");
await gitIn(repo)("worktree", "remove", "--force", wtDir);
cleanup();
