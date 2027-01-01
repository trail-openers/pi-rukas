#!/usr/bin/env bun
/**
 * #2940 AC3 / AC4 / AC5 / AC8 — the kept spec, and the outcomes that name it.
 *
 * AC8: a NON-DRY run whose create throws leaves the kept spec on disk and the
 *      failure report names its path. (`settlePlanCache` only had the dryRun and
 *      issueUrl arms, so this path wrote nothing before the fix.)
 * AC5: every file a filing writes carries a per-run suffix — two filings in flight
 *      produce two files, never one overwritten file.
 * AC3: when the compact create succeeds and the full-text comment fails, the result
 *      is a DISTINCT outcome naming the issue and the kept spec, never folded into
 *      the create error, and rendered by its own arm.
 * AC4: the kept bytes are the UNCOMPACTED drafted text, and a rerun files them.
 *
 * Each row uses its own scratch project root, so a filing never writes into the
 * checkout the suite runs from.
 */

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderPlanResult } from "../src/plan-report.ts";
import { fileIssue } from "../src/plan-filing.ts";
import { createForge } from "../src/forge.ts";
import type { Forge } from "../src/forge.ts";
import { keptSpecDir } from "../src/plan-kept-spec.ts";
import { GH_ISSUE, ghDetection } from "./forge-fixtures.ts";
import { bodyEcho } from "./lib/forge-body-echo.ts";

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

async function scratch(): Promise<string> {
  return mkdtemp(`${tmpdir()}/plan-kept-2940-`);
}

/** Files under the kept-spec directory (the per-run artefacts a filing wrote). */
async function keptFiles(repo: string): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  return (await readdir(keptSpecDir(repo)).catch(() => [] as string[])).sort();
}

function forgeOf(opts: {
  createError?: unknown;
  commentError?: unknown;
  url?: string;
}): { forge: Forge; created: string[]; commented: string[] } {
  const created: string[] = [];
  const commented: string[] = [];
  const forge = {
    issueCreate: (_t: string, body: string) => {
      created.push(body);
      return opts.createError === undefined
        ? Promise.resolve({ url: opts.url ?? "https://github.com/t/t/issues/9", number: 9 })
        : Promise.reject(opts.createError);
    },
    issueComment: (_n: number, body: string) => {
      commented.push(body);
      return opts.commentError === undefined
        ? Promise.resolve("https://github.com/t/t/issues/9#note_1")
        : Promise.reject(opts.commentError);
    },
  } as unknown as Forge;
  return { forge, created, commented };
}

const resolver = (forge: Forge) => () => Promise.resolve(forge);
const bigBody = `${"## Acceptance criteria\n\n- 汉字 criterion\n".repeat(200)}\n${"z".repeat(1000)}`;

// ------------------------------------------- AC8: a failed create keeps the spec

{
  const repo = await scratch();
  const { forge, created } = forgeOf({ createError: new Error("glab: create refused") });
  const r = await fileIssue(repo, "Kept after refusal", bigBody, resolver(forge));
  assert(created.length === 1, "the create was attempted once");
  assert(r.url === undefined, "nothing was filed");
  assert(r.keptSpec !== undefined, "the result names the kept spec");
  assert(
    r.failure?.keptSpecFile === r.keptSpec,
    "the failure carries the same kept-spec path the result does",
  );
  assert(
    (r.failure?.detail ?? "").includes(r.keptSpec ?? "(none)"),
    "the failure DETAIL names the kept-spec path",
  );
  const files = await keptFiles(repo);
  const kept = files.filter((f) => !f.startsWith("claim-"));
  assert(kept.length === 1, `exactly ONE kept spec file on disk (${files.join(", ")})`);
  assert(kept[0]?.startsWith("kept-after-refusal-") === true, "the name carries the plan's slug");
  assert(/\.json$/.test(kept[0] ?? ""), "the kept file is a JSON artefact");
  // The bytes are the UNCOMPACTED draft (AC4).
  const { readFile } = await import("node:fs/promises");
  const parsed = JSON.parse(
    await readFile(join(keptSpecDir(repo), kept[0] as string), "utf8"),
  ) as { title: string; spec: string };
  assert(parsed.title === "Kept after refusal", "the kept file records the title");
  assert(parsed.spec === bigBody, "the kept bytes are the WHOLE drafted spec, uncompacted");
  // And the report renders it.
  const rendered = renderPlanResult(
    {
      filed: false,
      title: "Kept after refusal",
      spec: bigBody,
      type: "bug",
      gaps: [],
      priorContext: [],
      filingFailure: r.failure,
      keptSpec: r.keptSpec,
    } as never,
    false,
  );
  assert(
    rendered.includes(r.keptSpec ?? "(none)"),
    "the operator report names the kept-spec path in the FILING STATUS section",
  );
  assert(
    rendered.includes("KEPT SPEC"),
    "the report labels the line so it is not mistaken for spec text",
  );
  // The kept file is the ONLY complete copy of the overflow text until the comment is
  // posted, and the remedy is to POST it as the issue's first comment — not to file
  // again. An operator holding a gap report and no other instruction has refiled
  // duplicates from these files, so the one place they read has to say what to do.
  const posted = renderPlanResult(
    {
      filed: false,
      title: "Overlow comment failed",
      spec: bigBody,
      type: "bug",
      gaps: [],
      priorContext: [],
      filingFailure: {
        reason: "created-comment-failed",
        detail: "the issue exists; the overflow comment did not post",
        keptSpecFile: "/tmp/plan-kept/kept.json",
      },
      keptSpec: "/tmp/plan-kept/kept.json",
      issueUrl: "https://gitlab.example/-/issues/9",
      issueNumber: 9,
    } as never,
    false,
  );
  assert(
    posted.includes("do NOT re-file") &&
      posted.includes("first comment") &&
      posted.includes("/tmp/plan-kept/kept.json"),
    "a `created-comment-failed` report tells the operator to post the kept text as the issue's first comment, not to re-file",
  );
}

