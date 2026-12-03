#!/usr/bin/env bun
/**
 * What a second run repeats and what it may touch: the delivery claim, a refusal that judged no text, a
 * handback seen again from a fresh container, a provider fault that is not the ticket's, and the tree an
 * earlier run left behind. Same rig as `test-lean-bad-ticket.ts`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SpecifyInfraError } from "../src/lean/specify-reset.ts";
import { container, fakeForge, scripted, verb } from "./lib/lean-fake-forge.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

const { assert, failures } = makeAssert();
const NO_RUNNER = "pytest --no-such-flag {file}";
const READY =
  '```pi-spec v1\n{"problem":"p","criteria":[{"id":"AC1","text":"a","verify":"test"}],"size":"S"}\n```';
const git = (dir: string, ...args: string[]): string => {
  const r = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: {
      ...gitTestEnv(),
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
  return (r.stdout ?? "").trim();
};

// ── The claim says which: posted, or found by its own digest, or not delivered and why.
{
  const forge = fakeForge("github", "prose");
  const first = container(forge);
  const a = await verb(forge, first.dir);
  const second = container(forge);
  const b = await verb(forge, second.dir);
  assert(
    (a.issue.handoff?.body ?? "").includes("not-ready comment posted") &&
      (b.issue.handoff?.body ?? "").includes("an earlier comment already says this"),
    `posted and found are told apart (${a.issue.handoff?.body} | ${b.issue.handoff?.body})`,
  );
  forge.set({ failComments: true });
  const third = container(forge);
  const c = await verb(forge, third.dir);
  assert(
    c.issue.handoff?.bodyError === "not-recorded" &&
      String(c.doc.summary).includes("earlier comments could not be read"),
    `unreadable comments: not delivered, and why (${String(c.doc.summary)})`,
  );
  for (const x of [first, second, third]) x.cleanup();
  forge.cleanup();
}

// ── Two refusals that judged no text: different causes both reach the ticket, the same one once.
{
  const forge = fakeForge("github", "prose");
  const refuse = async (rule: string) => {
    const at = container(forge);
    const r = await scripted(forge, at, {
      ready: async () => ({ kind: "fail", failedRules: [rule] }),
    });
    at.cleanup();
    return r;
  };
  await refuse("could not resolve the mainline sha: origin/HEAD: no such ref");
  await refuse("could not resolve the mainline sha: origin/HEAD: no such ref");
  await refuse("could not read the issue: approved spec spec.sha256 is not a sha256");
  const said = forge.read().comments;
  assert(
    said.length === 2 && /text=none cause=[0-9a-f]{12} -->\n/.test(said[0] ?? ""),
    `text=none: one comment per cause (${said.length}, ${(said[0] ?? "").slice(0, 90)})`,
  );
  forge.cleanup();
}

// ── A handback from a fresh container, unchanged: one comment. Another cause or text: another comment.
for (const name of ["github", "gitlab"] as const) {
  const forge = fakeForge(name, READY);
  const gap = async (rule: string) => {
    const at = container(forge);
    const r = await scripted(forge, at, {
      ready: async () => ({ kind: "ok" }),
      specify: async () => ({ kind: "red-test-gap", failedRules: [rule], reason: rule }),
    });
    at.cleanup();
    return r;
  };
  await gap("criterion AC1 has no red test; ran 0.03s in /tmp/lean-abc/x");
  const again = await gap("criterion AC1 has no red test; ran 1.7s in /tmp/lean-xyz/x");
  assert(
    forge.read().comments.length === 1 &&
      /^<!-- pi-rukas:handed-back issue=7 text=[0-9a-f]{64} cause=[0-9a-f]{12} -->\n/.test(
        forge.read().comments[0] ?? "",
      ) &&
      (again.issue.handoff?.body ?? "").includes("an earlier comment already says this"),
    `${name}, handback, same text and cause: said once (${forge.read().comments.length}, ${again.issue.handoff?.body})`,
  );
  await gap("criterion AC2 has no red test; ran 0.03s in /tmp/lean-abc/x");
  forge.set({ body: `${READY}\nmore` });
  await gap("criterion AC2 has no red test; ran 0.03s in /tmp/lean-abc/x");
  assert(
    forge.read().comments.length === 3,
    `${name}, handback, another cause and another text: said each time (${forge.read().comments.length})`,
  );
  forge.cleanup();
}

// ── A provider fault in specify (`SpecifyInfraError`, `test-lean-provider-wait-retry.ts`): a crash that
// names the provider, nothing said about the ticket and nothing bound to its text.
{
  const forge = fakeForge("github", READY);
  const at = container(forge);
  const r = await scripted(forge, at, {
    ready: async () => ({ kind: "ok" }),
    specify: async () => {
      throw new SpecifyInfraError("the provider faulted before the child did any work");
    },
  });
  assert(
    r.code === 10 &&
      r.issue.failure?.kind === "crashed" &&
      (r.issue.failure.message ?? "").includes("provider faulted") &&
      !JSON.stringify(r.run).includes("refusedText") &&
      forge.read().comments.length === 0 &&
      Object.keys(forge.read().labels).length === 0,
    `a provider fault is no refusal (${r.code}, ${JSON.stringify(r.issue.failure)})`,
  );
  at.cleanup();
  forge.cleanup();
}

// ── The tree the refused run left: cleaned when nothing in it can be lost, else the run does not start.
const restart = async (leave: (dir: string, wt: string) => void) => {
  const forge = fakeForge("github", "prose");
  const at = container(forge, NO_RUNNER);
  git(at.dir, "update-ref", "refs/remotes/origin/main", at.base);
  await verb(forge, at.dir);
  const wt = path.join(at.dir, ".worktrees", "lean-7");
  git(at.dir, "worktree", "add", "-q", "-b", "lean/issue-7", wt, at.base);
  leave(at.dir, wt);
  // The mainline is rewritten, so the old tree does not descend from the new base.
  git(at.dir, "checkout", "-q", "--orphan", "rewritten");
  const base = worktreeCommit(at.dir, { README: "new\n" });
  git(at.dir, "update-ref", "refs/remotes/origin/main", base);
  forge.set({ body: READY });
  const head = git(at.dir, "rev-parse", "lean/issue-7");
  const r = await verb(forge, at.dir);
  const out = { ...r, wt, kept: existsSync(wt), head, after: git(at.dir, "rev-parse", "lean/issue-7") };
  return { out, done: () => [at.cleanup(), forge.cleanup()] };
};
{
  const { out, done } = await restart(() => {});
  assert(
    out.exitCode === 10 && !String(out.issue.failure?.message).includes("is not a worktree of this"),
    `a clean leftover tree: the fixed ticket runs (${out.exitCode}, ${JSON.stringify(out.issue?.failure ?? out.doc)})`,
  );
  done();
}
for (const [tag, leave] of [
  ["an uncommitted file", (_d: string, wt: string) => writeFileSync(path.join(wt, "work.txt"), "w")],
  ["an unpushed commit", (_d: string, wt: string) => void worktreeCommit(wt, { "work.txt": "w" })],
  [
    "another branch checked out in lean-7",
    (_d: string, wt: string) => void git(wt, "checkout", "-q", "-b", "somebody"),
  ],
  [
    "an unpushed commit on the branch alone",
    (d: string, wt: string) => {
      worktreeCommit(wt, { "work.txt": "w" });
      git(d, "worktree", "remove", "--force", wt);
    },
  ],
] as const) {
  const { out, done } = await restart(leave);
  const error = out.doc.error as { code?: string; message?: string } | undefined;
  assert(
    out.exitCode === 40 &&
      error?.code === "refused" &&
      /lean-7|lean\/issue-7/.test(error.message ?? "") &&
      out.after === out.head &&
      (out.kept || tag.includes("branch alone")),
    `${tag}: refused at exit 40, nothing deleted (${out.exitCode}, ${JSON.stringify(out.doc.error)})`,
  );
  done();
}

// ── A lone CR is a character of the text, not a line ending the parser knows.
{
  const forge = fakeForge("github", "a\rb");
  const at = container(forge);
  await verb(forge, at.dir);
  forge.set({ body: "a\nb" });
  await verb(forge, at.dir);
  assert(forge.read().comments.length === 2, `a lone CR and a LF are two texts`);
  at.cleanup();
  forge.cleanup();
}

process.exit(failures());
