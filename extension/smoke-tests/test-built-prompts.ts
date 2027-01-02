#!/usr/bin/env bun
/**
 * Structural assembly gate for the role prompts.
 *
 * This checks presence only: it cannot determine whether a doctrine sentence
 * accurately describes runtime behaviour. That remains a human review
 * judgement, so this test must not be read as semantic prompt verification.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const MANIFESTS = path.join(ROOT, "manifests");
const AGENTS_BASE = path.join(ROOT, "agents-base");
const PROMPTS = path.join(ROOT, "dist", "prompts", "standard");
const BUILD = path.join(ROOT, "build.sh");
const CODEMODE_MODULE = "modules/core/codemode.md";

// Epic #1026 sub-issue 3: the codemode module is capped at 60 lines so the
// built prompts stay lean (the module ships to all six roles).

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// Build the same output this gate inspects. No Pi child or network is used.
execFileSync("bash", [BUILD], {
  cwd: ROOT,
  env: {
    ...process.env,
    PI_ENSEMBLE_BASE: ROOT,
    PROMPTS_DIR: path.join(ROOT, "dist", "prompts"),
  },
  stdio: "ignore",
});

// #2430 — build.sh assembles each prompt into `<agent>.md.tmp-<pid>` beside the
// target and publishes it by `mv -f`. A straggler here means a temp was left
// beside a published prompt (the abort path failed to clean up), so a reader
// could later mistake it for an artefact. `agents-base/` is scanned with it:
// build.sh only reads from that directory, so a temp there is a regression in
// either direction — one it stopped creating, or one the cleanup failed to reach.
for (const dir of [PROMPTS, AGENTS_BASE]) {
  const stragglers = readdirSync(dir).filter((name) => name.includes(".tmp"));
  assert(
    stragglers.length === 0,
    `${path.relative(ROOT, dir)} holds no build temp file (*.tmp*)${stragglers.length ? ` — found ${stragglers.join(", ")}` : ""}`,
  );
}

// #1031 — codemode module heading, asserted per-manifest below.
const codemodeHeading = readFileSync(path.join(ROOT, CODEMODE_MODULE), "utf8").match(/^#{1,6} .+$/m)?.[0];

// The oo prefix ratchet (#1081) lives in test-oo-prompt-hygiene.ts; it replaced
// the fixed-list oo sweep that used to sit here.

for (const manifestName of readdirSync(MANIFESTS).filter((name) => name.endsWith(".manifest"))) {
  const role = manifestName.replace(/\.manifest$/, "");
  const manifestPath = path.join(MANIFESTS, manifestName);
  const manifestLines = readFileSync(manifestPath, "utf8").split("\n");
  assert(
    manifestLines.includes(CODEMODE_MODULE),
    `${role}: manifest references modules/core/codemode.md (replaces oo-command-runner.md)`,
  );
  assert(
    !manifestLines.includes("modules/core/oo-command-runner.md"),
    `${role}: manifest no longer references modules/core/oo-command-runner.md`,
  );
  const promptPath = path.join(PROMPTS, `${role}.md`);
  const prompt = readFileSync(promptPath, "utf8");
  const promptLines = new Set(prompt.split("\n"));
  // #1989 follow-up — the quality-gates module's verification checklist used to
  // read "Before EVERY commit", which contradicted the commit-first doctrine by
  // making a gate a precondition of committing. The checklist is now gated on
  // reporting, asserted through the assembled prompt so a module edit that
  // restores the old heading or the old lead-in fails here.
  if (manifestLines.includes("modules/workflows/quality-gates.md")) {
    assert(
      prompt.includes("## Verification Before You Report Back") &&
        !/## Pre-Commit Verification/.test(prompt) &&
        !/Before EVERY commit/i.test(prompt),
      `${role}: the quality-gates checklist is scoped to reporting, not to every commit`,
    );
  }
  if (codemodeHeading !== undefined) {
    assert(
      promptLines.has(codemodeHeading),
      `${role}: assembled prompt contains the codemode heading (${codemodeHeading})`,
    );
  }

  // #911 — content check (not just heading presence): the PM prompt must
  // carry the hand-managed-work gate sentence in the Development Workflow
  // section, so a future edit can't drop it silently.
  if (role === "project-manager") {
    assert(
      prompt.includes("Hand-managed work gets the same gates as /work"),
      "project-manager: built prompt contains the hand-managed-work gate sentence",
    );
    assert(
      prompt.slice(prompt.indexOf("## Development Workflow")).includes(
        "Hand-managed work gets the same gates as /work",
      ),
      "project-manager: the gate sentence is in the Development Workflow section",
    );
    // #1007 — the worktree-bound-dispatch fence must name all four dispatch
    // types with their cwd/workCwd parameters, so a future regression that
    // drops the fence fails the gate rather than surfacing as feature work
    // landing at root.
    const worktreeSection = prompt.match(
      /Worktree-bound dispatches[\s\S]*?(?=\n###?\s)/,
    );
    assert(
      worktreeSection !== null,
      "project-manager: built prompt contains the worktree-bound-dispatch section",
    );
    if (worktreeSection) {
      const section = worktreeSection[0];
      const fourDispatches = [
        "dispatch_specialist",
        "dispatch_parallel",
        "adversarial_loop",
        "dispatch_lens_review",
      ];
      for (const tool of fourDispatches) {
        assert(
          section.includes(tool),
          `project-manager: worktree-bound-dispatch section names ${tool}`,
        );
      }
      assert(
        section.includes("workCwd"),
        "project-manager: worktree-bound-dispatch section names workCwd",
      );
    }
  }

  if (role === "developer") {
    assert(
      prompt.includes("Commit your work before running any mutant check and after each concern."),
      "developer: built prompt requires a checkpoint before a mutant",
    );
    assert(
      prompt.includes("Forbidden restore commands include"),
      "developer: built prompt names forbidden restore commands",
    );
  }

  if (role === "ops") {
    assert(
      prompt.includes("When creating a feature branch from a remote ref, pass `--no-track` or branch from the sha."),
      "ops: assembled prompt carries the no-track branch-creation sentence",
    );
  }

  if (role === "ops" || role === "explore") {
    assert(
      prompt.includes("$TMPDIR"),
      `${role}: assembled prompt names the child's own $TMPDIR for scratch`,
    );
    assert(
      !prompt.includes("/tmp/pi-rukas-ops") && !prompt.includes("/tmp/pi-rukas-explore"),
      `${role}: assembled prompt contains no host-level ops/explore scratch path`,
    );
  }

  if (role === "code-review-specialist") {
    // #1992 — the approval evidence in the role prompt is the targeted checks,
    // not "all quality gates": a diff-scoped reviewer must not sit on the
    // whole-project gate the driver owns.
    assert(
      prompt.includes(
        "- ✅ APPROVE only when the targeted checks for the changed files pass — the whole-project gate is the driver's",
      ),
      "code-review-specialist: built prompt states the targeted-checks approval evidence",
    );
    assert(
      !/APPROVE only when all quality gates pass/i.test(prompt),
      "code-review-specialist: built prompt no longer gates approval on all quality gates",
    );
    // Step 0 (issue fetch) and Step 1 (CI status) are forge-CLI steps for an
    // interactive PR review; a dispatched child has neither a PR number nor a
    // network round-trip to spend, so both are marked interactive-only.
    for (const step of ["Step 0: Load Context", "Step 1: CI/CD Status"]) {
      const line = prompt.split("\n").find((l) => l.includes(`**${step}`));
      assert(
        line !== undefined &&
          /interactive review only; skip when dispatched with a diff/.test(line),
        `code-review-specialist: ${step} is marked interactive-review only`,
      );
    }
  }

  for (const line of manifestLines) {
    const modulePath = line.trim();
    if (!modulePath || modulePath.startsWith("#")) continue;

    const module = readFileSync(path.join(ROOT, modulePath), "utf8");
    // bash-final-reminders intentionally starts at H2, so the first ATX
    // heading is used rather than requiring every module to invent an H1.
    const heading = module.match(/^#{1,6} .+$/m)?.[0];
    assert(heading !== undefined, `${role}: ${modulePath} has a markdown heading`);
    if (heading !== undefined) {
      assert(
        promptLines.has(heading),
        `${role}: assembled prompt contains ${modulePath}'s first heading (${heading})`,
      );
    }
  }

  // #1031 — the codemode module replaces the retired oo-command-runner module:
  // it must appear in every role's manifest (asserted above via
  // manifestLines.includes), and no manifest or assembled prompt may still
  // reference the old module.
  const manifest = manifestLines.join("\n");
  assert(
    !manifest.includes("oo-command-runner"),
    `${role}: manifest no longer references oo-command-runner`,
  );
  assert(
    !prompt.includes("oo-command-runner"),
    `${role}: assembled prompt contains no oo-command-runner reference`,
  );
  // #995 — the doctrine must not name a tool the runtime does not register.
  // `mcp_skill` sat in the developer prompt for the whole v0.1.x–v0.12.x series
  // because nothing read the BUILT prompt for tool names: the source gate in
  // `test-tool-name-surface.ts` scans `agents-base/` + `modules/`, and a module
  // edit could reintroduce the name under a path that gate does not scan. This
  // is the cheap backstop on the assembled artefact every role actually runs.
  assert(
    !prompt.includes("mcp_skill"),
    `${role}: assembled prompt names no \`mcp_skill\` tool (Pi registers none)`,
  );
  assert(
    !/the `skill` tool/.test(prompt),
    `${role}: assembled prompt does not tell the model to load a skill with a \`skill\` tool`,
  );
}

// #1031 — the codemode module's token budget: the ≤60-line cap is asserted on
// the SOURCE file (build.sh concatenates agents-base + module bodies, so the
// assembled prompt is far larger than 60 lines regardless).
{
  const source = readFileSync(path.join(ROOT, CODEMODE_MODULE), "utf8");
  const lineCount = source.split("\n").length;
  assert(
    lineCount <= 60,
    `modules/core/codemode.md is within the 60-line cap (currently ${lineCount} lines)`,
  );
  const heading = source.match(/^#{1,6} .+$/m)?.[0];
  assert(heading !== undefined, "modules/core/codemode.md has a markdown heading");
  assert(
    heading === "# Codemode",
    "modules/core/codemode.md first heading is exactly '# Codemode'",
  );
}

// #1031 — the two script paths the codemode module names must exist, and
// verify-loop.sh must actually support the `--digest` mode the module
// describes, so the module can't reference tools that drift away.
for (const rel of [
  "extension/smoke-tests/lib/verify-loop.sh",
  "extension/smoke-tests/lib/ci-log-digest.sh",
]) {
  let content = "";
  try {
    content = readFileSync(path.join(ROOT, rel), "utf8");
  } catch {
    assert(false, `${rel}: file exists (named by modules/core/codemode.md)`);
    continue;
  }
  if (rel.endsWith("verify-loop.sh")) {
    assert(
      content.includes("--digest"),
      "extension/smoke-tests/lib/verify-loop.sh supports the `--digest` mode named by the codemode module",
    );
  }
}

console.log(`\nexit ${exit}`);
process.exit(exit);
