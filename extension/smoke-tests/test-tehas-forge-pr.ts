#!/usr/bin/env bun
/**
 * test-tehas-forge-pr.ts — the tehas backend's changes, CI, labels and repo
 * families, in process.
 *
 * The mapping tier's sibling of `test-tehas-forge-mapping.ts`: the same
 * `createTehasForge` over `mkTehasExec` recorded envelopes, for the answer
 * halves the issue family does not cover. Write-side argv (create/merge) is
 * `test-tehas-forge-writes.ts`; the error matrix is
 * `test-tehas-forge-errors.ts`; the PATH-shim tier is
 * `test-tehas-forge-argv.ts`.
 *
 * Run: cd extension && bun run smoke-tests/test-tehas-forge-pr.ts
 */
import type { ForgeDetection } from "../src/forge-detect.ts";
import { createTehasForge } from "../src/forge-tehas.ts";
import { ghDetection } from "./forge-fixtures.ts";
import { assert, check, forgeExitCode } from "./lib/forge-harness.ts";
import { mkTehasExec, tehasFailText, tehasOkText } from "./lib/tehas-fake-forge.ts";

const det: ForgeDetection = { ...ghDetection("acme", "widget"), backend: "tehas" };

const CHANGE = {
  number: 17,
  title: "A change",
  body: "the PR body",
  state: "open",
  url: "https://github.com/acme/widget/pull/17",
  head_ref_name: "feature/issue-17-x",
  base_ref_name: "main",
  author: { login: "dev" },
  mergeable: { kind: "mergeable" },
  merge_state: "clean",
  draft: false,
  labels: ["review"],
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-02T00:00:00Z",
  future_field: { note: "unknown fields are ignored by the mapper" },
};

const RUN = {
  id: 901,
  name: "CI",
  status: "in_progress",
  conclusion: null,
  url: "https://github.com/acme/widget/actions/runs/901",
  head_branch: "feature/issue-17-x",
};

async function refused(fn: () => Promise<unknown>): Promise<Error & Record<string, unknown>> {
  try {
    const value = await fn();
    throw new Error(`expected a refusal, got ${JSON.stringify(value)}`);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("expected a refusal")) throw e;
    if (e instanceof Error) return e as Error & Record<string, unknown>;
    throw new Error(`refusal was not an Error: ${String(e)}`);
  }
}

