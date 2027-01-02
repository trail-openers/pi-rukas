#!/usr/bin/env bun
/** Adversarial rows for refusal context, target naming and diagnostic leaks. */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { publicTextWithheldTrace } from "../src/lean-derive-publish.ts";
import {
  type DenylistRead,
  parseDenylist,
  readPublicDenylist,
  resetDenylistCacheForTests,
} from "../src/public-denylist.ts";
import { PublicHygieneError } from "../src/public-hygiene-config.ts";
import { driverPublicTextCheck } from "../src/public-hygiene-driver.ts";
import { inspectCommand } from "../src/public-hygiene-guard.ts";
import {
  refusalFor,
  refusalTargetName,
  sanitizeRefusalContext,
} from "../src/public-hygiene-refusals.ts";
import { publicTextDiagnostic, publicTextRefusal } from "../src/public-hygiene-text.ts";
import {
  resetVisibilityCacheForTests,
  visibilityForTarget,
} from "../src/public-hygiene-visibility.ts";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const TERM = "example-private-host";
const dir = mkdtempSync(path.join(tmpdir(), "hygiene-refusal-safety-"));
const denylist = path.join(dir, "denylist");
writeFileSync(denylist, `${TERM}\n`, "utf8");
const env = { PI_ENSEMBLE_PUBLIC_DENYLIST: denylist };
const deny = (): DenylistRead => {
  resetDenylistCacheForTests();
  return readPublicDenylist(env);
};
const unreadable: DenylistRead = { state: "unreadable", reason: "EACCES" };
const gitlab = "https://gitlab.example/group/project.git";
const github = "https://github.com/acme/widget.git";
const dirty = `deployed on ${TERM}`;
const target = {
  owner: "group",
  repo: "project",
  host: "gitlab.example",
  source: "flag",
  hostSource: "origin",
} as const;

