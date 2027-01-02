#!/usr/bin/env bun
/** Refusal context: visibility uncertainty, match category, surface and resolved target. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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
import { unseenPublishReason } from "../src/public-hygiene-publish-shapes.ts";
import { refusalFor, sanitizeRefusalContext } from "../src/public-hygiene-refusals.ts";
import { resolveCommandTarget } from "../src/public-hygiene-target.ts";
import { publicTextDiagnostic, publicTextRefusal } from "../src/public-hygiene-text.ts";
import {
  resetVisibilityCacheForTests,
  visibilityForTarget,
} from "../src/public-hygiene-visibility.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const TERM = "example-private-host";
const dir = mkdtempSync(path.join(tmpdir(), "hygiene-refusal-context-"));
const denylist = path.join(dir, "denylist");
writeFileSync(denylist, `${TERM}\n`, "utf8");
const env = { PI_ENSEMBLE_PUBLIC_DENYLIST: denylist };
const deny = () => {
  resetDenylistCacheForTests();
  return readPublicDenylist(env);
};
const gitlab = "https://gitlab.example/group/project.git";
const github = "https://github.com/acme/widget.git";
const dirty = (text = TERM) => `deployed on ${text}`;

async function guard(
  command: string,
  targetUrl = gitlab,
  visibility?: (t: never) => Promise<boolean>,
) {
  resetVisibilityCacheForTests();
  return inspectCommand(command, dir, undefined, deny, {
    remoteUrl: async () => targetUrl,
    visibility,
  });
}

try {
  await withEnv(env, async () => {
    // A non-GitHub target is checked, but its visibility is not claimed to be public.
    const unknown = await guard(`git commit -m "${dirty()}"`);
    assert(unknown !== undefined, "a denylisted commit on a self-hosted forge is refused");
    const unknownText = unknown?.reason ?? "";
    assert(unknownText.includes("visibility could not be checked"), "unknown visibility is named");
    assert(unknownText.includes("gitlab.example"), "the forge host is named");
    assert(unknownText.includes("commit message"), "the publish surface is named");
    assert(unknownText.includes("denylist"), "the denylist match is named");
    assert(!unknownText.includes("public repository"), "unknown visibility is not called public");
    assert(!unknownText.includes(TERM), "the matched term is not printed");

    // A confirmed-public GitHub target keeps the original sentence byte for byte.
    const publicDecision = await guard(`git commit -m "${dirty()}"`, github, async () => false);
    assert(
      publicDecision?.reason.startsWith(
        "Refused: this publish would put private text in a public repository.",
      ),
      "confirmed-public keeps the existing refusal header",
    );

    // A failed GitHub lookup is unknown too, rather than a positive public answer.
    const failed = await guard(`git commit -m "${dirty()}"`, github, async () => {
      throw new Error("offline");
    });
    assert(failed?.reason.includes("visibility could not be checked"), "failed lookup is unknown");
    assert(failed?.reason.includes("github.com"), "a failed lookup still names its host");
    assert(!failed?.reason.includes("public repository"), "failed lookup is not called public");

    // The repository flag supplies the slug; the refusal discloses that its host
    // came from the clone's origin instead of silently treating it as github.com.
    const flagged = await guard(`gh -R other/proj pr create --body "${dirty()}"`);
    assert(flagged?.reason.includes("other/proj"), "the flag-named slug is named");
    assert(flagged?.reason.includes("gitlab.example"), "the resolved host is named");
    assert(flagged?.reason.includes("origin"), "the origin host source is disclosed");
    assert(flagged?.reason.includes("body"), "the PR body surface is named");

    // An origin host is only a disclosed fallback for a flag-named slug. It
    // must not turn an unnamed target into a confirmed-public (or private)
    // answer: the command may name another forge entirely.
    const flaggedUnknown = await guard(
      `gh -R other/proj pr create --body "${dirty()}"`,
      github,
      async () => true,
    );
    assert(
      flaggedUnknown !== undefined,
      "an origin host cannot exempt a flag-named target from the text check",
    );
    assert(
      flaggedUnknown?.reason.includes("visibility could not be checked"),
      "a flag-named target with an inferred host has unknown visibility",
    );
    assert(
      !flaggedUnknown?.reason.includes("public repository"),
      "an inferred origin host is not called the target's public visibility",
    );
    const sameFlaggedPrivate = await guard(
      `gh -R acme/widget pr create --body "${dirty()}"`,
      github,
      async () => true,
    );
    assert(
      sameFlaggedPrivate === undefined,
      "a flag naming the origin's own private GitHub repository keeps its exemption",
    );
    const unresolvedFlag = await inspectCommand(
      `gh -R other/proj pr create --body "${dirty()}"`,
      dir,
      undefined,
      deny,
      {
        remoteUrl: async () => {
          throw new Error("origin unavailable");
        },
        visibility: async () => true,
      },
    );
    assert(
      unresolvedFlag !== undefined &&
        unresolvedFlag.reason.includes("visibility could not be checked") &&
        unresolvedFlag.reason.includes("other/proj") &&
        !unresolvedFlag.reason.includes("public repository"),
      "a failed origin read cannot exempt a flag-named target",
    );

    // A scripted git executor must not become the gh visibility transport.
    resetPublicHygieneRegistrationForTests();
    const handlers: ((event: unknown, ctx: unknown) => Promise<unknown>)[] = [];
    const pi = {
      on(event: string, fn: (event: unknown, ctx: unknown) => Promise<unknown>) {
        if (event === "tool_call") handlers.push(fn);
      },
    } as unknown as ExtensionAPI;
    registerPublicHygieneGuard(pi, {
      execFn: (async () => ({ stdout: "true", stderr: "" })) as ExecFn,
      remoteUrl: async () => github,
      readDenylist: deny,
    });
    const separated = (await handlers[0]?.(
      { toolName: "bash", input: { command: `gh pr create --body "${dirty()}"` } },
      {},
    )) as { block?: boolean; reason?: string } | undefined;
    assert(separated?.block === true, "a git executor cannot answer gh visibility as private");
    assert(
      separated?.reason.includes("visibility could not be checked"),
      "without a visibility executor the refusal is unknown, not a private exemption",
    );
    resetPublicHygieneRegistrationForTests();

    // Naming a target must not become a side channel for the matched term.
    const targetLeak = await inspectCommand(
      `gh pr create --body "${dirty()}"`,
      dir,
      undefined,
      deny,
      {
        target: { owner: "other", repo: TERM, host: "gitlab.example" },
        visibility: async () => false,
      },
    );
    assert(!targetLeak?.reason.includes(TERM), "a matching target name is withheld");
    assert(targetLeak?.reason.includes("withheld"), "the target withholding is explained");
    const safeResolution = sanitizeRefusalContext(
      { visibility: "could-not-check", resolution: `the ${TERM} remote URL could not be read` },
      deny(),
    );
    assert(!safeResolution.resolution?.includes(TERM), "an unresolved remote name is withheld too");

    // The same target and label produce the same builder output through the
    // interactive guard and the driver's in-process publish seam.
    const target = { owner: "other", repo: "proj", host: "gitlab.example" };
    const viaGuard = await inspectCommand(
      `gh pr create --body "${dirty()}"`,
      dir,
      undefined,
      deny,
      { target, visibility: async () => false },
    );
    const viaDriver = await driverPublicTextCheck("body", dirty(), "gh pr create", dir, {
      exec: (async () => ({ stdout: "", stderr: "" })) as ExecFn,
      target,
      visibility: async () => false,
    });
    assert(viaGuard?.reason !== undefined && viaDriver.refusal !== undefined, "both paths refuse");
    assert(viaGuard.reason === viaDriver.refusal, "guard and driver share refusal wording");
    const viaRemote = await driverPublicTextCheck("commit message", dirty(), "git commit", dir, {
      exec: (async () => ({ stdout: "", stderr: "" })) as ExecFn,
      remoteUrl: async () => gitlab,
    });
    assert(viaRemote.refusal?.includes("group/project"), "driver names the origin-resolved slug");
    assert(viaRemote.refusal?.includes("gitlab.example"), "driver names the origin-resolved host");
    const direct = publicTextRefusal(
      "body",
      dirty(),
      deny(),
      "could-not-check",
      "other/proj on gitlab.example",
    );
    assert(
      direct?.includes("other/proj on gitlab.example"),
      "the shared builder accepts a target name",
    );

    // The generic arm carries the same unknown-visibility context and keeps
    // the category paraphrased rather than printing the matched value.
    const generic = await guard(`git commit -m "server 100.64.0.9"`);
    assert(generic?.reason.includes("visibility could not be checked"), "generic arm is unknown");
    assert(generic?.reason.includes("private network address"), "generic category is named");
    assert(genericCategoryOf("server 100.64.0.9") === "private-ipv4", "category classifier agrees");
    assert(!generic?.reason.includes("public repository"), "generic arm is not called public");
    const genericDiagnostic = publicTextDiagnostic("commit message", "server 100.64.0.9", deny());
    assert(
      genericDiagnostic?.match === "private network address" &&
        !genericDiagnostic.match.includes("private-ipv4"),
      "diagnostics use the paraphrased category, not the internal enum",
    );

    for (const surface of [
      "comment",
      "pull request body",
      "merge request body",
      "issue body",
      "commit message",
      "push",
    ]) {
      const reason = publicTextRefusal(surface, dirty(), deny(), {
        visibility: "could-not-check",
        target: { owner: "group", repo: "project", host: "gitlab.example" },
      });
      assert(
        reason?.includes(surface) &&
          reason.includes("visibility could not be checked") &&
          !reason.includes(TERM),
        `${surface}: the shared builder names the surface without leaking the term`,
      );
    }

    // Self-owned refusals (push range/source failures) must not bypass the
    // visibility context merely because their remedy owns the whole sentence.
    const selfOwned = refusalFor(
      {
        location: "push",
        reason: "Refused: this publish could not be checked, and an unchecked publish is not a clean one.",
        selfRefusal: true,
      },
      undefined,
      undefined,
      "push",
      {
        visibility: "could-not-check",
        target: { owner: "group", repo: "project", host: "gitlab.example" },
      },
    );
    assert(
      selfOwned?.includes("visibility could not be checked") &&
        selfOwned.includes("gitlab.example"),
      "self-owned refusals carry the same visibility and target context",
    );

    // Every visibility failure trigger has a state row, including a slug that
    // github.com does not serve and a malformed lookup response.
    resetVisibilityCacheForTests();
    const malformed = await visibilityForTarget(
      { owner: "acme/corp", repo: "widget", host: "github.com" },
      { lookup: async () => true },
    );
    assert(
      malformed.state === "could-not-check" && !malformed.isPrivate,
      "malformed slug is unknown",
    );
    resetVisibilityCacheForTests();
    const invalid = await visibilityForTarget(
      { owner: "acme", repo: "widget", host: "github.com" },
      { exec: (async () => ({ stdout: "usage banner", stderr: "" })) as ExecFn },
    );
    assert(invalid.state === "could-not-check", "malformed lookup response is unknown");
    resetVisibilityCacheForTests();
    const confirmed = await visibilityForTarget(
      { owner: "acme", repo: "widget", host: "github.com" },
      { lookup: async () => false },
    );
    assert(confirmed.state === "confirmed-public", "an explicit false confirms public");
    resetVisibilityCacheForTests();
    const overridden = await visibilityForTarget(
      {
        owner: "other",
        repo: "proj",
        host: "gitlab.example",
        source: "flag",
        hostSource: "origin",
      },
      {
        host: "github.com",
        lookup: async (target) => {
          assert(target.host === "github.com", "the lookup receives the effective host");
          return false;
        },
      },
    );
    assert(
      overridden.state === "confirmed-public",
      "an explicitly supplied host overrides the inferred-origin fallback",
    );

    // The early unreadable-denylist and unseen-publish arms use the same
    // context instead of falling back to the old public-repository sentence.
    const missing = dir;
    const unreadable = await inspectCommand(
      `git commit -m "${dirty()}"`,
      dir,
      undefined,
      () => readPublicDenylist({ PI_ENSEMBLE_PUBLIC_DENYLIST: missing }),
      { remoteUrl: async () => gitlab },
    );
    assert(unreadable?.reason.includes("gitlab.example"), "unreadable arm names the host");
    assert(
      unreadable?.reason.includes("visibility could not be checked"),
      "unreadable arm is unknown",
    );
    const unseen = await inspectCommand(
      `python3 -c "gh pr comment 3 --body '${dirty()}'"`,
      dir,
      undefined,
      deny,
      {
        remoteUrl: async () => gitlab,
        target: { owner: "group", repo: "project", host: "gitlab.example" },
      },
    );
    assert(unseen?.reason.includes("gitlab.example"), "unseen arm names the host");
    assert(unseen?.reason.includes("visibility could not be checked"), "unseen arm is unknown");
    assert(!unseen?.reason.includes("public repository"), "unseen arm is not called public");
    assert(
      unseenPublishReason().includes("could not see"),
      "known-header unseen wording remains available",
    );

    // glab is deliberately outside the tool_call publish scanner. Keep that
    // boundary visible rather than implying this row exercises a glab refusal.
    const glab = await guard(`glab -R group/proj mr note --body "${dirty()}"`);
    assert(glab === undefined, "glab remains outside the gh-only tool_call scan");
    const glabTarget = await resolveCommandTarget("glab -R group/proj mr note", dir, undefined, {
      remoteUrl: async () => gitlab,
    });
    assert(!("owner" in glabTarget), "the gh-only resolver does not invent a glab target");
  });
  const troubleshooting = readFileSync(
    path.join(import.meta.dirname, "../../docs/troubleshooting.md"),
    "utf8",
  );
  assert(
    troubleshooting.includes("the target's visibility could not be checked") &&
      troubleshooting.includes("host was taken from the clone's origin"),
    "operator docs describe unknown visibility and origin-host disclosure",
  );
  for (const needle of [
    "public-hygiene-guard.ts",
    "forge-tehas.ts",
    "lean-derive-publish.ts",
    "lean-report.ts",
    "lens-review-residuals.ts",
    "Classic-only",
    "glab",
  ]) {
    assert(troubleshooting.includes(needle), `operator docs name the guard path ${needle}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

process.exit(exit);
