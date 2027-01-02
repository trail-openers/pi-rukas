#!/usr/bin/env bun
/**
 * Lens prompts and the branch read: `readFileAtBranch` can return the BRANCH
 * version of a changed file explicitly, while the lens prompt leaves the
 * reviewer child's directory commit to the reviewer-tree note.
 *
 * The reviewed diff is built from `origin/<base>..origin/<branch>`. The first
 * block builds a REAL git repo with an on-disk base checkout and asserts the
 * explicit branch read returns the change the on-disk copy lacks; reviewer
 * tree isolation is covered separately.
 *
 * The blocking BAR is a separate concern with its own suite — `test-review-bar.ts`
 * (split out for AGENTS.md §12's file-size limit).
 */

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { lensPromptFor } from "../src/lens-review-format.ts";
import { buildLensRoster } from "../src/lens-roster.ts";
import { pathsInDiff, readFileAtBranch } from "../src/work-driver-diff.ts";
import { assert, failureCount } from "./lib/review-bar-helpers.ts";

const execFileAsync = promisify(execFile);
const sh = async (cmd: string, cwd: string) => {
  const { stdout } = await execFileAsync("sh", ["-c", cmd], { cwd, maxBuffer: 4 * 1024 * 1024 });
  return stdout;
};

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pi-lens-evidence-"));

// The repo's own skill/ dir is the offline stand-in for the installed skills
// dir (never ~/.pi). Lens lookups are by name, not by array index — the
// roster is data now and its length is not 6 by contract.
const EVIDENCE_ROSTER = buildLensRoster(path.resolve(import.meta.dirname, "..", "..", "skill"));
const LENS_SIMPLE = EVIDENCE_ROSTER.find((e) => e.name === "SIMPLICITY")!;
const LENS_SECURITY = EVIDENCE_ROSTER.find((e) => e.name === "SECURITY")!;

// ------------------- the explicit branch-read canary, against a real detached worktree

{
  const origin = path.join(tmp, "origin.git");
  const repo = path.join(tmp, "repo");
  await fs.mkdir(repo, { recursive: true });
  await sh(`git init -q --bare "${origin}"`, tmp);
  await sh(
    `git init -q && git config user.email t@t && git config user.name t && git remote add origin "${origin}"`,
    repo,
  );

  // Base: the file says 30 seconds, at what will be line 3.
  await fs.mkdir(path.join(repo, "docs"), { recursive: true });
  // The contradicting line must be FAR from the change, or git's 3 lines of
  // context would include it and there would be no problem to solve.
  const filler = Array.from({ length: 70 }, (_, i) => `Paragraph ${i + 1} of the guide.`).join(
    "\n",
  );
  const BASE = `# Deploy\n\nThe default timeout is 30 seconds.\n${filler}\n`;
  await fs.writeFile(path.join(repo, "docs/deployment.md"), BASE);
  await sh("git add -A && git commit -q -m base && git push -q origin HEAD:main", repo);
  const baseSha = (await sh("git rev-parse HEAD", repo)).trim();

  // Branch: a paragraph is appended that CONTRADICTS the line above.
  const BRANCH = `${BASE}\nOperators should assume there is no timeout at all.\n`;
  await fs.writeFile(path.join(repo, "docs/deployment.md"), BRANCH);
  await sh(
    "git checkout -q -b feature/x && git add -A && git commit -q -m branch && git push -q origin feature/x",
    repo,
  );

  // Put the repo back at base to make the on-disk/branch distinction explicit.
  await sh(`git checkout -q ${baseSha}`, repo);
  const onDisk = await fs.readFile(path.join(repo, "docs/deployment.md"), "utf8");
  assert(
    onDisk === BASE && !onDisk.includes("no timeout at all"),
    "canary: the detached base checkout contains the BASE version — the change is not there",
  );

  const atBranch = await readFileAtBranch(repo, "feature/x", "docs/deployment.md");
  assert(atBranch === BRANCH, "readFileAtBranch returns the BRANCH version, not what is on disk");

  const diff = await sh("git diff origin/main..origin/feature/x", repo);
  assert(
    diff.includes("no timeout at all") && !diff.includes("30 seconds"),
    "...and the diff alone contains the new claim but NOT the line it contradicts — the whole problem",
  );

  // A code-only diff has no prose files; its paths are read from the header.
  const codeDiff = "--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1,1 +1,2 @@\n x\n+const y = 1;\n";
  assert(pathsInDiff(codeDiff).join() === "src/x.ts", "pathsInDiff on a code diff");

  const missing = await readFileAtBranch(repo, "feature/x", "docs/nope.md");
  assert(missing === undefined, "a file absent at the branch yields undefined, not a throw");
  assert(
    (await readFileAtBranch(repo, "feature/x; rm -rf /", "docs/deployment.md")) === undefined,
    "a ref that is not a plain name is rejected before it reaches the shell",
  );

  // Every lens must be told not to infer its directory's commit from the diff.
  const prompt = lensPromptFor(LENS_SIMPLE, diff, "ctx", undefined, EVIDENCE_ROSTER);
  assert(
    /## Your working directory/i.test(prompt) &&
      !/base commit/.test(prompt) &&
      /this prompt does not establish one/.test(prompt),
    "every lens prompt leaves the directory commit to the reviewer-tree note",
  );
}


// #952 — canary: the exact stop sentence must appear in BOTH terminal branches
// of lensPromptFor. The findings branch (above) is already covered by the
// prompt assertion; the clean-lane branch ("If you find nothing… one-sentence
// summary") is the one with zero existing prompt-text coverage.
{
  const STOP_SENTENCE =
    // #1847 — the sentence now also tells the child its skill is inlined, so a
    // lens that finished could not go and re-open it (the reload this issue
    // deletes). The rest of the sentence is unchanged and still exact.
    "After writing your summary, STOP — no further tool calls. Do not re-read files (your skill is inlined above — do not open it), re-run commands or re-scan the diff; the summary is your terminal output.";
  const findingsBranch = lensPromptFor(LENS_SIMPLE, "diff", "ctx", undefined, EVIDENCE_ROSTER);
  const cleanLaneBranch = lensPromptFor(LENS_SECURITY, "diff", "ctx", undefined, EVIDENCE_ROSTER);
  assert(
    findingsBranch.includes(STOP_SENTENCE),
    "#952 canary: findings-expected branch carries the exact stop sentence",
  );
  assert(
    cleanLaneBranch.includes(STOP_SENTENCE),
    "#952 canary: clean-lane (no-findings) branch carries the exact stop sentence",
  );
  // Both branches end with the stop sentence as the final non-blank line.
  const lastLine = (s: string) => [...s.split("\n").reverse()].find((l) => l.trim() !== "") ?? "";
  assert(
    lastLine(findingsBranch) === STOP_SENTENCE,
    "#952 canary: stop sentence is the LAST line of the findings branch",
  );
  assert(
    lastLine(cleanLaneBranch) === STOP_SENTENCE,
    "#952 canary: stop sentence is the LAST line of the clean-lane branch",
  );
}

await fs.rm(tmp, { recursive: true, force: true });
console.log(`\nexit ${failureCount() === 0 ? 0 : 1}`);
process.exit(failureCount() === 0 ? 0 : 1);