try {
  await withEnv(env, async () => {
    // Resolver text is never a rendering input, even when the denylist is
    // unreadable and the built-in generic matcher is the only available check.
    const rawResolution = "the https://10.0.0.1 remote URL is not a repository URL";
    const safe = sanitizeRefusalContext(
      { visibility: "could-not-check", resolution: rawResolution },
      unreadable,
    );
    assert(
      !safe.resolution?.includes("10.0.0.1"),
      "an unreadable denylist cannot expose a resolver URL",
    );
    assert(
      !refusalTargetName({ visibility: "could-not-check", resolution: rawResolution }).includes(
        "10.0.0.1",
      ),
      "the unresolved-target renderer uses a fixed safe reason",
    );
    const malformed = await inspectCommand(
      `git commit -m "${dirty}"`,
      dir,
      undefined,
      () => unreadable,
      {
        remoteUrl: async () => "https://10.0.0.1",
      },
    );
    assert(
      malformed?.reason.includes("visibility could not be checked"),
      "the malformed target is unknown",
    );
    assert(!malformed?.reason.includes("10.0.0.1"), "the malformed target is not printed");
    const unreadableRefusal = publicTextRefusal("commit message", dirty, unreadable, {
      visibility: "could-not-check",
      resolution: rawResolution,
    });
    assert(
      !unreadableRefusal?.includes("https://"),
      "the shared builder does not render raw resolution text",
    );

    // A repository named by an endpoint or an attached short flag is the
    // target, not the clone's origin. An inferred origin cannot exempt either.
    writeFileSync(path.join(dir, "api-input.txt"), dirty, "utf8");
    resetVisibilityCacheForTests();
    const api = await inspectCommand(
      "gh api repos/other/proj/issues --input=api-input.txt",
      dir,
      undefined,
      deny,
      { remoteUrl: async () => github, visibility: async () => true },
    );
    assert(api?.reason.includes("other/proj"), "the API endpoint repository is named");
    assert(
      api?.reason.includes("visibility could not be checked"),
      "the endpoint does not inherit the origin's visibility",
    );
    resetVisibilityCacheForTests();
    const attached = await inspectCommand(
      `gh -R=other/proj pr create --body "${dirty}"`,
      dir,
      undefined,
      deny,
      { remoteUrl: async () => github, visibility: async () => true },
    );
    assert(attached?.reason.includes("other/proj"), "the -R= repository is named");
    assert(
      attached?.reason.includes("visibility could not be checked"),
      "the attached flag does not inherit the origin's visibility",
    );

    // An unreadable list cannot judge a repository slug. Keep the safe host,
    // but do not render the slug it could not check.
    const secret = "secret-project";
    const unreadableTarget = await inspectCommand(
      'gh issue comment 1 --body "hello"',
      dir,
      undefined,
      () => unreadable,
      { remoteUrl: async () => `https://gitlab.example/group/${secret}.git` },
    );
    assert(unreadableTarget !== undefined, "an unreadable denylist refuses the publish");
    assert(!unreadableTarget.reason.includes(secret), "the unreadable target slug is withheld");
    assert(unreadableTarget.reason.includes("gitlab.example"), "the safe host remains useful");

    // Provenance is target text too: a denylist term such as "origin" must not
    // leak through the words describing where the target came from.
    const originDeny = { state: "ok", entries: parseDenylist("origin\n") } as const;
    const origin = await inspectCommand(
      'gh issue comment 1 --body "origin"',
      dir,
      undefined,
      () => originDeny,
      { remoteUrl: async () => gitlab },
    );
    assert(origin !== undefined, "the dirty issue comment is refused");
    assert(!origin.reason.includes("origin"), "target provenance does not print the matched term");

    // An unseen GitHub publish uses the actual lookup: confirmed public keeps
    // the legacy wording, while a failed lookup discloses unknown visibility.
    const unseenCommand = "gh api https://github.com/repos/acme/widget/user -F foo=bar";
    resetVisibilityCacheForTests();
    const unseenPublic = await inspectCommand(unseenCommand, dir, undefined, deny, {
      remoteUrl: async () => github,
      visibility: async () => false,
    });
    assert(
      unseenPublic?.reason.startsWith("Refused: this command looks like a publish"),
      "a confirmed-public unseen publish keeps its existing wording",
    );
    resetVisibilityCacheForTests();
    const unseenFailed = await inspectCommand(unseenCommand, dir, undefined, deny, {
      remoteUrl: async () => github,
      visibility: async () => {
        throw new Error("offline");
      },
    });
    assert(
      unseenFailed?.reason.includes("visibility could not be checked"),
      "a failed unseen lookup is unknown",
    );
    assert(unseenFailed?.reason.includes("github.com"), "the failed unseen lookup names its host");
    assert(
      !unseenFailed?.reason.includes("public repository"),
      "a failed unseen lookup is not called public",
    );

    // Self-owned push refusals retain both the push surface and the git read.
    const selfOwned = refusalFor(
      {
        location: "push",
        reason:
          "Refused: this publish could not be checked, and an unchecked publish is not a clean one.\nthe `git remote` listing could not be listed: output overflowed",
        selfRefusal: true,
      },
      undefined,
      undefined,
      "push",
      { visibility: "could-not-check", target },
    );
    assert(selfOwned?.includes("Publish surface: push."), "the self-owned refusal names push");
    assert(selfOwned?.includes("git remote"), "the self-owned refusal retains the failing read");
    assert(
      selfOwned?.includes("visibility could not be checked"),
      "the self-owned refusal keeps unknown visibility",
    );
    const exactHeader = refusalFor(
      {
        location: "push",
        reason:
          "Refused: this publish could not be checked, and an unchecked publish is not a clean one.",
        selfRefusal: true,
      },
      undefined,
      undefined,
      "push",
      { visibility: "could-not-check", target },
    );
    assert(
      exactHeader?.includes("Publish surface: push."),
      "an exact legacy header cannot erase the push surface",
    );
    assert(
      exactHeader?.includes("could not be checked"),
      "the exact legacy reason is not discarded",
    );

    // The glab spelling is covered at the in-process adapter seam, not by
    // widening the gh-only interactive scanner.
    const glab = await driverPublicTextCheck(
      "merge request body",
      dirty,
      "glab -R group/proj mr note",
      dir,
      {
        target: {
          owner: "group",
          repo: "proj",
          host: "gitlab.example",
          source: "flag",
          hostSource: "origin",
        },
        exec: (async () => ({ stdout: "", stderr: "" })) as ExecFn,
      },
    );
    assert(
      glab.refusal?.includes("group/proj"),
      "the glab adapter refusal names its resolved slug",
    );
    assert(
      glab.refusal?.includes("host taken from the clone's origin"),
      "the glab refusal discloses origin provenance",
    );
    assert(
      !glab.refusal?.includes("public repository"),
      "the glab adapter refusal does not claim public visibility",
    );
    const bareGlab = await inspectCommand(
      `glab -R group/proj mr note --body "${dirty}"`,
      dir,
      undefined,
      deny,
      {
        remoteUrl: async () => gitlab,
      },
    );
    assert(bareGlab === undefined, "bare glab remains outside the interactive gh-only scanner");

    // Visibility traces use a fixed target label, never the repository slug.
    const written: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
      written.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      resetVisibilityCacheForTests();
      await visibilityForTarget(
        { owner: "other", repo: TERM, host: "github.com" },
        {
          lookup: async () => {
            throw new Error("offline");
          },
        },
      );
    } finally {
      process.stderr.write = realWrite;
    }
    const visibilityTrace = written.join("");
    assert(
      !visibilityTrace.includes(TERM),
      "the visibility trace does not print a denylisted slug",
    );
    assert(
      visibilityTrace.includes("repository target"),
      "the visibility trace still explains the decision",
    );

    // Judge the exact host/owner/repo rendering, including anchored path entries.
    const anchoredDeny: DenylistRead = {
      state: "ok",
      entries: parseDenylist("regex:^private$\n"),
    };
    const anchoredText = "private";
    const anchoredContext = {
      visibility: "could-not-check",
      target: { host: "gitlab.example", owner: "private", repo: "proj" },
    } as const;
    const diagnostic = publicTextDiagnostic(
      "issue comment",
      anchoredText,
      anchoredDeny,
      anchoredContext,
    );
    assert(
      diagnostic?.targetName?.includes("withheld"),
      "the diagnostic withholds an anchored private target",
    );
    const anchoredRefusal = publicTextRefusal(
      "issue comment",
      anchoredText,
      anchoredDeny,
      anchoredContext,
    );
    const diagnosticTrace = publicTextWithheldTrace(
      new PublicHygieneError(anchoredRefusal ?? "Refused: safe", diagnostic),
    );
    assert(
      !diagnosticTrace.includes("gitlab.example/private"),
      "the lean diagnostic does not render the private target",
    );
  });

  const troubleshooting = readFileSync(
    path.join(import.meta.dirname, "../../docs/troubleshooting.md"),
    "utf8",
  );
  const sourceRoot = path.join(import.meta.dirname, "../src");
  const leanFiles = readdirSync(sourceRoot, { recursive: true })
    .map(String)
    .filter(
      (file) => file.endsWith(".ts") && (file.startsWith("lean/") || file.startsWith("lean-")),
    );
  for (const file of leanFiles) {
    const source = readFileSync(path.join(sourceRoot, file), "utf8");
    if (/\.checkPublicText\(|\bforgePublishCheck\(/.test(source)) {
      assert(
        troubleshooting.includes(path.basename(file)),
        `the docs inventory names direct lean path ${file}`,
      );
    }
  }
  for (const needle of [
    "lean/publish.ts",
    "lean/io.ts",
    "lean-derive-publish.ts",
    "lean-report.ts",
  ]) {
    assert(troubleshooting.includes(needle), `the docs inventory names ${needle}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

process.exit(exit);
