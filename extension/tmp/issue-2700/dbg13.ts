import path from "node:path";
import {
  PUSH,
  ScanEnv,
  cleanup,
  exec,
  fixtureRoot,
  git,
  gitIn,
  githubUrl,
  inspectAt,
  pushGitCwd,
  repo,
  reset,
} from "../../smoke-tests/lib/push-fixture.ts";
import { inspectCommand } from "../../src/public-hygiene-guard.ts";
import { readPublicDenylist } from "../../src/public-denylist.ts";

const env = ScanEnv.env();
const wtDir = path.join(fixtureRoot, "wt-dbg3");
await reset();
await git("worktree", "add", "-q", "-b", "wt-dbg3-branch", wtDir);
const cmd = `git -C ${wtDir} ${PUSH} origin no-such-branch-anywhere`;

async function show(label: string, r: { reason?: string; verdict?: { kind: string } } | undefined) {
  const t = r?.reason ?? "";
  console.log(
    label.padEnd(28),
    "kind=",
    (r?.verdict?.kind ?? "none").padEnd(11),
    "doubled=",
    String(t.includes("The push Refused")).padEnd(5),
    "bodyfile=",
    String(t.includes("--body-file")).padEnd(5),
    "selfOK=",
    String(t.includes("The push could not be published")).padEnd(5),
  );
}

await show("A bare (inspectCommand)", await inspectCommand(cmd, pushGitCwd(repo, cmd), exec, () =>
  readPublicDenylist(env),
));
await show("B inspectAt no opts", await inspectAt(repo, cmd));
await show("C inspectAt remoteUrl", await inspectAt(repo, cmd, { remote: githubUrl }));
await show("D inspectAt exec", await inspectAt(repo, cmd, { executor: exec }));
await show("E inspectAt both", await inspectAt(repo, cmd, { executor: exec, remote: githubUrl }));
await gitIn(repo)("worktree", "remove", "--force", wtDir);
cleanup();
