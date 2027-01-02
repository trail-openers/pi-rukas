/**
 * test-forge-mapping-shapes.ts — pure mapper behaviour for the forge
 * adapter (S2 of epic #608), split out of test-forge-gitlab.ts /
 * test-forge-github.ts at the 500-line seam (AGENTS.md §12).
 *
 * Covers the SHARED parsing/mapping primitives that don't belong to one
 * forge's path:
 *   - `parsePrNumberFromResponse`: plain-URL vs JSON tolerance, and the
 *     anchor/whitespace capture rule (the URL must NOT carry a `#fragment`)
 *   - `mapGlIssue`: required-field failure (missing iid)
 *   - `mapGlMr`: field normalisation
 *   - `mapGlPipelineJobs`: status uppercasing
 *   - `mapGlRepo`: merge-method boolean derivation
 *
 * Run: cd extension && bun run smoke-tests/test-forge-mapping-shapes.ts
 */

import {
  asArray,
  listRowCount,
  mapGlIssue,
  mapGlMr,
  mapGlRepo,
  mapGhIssue,
  mapGhPr,
  mapGhRepo,
  parsePrNumberFromResponse,
} from "../src/forge-mapping.ts";
import { mapGhRun, mapGlPipelineJobs } from "../src/forge-mapping-ci.ts";
import { GH_REPO, GH_RUN_DONE, GL_JOBS, GL_MR, GL_PROJECT } from "./forge-fixtures.ts";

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
  // ── parsePrNumberFromResponse: shape + capture rules ───────────────────
  console.log("parsePrNumberFromResponse:");
  await check("issue URL capture stops at a #anchor fragment", () => {
    const parsed = parsePrNumberFromResponse(
      "see https://gitlab.com/acme/widget/-/issues/42#discussion_r123 for details",
    );
    assert(parsed !== undefined, "parsed");
    assert(parsed!.number === 42, `number ${parsed!.number}`);
    assert(
      parsed!.url === "https://gitlab.com/acme/widget/-/issues/42",
      `url must stop at # (got ${parsed!.url})`,
    );
  });
  await check("plain URL: gh issue (no anchor)", () => {
    const parsed = parsePrNumberFromResponse("https://github.com/acme/widget/issues/42\n");
    assert(parsed !== undefined && parsed.number === 42, `got ${JSON.stringify(parsed)}`);
    assert(parsed!.url === "https://github.com/acme/widget/issues/42", `url ${parsed!.url}`);
  });
  await check("plain URL: gl merge request (no anchor)", () => {
    const parsed = parsePrNumberFromResponse("https://gitlab.com/acme/widget/-/merge_requests/17\n");
    assert(parsed !== undefined && parsed.number === 17, `got ${JSON.stringify(parsed)}`);
    assert(parsed!.url === "https://gitlab.com/acme/widget/-/merge_requests/17", `url ${parsed!.url}`);
  });
  await check("JSON payload: number + web_url (GitLab)", () => {
    const parsed = parsePrNumberFromResponse(
      JSON.stringify({ iid: 42, web_url: "https://gitlab.com/o/r/-/issues/42" }),
    );
    assert(parsed !== undefined && parsed.number === 42, `got ${JSON.stringify(parsed)}`);
    assert(parsed!.url === "https://gitlab.com/o/r/-/issues/42", `url ${parsed!.url}`);
  });
  await check("JSON payload: number + url (GitHub)", () => {
    const parsed = parsePrNumberFromResponse(
      JSON.stringify({ number: 17, url: "https://github.com/o/r/pull/17" }),
    );
    assert(parsed !== undefined && parsed.number === 17, `got ${JSON.stringify(parsed)}`);
    assert(parsed!.url === "https://github.com/o/r/pull/17", `url ${parsed!.url}`);
  });
  await check("garbage (neither URL nor JSON) → undefined", () => {
    const parsed = parsePrNumberFromResponse("some other output\n");
    assert(parsed === undefined, `got ${JSON.stringify(parsed)}`);
  });

  // ── List replies: no text is not an empty list ─────────────────────────
  console.log("list replies:");
  await check("an empty reply is refused by both list parsers", () => {
    for (const [name, parse] of [
      ["asArray", asArray],
      ["listRowCount", listRowCount],
    ] as const) {
      let error: unknown;
      try {
        parse("");
      } catch (e) {
        error = e;
      }
      assert(error instanceof Error, `${name} accepted an empty reply`);
      assert(/empty reply/.test(error.message), `${name} did not name the empty reply: ${error.message}`);
    }
  });
  await check("[] is an empty list, not a missing reply", () => {
    assert(asArray("[]").length === 0, "asArray returned rows for []");
    assert(listRowCount("[]") === 0, "listRowCount did not count [] as zero");
  });

  // ── Direct mappers (pure functions) ────────────────────────────────────
  console.log("mappers:");
  await check("mapGlIssue throws on missing iid", () => {
    try {
      mapGlIssue({ title: "x", description: "y", state: "opened", web_url: "u" } as Record<
        string,
        unknown
      >);
      throw new Error("should have thrown");
    } catch (e) {
      assert((e as Error).message.includes("iid"), `wrong error: ${(e as Error).message}`);
    }
  });
  await check("mapGlMr normalizes", () => {
    const mr = mapGlMr(GL_MR as Record<string, unknown>);
    assert(mr.number === 17, "number");
    assert(mr.headRefName === "feature/issue-17-x", "head");
    assert(mr.baseRefName === "main", "base");
    assert(mr.state === "OPEN", "state");
  });
  await check("PR mappers carry the post-merge commit oid", () => {
    const mergeCommit = "d".repeat(40);
    const gh = mapGhPr({ number: 1, state: "MERGED", mergeCommit: { oid: mergeCommit } });
    const ghString = mapGhPr({ number: 1, state: "MERGED", mergeCommit });
    const gl = mapGlMr({ ...GL_MR, state: "merged", squash_commit_sha: mergeCommit });
    const glMerge = mapGlMr({ ...GL_MR, state: "merged", merge_commit_sha: mergeCommit });
    assert(gh.mergeCommitOid === mergeCommit, `github merge commit: ${String(gh.mergeCommitOid)}`);
    assert(ghString.mergeCommitOid === mergeCommit, "github string merge commit");
    assert(gl.mergeCommitOid === mergeCommit, `gitlab merge commit: ${String(gl.mergeCommitOid)}`);
    assert(glMerge.mergeCommitOid === mergeCommit, "gitlab merge_commit_sha fallback");
  });
  await check("mapGlPipelineJobs uppercases status", () => {
    const jobs = mapGlPipelineJobs(GL_JOBS as unknown);
    assert(jobs[0]!.state === "SUCCESS", `state ${jobs[0]!.state}`);
  });
  await check("mapGlRepo derives squash from method", () => {
    const r = mapGlRepo(GL_PROJECT as Record<string, unknown>);
    assert(r.squashMergeAllowed === true, "squash");
    assert(r.mergeCommitAllowed === false, "merge");
  });

  // ── GitHub mappers (moved from test-forge-github.ts at the 500-line seam) ──
  console.log("github mappers:");
  await check("mapGhIssue throws on missing number", () => {
    try {
      mapGhIssue({ title: "x", body: "y", state: "OPEN", url: "u" } as Record<string, unknown>);
      throw new Error("should have thrown");
    } catch (e) {
      assert((e as Error).message.includes("number"), `wrong error: ${(e as Error).message}`);
    }
  });
  await check("mapGhPr throws on missing state", () => {
    try {
      mapGhPr({ number: 1, title: "t", body: "b", url: "u" } as Record<string, unknown>);
      throw new Error("should have thrown");
    } catch (e) {
      assert((e as Error).message.includes("state"), `wrong error: ${(e as Error).message}`);
    }
  });
  await check("mapGhRun normalizes snake_case", () => {
    const run = mapGhRun(GH_RUN_DONE as Record<string, unknown>);
    assert(run.id === 901, "id");
    assert(run.status === "COMPLETED", "status");
    assert(run.conclusion === "SUCCESS", "conclusion");
    assert(
      run.url === "https://github.com/acme/widget/actions/runs/901",
      `url is the human page (html_url), not the api URL (${run.url})`,
    );
  });
  await check("mapGhRun takes id, falls back to database_id, refuses neither", () => {
    const modern = mapGhRun({ id: 902, status: "completed", conclusion: "success" });
    assert(modern.id === 902, `id (${modern.id})`);
    const legacy = mapGhRun({ database_id: 903, status: "completed" });
    assert(legacy.id === 903, `database_id fallback (${legacy.id})`);
    let threw = false;
    try {
      mapGhRun({ status: "completed" });
    } catch {
      threw = true;
    }
    assert(threw, "a row with neither id nor database_id is unreadable, not id 0");
  });
  await check("mapGhRepo normalizes", () => {
    const r = mapGhRepo(GH_REPO as Record<string, unknown>);
    assert(r.name === "acme/widget", "name");
    assert(r.owner === "acme", "owner");
  });

  console.log("");
  if (exitCode !== 0) {
    console.error("FAILURES — see above");
    process.exit(1);
  }
  console.log("All forge-mapping-shapes tests passed.");
}

main().catch((e) => {
  console.error("unhandled:", e);
  process.exit(1);
});
