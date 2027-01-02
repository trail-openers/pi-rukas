// test-forge-gitlab.ts — GitLab (glab) forge path, offline smoke test (epic #608 S2).
// Direct-mapper + parsePrNumberFromResponse shape tests: test-forge-mapping-shapes.ts.

import { composeGlReadiness, createForge, forgeCommands } from "../src/forge.ts";
import { GL_JOBS_PAGE } from "../src/forge-pipeline.ts";
import { bodyEcho } from "./lib/forge-body-echo.ts";
import { GL_ISSUE, GL_JOBS, GL_MR, GL_MR_CHECKING, GL_MR_VIEW, GL_PIPELINE_DONE, GL_PIPELINE_RUNNING, GL_PROJECT, glDetection, mkExec } from "./forge-fixtures.ts";

/** What a real `glab mr create` prints on success: a progress line, then the URL. */
const MR_URL = "https://gitlab.com/acme/widget/-/merge_requests/17\n";

let exitCode = 0;
function check(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`  ok: ${name}`))
    .catch((e) => {
      console.error(`  FAIL: ${name} — ${e?.message ?? e}`);
      exitCode = 1;
    });
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function main() {
  const owner = "acme";
  const repo = "widget";
  const det = glDetection(owner, repo);

  // ── Command-string invariants (the test seam) ──────────────────────────
  console.log("command strings:");
  await check("SAFETY: prMergeCmd ALWAYS passes --auto-merge=false on GitLab", () => {
    for (const method of ["squash", "merge", "rebase"] as const) {
      const cmd = forgeCommands.prMergeCmd("gitlab", 17, "e".repeat(40), method);
      assert(cmd.includes("--auto-merge=false"), `${method}: missing --auto-merge=false: ${cmd}`);
      assert(cmd.includes(`--${method}`), `${method}: missing --${method}: ${cmd}`);
    }
  });
  // #1533 — glab has no `--match-head-commit`; its pin is `--sha <oid>`. The
  // asymmetry is pinned here so a future edit cannot silently drop the GitLab
  // pin while the GitHub one stays.
  await check("#1533: prMergeCmd pins the GitLab merge with --sha <oid>", () => {
    const oid = "f".repeat(40);
    const cmd = forgeCommands.prMergeCmd("gitlab", 17, oid, "squash");
    assert(cmd === `glab mr merge 17 --squash --auto-merge=false --sha ${oid}`, `got ${cmd}`);
  });
  await check("prCreateCmd builds glab mr create from flags it has (no --head, no --output, no positional source)", () => {
    const built = forgeCommands.prCreateCmd("gitlab", "T", "branch", "the body", {
      baseBranch: "main",
    });
    assert(built.cmd === "glab", `cmd is the executable: ${built.cmd}`);
    const argv = built.argv ?? [];
    assert(argv.includes("-b") && argv[argv.indexOf("-b") + 1] === "main", `--target-branch as -b: ${argv.join(" ")}`);
    assert(!argv.includes("--head"), `should not have --head: ${argv.join(" ")}`);
    assert(
      argv[argv.indexOf("-s") + 1] === "branch" && argv.indexOf("-s") === 2,
      `the source branch is the -s value, never positional: ${argv.join(" ")}`,
    );
    assert(
      !argv.includes("--description-file") && !argv.includes("--output") && !argv.includes("json"),
      `no --output (no version has it) and no file form the older builds lack: ${argv.join(" ")}`,
    );
  });
  await check("issueCloseCmd closes an issue", () => {
    assert(forgeCommands.issueCloseCmd("gitlab", 42) === "glab issue close 42", "close command");
  });
  await check("issueEditCmd uses glab api -X PUT with description=@file read by --field", () => {
    // `glab api` IS the surface that expands `@path` (its `-F/--field` help: "If
    // the value starts with @, the rest of the value is interpreted as a filename
    // to read the value from"), so this arm posts the file's CONTENTS. The flag it
    // is posted on is load-bearing and asserted: `-f/--raw-field` documents only
    // "Add a string parameter" and would post the PATH (#2345's other half).
    const cmd = forgeCommands.issueEditCmd("gitlab", 42, "/tmp/x/body.md");
    assert(cmd.includes("-X PUT"), `got ${cmd}`);
    assert(cmd.includes("description=@/tmp/x/body.md"), `description=@file: ${cmd}`);
    assert(cmd.includes("/projects/:id/issues/42"), `path: ${cmd}`);
    assert(/(?:^|\s)--field\s"description=@/.test(cmd), `posted on --field, not -f: ${cmd}`);
    assert(!/(?:^|\s)-f\s/.test(cmd), `no literal -f for a file body: ${cmd}`);
  });
  await check("issueCommentCmd uses POST .../notes with body=@file on --field", () => {
    const cmd = forgeCommands.issueCommentCmd("gitlab", 42, "/tmp/c");
    assert(cmd.includes("--method POST"), `got ${cmd}`);
    assert(cmd.includes("/projects/:id/issues/42/notes"), `path: ${cmd}`);
    // Same rule as `issueEditCmd`: only `glab api`'s `--field` reads the file
    // behind `@`; `-f`/`--raw-field` would post the path as the note (#2345).
    assert(/(?:^|\s)--field\s"body=@/.test(cmd), `body posted on --field: ${cmd}`);
    assert(!/(?:^|\s)-f\s/.test(cmd), `no literal -f for a file body: ${cmd}`);
  });
  await check("prListCmd uses --source-branch for GitLab", () => {
    const cmd = forgeCommands.prListCmd("gitlab", { sourceBranch: "feature/x" });
    assert(cmd.includes("--source-branch feature/x"), `got ${cmd}`);
  });
  await check("labelAddCmd uses add_labels on issue PUT", () => {
    const cmd = forgeCommands.labelAddCmd("gitlab", "issue", 42, "bug");
    assert(cmd.includes("-X PUT"), `got ${cmd}`);
    assert(cmd.includes("add_labels=bug"), `add_labels: ${cmd}`);
    assert(cmd.includes("/projects/:id/issues/42"), `path: ${cmd}`);
  });
  await check("labelRemoveCmd uses remove_labels on issue PUT", () => {
    const cmd = forgeCommands.labelRemoveCmd("gitlab", "issue", 42, "bug");
    assert(cmd.includes("-X PUT"), `got ${cmd}`);
    assert(cmd.includes("remove_labels=bug"), `remove_labels: ${cmd}`);
  });
  await check("labelCreateCmd uses glab api -X POST /labels", () => {
    const cmd = forgeCommands.labelCreateCmd("gitlab", "needs-human-attention", "FFAA00");
    assert(cmd.includes("-X POST"), `got ${cmd}`);
    assert(cmd.includes("/projects/:id/labels"), `path: ${cmd}`);
    assert(cmd.includes("name=needs-human-attention"), `name: ${cmd}`);
  });
  await check("issueCreateCmd passes the body as one argv element of -d (never an @-path)", () => {
    // #2345 — `glab issue create -d` takes its value LITERALLY (no `@file`
    // convention), so the old `-d '@<bodyFile>'` filed the temp path as the
    // description. The argv form is pinned in detail by
    // test-glab-issue-create-argv.ts; this row keeps the builder's own shape visible
    // here, where a reader looking at the GitLab command set will meet it.
    const built = forgeCommands.issueCreateCmd("gitlab", "T", "the body");
    assert(built.cmd === "glab", `cmd is the executable: ${built.cmd}`);
    const argv = built.argv ?? [];
    assert(argv[argv.indexOf("-d") + 1] === "the body", `body as one -d element: ${argv.join(" ")}`);
    assert(
      !argv.some((a) => a.startsWith("@")),
      `no @-prefixed operand: ${argv.filter((a) => a.startsWith("@")).join(" ")}`,
    );
    assert(!argv.includes("--description-file"), `no file flag the floor lacks: ${argv.join(" ")}`);
  });

  // ── Issue operations ────────────────────────────────────────────────────
  console.log("issues:");
  {
    // #2936 — the edit's verdict comes from the stored description. The PUT is
    // modelled rather than canned: the fake reads the file `--field
    // "description=@<file>"` names and answers the issue view with exactly those
    // bytes, so agreement is evidence the transport carried the TEXT — and a body
    // that reached the forge as a pointer fails its own write, as it did in the
    // field run. The PUT's reply is deliberately NOT a row carrying the
    // description: a row is a normalisation, and the comparison reads the bytes the
    // forge kept.
    const { fn, calls } = mkExec(
      {
        "glab issue view 42": {
          stdout: JSON.stringify({ ...GL_ISSUE, labels: [{ name: "bug", color: "d73a4a" }] }),
        },
        // #2936 — the PUT answers the row it created, which on GitLab IS the
        // confirmation's source: the write's own reply, read at the moment the forge
        // answered rather than at a later moment the description may have moved. So
        // the row carries the text this row posts, and the row below is what a
        // transport that carried the POINTER instead would answer — a stored `@path`
        // is a failed write, which is the defect this issue exists to catch.
        "glab api -X PUT": {
          stdout: JSON.stringify({ ...GL_ISSUE, description: "edited" }),
        },
      },
      (cmd, argv) => bodyEcho(cmd, argv),
    );
    const forge = createForge(det, { execFn: fn });
    await check("issueView normalizes iid→number, description→body, opened→OPEN", async () => {
      const issue = await forge.issueView(42);
      assert(issue.number === 42, `number ${issue.number}`);
      assert(issue.body === "the issue body", `body ${issue.body}`);
      assert(issue.state === "OPEN", `state ${issue.state}`);
      assert(issue.url === "https://gitlab.com/acme/widget/-/issues/42", `url ${issue.url}`);
      assert(issue.labels[0]!.name === "bug", `labels ${issue.labels[0]!.name}`);
      assert(issue.author === "dev", `author ${issue.author}`);
    });
    await check("issueEdit uses glab api -X PUT with description=@file", async () => {
      const issue = await forge.issueEdit(42, "edited");
      assert(issue.number === 42, "round-tripped");
      const cmd = calls.find((c) => c.includes("glab api -X PUT"));
      assert(cmd !== undefined, `no PUT cmd: ${calls}`);
      assert(cmd!.includes("description=@"), `description=@file: ${cmd}`);
    });
  }

  {
    const { fn, calls } = mkExec({
      "glab api --method POST": {
        stdout: JSON.stringify({ id: 99, body: "a comment", created_at: "2026-09-03T00:00:00Z" }),
      },
      "glab issue list --search": { stdout: JSON.stringify([GL_ISSUE]) },
    });
    const forge = createForge(det, { execFn: fn });
    await check("issueComment uses POST .../notes", async () => {
      const out = await forge.issueComment(42, "a comment");
      assert(out.includes("id"), `got ${out}`);
      assert(calls.some((c) => c.includes("/projects/:id/issues/42/notes")), `no notes: ${calls}`);
    });
    await check("issueSearch returns an array", async () => {
      const issues = await forge.issueSearch("bug");
      assert(issues.length === 1 && issues[0]!.number === 42, `len ${issues.length}`);
    });
  }

  {
    const { fn, calls } = mkExec({
      "glab api --method POST": { stdout: JSON.stringify({ id: 9, body: "closing" }) },
      "glab issue close 42": { stdout: "" },
    });
    const forge = createForge(det, { execFn: fn });
    await check("issueClose posts its optional comment and closes", async () => {
      await forge.issueClose(42, "closing");
      assert(calls.some((c) => c.includes("glab api --method POST")), "comment command");
      assert(calls.some((c) => c.includes("glab issue close 42")), "close command");
    });
  }

  {
    // #2936 — the argv arm's verdict comes from the created issue's OWN view, so
    // this row drives that shape too: the fake answers the view with the bytes the
    // create carried (the model in `lib/forge-read-back-model.ts`), which is what
    // makes agreement evidence about the transport rather than about a fixture. The
    // create's reply is the plain URL line it really prints — `glab issue create` has
    // no `--output json` — and the JSON tolerance is its own row below.
    const { fn, calls, opts } = mkExec(
      {
        "glab issue create": { stdout: "https://gitlab.com/acme/widget/-/issues/42\n" },
      },
      (cmd, argv) => bodyEcho(cmd, argv),
    );
    const forge = createForge(det, { execFn: fn });
    await check("issueCreate passes -t title and the body as one -d argv element", async () => {
      const issue = await forge.issueCreate("A new issue", "the body");
      assert(issue.number === 42, "round-tripped");
      assert(calls.length > 0, `no create cmd: ${calls}`);
      // An argv exec records its key as `glab` + its argv, so the argv the adapter
      // handed the executor is what this asserts on — not the joined key.
      const argv = (opts[0]?.argv as string[] | undefined) ?? [];
      assert(argv.includes("-t"), `--title: ${argv.join(" ")}`);
      assert(argv[argv.indexOf("-t") + 1] === "A new issue", `--title value: ${argv.join(" ")}`);
      assert(argv[argv.indexOf("-d") + 1] === "the body", `body as one -d element: ${argv.join(" ")}`);
      assert(
        !argv.some((a) => a.startsWith("@")),
        `the body is never an @-path — that was #2345: ${argv.filter((a) => a.startsWith("@")).join(" ")}`,
      );
    });
  }

  {
    // glab issue create (no --output json) prints a BARE URL line on stdout —
    // the same defect class this branch fixes on the GitHub path: the mapper
    // must tolerate the plain-URL shape, not only JSON.
    const { fn } = mkExec({
      "glab issue create": { stdout: "https://gitlab.com/acme/widget/-/issues/42\n" },
    });
    const forge = createForge(det, { execFn: fn });
    await check("issueCreate maps a plain-URL stdout (number 42, full url)", async () => {
      const issue = await forge.issueCreate("A new issue", "the body");
      assert(issue.number === 42, `number ${issue.number}`);
      assert(issue.url === "https://gitlab.com/acme/widget/-/issues/42", `url ${issue.url}`);
    });
    // JSON tolerance: when stdout IS JSON, the mapGlIssue path must still work.
    const { fn: fnJson } = mkExec({
      "glab issue create": { stdout: JSON.stringify(GL_ISSUE) },
    });
    const forgeJson = createForge(det, { execFn: fnJson });
    await check("issueCreate still maps JSON stdout via mapGlIssue", async () => {
      const issue = await forgeJson.issueCreate("A new issue", "the body");
      assert(issue.number === 42, `number ${issue.number}`);
      assert(issue.title === "A GitLab issue", `title ${issue.title}`);
      assert(issue.state === "OPEN", `state ${issue.state}`);
      // #2936 — `body` is the one field of a create's row that does NOT come from the
      // reply: neither CLI's create answers a description, and the confirmation
      // compares the bytes the transport carried. So the row carries what was SENT —
      // here the string this row handed the create, not the fixture's description.
      assert(issue.body === "the body", `body ${issue.body}`);
    });
    // A non-URL, non-JSON stdout must reject — NOT map silently to number 0.
    const { fn: fnGarbage } = mkExec({
      "glab issue create": { stdout: "some other output\n" },
    });
    const forgeGarbage = createForge(det, { execFn: fnGarbage });
    await check("issueCreate rejects (no silent number=0) on non-URL, non-JSON stdout", async () => {
      let rejected: Error | undefined;
      try {
        await forgeGarbage.issueCreate("A new issue", "the body");
      } catch (e) {
        rejected = e as Error;
      }
      assert(rejected !== undefined, "should have thrown");
      assert(
        rejected!.message.includes("could not parse") ||
          rejected!.message.includes("no issue URL"),
        // Both refusals name the unreadable reply; the argv arm words it "no issue
        // URL" because its read is anchored to the URL line.
        `wrong error: ${rejected!.message}`,
      );
    });
  }

  // ── MR operations ───────────────────────────────────────────────────────
  console.log("merge requests:");
  {
    const { fn } = mkExec({
      "glab mr view 17": { stdout: JSON.stringify(GL_MR_VIEW) },
    });
    const forge = createForge(det, { execFn: fn });
    await check("mrView normalizes source_branch→headRefName, web_url→url", async () => {
      const mr = await forge.prView(17);
      assert(mr.number === 17, "number");
      assert(mr.headRefName === "feature/issue-17-x", `head ${mr.headRefName}`);
      assert(mr.baseRefName === "main", `base ${mr.baseRefName}`);
      assert(mr.state === "OPEN", `state ${mr.state}`);
      assert(mr.url.includes("gitlab.com"), `url ${mr.url}`);
    });
  }

  {
    // glab mr create (no --output json — the subcommand has none) prints the new
    // MR's URL as a plain-text line, preceded by a progress line. The mapper
    // reads the URL line and nothing else, and never JSON.parses the reply.
    // The fixture keys on the command string only, so the argv half is appended
    // to the recorded calls — the same shape `commandOf` gives a fake executor.
    const { fn, calls, opts } = mkExec({
      // The argv exec's `cmd` is the bare word `glab`, so this fixture is keyed on
      // the full argv form (the shape `commandOf` gives a fake executor) rather
      // than on `glab` alone — a bare `glab` key would substring-match the
      // `glab mr view 17` entry above and hand the create a `mr view` reply.
      "glab mr create -s branch -t T -d the body -b main --draft -y": {
        stdout: `Creating merge request for branch in acme/widget\n${MR_URL}\n`,
      },
      "glab mr merge 17": { stdout: "Merged !17" },
      "glab mr diff 17": { stdout: "diff --git a/foo b/foo" },
    });
    const forge = createForge(det, { execFn: fn });
    await check("mrCreate sends the body as one -d argv element and reads the URL line", async () => {
      const mr = await forge.prCreate("T", "branch", "the body", { baseBranch: "main", draft: true });
      assert(mr.number === 17, `number ${mr.number}`);
      assert(mr.url === MR_URL.trim(), `url ${mr.url}`);
      const argv = (opts.find((o) => o?.argv)?.argv ?? []) as string[];
      assert(argv.includes("-d") && argv[argv.indexOf("-d") + 1] === "the body", `-d carries the body: ${argv.join(" ")}`);
      assert(argv.includes("-y"), `-y is pinned so the prompt cannot hang: ${argv.join(" ")}`);
      assert(argv.includes("--draft"), `--draft on a draft: ${argv.join(" ")}`);
      assert(
        calls.some((c) =>
          c ===
          "glab mr create -s branch -t T -d the body -b main --draft -y",
        ),
        `exec'd as argv of \`glab\`: ${calls}`,
      );
    });
    await check("mrMerge ALWAYS passes --auto-merge=false (SAFETY)", async () => {
      const out = await forge.prMerge(17, "a1".repeat(20));
      assert(out.includes("Merged"), `got ${out}`);
      const cmd = calls.find((c) => c.includes("glab mr merge"));
      assert(cmd !== undefined, `no merge cmd: ${calls}`);
      assert(cmd!.includes("--auto-merge=false"), `SAFETY: missing --auto-merge=false: ${cmd}`);
      assert(
        cmd!.includes(`--sha ${"a1".repeat(20)}`),
        `#1533: missing the head pin --sha: ${cmd}`,
      );
    });
    await check("mrDiff returns the diff text", async () => {
      const diff = await forge.prDiff(17);
      assert(diff.includes("diff --git"), `got ${diff}`);
    });
  }

  {
    const { fn } = mkExec({
      "glab api /projects/:id/merge_requests/17/pipelines": {
        stdout: JSON.stringify([{ id: 5001, status: "running" }]),
      },
      "/projects/:id/pipelines/5001/jobs?per_page=100&page=1": { stdout: JSON.stringify(GL_JOBS) },
    });
    const forge = createForge(det, { execFn: fn });
    await check("prChecks lists the open pipeline's jobs", async () => {
      const checks = await forge.prChecks(17);
      assert(checks.length === 2, `len ${checks.length}`);
      assert(checks[0]!.name === "build", "first name");
      assert(checks[0]!.state === "SUCCESS", `state ${checks[0]!.state}`);
    });
  }

  // The head pin's evidence: `prChecks` keeps only the rows, so a caller that must
  // say WHICH commit they ran at reads the pipeline by id instead — and the commit
  // comes from the pipeline row, not the jobs list, which carries none.
  {
    const head = "b".repeat(40);
    const { fn, calls } = mkExec({
      "glab api /projects/:id/pipelines/5001 --output json": {
        stdout: JSON.stringify({ id: 5001, sha: head, status: "success" }),
      },
      // A pipeline with no jobs answers `[]`; an empty reply is no answer (#3514).
      "/projects/:id/pipelines/5001/jobs?per_page=100&page=1": { stdout: "[]" },
    });
    const forge = createForge(det, { execFn: fn });
    await check("glPipelineJobs reports the commit the pipeline built", async () => {
      const read = await forge.glPipelineJobs!(5001);
      assert(read.rows.length === 0, `rows ${read.rows.length}`);
      assert(read.pipelineSha === head, `sha ${String(read.pipelineSha)}`);
      assert(
        calls.some((c: string) => /\/pipelines\/5001 --output json/.test(c)),
        `no pipeline read in ${JSON.stringify(calls)}`,
      );
      assert(
        calls.some((c: string) => /\/pipelines\/5001\/jobs/.test(c)),
        `no jobs read in ${JSON.stringify(calls)}`,
      );
    });
  }
  // A pipeline row that names no commit must not hand back a sha the step could
  // pin to — absence, not a guess.
  {
    const { fn } = mkExec({
      "glab api /projects/:id/pipelines/5002 --output json": {
        stdout: JSON.stringify({ id: 5002, status: "running" }),
      },
      // A pipeline with no jobs answers `[]`; an empty reply is no answer (#3514).
      "/projects/:id/pipelines/5002/jobs?per_page=100&page=1": { stdout: "[]" },
    });
    const forge = createForge(det, { execFn: fn });
    await check("glPipelineJobs says nothing when the pipeline names no commit", async () => {
      const read = await forge.glPipelineJobs!(5002);
      assert(read.pipelineSha === undefined, `sha ${String(read.pipelineSha)}`);
    });
  }

  {
    const head = "b".repeat(40);
    const jobsCmd = "/projects/:id/pipelines/5001/jobs";
    const rows = Array.from({ length: GL_JOBS_PAGE }, (_, i) => ({
      name: `job-${String(i)}`,
      status: "success",
    }));
    const { fn, calls } = mkExec({
      [`${jobsCmd}?per_page=100&page=1`]: { stdout: JSON.stringify(rows) },
      [`${jobsCmd}?per_page=100&page=2`]: { stdout: JSON.stringify([{ name: "x", status: "failed" }]) },
      "glab api /projects/:id/pipelines/5001 --output json": {
        stdout: JSON.stringify({ id: 5001, sha: head, status: "success" }),
      },
    });
    const forge = createForge(det, { execFn: fn });
    await check("glPipelineJobs hides a list that ran past its page", async () => {
      const read = await forge.glPipelineJobs!(5001);
      assert(read.truncated, `truncated ${String(read.truncated)}`);
      assert(
        read.rows.length === GL_JOBS_PAGE,
        `rows ${read.rows.length}: a truncated read still reports the page it saw, so the caller can name it`,
      );
      assert(
        calls.every((c: string) => !c.includes("jobs") || c.includes("per_page=100")),
        `a jobs read asked no page size, so GitLab's default 20 applied: ${JSON.stringify(calls)}`,
      );
      assert(
        calls.filter((c: string) => c.includes(jobsCmd)).length === 2,
        `expected the page plus one probe: ${JSON.stringify(calls)}`,
      );
    });
  }
  // A jobs page that is not a list is the forge's fault, and a partial list is
  // never handed to a caller who would grade it as the whole pipeline.
  {
    const { fn } = mkExec({
      "/projects/:id/pipelines/5003/jobs": { stdout: "{}" },
    });
    const forge = createForge(det, { execFn: fn });
    await check("glPipelineJobs throws rather than map a non-list page", async () => {
      let rejected: Error | undefined;
      try {
        await forge.glPipelineJobs!(5003);
      } catch (e) {
        rejected = e as Error;
      }
      assert(rejected !== undefined, "should have thrown");
      assert(/not an array/.test(rejected?.message ?? ""), `wrong error: ${String(rejected?.message)}`);
    });
  }

  // (direct mapper tests + parsePrNumberFromResponse shape/anchor cases
  //  live in test-forge-mapping-shapes.ts — split at the 500-line seam)

  console.log("");
  if (exitCode !== 0) {
    console.error("FAILURES — see above");
    process.exit(1);
  }
  console.log("All forge-gitlab tests passed.");
}

main();
