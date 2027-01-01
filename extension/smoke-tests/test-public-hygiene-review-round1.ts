#!/usr/bin/env bun
/** Regressions for target redaction, target resolution, and per-operand surfaces. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  parseDenylist,
  readPublicDenylist,
  resetDenylistCacheForTests,
} from "../src/public-denylist.ts";
import { driverPublicTextCheck } from "../src/public-hygiene-driver.ts";
import { inspectCommand } from "../src/public-hygiene-guard.ts";
import { denylistRefusal } from "../src/public-hygiene-refusals.ts";
import { type Target, isRepoTarget, resolveCommandTarget } from "../src/public-hygiene-target.ts";
import { publicTextRefusal } from "../src/public-hygiene-text.ts";
import {
  assessTargetVisibility,
  resetVisibilityCacheForTests,
} from "../src/public-hygiene-visibility.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const TERM = "example-private-host";
const HOST = "gitlab.example.test";
const dir = mkdtempSync(path.join(tmpdir(), "hygiene-review-round1-"));
const list = path.join(dir, "denylist");
writeFileSync(list, `# synthetic\n${TERM}\n`, "utf8");
const env = { PI_ENSEMBLE_PUBLIC_DENYLIST: list };
const deny = () => {
  resetDenylistCacheForTests();
  return readPublicDenylist(env);
};
const dirty = `deployed on ${TERM}`;
const gitlabRemote = async () => `git@${HOST}:group/project.git`;
const githubRemote = async () => "https://github.com/acme/widget.git";

function repoTarget(target: Target): asserts target is { owner: string; repo: string; host?: string } {
  assert(isRepoTarget(target), "the command resolves a repository target");
}

await withEnv(env, async () => {
  for (const [name, entry, needle, target] of [
    ["full slug", "group/project", "group/project", { owner: "group", repo: "project", host: HOST }],
    [
      "cross-component regex",
      "regex:^group/[^/]+/project$",
      "group/sub/project",
      { owner: "group/sub", repo: "project", host: HOST },
    ],
    [
      "rendered target",
      `group/project on ${HOST}`,
      `group/project on ${HOST}`,
      { owner: "group", repo: "project", host: HOST },
    ],
  ] as const) {
    const refusal = denylistRefusal(
      { location: "body", line: 1 },
      {
        visibility: "could-not-check",
        target,
        deny: { state: "ok", entries: parseDenylist(entry) },
      },
    );
    assert(!refusal.includes(needle), `${name}: the matched target is withheld`);
  }

  const slugList = path.join(dir, "slug-denylist");
  writeFileSync(slugList, "group/project\n", "utf8");
  await withEnv(
    { PI_ENSEMBLE_PUBLIC_DENYLIST: slugList, PI_ENSEMBLE_DEBUG: "1" },
    async () => {
      const written: string[] = [];
      const realWrite = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((chunk: string | Uint8Array) => {
        written.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
        return true;
      }) as typeof process.stderr.write;
      let refusal: string | undefined;
      try {
        const result = await driverPublicTextCheck("comment", "deployed on group/project", "gh issue comment", dir, {
          target: { owner: "group", repo: "project", host: HOST },
        });
        refusal = result.refusal;
      } finally {
        process.stderr.write = realWrite;
      }
      assert(refusal !== undefined, "the driver refuses the denylisted slug publish");
      assert(!refusal.includes("group/project"), "the driver refusal withholds the slug");
      assert(!written.join("").includes("group/project"), "driver debug traces withhold the slug too");
    },
  );

  const flagged = await resolveCommandTarget(
    `gh -R ${HOST}/group/project pr create`,
    dir,
    undefined,
    { remoteUrl: githubRemote },
  );
  repoTarget(flagged);
  assert(flagged.host === HOST && flagged.owner === "group" && flagged.repo === "project", "a host-qualified gh flag keeps its host");

  await withEnv(env, async () => {
    resetVisibilityCacheForTests();
    const decision = await inspectCommand(
      `GH_HOST=${HOST} gh -R group/project pr create --body "${dirty}"`,
      dir,
      undefined,
      deny,
      { remoteUrl: githubRemote, visibility: async () => true },
    );
    assert(decision !== undefined, "GH_HOST prevents an unrelated GitHub private answer from skipping the publish");
    assert((decision?.reason ?? "").includes(HOST), "the refusal names the GH_HOST target host");
  });

  await withEnv(env, async () => {
    const targeted = await resolveCommandTarget(`GH_REPO=${HOST}/group/project gh pr create`, dir, undefined, {
      remoteUrl: githubRemote,
    });
    repoTarget(targeted);
    assert(targeted.host === HOST && targeted.owner === "group", "GH_REPO supplies the repository and host");
  });

  await withEnv(env, async () => {
    const targeted = await resolveCommandTarget(
      `GLAB_HOST=${HOST} glab -R group/project mr note/create --description dirty`,
      dir,
      undefined,
      { remoteUrl: githubRemote },
    );
    repoTarget(targeted);
    assert(targeted.host === HOST && targeted.owner === "group", "GLAB_HOST supplies the glab target host");
  });

  resetVisibilityCacheForTests();
  const hostless = await resolveCommandTarget(`gh -R group/project pr create`, dir, undefined, {
    remoteUrl: async () => {
      throw new Error("no remote");
    },
  });
  repoTarget(hostless);
  assert(hostless.host === undefined, "a failed host read stays host-less");
  const answer = await assessTargetVisibility(hostless, { lookup: async () => true });
  assert(answer.state === "could-not-check" && !answer.private, "a host-less target never inherits a GitHub private answer");

  for (const [command, surface] of [
    [`git commit -m clean && gh pr comment 1 --body "${dirty}"`, "pull request comment"],
    [`gh pr comment 1 --body clean && git commit -m "${dirty}"`, "commit message"],
  ] as const) {
    resetVisibilityCacheForTests();
    const decision = await inspectCommand(command, dir, undefined, deny, { remoteUrl: gitlabRemote });
    const reason = decision?.reason ?? "";
    assert(reason.includes(surface), `${surface}: the dirty operand keeps its own surface`);
    assert(!reason.includes("Publish surface: commit message body"), "the first command does not relabel a later operand");
  }

  for (const [endpoint, surface] of [
    ["repos/group/project/issues", "issue"],
    ["repos/group/project/pulls", "pull request"],
  ] as const) {
    resetVisibilityCacheForTests();
    const decision = await inspectCommand(
      `gh api ${endpoint} -X POST -f body="${dirty}"`,
      dir,
      undefined,
      deny,
      { remoteUrl: gitlabRemote },
    );
    const reason = decision?.reason ?? "";
    assert(reason.includes(surface), `${endpoint}: the API write names its publish surface`);
    assert(!reason.includes("Publish surface: comment"), `${endpoint}: an issue or PR write is not a comment`);
  }

  const otherList = path.join(dir, "other-denylist");
  writeFileSync(otherList, "another-private-term\n", "utf8");
  const otherDeny = readPublicDenylist({ PI_ENSEMBLE_PUBLIC_DENYLIST: otherList });
  const contextual = publicTextRefusal("comment", "deployed on another-private-term", undefined, {
    visibility: "could-not-check",
    target: { owner: "group", repo: "project", host: HOST },
    deny: otherDeny,
  });
  assert(contextual !== undefined, "the fourth-argument context supplies the denylist used for the text check");
  assert(!contextual.includes("another-private-term"), "the contextual refusal does not repeat its term");
});

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
