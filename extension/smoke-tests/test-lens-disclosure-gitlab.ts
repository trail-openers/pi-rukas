#!/usr/bin/env bun
/** GitLab lens disclosure: the canonical notes post and its explicit baseline arm. */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { glabLensDisclosureApiEnabled } from "../src/gl-lens-disclosure-switch.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { postLensResidualDisclosure } from "../src/lens-review-residuals.ts";
import type { LensReviewSummary } from "../src/lens-review.ts";
import { lensResidualsMarker } from "../src/merge-guard-round-cap.ts";
import { commandOf } from "./lib/argv-shell.ts";
import { withEnv } from "./lib/env-scope.ts";
import { LIVE_INPUTS } from "./lib/headless-live-inputs.ts";

let exit = 0;
function assert(cond: unknown, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const SWITCH = "PI_ENSEMBLE_GLAB_LENS_DISCLOSURE_API";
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

async function disclose(
  off: boolean,
  failPost = false,
): Promise<{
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
        [SWITCH]: off ? "0" : undefined,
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
  const result = await disclose(false);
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

// The compatibility arm is byte-pinned to the old shell command, only when explicitly requested.
{
  const result = await disclose(true);
  try {
    const post = result.calls.find((c) => c.includes("glab mr note 12"));
    assert(result.note === "", `the explicit baseline arm reaches the stub (${result.note})`);
    const file = /--body-file ("[^"]+")/.exec(post ?? "")?.[1];
    assert(
      file !== undefined && post === `glab mr note 12 --body-file ${file}`,
      "the off arm retains the old shell command byte for byte",
    );
    assert(
      !result.calls.some((c) => c.includes("glab api --method POST")),
      "the off arm does not fall back to the API post",
    );
  } finally {
    rmSync(result.dir, { recursive: true, force: true });
  }
}

// A refused post keeps the existing fail-closed result and never retries another transport.
{
  const result = await disclose(true, true);
  try {
    assert(
      result.note.includes("disclosure FAILED"),
      "a refused baseline post returns the disclosure failure",
    );
    assert(
      !result.calls.some((c) => c.includes("glab api --method POST")),
      "a refused baseline post has no API fallback",
    );
  } finally {
    rmSync(result.dir, { recursive: true, force: true });
  }
}

// The default arm has the same fail-closed result and never falls back to mr note.
{
  const result = await disclose(false, true);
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

// The reader is call-time and only the literal zero turns it off.
for (const [value, expected] of [
  [undefined, true],
  ["0", false],
  ["1", true],
  ["false", true],
  ["", true],
] as const) {
  await withEnv({ [SWITCH]: value }, async () => {
    assert(
      glabLensDisclosureApiEnabled() === expected,
      `the switch reader answers ${expected} for ${String(value)}`,
    );
  });
}

// The switch is registered on every public input surface.
{
  assert(
    HEADLESS_INPUTS.filter((entry) => entry.name === SWITCH && entry.default === true).length === 1,
    "HEADLESS_INPUTS lists the lens disclosure switch once with default on",
  );
  assert(
    LIVE_INPUTS.some(([name]) => name === SWITCH),
    "LIVE_INPUTS lists the lens disclosure reader",
  );
  const docs = readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "docs", "configuration.md"),
    "utf8",
  );
  assert(
    docs.includes(SWITCH) &&
      docs.includes('--field "body=@<file>"') &&
      docs.includes("glab mr note <iid> --body-file <file>"),
    "docs/configuration.md names the switch and both disclosure arms",
  );
}

console.log(
  `\n${exit === 0 ? "GitLab lens disclosure green" : "GitLab lens disclosure RED"} — exit ${exit}`,
);
process.exit(exit);
