#!/usr/bin/env bun
/** Refusal context: an unknown forge is not a claim that the target is public. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createForge } from "../src/forge.ts";
import { WITHHELD } from "../src/lean-public-words.ts";
import { forgeDecline } from "../src/lean-report.ts";
import { setLeanCommentPoster } from "../src/lean/io.ts";
import { readPublicDenylist, resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { PublicHygieneError } from "../src/public-hygiene-config.ts";
import { driverPublicTextCheck } from "../src/public-hygiene-driver.ts";
import {
  inspectCommand,
  registerPublicHygieneGuard,
  resetPublicHygieneRegistrationForTests,
} from "../src/public-hygiene-guard.ts";
import {
  type RepoTarget,
  resetVisibilityCacheForTests,
  visibilityState,
} from "../src/public-hygiene-visibility.ts";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const TERM = "example-private-host";
const HOST = "gitlab.example.test";
const dir = mkdtempSync(path.join(tmpdir(), "hygiene-refusal-context-"));
const list = path.join(dir, "denylist");
writeFileSync(list, `# synthetic\n${TERM}\n`, "utf8");
const env = { PI_ENSEMBLE_PUBLIC_DENYLIST: list };
const remote = (url: string) => async (): Promise<string> => url;
const github = "https://github.com/acme/widget.git";
const gitlab = `https://${HOST}/group/project.git`;

function deny() {
  resetDenylistCacheForTests();
  return readPublicDenylist(env);
}

async function guard(
  command: string,
  url: string,
  visibility?: (t: RepoTarget) => Promise<boolean>,
) {
  resetVisibilityCacheForTests();
  return inspectCommand(command, dir, undefined, deny, {
    remoteUrl: remote(url),
    visibility,
    pushVerb: "push",
  });
}

try {
  await withEnv(env, async () => {
    const unknown = await guard(`git commit -m "deploy ${TERM}"`, gitlab);
    const reason = unknown?.reason ?? "";
    assert(reason.includes("visibility could not be checked"), "unknown visibility is stated");
    assert(
      reason.includes(HOST) && reason.includes("group/project"),
      "the resolved target is named",
    );
    assert(
      reason.includes("commit message") && reason.includes("denylist line 2"),
      "surface and category are named",
    );
    assert(
      !reason.includes("public repository") && !reason.includes(TERM),
      "no false public claim or matched term",
    );

    const termInHost = await guard(
      `git commit -m "deploy ${TERM}"`,
      `https://${TERM}/group/project.git`,
    );
    assert(
      !termInHost?.reason.includes(TERM),
      "target naming never prints a matched term from the forge host",
    );

    const handlers: ((event: unknown, ctx: unknown) => Promise<unknown>)[] = [];
    const pi = {
      on(event: string, handler: (event: unknown, ctx: unknown) => Promise<unknown>) {
        if (event === "tool_call") handlers.push(handler);
      },
    } as never;
    resetPublicHygieneRegistrationForTests();
    registerPublicHygieneGuard(pi, {
      readDenylist: deny,
      remoteUrl: async () => gitlab,
      visibility: async () => false,
    });
    const hooked = (await handlers[0]?.(
      { toolName: "bash", input: { command: `git commit -m "deploy ${TERM}"` } },
      {},
    )) as { block?: boolean; reason?: string } | undefined;
    assert(
      hooked?.block === true &&
        hooked.reason.includes(HOST) &&
        hooked.reason.includes("visibility could not be checked") &&
        !hooked.reason.includes("public repository"),
      "the registered interactive guard refuses the self-hosted commit with the same wording",
    );
    resetPublicHygieneRegistrationForTests();

    const invalidHandlers: ((event: unknown, ctx: unknown) => Promise<unknown>)[] = [];
    const invalidPi = {
      on(event: string, handler: (event: unknown, ctx: unknown) => Promise<unknown>) {
        if (event === "tool_call") invalidHandlers.push(handler);
      },
    } as never;
    registerPublicHygieneGuard(invalidPi, {
      readDenylist: deny,
      remoteUrl: remote(github),
      visibilityExecFn: async () => ({ stdout: "not a boolean", stderr: "" }),
    });
    const invalidHooked = (await invalidHandlers[0]?.(
      { toolName: "bash", input: { command: `git commit -m "deploy ${TERM}"` } },
      {},
    )) as { block?: boolean; reason?: string } | undefined;
    assert(
      invalidHooked?.block === true &&
        invalidHooked.reason.includes("visibility could not be checked") &&
        !invalidHooked.reason.includes("public repository"),
      "a malformed default visibility reply stays unknown through the registered guard",
    );
    resetPublicHygieneRegistrationForTests();

    const publicReason =
      (await guard(`git commit -m "deploy ${TERM}"`, github, async () => false))?.reason ?? "";
    assert(
      publicReason.startsWith(
        "Refused: this publish would put private text in a public repository.",
      ),
      "a confirmed-public GitHub target keeps the existing wording",
    );

    const failed = await guard(`git commit -m "deploy ${TERM}"`, github, async () => {
      throw new Error("offline");
    });
    assert(
      failed?.reason.includes("visibility could not be checked") &&
        failed.reason.includes("github.com"),
      "a failed GitHub lookup is unknown, not confirmed public",
    );

    const invalidLookup = await guard(
      `git commit -m "deploy ${TERM}"`,
      github,
      async () => undefined as unknown as boolean,
    );
    assert(
      invalidLookup?.reason.includes("visibility could not be checked") &&
        !invalidLookup.reason.includes("public repository"),
      "a non-boolean visibility answer is unknown, not confirmed public",
    );

    resetVisibilityCacheForTests();
    const visibilityCwds: (string | undefined)[] = [];
    const driverExec: ExecFn = async (cmd, opts) => {
      visibilityCwds.push(opts?.cwd);
      return cmd === "git"
        ? { stdout: github, stderr: "" }
        : { stdout: "not a boolean", stderr: "" };
    };
    const driver = await driverPublicTextCheck(
      "issue comment",
      `deploy ${TERM}`,
      "gh issue comment",
      dir,
      { exec: driverExec },
    );
    assert(
      driver.refusal?.includes("visibility could not be checked") &&
        driver.refusal.includes("github.com") &&
        !driver.refusal.includes(TERM),
      "the driver keeps an invalid visibility reply unknown",
    );
    assert(
      visibilityCwds.length >= 2 && visibilityCwds.every((cwd) => cwd === dir),
      "target and visibility reads use the driver's repository cwd",
    );

    const deepRemote = await guard(
      `git commit -m "deploy ${TERM}"`,
      "https://github.com/acme/corp/widget.git",
      async () => true,
    );
    assert(
      deepRemote?.reason.includes("visibility could not be checked") &&
        deepRemote.reason.includes("github.com") &&
        deepRemote.reason.includes("acme/corp/widget"),
      "a deep remote refusal retains its known host and full slug",
    );

    const flagged = await guard(`gh -R other/proj pr create --body "${TERM}"`, gitlab);
    assert(
      flagged?.reason.includes("other/proj") && flagged.reason.includes(HOST),
      "a repository flag names its own slug and the disclosed host",
    );
    assert(flagged.reason.includes("origin"), "the origin-derived host is disclosed");

    const publicFlag = await guard(
      `gh -R other/proj pr create --body "${TERM}"`,
      github,
      async () => false,
    );
    assert(
      publicFlag?.reason.includes("other/proj") && publicFlag.reason.includes("origin"),
      "even a confirmed-public flag target names its resolved identity",
    );

    const unparseableOrigin = await guard(
      `gh -R other/proj pr create --body "${TERM}"`,
      "not a repository url",
      async () => true,
    );
    assert(
      unparseableOrigin?.reason.includes("visibility could not be checked"),
      "an unparseable origin cannot turn a flag target into a private exemption",
    );

    for (const [command, surface] of [
      [`gh pr create --body "${TERM}"`, "pull request body"],
      [`gh issue create --body "${TERM}"`, "issue body"],
      [`gh pr comment 1 --body "${TERM}"`, "pull request comment"],
      [`gh issue comment 1 --body "${TERM}"`, "issue comment"],
      [`gh api repos/acme/widget/issues -f body="${TERM}"`, "issue body"],
      [`gh api repos/acme/widget/issues/1 -X PATCH -f body="${TERM}"`, "issue body"],
      [`gh api repos/acme/widget/pulls -f body="${TERM}"`, "pull request body"],
      [`gh api repos/acme/widget/issues/1/comments -f body="${TERM}"`, "issue comment"],
    ] as const) {
      const decision = await guard(command, gitlab);
      assert(decision?.reason.includes(surface), `the refusal names the ${surface} surface`);
    }

    const generic = await guard("gh pr create --body '10.0.0.1'", gitlab);
    assert(
      generic?.reason.includes("private-ipv4") &&
        generic.reason.includes("visibility could not be checked"),
      "the generic category and unknown visibility are both named",
    );

    const endpointHost = "gitlab.endpoint.test";
    const endpoint = await guard(
      `gh api https://${endpointHost}/repos/other/proj -f body="${TERM}"`,
      gitlab,
    );
    assert(
      endpoint?.reason.includes(endpointHost) && endpoint.reason.includes("other/proj"),
      "an absolute API endpoint keeps its own host instead of adopting origin",
    );

    const pullEndpoint = await guard(
      `gh api repos/acme/widget/pull/1/comments -f body="${TERM}"`,
      github,
      async () => false,
    );
    assert(
      pullEndpoint?.reason.includes("acme/widget") &&
        pullEndpoint.reason.includes("pull request comment"),
      "a valid pull-comment API endpoint keeps its repository and surface",
    );

    const deepEndpoint = await guard(
      `gh api https://github.com/repos/acme/corp/widget -f body="${TERM}"`,
      github,
      async () => true,
    );
    assert(
      deepEndpoint?.reason.includes("visibility could not be checked") &&
        deepEndpoint.reason.includes("github.com") &&
        deepEndpoint.reason.includes("acme/corp/widget"),
      "a malformed deep API endpoint names its host and slug without falling back to origin",
    );

    const glab = await guard(`glab -R group/proj mr note --message "${TERM}"`, gitlab);
    assert(glab === undefined, "glab remains outside the tool-call publish scan by design");

    resetVisibilityCacheForTests();
    assert(
      (await visibilityState(
        { owner: "acme/corp", repo: "widget", host: "github.com" },
        { lookup: async () => true },
      )) === "could-not-check",
      "a malformed GitHub slug is unknown, not a private exemption",
    );
    assert(
      (await visibilityState(
        { owner: "group", repo: "project", host: HOST },
        { lookup: async () => true },
      )) === "could-not-check",
      "a non-GitHub host is unknown without a lookup",
    );
    const invalidExec = (async () => ({ stdout: "not a boolean", stderr: "" })) as ExecFn;
    resetVisibilityCacheForTests();
    assert(
      (await visibilityState(
        { owner: "acme", repo: "widget", host: "github.com" },
        { exec: invalidExec },
      )) === "could-not-check",
      "an invalid visibility reply is unknown, not confirmed public",
    );

    const calls: string[] = [];
    const forge = createForge(
      { forge: "gitlab", host: HOST, remote: "origin", url: gitlab, source: "remote" },
      {
        cwd: dir,
        execFn: async (cmd, opts) => {
          calls.push(opts?.argv ? [cmd, ...opts.argv].join(" ") : cmd);
          return { stdout: '{"number":17}', stderr: "" };
        },
      },
    );
    let thrown: unknown;
    try {
      await forge.prCreate("ship", "feature/x", `deploy ${TERM}`, {});
    } catch (err) {
      thrown = err;
    }
    const driverReason = String((thrown as Error)?.message ?? "");
    assert(
      driverReason.includes("visibility could not be checked") &&
        driverReason.includes(HOST) &&
        driverReason.includes("merge request body"),
      "the driver path uses the same unknown-visibility wording and names the MR surface",
    );
    assert(
      !driverReason.includes("public repository") && !driverReason.includes(TERM),
      "driver refusal stays safe",
    );
    const diagnostic = String((thrown as { diagnostic?: string })?.diagnostic ?? "");
    assert(
      diagnostic.includes(HOST) &&
        diagnostic.includes("denylist line 2") &&
        diagnostic.includes("could-not-check") &&
        diagnostic.includes("surface"),
      "the shared diagnostic carries host, category, surface and visibility state",
    );
    assert(
      calls.every((call) => !call.includes("pr create")),
      "the refused driver write never runs",
    );

    let commentThrown: unknown;
    try {
      await forge.prComment(7, `deploy ${TERM}`);
    } catch (err) {
      commentThrown = err;
    }
    assert(
      String((commentThrown as Error)?.message ?? "").includes("merge request comment"),
      "the GitLab comment refusal names the merge-request surface",
    );

    let mergeThrown: unknown;
    try {
      await forge.prMerge(7, "6".repeat(40), "squash", `deploy ${TERM}`);
    } catch (err) {
      mergeThrown = err;
    }
    const mergeReason = String((mergeThrown as Error)?.message ?? "");
    assert(
      mergeReason.includes("visibility could not be checked") &&
        mergeReason.includes(HOST) &&
        !mergeReason.includes("public repository") &&
        !mergeReason.includes(TERM),
      "the merge-subject path uses the same unknown-visibility refusal",
    );
  });
  await withEnv({ PI_ENSEMBLE_DEBUG: "1" }, async () => {
    let calls = 0;
    let posted = "";
    const undo = setLeanCommentPoster(async (_issue, body) => {
      calls += 1;
      if (calls === 1) {
        throw new PublicHygieneError(
          "refused",
          `category private-ipv4; surface issue comment; visibility=could-not-check; target group/project on forge ${HOST}`,
        );
      }
      posted = body;
    });
    const written: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    }) as typeof process.stderr.write;
    try {
      await forgeDecline(dir, 1, []);
    } finally {
      process.stderr.write = realWrite;
      undo();
    }
    assert(
      posted.includes(WITHHELD),
      "the lean comment fallback keeps the single withheld sentence",
    );
    const traceText = written.join("");
    assert(
      traceText.includes("lean: public text withheld") &&
        traceText.includes(HOST) &&
        traceText.includes("private-ipv4") &&
        traceText.includes("could-not-check"),
      "the lean comment debug trace carries the shared target and match diagnostic",
    );
  });

  const troubleshooting = readFileSync(
    new URL("../../docs/troubleshooting.md", import.meta.url),
    "utf8",
  );
  assert(
    troubleshooting.includes("target's visibility could not be checked") &&
      troubleshooting.includes("host was taken from the clone's origin") &&
      troubleshooting.includes("`glab` publish spellings are not scanned") &&
      troubleshooting.includes("lean-derive-publish.ts") &&
      troubleshooting.includes("Classic-driver-only"),
    "the troubleshooting guide documents unknown visibility and target resolution",
  );

} finally {
  rmSync(dir, { recursive: true, force: true });
}

process.exit(exit);