// ------------------------------------------- AC5: two concurrent filings, two files

{
  const repo = await scratch();
  // The interleaving a fixed recovery path needed to overwrite one run's bytes with
  // the other's: filing A has written its kept bytes and is inside the create call
  // when filing B writes its own. Both stubs SUCCEED, so neither removes anything
  // and the directory holds both files when it is inspected — proving the per-run
  // suffix rather than proving that a delete ran.
  const writes: string[] = [];
  const real = await import("node:fs/promises");
  const spy = {
    issueCreate: (title: string, body: string) => {
      writes.push(title + ":" + body.length);
      // REFUSED, so this filing's kept bytes stay on disk for the count: a filing
      // that lands removes its own file, and the row is about two files existing.
      return Promise.reject(new Error("the forge refused this create"));
    },
    issueComment: () => Promise.resolve("x"),
  } as unknown as Forge;
  // A is held inside its create until B has finished, so the two kept writes are
  // genuinely in flight together rather than one after the other.
  let releaseA: () => void = () => {};
  const holdA = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  const heldForge = {
    issueCreate: () => holdA.then(() => Promise.reject(new Error("the forge refused this create"))),
    issueComment: () => Promise.resolve("x"),
  } as unknown as Forge;
  const first = fileIssue(repo, "Concurrent title", bigBody, () => Promise.resolve(heldForge));
  // Let A reach its create (its kept file is on disk), then run B to completion.
  await new Promise((r) => setTimeout(r, 25));
  const second = await fileIssue(repo, "Concurrent title", bigBody, () => Promise.resolve(spy));
  releaseA();
  const ra = await first;
  void writes;
  void real;
  const kept = (await keptFiles(repo)).filter((f) => !f.startsWith("claim-"));
  assert(
    kept.length === 2,
    `two concurrent filings produced TWO kept files (${kept.join(", ") || "none"})`,
  );
  assert(
    ra.keptSpec !== undefined && second.keptSpec !== undefined && ra.keptSpec !== second.keptSpec,
    "each filing names its OWN file (no shared fixed path)",
  );
  const claims = (await keptFiles(repo)).filter((f) => f.startsWith("claim-"));
  assert(claims.length === 2, `two claim markers, one per filing (${claims.length})`);
}

// ------------------------------------------- a successful filing removes its kept file

{
  const repo = await scratch();
  const { forge } = forgeOf({});
  const r = await fileIssue(repo, "Filed cleanly", bigBody, resolver(forge));
  assert(r.url !== undefined, "the filing landed");
  const kept = (await keptFiles(repo)).filter((f) => !f.startsWith("claim-"));
  assert(kept.length === 0, `a filing that landed kept nothing behind (${kept.join(", ")})`);
  assert(r.keptSpec !== undefined, "the success still names where the bytes WERE kept");
}

// ------------------------------------------- AC3: filed, but the comment failed

