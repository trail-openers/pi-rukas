/**
 * test-forge-empty-list-reply.ts — a list command that prints nothing has not
 * answered. `gh` and `glab` print `[]` for an empty list, so an empty reply is
 * refused, never read as zero rows (#3514).
 *
 * Covers the list readers that parsed `stdout || "[]"`: the GitHub checks behind
 * merge readiness, the CI job list a run log is read from, the GitLab jobs pages
 * and the GitLab pipelines list. Each case also shows that `[]` is still an
 * empty list.
 *
 * Run: cd extension && bun run smoke-tests/test-forge-empty-list-reply.ts
 */

import { forgeChecks } from "../src/forge-checks.ts";
import { ciRunLog, failedCiJobs } from "../src/forge-ci-log.ts";
import { asArray, listReplyJson } from "../src/forge-mapping.ts";
import { checkGithubReadiness } from "../src/forge-merge.ts";
import { GL_JOBS_PAGE, glPipelineJobs } from "../src/forge-pipeline.ts";
import type { ForgeRun } from "../src/forge-pipeline.ts";
import { GH_PR } from "./forge-fixtures.ts";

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

async function rejects(p: Promise<unknown>, what: string): Promise<string> {
  try {
    await p;
  } catch (e) {
    return String((e as Error)?.message ?? e);
  }
  throw new Error(`${what} was read as an answer`);
}

/** A `run` seam that answers each command by the first key it contains. */
function fakeRun(replies: Array<[string, string]>): ForgeRun {
  return async (cmd, map) => {
    const hit = replies.find(([key]) => cmd.includes(key));
    if (hit === undefined) throw new Error(`unexpected command: ${cmd}`);
    return map(hit[1]);
  };
}

const glJob = (id: number) => ({ id, name: `job-${id}`, status: "success" });

async function main() {
  console.log("a list reply of nothing at all:");

  await check("listReplyJson refuses an empty reply and parses []", () => {
    let threw = false;
    try {
      listReplyJson(" \n");
    } catch {
      threw = true;
    }
    assert(threw, "an empty reply parsed");
    const parsed = listReplyJson("[]");
    assert(Array.isArray(parsed) && parsed.length === 0, "[] is not an empty list");
    assert(asArray("[]").length === 0, "asArray([]) has rows");
  });

  await check("merge readiness is not CLEAN when gh pr checks prints nothing", async () => {
    const execFn = async (cmd: string) => ({
      stdout: cmd.startsWith("gh pr view") ? JSON.stringify(GH_PR) : "",
    });
    const result = await checkGithubReadiness(execFn, "/repo", 17);
    assert(result.ok === false, "an empty checks reply graded the PR ready");
    if (!result.ok) assert(result.reason.includes("checks"), `reason ${result.reason}`);
  });

  await check("merge readiness still reads [] checks as no rows", async () => {
    const execFn = async (cmd: string) => ({
      stdout: cmd.startsWith("gh pr view") ? JSON.stringify(GH_PR) : "[]",
    });
    const result = await checkGithubReadiness(execFn, "/repo", 17);
    assert(result.ok, `[] checks refused: ${result.ok ? "" : result.reason}`);
    if (result.ok) assert(result.readiness === "CLEAN", `readiness ${result.readiness}`);
  });

  await check("an empty CI job list is not a green run", async () => {
    let threw = false;
    try {
      failedCiJobs("github", "");
    } catch {
      threw = true;
    }
    assert(threw, "failedCiJobs read an empty reply as no failed job");
    const execFn = async () => ({ stdout: "" });
    await rejects(ciRunLog(execFn, "github", "/repo", "acme", "widget", 5), "an empty job list");
    assert(failedCiJobs("gitlab", "[]").length === 0, "[] has failed jobs");
  });

  await check("a GitLab jobs probe page that prints nothing is not 'no more rows'", async () => {
    const full = JSON.stringify(Array.from({ length: GL_JOBS_PAGE }, (_, i) => glJob(i + 1)));
    const run = fakeRun([
      ["&page=1", full],
      ["&page=2", ""],
    ]);
    await rejects(glPipelineJobs(run, 7), "an empty probe page");
    const done = await glPipelineJobs(
      fakeRun([
        ["&page=1", full],
        ["&page=2", "[]"],
      ]),
      7,
    );
    assert(!done.truncated && done.rows.length === GL_JOBS_PAGE, "[] probe page misread");
  });

  await check("a GitLab jobs first page that prints nothing is refused", async () => {
    await rejects(glPipelineJobs(fakeRun([["&page=1", ""]]), 7), "an empty first page");
  });

  await check("PR checks refuse an empty reply on both forges", async () => {
    const gh = forgeChecks({ forge: "github", run: fakeRun([["gh pr checks", ""]]) });
    await rejects(gh.prChecks(17), "an empty gh checks reply");
    const gl = forgeChecks({ forge: "gitlab", run: fakeRun([["/pipelines", ""]]) });
    await rejects(gl.prChecks(17), "an empty glab pipelines reply");
    const glNone = forgeChecks({ forge: "gitlab", run: fakeRun([["/pipelines", "[]"]]) });
    assert((await glNone.prChecks(17)).length === 0, "[] pipelines has checks");
  });

  console.log("");
  if (exitCode !== 0) {
    console.error("FAILURES — see above");
    process.exit(1);
  }
  console.log("All empty-list-reply tests passed.");
}

main().catch((e) => {
  console.error("unhandled:", e);
  process.exit(1);
});
