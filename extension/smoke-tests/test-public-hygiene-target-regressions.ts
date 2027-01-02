#!/usr/bin/env bun
/** Target parsing and visibility failures must never turn a dirty publish into a pass. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readPublicDenylist, resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { inspectCommand } from "../src/public-hygiene-guard.ts";
import { apiEndpoint, targetNameFromRemoteUrl } from "../src/public-hygiene-target-command.ts";
import {
  type RepoTarget,
  ghVisibility,
  resetVisibilityCacheForTests,
  visibilityState,
} from "../src/public-hygiene-visibility.ts";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const TERM = "target-regression-private";
const dir = mkdtempSync(path.join(tmpdir(), "hygiene-target-regressions-"));
const denylist = path.join(dir, "denylist");
writeFileSync(denylist, `# synthetic\n${TERM}\n`, "utf8");
const env = { PI_ENSEMBLE_PUBLIC_DENYLIST: denylist };
const github = "https://github.com/private/origin.git";
const deny = () => {
  resetDenylistCacheForTests();
  return readPublicDenylist(env);
};

async function guard(
  command: string,
  visibility: (target: RepoTarget) => Promise<boolean>,
  url = github,
) {
  resetVisibilityCacheForTests();
  return inspectCommand(command, dir, undefined, deny, {
    remoteUrl: async () => url,
    visibility,
    pushVerb: "push",
  });
}

try {
  await withEnv(env, async () => {
    assert(
      apiEndpoint(["gh", "api", "-f", "body=secret", "repos/acme/widget/issues"]) ===
        "repos/acme/widget/issues",
      "a field operand before the endpoint is not mistaken for the endpoint",
    );
    assert(
      apiEndpoint(["gh", "api", "--input", "@body.json", "repos/acme/widget/issues"]) ===
        "repos/acme/widget/issues",
      "an input operand before the endpoint is not mistaken for the endpoint",
    );

    const flagged = await guard(
      `gh api -f body="${TERM}" repos/acme/widget/issues`,
      async (target) => target.owner === "private",
    );
    assert(flagged !== undefined, "a field flag before the endpoint cannot select a private origin");
    assert(!flagged?.reason.includes(TERM), "the field regression refusal hides the term");

    const chained = await guard(
      `gh api https://github.com/repos/private/repo/issues -f body=clean && gh api https://github.com/repos/public/repo/issues -f body="${TERM}"`,
      async (target) => target.owner === "private",
    );
    assert(chained !== undefined, "a private first target cannot exempt a later public target");
    assert(!chained?.reason.includes(TERM), "the chained refusal hides the term");

    const flaggedChain = await guard(
      `gh -R private/repo pr create --body clean && gh -R public/repo pr create --body "${TERM}"`,
      async (target) => target.owner === "private",
    );
    assert(
      flaggedChain !== undefined,
      "a private repository flag cannot exempt a later public flag target",
    );

    const samePrivate = await guard(
      `git commit -m "${TERM}" && git commit -m "clean"`,
      async () => true,
    );
    assert(
      samePrivate === undefined,
      "two commits to the same private origin keep the private publish exemption",
    );

    const hostname = await guard(
      `gh api repos/acme/widget/issues -f body="${TERM}" --hostname public.example.com`,
      async () => true,
    );
    assert(hostname !== undefined, "--hostname cannot be replaced by a private origin");
    assert(
      hostname?.reason.includes("public.example.com") &&
        hostname.reason.includes("acme/widget"),
      "the refusal names the hostname and repository actually named by the command",
    );
    const hostnameFirst = await guard(
      `gh api --hostname public.example.com repos/acme/widget/issues -f body="${TERM}"`,
      async () => true,
    );
    assert(
      hostnameFirst?.reason.includes("public.example.com") &&
        hostnameFirst.reason.includes("acme/widget"),
      "a hostname before the endpoint is parsed as an option, not an endpoint",
    );

    const bare = targetNameFromRemoteUrl("gitlab.example.test:group/sub/project.git", "origin");
    assert(
      bare?.host === "gitlab.example.test" && bare.slug === "group/sub/project",
      "a bare host:path remote retains its forge host and nested slug",
    );
    const bareRefusal = await guard(
      `git commit -m "deploy ${TERM}"`,
      async () => true,
      "gitlab.example.test:group/sub/project.git",
    );
    assert(
      bareRefusal?.reason.includes("gitlab.example.test") &&
        bareRefusal.reason.includes("group/sub/project") &&
        !bareRefusal.reason.includes("public repository"),
      "a bare remote refusal names its forge instead of an empty host",
    );

    const invalidExec = (async () => ({ stdout: "not a boolean", stderr: "" })) as ExecFn;
    resetVisibilityCacheForTests();
    const legacy = await visibilityState(
      { owner: "acme", repo: "widget", host: "github.com" },
      { lookup: (target) => ghVisibility(target, invalidExec, dir) },
    );
    assert(
      legacy === "could-not-check",
      "a legacy boolean lookup cannot turn an invalid response into confirmed-public",
    );
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}

process.exit(exit);