{
  const repo = await scratch();
  const { forge, created, commented } = forgeOf({ commentError: new Error("note refused") });
  const r = await fileIssue(repo, "Filed without the comment", bigBody, resolver(forge));
  assert(created.length === 1, "one create");
  assert(commented.length === 1, "one comment attempt");
  assert(r.url !== undefined, "the issue EXISTS — this is not a create failure");
  assert(
    r.failure?.reason === "created-comment-failed",
    `the outcome is its own reason (got ${String(r.failure?.reason)})`,
  );
  assert(
    r.failure?.reason !== "create-error",
    "the outcome is never folded into the create error",
  );
  assert(r.failure?.issueUrl === r.url, "the outcome names the created issue");
  assert(r.failure?.keptSpecFile !== undefined, "the outcome names the kept spec");
  const rendered = renderPlanResult(
    {
      filed: true,
      title: "Filed without the comment",
      spec: bigBody,
      type: "bug",
      gaps: [],
      priorContext: [],
      issueUrl: r.url,
      filingFailure: r.failure,
      keptSpec: r.keptSpec,
    } as never,
    false,
  );
  assert(
    rendered.includes("PLAN FILED WITH A GAP"),
    "the result renderer has its OWN arm for it (never 'Nothing was filed')",
  );
  assert(
    !rendered.includes("Nothing was filed"),
    "the report never claims nothing was filed when an issue exists",
  );
  assert(
    rendered.includes("AN ISSUE WAS CREATED"),
    "the report warns that re-filing would duplicate the issue",
  );
}

// ------------------------------------------- AC2/AC4: a normalised overflow comment files cleanly

{
  const repo = await scratch();
  const specBody = [
    "## Spec (pi-spec v1)",
    "",
    "```pi-spec v1",
    JSON.stringify({
      problem: "A filing whose overflow contains transport controls.",
      criteria: [{ id: "AC1", text: "The filing succeeds.", verify: "test" }],
      size: "S",
    }),
    "```",
    "",
    "## Acceptance criteria",
    "",
    "- The filing succeeds.",
    "",
    "## Context & motivation",
    "",
    `alpha\u0007bravo\u000bcharlie\u000cdelta\u0000echo\rfoxtrot ${"x".repeat(5000)}`,
  ].join("\n");
  let createdBody = "";
  let postedComment = "";
  const execFn = async (cmd: string) => {
    if (cmd.startsWith("gh issue create")) {
      createdBody = bodyEcho(cmd) ?? "";
      return { stdout: "https://github.com/acme/widget/issues/9\n" };
    }
    if (cmd.startsWith("gh issue comment")) {
      postedComment = bodyEcho(cmd) ?? "";
      return { stdout: "https://github.com/acme/widget/issues/9#issuecomment-1\n" };
    }
    if (cmd === "gh issue view 9 --json comments") {
      const stored = postedComment
        .replaceAll("\u0007", "")
        .replaceAll("\u000b", "")
        .replaceAll("\u000c", "")
        .replaceAll("\u0000", "")
        .replaceAll("\r", "");
      return { stdout: JSON.stringify({ comments: [{ id: 1, body: stored }] }) };
    }
    if (cmd.startsWith("gh issue view 9 --json")) {
      return {
        stdout: JSON.stringify({
          ...GH_ISSUE,
          number: 9,
          body: createdBody,
          url: "https://github.com/acme/widget/issues/9",
        }),
      };
    }
    throw new Error(`unexpected forge command: ${cmd}`);
  };
  const forge = createForge(ghDetection("acme", "widget"), {
    execFn,
    visibility: async () => false,
  });
  const result = await fileIssue(repo, "Control filing", specBody, () => Promise.resolve(forge));
  assert(result.failure === undefined, `the filing is reported as complete (${String(result.failure?.reason)})`);
  assert(result.url === "https://github.com/acme/widget/issues/9", "the filed issue URL is returned");
  assert(postedComment.length > 0, "the full spec travelled as the overflow comment");
  assert(
    postedComment.includes("\u0007") && postedComment.includes("\r"),
    "the fake received the offending characters in the full-text comment",
  );
}

// ------------------------------------------- headless: a distinct failure reason

{
  const { planExit } = await import("../src/headless/plan.ts");
  const filedGap = planExit(
    {
      filed: true,
      issueUrl: "https://github.com/t/t/issues/9",
      filingFailure: { reason: "created-comment-failed" },
    } as never,
    false,
  );
  const failed = planExit(
    { filed: false, filingFailure: { reason: "create-error" } } as never,
    false,
  );
  assert(
    filedGap.status !== failed.status,
    `the headless mapping gives the filed-gap outcome its own reason (${filedGap.status} vs ${failed.status})`,
  );
  assert(
    filedGap.exitCode !== failed.exitCode,
    `and its own exit code (${String(filedGap.exitCode)} vs ${String(failed.exitCode)}) — a caller that retried the failure would file a duplicate`,
  );
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
