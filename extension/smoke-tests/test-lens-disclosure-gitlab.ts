#!/usr/bin/env bun
/** GitLab lens disclosure: the canonical notes post and its failure semantics. */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { postLensResidualDisclosure } from "../src/lens-review-residuals.ts";
import type { LensReviewSummary } from "../src/lens-review.ts";
import { lensResidualsMarker } from "../src/merge-guard-round-cap.ts";
import { commandOf } from "./lib/argv-shell.ts";
import { withEnv } from "./lib/env-scope.ts";

let exit = 0;
function assert(cond: unknown, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const summary: LensReviewSummary = {
  verdict: "ISSUES_FOUND",
  totalFindings: 1,
  bySeverity: { CRITICAL: 0, HIGH: 0, MEDIUM: 1, LOW: 0 },
  lenses: [],
  findings: [
    {
      severity: "MEDIUM",
      path: "src/a.ts",
      line: 10,
      title: "a finding",
      lens: "SIMPLICITY",
    },
  ],
} as LensReviewSummary;

function repoDir(): string {
  return mkdtempSync(path.join(tmpdir(), "pi-lens-disclosure-gitlab-"));
}

async function disclose(failPost = false): Promise<{
  note: string;
  calls: string[];
  body: string;
  dir: string;
}> {
  const dir = repoDir();
  const calls: string[] = [];
  let body = "";
  const execFn = async (cmd0: string, opts?: { argv?: string[] }): Promise<{ stdout: string }> => {
    const cmd = commandOf(cmd0, opts);
    calls.push(cmd);
    if (cmd.includes("glab mr view 12 --output json")) {
      return { stdout: JSON.stringify({ source_branch: "feature/x", target_branch: "main" }) };
    }
    if (cmd.includes("git config --get remote.")) {
      return { stdout: "git@gitlab.com:o/r.git\n" };
    }
    if (cmd.includes("git remote")) return { stdout: "origin\n" };
    if (cmd.includes("git fetch")) return { stdout: "" };
    if (cmd.includes("symbolic-ref")) return { stdout: "origin/main\n" };
    if (cmd.includes("git merge-base")) return { stdout: "mb0000\n" };
    if (cmd.includes("patch-id")) return { stdout: "p42 0000\n" };
    if (cmd.includes("git diff")) return { stdout: "diff\n" };
    if (cmd.includes('glab api "/projects/:id/merge_requests/12/notes"')) {
      return {
        stdout: JSON.stringify([
          { id: 12, body, web_url: "https://gitlab.com/o/r/-/merge_requests/12#note_12" },
        ]),
      };
    }
    if (cmd.includes("glab api --method POST") || cmd.includes("glab mr note 12")) {
      if (failPost) throw new Error("glab: post refused (stub)");
      const file = /body=@([^"\s]+)/.exec(cmd)?.[1] ?? /--body-file "?([^"\s]+)"?/.exec(cmd)?.[1];
      if (file) body = readFileSync(file, "utf8");
      return {
        stdout: JSON.stringify({
          id: 12,
          web_url: "https://gitlab.com/o/r/-/merge_requests/12#note_12",
        }),
      };
    }
    throw new Error(`unexpected exec: ${cmd}`);
  };
  try {
    const note = await withEnv(
      {
        PI_ENSEMBLE_FORGE: "gitlab",
        PI_ENSEMBLE_PUBLIC_HYGIENE: "0",
      },
      () =>
        postLensResidualDisclosure({
          summary,
          branch: "feature/x",
          pr: 12,
          cwd: dir,
          execFn,
        }),
    );
    return { note, calls, body, dir };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

// The default is the forge layer's JSON notes POST, with the body read from its file.
{
  const result = await disclose();
  try {
    const post = result.calls.find((c) => c.includes("glab api --method POST"));
    assert(result.note === "", `the default disclosure succeeds (${result.note})`);
    assert(post !== undefined, "the default disclosure uses the MR notes API");
    assert(
      post?.includes('--header "Content-Type: application/json"') === true,
      "the JSON content type is explicit",
    );
    assert(
      post?.includes('--field "body=@') === true,
      "the body is read from the file, not posted as a path",
    );
    const file = /--field "body=@([^"]+)"/.exec(post ?? "")?.[1];
    assert(
      file !== undefined &&
        post ===
          `glab api --method POST --header "Content-Type: application/json" --field "body=@${file}" /projects/:id/merge_requests/12/notes`,
      "the complete MR-notes command is pinned, including its JSON file transport",
    );
    assert(
      result.calls.includes('glab api "/projects/:id/merge_requests/12/notes" --output json'),
      "the confirmation reads the same MR notes endpoint as the merge guard",
    );
    assert(
      result.body.includes("a finding") &&
        result.body.includes(lensResidualsMarker("feature/x", "p42")),
      "the posted file contains the residual text and the exact guard marker",
    );
    assert(
      !result.calls.some((c) => c.includes("glab mr note")),
      "the default never uses the legacy mr note command",
    );
  } finally {
    rmSync(result.dir, { recursive: true, force: true });
  }
}

// The default arm has the same fail-closed result and never falls back to mr note.
{
  const result = await disclose(true);
  try {
    assert(
      result.note.includes("disclosure FAILED"),
      "a refused default post returns the disclosure failure",
    );
    assert(
      result.calls.filter((c) => c.includes("glab api --method POST")).length === 1,
      "a refused default post is attempted once",
    );
    assert(
      !result.calls.some((c) => c.includes("glab mr note")),
      "a refused default post has no legacy fallback",
    );
  } finally {
    rmSync(result.dir, { recursive: true, force: true });
  }
}

console.log(
  `\n${exit === 0 ? "GitLab lens disclosure green" : "GitLab lens disclosure RED"} — exit ${exit}`,
);
process.exit(exit);
