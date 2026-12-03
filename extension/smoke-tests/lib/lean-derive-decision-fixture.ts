/**
 * lib/lean-derive-decision-fixture — one derive run driven to its end on a given child reply, through the
 * production `ready` and `decline` handlers. Nothing here asserts. No model and no forge is called.
 *
 * With `forge` the comment goes through the real adapter, and so through `forgePublishCheck`, to a `gh` stub
 * on PATH that answers the visibility question and records the body it was handed. The denylist is always a
 * file of the fixture's own: the operator's is never read.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { leanIssueResult } from "../../src/headless/work-lean-result.ts";
import { type ReadyDeps, phase1Handlers } from "../../src/lean/command.ts";
import type { LeanHandlers } from "../../src/lean/engine.ts";
import { runLean } from "../../src/lean/engine.ts";
import { setLeanCommentPoster } from "../../src/lean/io.ts";
import { withEnv } from "./env-scope.ts";
import { gitEnv } from "./lean-build-git.ts";
import { tempGitRepo, worktreeCommit } from "./lean-spec-intake-fixtures.ts";

const BODY = [
  "# Export",
  "",
  "The export should drop old rows. It runs nightly, e.g. at 02:00, and",
  "writes one file per tenant.",
  "",
  "- Rows a user deleted are handled too.",
  "- Keep the header",
].join("\n");

/** A DECISION reply from question and quote pairs. */
export const askReply = (...pairs: [string, string][]): string =>
  ["DECISION:", ...pairs.flatMap(([q, s]) => [`Q: ${q}`, `> ${s}`])].join("\n");

/** The run's `HOME`: one the generic home-path rule does not know, so only the path rewrite sees it. */
export const FIXTURE_HOME = "/srv/fixture-operator";

export async function driveDerive(
  reply: string,
  channel: "forge" | "host",
  issueBody = BODY,
  forge?: { denylist: string; isPrivate?: boolean },
) {
  const { dir, cleanup } = tempGitRepo("derive-decision");
  const base = worktreeCommit(dir, { ".pi/work.json": JSON.stringify({ version: 1 }) });
  const aux = path.join(dir, ".git", "aux");
  mkdirSync(aux);
  const posted = path.join(aux, "posted");
  const denylist = path.join(aux, "denylist");
  writeFileSync(denylist, `${forge?.denylist ?? ""}\n`);
  const slug = forge?.isPrivate === true ? "acme/hidden" : "acme/open";
  if (forge !== undefined) {
    const remote = ["remote", "add", "origin", `https://github.com/${slug}.git`];
    spawnSync("git", remote, { cwd: dir, env: gitEnv() });
    writeFileSync(
      path.join(aux, "gh"),
      [
        "#!/bin/sh",
        'case "$*" in',
        `  "api repos/${slug} --jq .private") echo ${String(forge.isPrivate === true)};;`,
        // This account has said nothing there yet.
        `  "api graphql"*) echo '{"data":{"repository":{"issue":{"comments":{"nodes":[],"pageInfo":{}}}}}}';;`,
        `  "issue comment"*) cat "$5" > "${posted}"; echo https://github.com/${slug}/issues/1;;`,
        "  *) exit 1;;",
        "esac",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
  }
  const comments: string[] = [];
  const specs: unknown[] = [];
  const undo = setLeanCommentPoster(
    forge !== undefined
      ? undefined
      : async (_issue, text) => {
          comments.push(text);
        },
  );
  try {
    const deps: Partial<ReadyDeps> = {
      mainlineWhy: async () => undefined,
      fetchBody: async () => issueBody,
      issueTitle: async () => "Export",
      loadConfig: async () => ({
        version: 1,
        autoMerge: false,
        verify: { test: "pytest {file}" },
        budgets: {},
      }),
      dispatch: async () => ({
        role: "explore",
        ok: true,
        text: reply,
        toolUses: [],
        ms: 1,
        exitCode: 0,
      }),
      post: async (...args) => {
        specs.push(args);
      },
    };
    const handlers: LeanHandlers = { ...phase1Handlers(dir, 2676, {}, deps) };
    // A run that got past `ready` is judged by its state; nothing later belongs to this suite.
    handlers.specify = async () => ({ kind: "no-red-test", failedRules: ["out of scope"] });
    let driven: Awaited<ReturnType<typeof runLean>> | undefined;
    await withEnv(
      {
        PI_ENSEMBLE_HANDOFF_CHANNEL: channel,
        PI_ENSEMBLE_FORGE: forge === undefined ? "none" : "github",
        HOME: FIXTURE_HOME,
        PI_ENSEMBLE_PUBLIC_DENYLIST: denylist,
        PATH: `${aux}${path.delimiter}${process.env.PATH ?? ""}`,
        PI_ENSEMBLE_LEAN_SPEC_INTAKE: "derive",
      },
      async () => {
        driven = await runLean({
          repoRoot: dir,
          issue: 2676,
          handlers,
          seed: { version: "test", baseSha: base },
        });
      },
    );
    if (driven === undefined) throw new Error("no run");
    if (existsSync(posted)) comments.push(readFileSync(posted, "utf8"));
    return { run: driven, doc: leanIssueResult(driven.run, driven.code), comments, specs };
  } finally {
    undo();
    cleanup();
  }
}
