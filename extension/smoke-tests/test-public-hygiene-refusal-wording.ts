#!/usr/bin/env bun
/**
 * Refusal wording must describe the target it actually resolved. In particular,
 * a non-GitHub target is not evidence that a repository is public: the refusal
 * names the host, the surface and the match category without repeating the term.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createForge } from "../src/forge.ts";
import { PublicHygieneError } from "../src/public-hygiene-config.ts";
import {
  genericCategoryOf,
  readPublicDenylist,
  resetDenylistCacheForTests,
} from "../src/public-denylist.ts";
import { driverPublicTextCheck } from "../src/public-hygiene-driver.ts";
import {
  inspectCommand,
  registerPublicHygieneGuard,
  resetPublicHygieneRegistrationForTests,
} from "../src/public-hygiene-guard.ts";
import {
  denylistRefusal,
  denylistUnreadableRefusal,
  genericRefusal,
  refusalFor,
  unreadableRefusal,
} from "../src/public-hygiene-refusals.ts";
import { unseenPublishReason } from "../src/public-hygiene-publish-shapes.ts";
import { resolveCommandTarget } from "../src/public-hygiene-target.ts";
import { publicTextRefusal } from "../src/public-hygiene-text.ts";
import { WITHHELD, withoutRule } from "../src/lean-public-words.ts";
import {
  assessTargetVisibility,
  resetVisibilityCacheForTests,
} from "../src/public-hygiene-visibility.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const TERM = "example-private-host";
const HOST = "gitlab.example.test";
const dir = mkdtempSync(path.join(tmpdir(), "hygiene-refusal-wording-"));
const list = path.join(dir, "denylist");
writeFileSync(list, `# synthetic\n${TERM}\n`, "utf8");
const env = { PI_ENSEMBLE_PUBLIC_DENYLIST: list };
const deny = () => {
  resetDenylistCacheForTests();
  return readPublicDenylist(env);
};
const remote = async () => `git@${HOST}:group/project.git`;
const dirty = `deployed on ${TERM}`;
const unknown = {
  visibility: "could-not-check",
  target: { owner: "group", repo: "project", host: HOST },
  deny: deny(),
} as const;
const publicTarget = {
  visibility: "confirmed-public",
  target: { owner: "acme", repo: "widget", host: "github.com" },
  deny: deny(),
} as const;

function unknownWording(reason: string, surface: string, host = HOST): void {
  assert(
    reason.includes("visibility could not be checked"),
    `${surface}: visibility state is named`,
  );
  assert(reason.includes(host), `${surface}: forge host is named`);
  assert(reason.includes(surface), `${surface}: publish surface is named`);
  assert(!reason.includes("public repository"), `${surface}: no false public claim`);
  assert(!reason.includes(TERM), `${surface}: matched term is not repeated`);
  assert(reason.includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0"), `${surface}: escape hatch remains`);
}

await withEnv(env, async () => {
  resetVisibilityCacheForTests();
  const commit = await inspectCommand(`git commit -m "feat: ${dirty}"`, dir, undefined, deny, {
    remoteUrl: remote,
  });
  unknownWording(commit?.reason ?? "", "commit message");
  assert((commit?.reason ?? "").includes("private denylist"), "denylist category is named");

  resetVisibilityCacheForTests();
  const failed = await inspectCommand(`gh pr create --body "${dirty}"`, dir, undefined, deny, {
    remoteUrl: async () => "https://github.com/acme/widget.git",
    visibility: async () => {
      throw new Error("offline");
    },
  });
  unknownWording(failed?.reason ?? "", "body", "github.com");
  assert((failed?.reason ?? "").includes("pull request body"), "the PR surface is distinguished from an issue body");

  resetVisibilityCacheForTests();
  const malformedLookup = await inspectCommand(
    `git commit -m "feat: ${dirty}"`,
    dir,
    undefined,
    deny,
    {
      target: { owner: "acme", repo: "widget", host: "github.com" },
      visibility: async () => undefined as unknown as boolean,
    },
  );
  unknownWording(malformedLookup?.reason ?? "", "commit message", "github.com");

  resetVisibilityCacheForTests();
  const knownPublic = await inspectCommand(`git commit -m "feat: ${dirty}"`, dir, undefined, deny, {
    remoteUrl: async () => "https://github.com/acme/widget.git",
    visibility: async () => false,
  });
  assert(
    (knownPublic?.reason ?? "").includes(
      "Refused: this publish would put private text in a public repository.",
    ),
    "a confirmed-public target keeps the existing wording",
  );

  for (const [command, surface] of [
    [`gh issue comment 1 --body "${dirty}"`, "issue comment"],
    [`gh pr comment 1 --body "${dirty}"`, "pull request comment"],
  ] as const) {
    resetVisibilityCacheForTests();
    const comment = await inspectCommand(command, dir, undefined, deny, { remoteUrl: remote });
    unknownWording(comment?.reason ?? "", surface);
  }
  const sharedCommand = `gh pr comment 1 --body "${dirty}"`;
  const interactiveShared = await inspectCommand(sharedCommand, dir, undefined, deny, {
    remoteUrl: remote,
  });
  const driverShared = await driverPublicTextCheck(
    "pull request comment",
    dirty,
    sharedCommand,
    dir,
    { remoteUrl: remote },
  );
  assert(
    interactiveShared?.reason === driverShared.refusal,
    "the interactive and driver paths render byte-identical wording",
  );

  const flagged = await inspectCommand(
    `gh -R other/proj pr create --body "${dirty}"`,
    dir,
    undefined,
    deny,
    {
      remoteUrl: remote,
    },
  );
  const flaggedReason = flagged?.reason ?? "";
  unknownWording(flaggedReason, "body");
  assert(flaggedReason.includes("other/proj"), "a repository flag names its resolved slug");
  assert(flaggedReason.includes("clone"), "an origin-supplied host is disclosed");
  const longFlag = await inspectCommand(
    `gh --repo=other/proj pr create --body "${dirty}"`,
    dir,
    undefined,
    deny,
    { remoteUrl: remote },
  );
  unknownWording(longFlag?.reason ?? "", "body");
  assert((longFlag?.reason ?? "").includes("other/proj"), "the --repo= spelling names its slug");
  const shortEquals = await inspectCommand(
    `gh -R=other/proj pr create --body "${dirty}"`,
    dir,
    undefined,
    deny,
    { remoteUrl: remote },
  );
  assert(
    (shortEquals?.reason ?? "").includes("other/proj"),
    "the -R= spelling names its resolved slug",
  );
  const deepFlag = await inspectCommand(
    `gh -R group/sub/project pr create --body "${dirty}"`,
    dir,
    undefined,
    deny,
    {
      remoteUrl: async () => "https://github.com/acme/widget.git",
      visibility: async () => false,
    },
  );
  unknownWording(deepFlag?.reason ?? "", "body", "github.com");
  assert(
    (deepFlag?.reason ?? "").includes("group/sub/project"),
    "a nested repository flag is named instead of falling back to origin",
  );
  const wrappedFlag = await inspectCommand(
    `python3 -c "gh --repo=other/proj pr create --body ${dirty}"`,
    dir,
    undefined,
    deny,
    { target: unknown.target },
  );
  unknownWording(wrappedFlag?.reason ?? "", "publish");
  const publicFlag = await inspectCommand(
    `gh -R github.com/other/proj pr create --body "${dirty}"`,
    dir,
    undefined,
    deny,
    {
      remoteUrl: async () => "https://github.com/acme/widget.git",
      visibility: async () => false,
    },
  );
  assert(
    (publicFlag?.reason ?? "").includes("other/proj") &&
      (publicFlag?.reason ?? "").includes("public repository"),
    "a confirmed-public flag target keeps the old sentence and names the resolved slug",
  );

  const glabTarget = await resolveCommandTarget(
    "glab -R group/proj mr note/create --description dirty",
    dir,
    undefined,
    { remoteUrl: remote },
  );
  assert(
    glabTarget !== undefined &&
      "owner" in glabTarget &&
      glabTarget.owner === "group" &&
      glabTarget.repo === "proj",
    "the glab repository-flag spelling resolves to its own slug",
  );
  const nestedGlabTarget = await resolveCommandTarget(
    "glab -R group/sub/project mr note/create --description dirty",
    dir,
    undefined,
    { remoteUrl: remote },
  );
  assert(
    nestedGlabTarget !== undefined &&
      "owner" in nestedGlabTarget &&
      nestedGlabTarget.owner === "group/sub" &&
      nestedGlabTarget.repo === "project",
    "a nested glab namespace remains intact",
  );
  const glabGuard = await inspectCommand(
    "glab mr note/create --description dirty",
    dir,
    undefined,
    deny,
    {
      remoteUrl: remote,
    },
  );
  assert(
    glabGuard === undefined,
    "the tool-call scan remains gh-only; glab is not silently scanned",
  );

  const endpointTarget = await resolveCommandTarget(
    `gh api https://${HOST}/repos/group/project/issues/1/comments -X POST -f body=dirty`,
    dir,
    undefined,
    { remoteUrl: remote },
  );
  assert(
    endpointTarget !== undefined &&
      "owner" in endpointTarget &&
      endpointTarget.owner === "group" &&
      endpointTarget.repo === "project" &&
      endpointTarget.host === HOST,
    "an absolute API endpoint keeps the host named by the endpoint",
  );
  const deepEndpoint = await inspectCommand(
    `gh api repos/group/sub/project/issues/1/comments -X POST -f body="${dirty}"`,
    dir,
    undefined,
    deny,
    {
      remoteUrl: async () => "https://github.com/acme/widget.git",
      visibility: async () => false,
    },
  );
  unknownWording(deepEndpoint?.reason ?? "", "comment", "github.com");
  assert(
    (deepEndpoint?.reason ?? "").includes("group/sub/project"),
    "a deep API repository path is not truncated into a valid public slug",
  );

  const publicDriver = await driverPublicTextCheck(
    "pull request body",
    dirty,
    "gh pr create",
    dir,
    {
      target: { owner: "acme", repo: "widget", host: "github.com" },
      visibility: async () => false,
    },
  );
  assert(
    (publicDriver.refusal ?? "").includes("matched the pull request body"),
    "a confirmed-public driver refusal keeps its original surface wording",
  );
  const driver = await driverPublicTextCheck("issue body", dirty, "gh issue create", dir, {
    exec: async () => ({ stdout: "", stderr: "" }),
    target: unknown.target,
  });
  unknownWording(driver.refusal ?? "", "issue body");
  const resolvedDriver = await driverPublicTextCheck("commit message", dirty, "git commit", dir, {
    remoteUrl: remote,
  });
  unknownWording(resolvedDriver.refusal ?? "", "commit message");
  const mergeForge = createForge(
    {
      forge: "gitlab",
      host: HOST,
      remote: "origin",
      url: `git@${HOST}:group/project.git`,
      source: "config",
    },
    { execFn: async () => ({ stdout: "", stderr: "" }), cwd: dir },
  );
  let mergeError: unknown;
  try {
    await mergeForge.prMerge(1, "a".repeat(40), "squash", dirty);
  } catch (err) {
    mergeError = err;
  }
  assert(mergeError instanceof PublicHygieneError, "a self-hosted merge subject is refused");
  unknownWording(
    mergeError instanceof Error ? mergeError.message : "",
    "merge commit subject",
  );

  const shared = publicTextRefusal("comment", dirty, deny(), unknown);
  unknownWording(shared ?? "", "comment");
  unknownWording(publicTextRefusal("comment", dirty, unknown) ?? "", "comment");
  assert(
    withoutRule(shared ?? "") === WITHHELD,
    "the lean channel still replaces a refusal with WITHHELD",
  );
  const otherList = path.join(dir, "other-denylist");
  writeFileSync(otherList, "another-private-term\n", "utf8");
  await withEnv({ PI_ENSEMBLE_PUBLIC_DENYLIST: otherList }, async () => {
    const contextual = publicTextRefusal("comment", dirty, { ...unknown, deny: deny() });
    assert(
      contextual !== undefined && !contextual.includes(TERM),
      "a context-supplied denylist is used for the text check",
    );
  });
  const targetLeak = denylistRefusal(
    { location: "body", line: 2 },
    { ...unknown, target: { ...unknown.target, owner: TERM } },
  );
  assert(!targetLeak.includes(TERM), "target metadata never repeats a matched term either");

  // The registered interactive hook is the same builder, not a separate wording path.
  resetPublicHygieneRegistrationForTests();
  const handlers: ((event: unknown, ctx: unknown) => Promise<unknown>)[] = [];
  const pi = {
    on(event: string, fn: (event: unknown, ctx: unknown) => Promise<unknown>) {
      if (event === "tool_call") handlers.push(fn);
    },
  } as unknown as ExtensionAPI;
  registerPublicHygieneGuard(pi, { readDenylist: deny, remoteUrl: remote });
  const hooked = (await handlers[0]?.(
    { toolName: "bash", input: { command: `git commit -m "feat: ${dirty}"` } },
    {},
  )) as { block?: boolean; reason?: string } | undefined;
  assert(hooked?.block === true, "the registered hook refuses the self-hosted commit");
  unknownWording(hooked?.reason ?? "", "commit message");
});

await withEnv({ PI_ENSEMBLE_PUBLIC_DENYLIST: dir }, async () => {
  resetVisibilityCacheForTests();
  const unreadable = await inspectCommand(
    `git commit -m "feat: ${dirty}"`,
    dir,
    undefined,
    () =>
      readPublicDenylist({ PI_ENSEMBLE_PUBLIC_DENYLIST: dir }),
    { remoteUrl: remote },
  );
  unknownWording(unreadable?.reason ?? "", "commit message");

  const publicTargetOption = { owner: "acme", repo: "widget", host: "github.com" };
  const publicUnreadable = await inspectCommand(
    `git commit -m "feat: ${dirty}"`,
    dir,
    undefined,
    () => readPublicDenylist({ PI_ENSEMBLE_PUBLIC_DENYLIST: dir }),
    { target: publicTargetOption, visibility: async () => false },
  );
  assert(
    (publicUnreadable?.reason ?? "").startsWith(
      "Refused: the private denylist could not be checked",
    ) &&
      !(publicUnreadable?.reason ?? "").includes("visibility could not be checked"),
    "a confirmed-public unreadable-denylist refusal keeps its existing wording",
  );

  const publicUnseen = await inspectCommand(
    `python3 -c "gh pr comment 1 --body ${dirty}"`,
    dir,
    undefined,
    deny,
    { target: publicTargetOption, visibility: async () => false },
  );
  assert(
    (publicUnseen?.reason ?? "").startsWith("Refused: this command looks like a publish") &&
      !(publicUnseen?.reason ?? "").includes("visibility could not be checked"),
    "a confirmed-public unseen-publish refusal keeps its existing wording",
  );
});

// The three unknown-state triggers are distinct: a non-GitHub host, a slug
// GitHub does not serve, and a lookup that cannot finish.
{
  resetVisibilityCacheForTests();
  const malformed = await assessTargetVisibility(
    { owner: "group/sub", repo: "project", host: "github.com" },
    { lookup: async () => true },
  );
  assert(malformed.state === "could-not-check", "a malformed GitHub slug is could-not-check");
  resetVisibilityCacheForTests();
  const timedOut = await assessTargetVisibility(
    { owner: "acme", repo: "widget", host: "github.com" },
    { lookup: () => new Promise<boolean>(() => undefined), timeoutMs: 1 },
  );
  assert(timedOut.state === "could-not-check", "a timed-out lookup is could-not-check");
  resetVisibilityCacheForTests();
  const confirmed = await assessTargetVisibility(
    { owner: "acme", repo: "widget", host: "github.com" },
    { lookup: async () => false },
  );
  assert(confirmed.state === "confirmed-public", "an obtained false answer is confirmed-public");
}

// Every refusal arm uses the same target-aware builder, including arms that do
// not have a denylist line to cite.
unknownWording(
  denylistRefusal({ location: "pull request text", line: 2 }, unknown),
  "pull request text",
);
unknownWording(genericRefusal("merge request text", "private-ipv4", unknown), "merge request text");
assert(
  genericCategoryOf("10.1.2.3") === "private-ipv4",
  "the generic classifier remains the category source",
);
unknownWording(unreadableRefusal("issue text", "could not be read", "", unknown), "issue text");
unknownWording(unreadableRefusal("issue text", "could not be read", unknown), "issue text");
unknownWording(
  refusalFor({ location: "body", reason: "could not be read" }, undefined, undefined, unknown) ?? "",
  "body",
);
unknownWording(denylistUnreadableRefusal("EACCES", unknown, "issue text"), "issue text");
unknownWording(unseenPublishReason(unknown), "publish");
assert(
  withoutRule(unseenPublishReason(unknown)) === WITHHELD,
  "the lean channel also strips the unseen-publish refusal",
);
unknownWording(
  refusalFor(
    { location: "push", reason: "could not be read" },
    undefined,
    undefined,
    "push",
    unknown,
  ) ?? "",
  "push",
);
const confirmed = denylistRefusal({ location: "body", line: 2 }, publicTarget);
assert(
  confirmed.startsWith("Refused: this publish would put private text in a public repository."),
  "public constructor wording stays stable",
);

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
