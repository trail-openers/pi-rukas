#!/usr/bin/env bun
/**
 * test-tehas-forge-writes.ts — the tehas backend's write surface, in process.
 *
 * The argv the write commands build is the contract the host sees: the merge
 * ALWAYS carries the head pin and `--delete-branch`, `--subject` exists only
 * when a non-blank subject was given, `--how` names the method, and a merge
 * whose OID is not a full 40-char SHA is refused before any exec runs. The
 * create/comment commands carry their body behind `--body-file`, and a posted
 * comment answers with the stored URL the envelope names — or the whole
 * envelope text when it does not. The PATH tier repeats the merge argv on a
 * real spawn (`test-tehas-forge-argv.ts`); the head-moved classification is
 * `test-tehas-forge-errors.ts`.
 *
 * Run: cd extension && bun run smoke-tests/test-tehas-forge-writes.ts
 */
import type { ForgeDetection } from "../src/forge-detect.ts";
import { createTehasForge } from "../src/forge-tehas.ts";
import { ghDetection } from "./forge-fixtures.ts";
import { assert, check, forgeExitCode } from "./lib/forge-harness.ts";
import { mkTehasExec, tehasOkText } from "./lib/tehas-fake-forge.ts";

const det: ForgeDetection = { ...ghDetection("acme", "widget"), backend: "tehas" };
const OID = "b".repeat(40);

const CREATED = {
  number: 99,
  title: "A new issue",
  body: "the body",
  state: "OPEN",
  url: "https://github.com/acme/widget/issues/99",
  author: "dev",
};
const PR = {
  number: 17,
  title: "A PR",
  body: "the PR body",
  state: "OPEN",
  url: "https://github.com/acme/widget/pull/17",
  head_ref_name: "feature/issue-17-x",
  base_ref_name: "main",
};

