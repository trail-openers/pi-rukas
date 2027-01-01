#!/usr/bin/env bun
/** /plan public-text scrub: host paths never reach a filed issue. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parsePiSpec } from "../src/lean/spec.ts";
import { finalDraftBody } from "../src/plan-gap-disclosure.ts";
import { originalReadBack, originalSha256, planOriginal } from "../src/plan-original.ts";
import { piSpecFromDraft } from "../src/plan-pi-spec.ts";
import { validateProvenance } from "../src/plan-provenance.ts";
import { assembleFinalBody } from "../src/plan-driver-final-body.ts";
import { homePathPublicTextFailure } from "../src/plan-validate.ts";
import { hasPlanHomeSpelling, scrubPlanPublicText } from "../src/public-hygiene-normalise.ts";
import { codebaseMemoryProject } from "../src/reviewer-tree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "plan-public-text-"));
const home = path.join(root, "home", "dev");
const realHome = path.join(root, "real-home", "dev");
const repo = path.join(home, "work", "repo");
const common = path.join(home, "git-common");
for (const dir of [home, realHome, repo, common]) mkdirSync(dir, { recursive: true });
const realpath = (dir: string) => (dir === home ? realHome : dir);
const hygiene = { repoRoot: repo, gitCommonDir: common, homeDir: home, realpath };

try {
  const absolute = scrubPlanPublicText(
    `home ${home}/notes; real ${realHome}/notes; repo ${repo}/src; common ${common}/config`,
    hygiene,
  );
  assert(
    absolute.text ===
      "home <home>/notes; real <home>/notes; repo <repo>/src; common <git common dir>/config" &&
      !absolute.text.includes("~"),
    "literal and realpath roots fold longest-first to plan placeholders",
  );

  const dashedHome = codebaseMemoryProject(home);
  const dashedRepo = codebaseMemoryProject(repo);
  const planBaseRoot = codebaseMemoryProject(path.join(common, "pi-plan-base"));
  const planBase = codebaseMemoryProject(path.join(common, "pi-plan-base", "0123456789abcdef"));
  const nearPlanBase = `${planBaseRoot}-old`;
  const dashed = scrubPlanPublicText(
    `index ${dashedRepo}; plan ${planBase}; near ${nearPlanBase}; dotted ${planBase}. sibling ${dashedHome}-old`,
    hygiene,
  );
  assert(
    !dashed.text.includes(dashedRepo) &&
      !dashed.text.includes(planBase) &&
      dashed.text.includes("<git common dir>.") &&
      dashed.text.includes(nearPlanBase) &&
      dashed.text.includes(`${dashedHome}-old`) &&
      dashed.residual === true,
    "dashed index names fold while plan-base siblings and sentence punctuation remain visible",
  );
  assert(
    hasPlanHomeSpelling(`index ${dashedHome}-old`, hygiene),
    "the residual check sees a dashed home spelling as a plain substring",
  );

  const withMask = scrubPlanPublicText(
    `\u0001 repo ${repo}/src; common ${common}/config; home ${home}/notes`,
    hygiene,
  );
  assert(
    !withMask.text.includes(repo) &&
      !withMask.text.includes(common) &&
      !withMask.text.includes(home) &&
      withMask.text.includes("<repo>/src") &&
      withMask.text.includes("<git common dir>/config") &&
      withMask.text.includes("<home>/notes"),
    "a stray mask character cannot disable repository or common-dir scrubbing",
  );

  const marker = `<!-- pi-rukas:provenance v1 run=${home} -->`;
  const marked = scrubPlanPublicText(`path ${home}/x\n${marker}`, hygiene);
  const refusal = homePathPublicTextFailure(
    "title",
    marked.text,
    [],
    {
      line: "automated",
      marker: { run: home },
    },
    hygiene,
  );
  assert(
    marked.text.includes(marker) && refusal?.reason === "home-path-in-public-text",
    "provenance marker values are not rewritten and a home spelling refuses filing",
  );
  assert(
    homePathPublicTextFailure("title", "body", [`label ${home}`], undefined, hygiene)?.reason ===
      "home-path-in-public-text",
    "a home spelling in a label refuses filing",
  );
  assert(
    !(refusal?.detail ?? "").includes(home) &&
      !(
        homePathPublicTextFailure("title", "body", [`label ${home}`], undefined, hygiene)?.detail ??
        ""
      ).includes(home),
    "refusal details never quote the matched path",
  );

  const visibleProvenance = finalDraftBody(
    "body",
    [],
    [],
    undefined,
    [],
    { line: `run ${home}`, marker: { run: "plan" } },
    { risk: undefined, sourceIssue: undefined },
    undefined,
    undefined,
    undefined,
    hygiene,
  );
  const placeholderProvenance = { line: "run <home>", marker: { run: "plan" } };
  assert(
    !validateProvenance(placeholderProvenance).ok &&
      validateProvenance(placeholderProvenance, { allowPlanPlaceholders: true }).ok,
    "only the cache guard admits the plan's fixed provenance placeholders",
  );
  assert(
    visibleProvenance.includes("run <home>") &&
      homePathPublicTextFailure(
        "title",
        visibleProvenance,
        [],
        {
          line: `run ${home}`,
          marker: { run: "plan" },
        },
        hygiene,
      ) === undefined,
    "the visible provenance line is scrubbed; only marker values are opaque",
  );

  await withEnv({ PI_ENSEMBLE_PUBLIC_HYGIENE: "0" }, () => {
    const off = scrubPlanPublicText(`path ${home}/x`, hygiene);
    assert(
      off.text === "path <home>/x" && off.residual === false,
      "the hygiene hatch does not disable the plan scrub",
    );
  });

  const direct = assembleFinalBody({
    body: `path ${home}/x`,
    residual: [],
    openPoints: [],
    baseFallback: undefined,
    images: [],
    provenance: undefined,
    duplicate: { risk: undefined, sourceIssue: undefined },
    piSpec: { type: "chore", title: "title" },
    template: undefined,
    original: undefined,
    repoRoot: repo,
    gitCommonDir: common,
    homeDir: home,
    realpath,
  });
  assert(typeof direct === "string" && !direct.includes(home), "assembly accepts direct host-path injection seams");

  const rawTitle = `fix ${home}/retry`;
  const drafted = [
    "## Context & motivation",
    "",
    `Descriptor: fix ${home}/retry`,
    "Type: bug",
    "",
    "## Technical context",
    "",
    `Investigator read ${realHome}/notes and ${codebaseMemoryProject(repo)}.`,
    "",
    "## Acceptance criteria",
    "",
    "- the retry path is covered",
  ].join("\n");
  const assembled = finalDraftBody(
    drafted,
    [],
    [],
    undefined,
    [],
    undefined,
    { risk: undefined, sourceIssue: undefined },
    { type: "bug", title: rawTitle },
    undefined,
    undefined,
    hygiene,
  );
  const parsed = parsePiSpec(assembled);
  assert(
    parsed.ok &&
      parsed.spec.problem.includes("<home>") &&
      !assembled.includes(home) &&
      !assembled.includes(realHome),
    "the title, Technical context and fenced pi-spec block are scrubbed together",
  );
  if (parsed.ok) {
    const fence = /```pi-spec v1\n([\s\S]*?)\n```/.exec(assembled)?.[1] ?? "";
    assert(
      JSON.stringify(parsed.spec) === JSON.stringify(JSON.parse(fence)),
      "the scrubbed fence still deep-equals its embedded spec",
    );
  }

  const longBody = [
    "## Context & motivation",
    "",
    "Descriptor: fix thing",
    "Type: bug",
    "",
    "## Acceptance criteria",
    "",
    `- ${"x".repeat(480)} ${home}/notes`,
  ].join("\n");
  const longAssembled = finalDraftBody(
    longBody,
    [],
    [],
    undefined,
    [],
    undefined,
    { risk: undefined, sourceIssue: undefined },
    { type: "bug", title: "fix thing" },
    undefined,
    undefined,
    hygiene,
  );
  const longParsed = parsePiSpec(longAssembled);
  const expectedLongSpec = piSpecFromDraft({
    type: "bug",
    body: scrubPlanPublicText(longBody, hygiene).text,
    title: "fix thing",
  });
  assert(
    longParsed.ok &&
      longParsed.spec.criteria[0]?.text.includes("<home>/notes") &&
      JSON.stringify(longParsed.spec) === JSON.stringify(expectedLongSpec),
    "the scrub runs before pi-spec bounds and read-back, so the folded block is not omitted or changed",
  );

  const originalResult = planOriginal(`request ${home}/notes`, { session: "probe" });
  if ("error" in originalResult) throw new Error(originalResult.error);
  const cleanOriginalText = scrubPlanPublicText(originalResult.text, hygiene).text;
  const cleanOriginal = {
    ...originalResult,
    text: cleanOriginalText,
    sha256: originalSha256(cleanOriginalText),
  };
  const originalBody = finalDraftBody(
    longBody,
    [],
    [],
    undefined,
    [],
    undefined,
    { risk: undefined, sourceIssue: undefined },
    { type: "bug", title: "fix thing" },
    undefined,
    originalResult,
    hygiene,
  );
  assert(
    originalReadBack(originalBody, cleanOriginal) === undefined &&
      !originalBody.includes(home),
    "the scrub keeps the original request block hash and read-back valid",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.exit(exit);
