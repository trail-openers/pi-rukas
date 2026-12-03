/**
 * lib/lean-derive-decision-fixture — one derive run driven to its end on a given child reply, through the
 * production `ready` and `decline` handlers. Nothing here asserts. No model and no forge is called.
 */
import { leanIssueResult } from "../../src/headless/work-lean-result.ts";
import { type ReadyDeps, phase1Handlers } from "../../src/lean/command.ts";
import type { LeanHandlers } from "../../src/lean/engine.ts";
import { runLean } from "../../src/lean/engine.ts";
import { setLeanCommentPoster } from "../../src/lean/io.ts";
import { withEnv } from "./env-scope.ts";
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

export async function driveDerive(reply: string, channel: "forge" | "host", issueBody = BODY) {
  const { dir, cleanup } = tempGitRepo("derive-decision");
  const base = worktreeCommit(dir, { ".pi/work.json": JSON.stringify({ version: 1 }) });
  const comments: string[] = [];
  const specs: unknown[] = [];
  const undo = setLeanCommentPoster(async (_issue, text) => {
    comments.push(text);
  });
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
        PI_ENSEMBLE_FORGE: "none",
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
    return { run: driven, doc: leanIssueResult(driven.run, driven.code), comments, specs };
  } finally {
    undo();
    cleanup();
  }
}
