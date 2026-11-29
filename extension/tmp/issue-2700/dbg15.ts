import path from "node:path";
import {
  PUSH,
  ScanEnv,
  cleanup,
  exec,
  fixtureRoot,
  git,
  gitIn,
  inspectAt,
  pushGitCwd,
  repo,
  reset,
} from "../../smoke-tests/lib/push-fixture.ts";
import { readPublicDenylist } from "../../src/public-denylist.ts";
import { directPushTarget, pushRemoteNames } from "../../src/public-hygiene-push-reads.ts";
import { ownPushSegment } from "../../src/public-hygiene-push-dir.ts";

const env = ScanEnv.env();
const deny = readPublicDenylist(env);
const wtDir = path.join(fixtureRoot, "wt-dbg5");

await reset();
await git("worktree", "add", "-q", "-b", "wt-dbg5-branch", wtDir);
const cmd = `git -C ${wtDir} ${PUSH} origin no-such-branch-anywhere`;
const cwd = pushGitCwd(repo, cmd);
const deps = {
  exec,
  cwd,
  toolCwd: repo,
  denylist: deny,
  remoteUrl: async () => "https://github.com/example-owner/example-repo.git",
  command: cmd,
  pushVerb: PUSH,
} as never;

console.log("ownPushSegment:", ownPushSegment(deps));
const remotes = await pushRemoteNames(deps, async (a: string[]) => {
  const out = await git(...a);
  return out;
});
console.log("remotes:", JSON.stringify(remotes));
console.log("direct:", JSON.stringify(directPushTarget(deps, new Set(remotes.names))));

const hit = await inspectAt(repo, cmd);
const t = hit?.reason ?? "";
console.log("kind:", JSON.stringify(hit?.verdict));
console.log("doubled:", t.includes("The push Refused"), "bodyfile:", t.includes("--body-file"));
await gitIn(repo)("worktree", "remove", "--force", wtDir);
cleanup();