/** Stubbed private: the public gate's `gh` lookup is the gh/glab adapter's path, not this backend's. */
const visibility = async () => true;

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
  console.log("tehas writes: argv of the publish surface");

  await check("issueCreate runs blueprint create then one ticket mark per label", async () => {
    const { fn, calls, argvs } = mkTehasExec({
      "blueprint create": { stdout: tehasOkText(CREATED) },
      "ticket mark 99": { stdout: tehasOkText(null) },
    });
    const forge = createTehasForge(det, { visibility, execFn: fn });
    const issue = await forge.issueCreate("A new issue", "the body", { labels: ["bug"] });
    assert(issue.number === 99, `number: ${String(issue.number)}`);
    assert(issue.labels[0]?.name === "bug", `labels: ${JSON.stringify(issue.labels)}`);
    assert(calls[0]?.includes("blueprint create"), `create ran first: ${calls[0]}`);
    const createArgv = argvs[0] ?? [];
    assert(
      createArgv.includes("--title") && createArgv.includes("A new issue"),
      `--title: ${JSON.stringify(createArgv)}`,
    );
    assert(createArgv.includes("--body-file"), `--body-file: ${JSON.stringify(createArgv)}`);
    assert(calls[1]?.includes("ticket mark 99 bug"), `mark ran after: ${calls[1]}`);
  });

  await check("issueEdit runs blueprint edit with the body file", async () => {
    const { fn, argvs } = mkTehasExec({
      "blueprint edit 42": { stdout: tehasOkText({ ...CREATED, number: 42, body: "new body" }) },
    });
    const forge = createTehasForge(det, { visibility, execFn: fn });
    const issue = await forge.issueEdit(42, "new body");
    assert(issue.body === "new body", `body: ${issue.body}`);
    assert(argvs[0]?.includes("--body-file"), `argv: ${JSON.stringify(argvs[0])}`);
  });

  await check(
    "issueComment answers the stored URL, or the envelope text when none is named",
    async () => {
      const stored = mkTehasExec({
        "blueprint comment 42": {
          stdout: tehasOkText({ url: "https://acme/widget/issues/42#note-9" }),
        },
      });
      const urlAnswer = await createTehasForge(det, { visibility, execFn: stored.fn }).issueComment(
        42,
        "note",
      );
      assert(urlAnswer === "https://acme/widget/issues/42#note-9", `url answer: ${urlAnswer}`);
      const anonymous = mkTehasExec({
        "blueprint comment 42": { stdout: tehasOkText({ ok: "posted" }) },
      });
      const textAnswer = await createTehasForge(det, {
        visibility,
        execFn: anonymous.fn,
      }).issueComment(42, "note");
      assert(
        textAnswer.includes('"ok":true'),
        `fallback is the WHOLE envelope text: ${textAnswer.slice(0, 60)}`,
      );
      assert(
        anonymous.argvs[0]?.includes("--body-file"),
        "body travels behind a file, never inline",
      );
    },
  );

  await check(
    "prCreate builds --head/--base/--title/--body-file and --draft only when asked",
    async () => {
      const withOpts = mkTehasExec({ "change create": { stdout: tehasOkText(PR) } });
      const pr = await createTehasForge(det, { visibility, execFn: withOpts.fn }).prCreate(
        "A PR",
        "feature/issue-17-x",
        "the PR body",
        {
          baseBranch: "main",
          draft: true,
        },
      );
      assert(pr.number === 17, `number: ${String(pr.number)}`);
      const argv = withOpts.argvs[0] ?? [];
      assert(
        argv.includes("--head") && argv[argv.indexOf("--head") + 1] === "feature/issue-17-x",
        `--head: ${JSON.stringify(argv)}`,
      );
      assert(
        argv.includes("--base") && argv[argv.indexOf("--base") + 1] === "main",
        `--base: ${JSON.stringify(argv)}`,
      );
      assert(argv.includes("--draft"), `--draft: ${JSON.stringify(argv)}`);
      const plain = mkTehasExec({ "change create": { stdout: tehasOkText(PR) } });
      await createTehasForge(det, { visibility, execFn: plain.fn }).prCreate(
        "A PR",
        "feature/issue-17-x",
        "the PR body",
      );
      const bareArgv = plain.argvs[0] ?? [];
      assert(!bareArgv.includes("--base"), `absent base → no --base: ${JSON.stringify(bareArgv)}`);
      assert(!bareArgv.includes("--draft"), `not draft → no --draft: ${JSON.stringify(bareArgv)}`);
    },
  );

  await check("prComment answers the stored URL the envelope names", async () => {
    const { fn } = mkTehasExec({
      "change comment 17": {
        stdout: tehasOkText({ url: "https://acme/widget/pull/17#discussion_r5" }),
      },
    });
    const answer = await createTehasForge(det, { visibility, execFn: fn }).prComment(
      17,
      "review note",
    );
    assert(answer === "https://acme/widget/pull/17#discussion_r5", `answer: ${answer}`);
  });

  await check("prMerge always pins --head-commit and always --delete-branch", async () => {
    const { fn, argvs } = mkTehasExec({
      "change merge 17": { stdout: tehasOkText({ merged: true }) },
    });
    const forge = createTehasForge(det, { visibility, execFn: fn });
    await forge.prMerge(17, OID);
    const argv = argvs[0] ?? [];
    assert(
      argv.includes("--head-commit") && argv[argv.indexOf("--head-commit") + 1] === OID,
      `head pin: ${JSON.stringify(argv)}`,
    );
    assert(argv.includes("--delete-branch"), `delete-branch: ${JSON.stringify(argv)}`);
    assert(argv[argv.length - 1] === "1", `contract major pinned last: ${JSON.stringify(argv)}`);
  });

  await check("prMerge --how maps the method; default is squash", async () => {
    const { fn, argvs } = mkTehasExec({
      "change merge 17": { stdout: tehasOkText({ merged: true }) },
    });
    const forge = createTehasForge(det, { visibility, execFn: fn });
    await forge.prMerge(17, OID);
    await forge.prMerge(17, OID, "merge");
    await forge.prMerge(17, OID, "rebase");
    const how = (n: number): string => {
      const argv = argvs[n] ?? [];
      return argv[argv.indexOf("--how") + 1] ?? "";
    };
    assert(
      how(0) === "squash" && how(1) === "merge" && how(2) === "rebase",
      `--how: ${[0, 1, 2].map(how).join(",")}`,
    );
  });

  await check(
    "prMerge carries --subject only when one exists, trimmed and never empty",
    async () => {
      const { fn, argvs } = mkTehasExec({
        "change merge 17": { stdout: tehasOkText({ merged: true }) },
      });
      const forge = createTehasForge(det, { visibility, execFn: fn });
      await forge.prMerge(17, OID, "squash", "  feat: landed  ");
      const argv = argvs[0] ?? [];
      assert(argv.includes("--subject"), `subject present: ${JSON.stringify(argv)}`);
      assert(
        argv[argv.indexOf("--subject") + 1] === "feat: landed",
        `subject trimmed to one token: ${JSON.stringify(argv)}`,
      );
      await forge.prMerge(17, OID, "squash");
      assert(
        !argvs[1]?.includes("--subject"),
        `no subject given → no --subject: ${JSON.stringify(argvs[1])}`,
      );
      await forge.prMerge(17, OID, "squash", "   ");
      assert(
        !argvs[2]?.includes("--subject"),
        `blank subject is absent, never empty: ${JSON.stringify(argvs[2])}`,
      );
    },
  );

  await check(
    "prMerge refuses a head OID that is not a full 40-char SHA before any exec",
    async () => {
      const { fn, calls } = mkTehasExec({
        "change merge 17": { stdout: tehasOkText({ merged: true }) },
      });
      const forge = createTehasForge(det, { visibility, execFn: fn });
      const err = await refused(() => forge.prMerge(17, "abc123"));
      assert(
        err.message.includes("40-char"),
        `refusal names the guard: ${err.message.slice(0, 120)}`,
      );
      assert(calls.length === 0, `no exec happened: ${JSON.stringify(calls)}`);
    },
  );

  forgeExitCode("tehas writes: argv OK");
}

void main();
