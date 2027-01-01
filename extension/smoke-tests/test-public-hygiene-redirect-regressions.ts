/**
 * Redirect grammar regressions: descriptor allocations, empty attached targets,
 * multiple redirects in one shell word, and the directory/push triggers that
 * must use the same redirect-aware words as the refspec reader.
 */
import { commandCarriesPushVerb } from "../src/git-push-words.ts";
import { pushGitCwd } from "../src/public-hygiene-cwd.ts";
import {
  pushRefspecs,
  refspecSource,
  splitPushWords,
} from "../src/public-hygiene-refspecs.ts";
import {
  PUSH,
  TERM,
  baseSha,
  cleanup,
  commit,
  commitOn,
  git,
  inspect,
  pushCommand,
  remoteHas,
  reset,
} from "./lib/push-fixture.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

function words(command: string): string[] {
  return splitPushWords(command, PUSH);
}

function sources(command: string): string[] {
  const parsed = pushRefspecs(words(command), PUSH, new Set(["origin"]));
  return parsed.refspecs.map(refspecSource);
}

const clean = pushCommand("origin main");
const cleanWords = words(clean);
for (const redirect of ["{fd}>file", "{fd}>", "{fd}>>file"]) {
  assert(
    JSON.stringify(words(`${clean} ${redirect}`)) === JSON.stringify(cleanWords),
    `${redirect}: a Bash descriptor allocation is not a refspec`,
  );
}
assert(
  JSON.stringify(
    pushRefspecs(["git", PUSH, "origin", "{fd}>file"], PUSH, new Set(["origin"])).refspecs,
  ) === JSON.stringify([]),
  "an already-tokenised descriptor redirection is removed too",
);
assert(
  JSON.stringify(sources(pushCommand("origin '{fd}>file'"))) === JSON.stringify(["{fd}>file"]),
  "a quoted descriptor-shaped ref remains literal",
);
assert(
  JSON.stringify(words(pushCommand("origin 2>/dev/null> -o main"))) ===
    JSON.stringify(words(pushCommand("origin main"))),
  "multiple redirects in one word leave the real following operand",
);
assert(
  JSON.stringify(
    pushRefspecs(
      ["git", PUSH, "origin", "2>/dev/null>", "-o", "main"],
      PUSH,
      new Set(["origin"]),
    ).refspecs,
  ) === JSON.stringify(["main"]),
  "raw argv gets the same multiple-redirect treatment",
);
assert(
  JSON.stringify(words(`${clean} <<<'' other`)) ===
    JSON.stringify(words(pushCommand("origin main other"))),
  "an empty quoted here-string target does not consume the next refspec",
);

const session = "/tmp/hygiene-redirect-session";
const privateDir = "/tmp/hygiene-redirect-private";
assert(
  pushGitCwd(session, `env -S 'cd ${privateDir}' ; ${clean}`) === session,
  "an env -S cd payload does not move the parent shell's cwd",
);
assert(
  pushGitCwd(session, `env -S 'git -C /tmp/hygiene-redirect-worktree ${PUSH} origin main'`) ===
    "/tmp/hygiene-redirect-worktree",
  "an env -S git payload still honours git's own -C",
);
assert(
  commandCarriesPushVerb(`git 2>&1 ${PUSH} origin main`, PUSH),
  "the push trigger sees a verb after a redirect",
);

await reset();
await git("branch", "{fd}", baseSha);
await remoteHas(baseSha, "{fd}");
await commit("redirect-head.txt", `host = ${TERM}\n`, "chore: dirty redirect HEAD");
const descriptorHit = await inspect(pushCommand("origin {fd}>file"));
assert(
  descriptorHit?.verdict.kind === "denylist",
  "a descriptor redirect pushes HEAD, not a clean branch named like the descriptor",
);
await git("branch", "-D", "{fd}");
await reset();

await commitOn("redirect-dirty", "redirect-dirty.txt", `host = ${TERM}\n`, "chore: dirty ref");
const leadingRedirect = ["git", "2>&1", PUSH, "origin", "redirect-dirty"].join(" ");
assert(
  (await inspect(leadingRedirect))?.verdict.kind === "denylist",
  "a redirect before the push verb cannot hide a dirty push",
);
await git("branch", "-D", "redirect-dirty");
await reset();

await commitOn("other", "redirect-other.txt", `host = ${TERM}\n`, "chore: other dirty ref");
assert(
  (await inspect(pushCommand("origin main <<<'' other")))?.verdict.kind === "denylist",
  "an empty attached redirect target leaves the following dirty refspec in the scan",
);
await git("branch", "-D", "other");
await reset();

await commitOn("redirect-dirty", "redirect-dirty.txt", `host = ${TERM}\n`, "chore: dirty ref");
assert(
  (await inspect(pushCommand("origin 2>/dev/null> -o redirect-dirty")))?.verdict.kind ===
    "denylist",
  "a second redirect consumes its target without hiding the real dirty refspec",
);
await git("branch", "-D", "redirect-dirty");
await reset();

cleanup();
process.exit(exit);