async function main(): Promise<void> {
  console.log("tehas mapping: changes, CI, labels, repo");

  await check("prView normalizes the change record (and ignores unknown fields)", async () => {
    const { fn } = mkTehasExec({ "change view 17": { stdout: tehasOkText(CHANGE) } });
    const forge = createTehasForge(det, { execFn: fn });
    const pr = await forge.prView(17);
    assert(pr.number === 17, `number: ${String(pr.number)}`);
    assert(pr.state === "OPEN", `state uppercased: ${pr.state}`);
    assert(pr.headRefName === "feature/issue-17-x", `head: ${String(pr.headRefName)}`);
    assert(pr.baseRefName === "main", `base: ${String(pr.baseRefName)}`);
    assert(pr.author === "dev", `author from record: ${String(pr.author)}`);
    assert(pr.mergeable === "TRUE", `mergeable variant: ${String(pr.mergeable)}`);
    assert(
      pr.mergeStateStatus === "CLEAN",
      `merge_state uppercased: ${String(pr.mergeStateStatus)}`,
    );
    assert(pr.isDraft === false, `draft: ${String(pr.isDraft)}`);
    assert(pr.labels[0]?.name === "review", `labels: ${JSON.stringify(pr.labels)}`);
  });

  await check("prView carries the post-merge commit when the host reports it", async () => {
    const mergeCommit = "d".repeat(40);
    for (const extra of [
      { squash_commit_sha: mergeCommit },
      { merge_commit_sha: mergeCommit },
      { merge_commit: { oid: mergeCommit } },
    ]) {
      const { fn } = mkTehasExec({
        "change view 17": { stdout: tehasOkText({ ...CHANGE, state: "merged", ...extra }) },
      });
      const forge = createTehasForge(det, { execFn: fn });
      const pr = await forge.prView(17);
      assert(pr.mergeCommitOid === mergeCommit, `merge commit: ${String(pr.mergeCommitOid)}`);
    }
  });

  await check("prView refuses an unmappable state instead of guessing", async () => {
    const { fn } = mkTehasExec({
      "change view 17": { stdout: tehasOkText({ ...CHANGE, state: "wobbly" }) },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const err = await refused(() => forge.prView(17));
    assert(
      err.name === "ForgeFieldError",
      `kind refusal: ${err.name}: ${err.message.slice(0, 60)}`,
    );
  });

  await check("prList maps change rows from the changes array", async () => {
    const { fn, argvs } = mkTehasExec({
      "change list": { stdout: tehasOkText({ changes: [CHANGE] }) },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const rows = await forge.prList({ state: "open", sourceBranch: "feature/issue-17-x" });
    assert(rows.length === 1 && rows[0]?.number === 17, `rows: ${JSON.stringify(rows)}`);
    assert(argvs[0]?.includes("--head"), `--head: ${JSON.stringify(argvs[0])}`);
  });

  await check("prListRaw keeps the envelope's more flag in the bytes", async () => {
    const { fn } = mkTehasExec({
      "change list": { stdout: tehasOkText({ changes: [CHANGE] }, { more: true }) },
    });
    const forge = createTehasForge(det, { execFn: fn });
    assert((await forge.prListRaw())?.includes('"more":true'), "cap signal survives the raw twin");
  });

  await check("a list answer carrying no row array anywhere is unread, not empty", async () => {
    const { fn } = mkTehasExec({ "change list": { stdout: tehasOkText({ nothing: true }) } });
    const forge = createTehasForge(det, { execFn: fn });
    const err = await refused(() => forge.prList());
    assert(err.name === "TehasForgeError" && err.kind === "unread", `unread: ${String(err.kind)}`);
  });

  await check(
    "prReady and prDraft run change ready, the draft direction carries --undo",
    async () => {
      const { fn, argvs } = mkTehasExec({ "change ready 17": { stdout: tehasOkText(null) } });
      const forge = createTehasForge(det, { execFn: fn });
      await forge.prReady(17);
      assert(!argvs[0]?.includes("--undo"), `ready: ${JSON.stringify(argvs[0])}`);
      await forge.prDraft(17);
      assert(argvs[1]?.includes("--undo"), `draft: ${JSON.stringify(argvs[1])}`);
    },
  );

  await check("prDiff answers the diff text", async () => {
    const { fn } = mkTehasExec({
      "change diff 17": { stdout: tehasOkText({ diff: "+the line\n-the other" }) },
    });
    const forge = createTehasForge(det, { execFn: fn });
    assert((await forge.prDiff(17)).includes("+the line"), "diff text");
  });

  await check("prChecks normalizes check rows", async () => {
    const { fn } = mkTehasExec({
      "change checks 17": {
        stdout: tehasOkText({ checks: [{ name: "ci", state: "completed", bucket: "pass" }] }),
      },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const rows = await forge.prChecks(17);
    assert(
      rows[0]?.state === "COMPLETED" && rows[0]?.bucket === "PASS",
      `rows: ${JSON.stringify(rows)}`,
    );
  });

  await check("prReviews normalizes verdict rows", async () => {
    const { fn } = mkTehasExec({
      "change reviews 17": {
        stdout: tehasOkText({
          reviews: [
            {
              author: "dev",
              state: "approved",
              body: "lgtm",
              submitted_at: "2026-09-04T00:00:00Z",
            },
          ],
        }),
      },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const rows = await forge.prReviews(17);
    assert(
      rows[0]?.state === "APPROVED" && rows[0]?.author === "dev",
      `rows: ${JSON.stringify(rows)}`,
    );
  });

  await check("prComments maps the conversation rows", async () => {
    const { fn } = mkTehasExec({
      "change conversation 17": {
        stdout: tehasOkText({ comments: [{ id: 31, body: "review note", url: "u31" }] }),
      },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const rows = await forge.prComments(17);
    assert(rows[0]?.body === "review note" && rows[0]?.id === 31, `rows: ${JSON.stringify(rows)}`);
  });

  await check("ciRun normalizes run view; ciWatch stops on a terminal status", async () => {
    const { fn } = mkTehasExec({
      "run view 901": {
        stdout: tehasOkText({ ...RUN, status: "completed", conclusion: "success" }),
      },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const run = await forge.ciRun(901);
    assert(run.id === 901 && run.status === "COMPLETED", `run: ${JSON.stringify(run)}`);
    assert(run.conclusion === "SUCCESS", `conclusion: ${String(run.conclusion)}`);
    assert(run.headBranch === "feature/issue-17-x", `head branch: ${String(run.headBranch)}`);
    const watched = await forge.ciWatch(901, { pollMs: 1, timeoutMs: 1000 });
    assert(
      watched.terminal === true && watched.timedOut === false,
      `watch: ${JSON.stringify(watched)}`,
    );
  });

  await check(
    "ciRunLog answers the log text; '' is the real 'no job failed' answer, not an error",
    async () => {
      const withLog = mkTehasExec({
        "run log 901": { stdout: tehasOkText({ log: "job trace\nfailed at x" }) },
      });
      const log = await createTehasForge(det, { execFn: withLog.fn }).ciRunLog(901);
      assert(log.includes("failed at x"), `log text: ${log.slice(0, 40)}`);
      const noFailures = mkTehasExec({ "run log 901": { stdout: tehasOkText("") } });
      assert(
        (await createTehasForge(det, { execFn: noFailures.fn }).ciRunLog(901)) === "",
        "empty log is a real answer",
      );
    },
  );

  await check(
    "ciWatch polls until the timeout on a non-terminal run and reports timedOut",
    async () => {
      const { fn } = mkTehasExec({ "run view 901": { stdout: tehasOkText(RUN) } });
      const forge = createTehasForge(det, { execFn: fn });
      let clock = 0;
      let sleeps = 0;
      const watched = await forge.ciWatch(901, {
        pollMs: 1000,
        timeoutMs: 3000,
        now: () => clock,
        sleep: async (ms) => {
          sleeps += 1;
          clock += ms;
        },
      });
      assert(
        watched.timedOut === true && watched.terminal === false,
        `watch: ${JSON.stringify(watched)}`,
      );
      assert(
        watched.run?.status === "IN_PROGRESS",
        `last run kept: ${JSON.stringify(watched.run)}`,
      );
      assert(sleeps >= 2, `kept polling: sleeps=${String(sleeps)}`);
    },
  );

  await check("labelList names the marks and reports the host's own truncation", async () => {
    const { fn } = mkTehasExec({
      "ticket marks": {
        stdout: tehasOkText({ marks: [{ name: "bug" }, "urgent"] }, { more: true }),
      },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const list = await forge.labelList();
    assert(list.names.join(",") === "bug,urgent", `names: ${JSON.stringify(list.names)}`);
    assert(list.truncated === true, `truncated: ${String(list.truncated)}`);
  });

  await check("an unreadable label list THROWS — never 'these labels don't exist'", async () => {
    const { fn } = mkTehasExec({
      "ticket marks": { code: 2, stdout: tehasFailText("unread", "cut") },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const err = await refused(() => forge.labelList());
    assert(err.kind === "unread", `kind: ${String(err.kind)}`);
  });

  await check(
    "labelCreate maps the ensured mark; a no-name answer is undefined, not a half label",
    async () => {
      const { fn } = mkTehasExec({
        "ticket ensure-mark bug": { stdout: tehasOkText({ name: "bug", color: "d73a4a" }) },
        "ticket ensure-mark ghost": { stdout: tehasOkText({ color: "ffffff" }) },
      });
      const forge = createTehasForge(det, { execFn: fn });
      const made = await forge.labelCreate("bug", "d73a4a");
      assert(made?.name === "bug" && made.color === "d73a4a", `made: ${JSON.stringify(made)}`);
      assert((await forge.labelCreate("ghost", "ffffff")) === undefined, "no name → undefined");
    },
  );

  await check("labelAdd/labelRemove dispatch ticket mark vs change mark by target", async () => {
    const { fn, calls } = mkTehasExec({
      "ticket mark 42 bug": { stdout: tehasOkText(null) },
      "ticket unmark 42 bug": { stdout: tehasOkText(null) },
      "change mark 17 bug": { stdout: tehasOkText(null) },
      "change unmark 17 bug": { stdout: tehasOkText(null) },
    });
    const forge = createTehasForge(det, { execFn: fn });
    await forge.labelAdd("issue", 42, "bug");
    await forge.labelRemove("issue", 42, "bug");
    await forge.labelAdd("mr", 17, "bug");
    await forge.labelRemove("mr", 17, "bug");
    assert(calls[0]?.includes("ticket mark 42 bug"), `issue add: ${calls[0]}`);
    assert(calls[1]?.includes("ticket unmark"), `issue remove: ${calls[1]}`);
    assert(calls[2]?.includes("change mark 17 bug"), `pr add: ${calls[2]}`);
    assert(calls[3]?.includes("change unmark"), `pr remove: ${calls[3]}`);
  });

  await check(
    "repoSettings composes code facts + merge-ways, and unreadable ways never guess",
    async () => {
      const { fn } = mkTehasExec({
        "code facts": {
          stdout: tehasOkText({ owner: "acme", name: "widget", url: "u", default_branch: "main" }),
        },
        "code merge-ways": { stdout: tehasOkText({ ways: ["merge", "squash"] }) },
      });
      const forge = createTehasForge(det, { execFn: fn });
      const repo = await forge.repoSettings();
      assert(repo.name === "acme/widget", `name: ${repo.name}`);
      assert(repo.defaultBranch === "main", `default branch: ${repo.defaultBranch}`);
      assert(
        repo.mergeCommitAllowed && repo.squashMergeAllowed && !repo.rebaseMergeAllowed,
        `ways: ${JSON.stringify(repo)}`,
      );
      const bare = mkTehasExec({
        "code facts": {
          stdout: tehasOkText({ owner: "acme", name: "widget", default_branch: "main" }),
        },
        "code merge-ways": { stdout: tehasOkText(["rebase"]) },
      });
      const bareRepo = await createTehasForge(det, { execFn: bare.fn }).repoSettings();
      assert(
        bareRepo.rebaseMergeAllowed && !bareRepo.squashMergeAllowed,
        `bare-array ways: ${JSON.stringify(bareRepo)}`,
      );
    },
  );

  forgeExitCode("tehas mapping: changes/CI/labels OK");
}

void main();
