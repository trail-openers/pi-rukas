#!/usr/bin/env bun
/** Filed-byte regressions for the /plan public-text scrub. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PlanPipelineOptions } from "../src/plan-driver-entry.ts";
import { heldForReview } from "../src/plan-confirm.ts";
import { runPlanPipeline } from "../src/plan-driver.ts";
import { originalReadBack, planOriginal, scrubPlanOriginal } from "../src/plan-original.ts";
import { reviewedDigestOf } from "../src/plan-filing-claim.ts";
import { renderPlanResult } from "../src/plan-report.ts";
import { scrubPlanPublicText } from "../src/public-hygiene-normalise.ts";
import { codebaseMemoryProject } from "../src/reviewer-tree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";
import {
  DESC,
  FILING_ROOT,
  GAP_HIGH,
  cacheFiles,
  forgeStub,
  installCountingDispatch,
  installForgeStub,
  installOverflowDispatch,
  installOfflineVipuneStub,
  mutateEntry,
  newPlanCache,
  teardownPlanCache,
} from "./plan-test-stubs.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "plan-public-text-filing-"));
const home = path.join(root, "home", "dev");
const common = path.join(root, "git-common");
mkdirSync(home, { recursive: true });
mkdirSync(common, { recursive: true });
const repoRoot = await FILING_ROOT;
const options: PlanPipelineOptions = { homeDir: home, gitCommonDir: common, realpath: (d) => d };
const run = (input: Parameters<typeof runPlanPipeline>[1], opts: PlanPipelineOptions = {}) =>
  runPlanPipeline({} as never, input, repoRoot, { ...options, ...opts });

installOfflineVipuneStub();
installForgeStub();

try {
  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  forgeStub.created.length = 0;
  const descriptor = `fix ${home}/retry`;
  const pipeline = await run({ descriptor, type: "bug" });
  const pipelineFile = forgeStub.created[0];
  assert(
    pipeline.filed &&
      pipelineFile &&
      !pipelineFile.title.includes(home) &&
      !pipelineFile.body.includes(home),
    "pipeline files scrubbed title and body bytes",
  );
  assert(pipelineFile?.body.includes("<home>"), "pipeline uses the explicit home placeholder");

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  await withEnv({ PI_ENSEMBLE_PUBLIC_HYGIENE: "0" }, async () => {
    const off = await run({ descriptor, type: "bug" });
    const offFile = forgeStub.created[0];
    assert(
      off.filed && offFile && !offFile.title.includes(home) && !offFile.body.includes(home),
      "the pipeline scrub runs with the public-hygiene hatch off",
    );
    await newPlanCache();
    installCountingDispatch(GAP_HIGH);
    const offRefused = await run({
      descriptor: DESC,
      type: "chore",
      dryRun: true,
      provenance: { line: "automated", marker: { run: home } },
    });
    assert(
      offRefused.filingFailure?.reason === "home-path-in-public-text" &&
        forgeStub.created.length === 0,
      "the home-path refusal also runs with the public-hygiene hatch off",
    );
  });

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const provenanceDry = await run({
    descriptor: DESC,
    type: "chore",
    dryRun: true,
    provenance: { line: `run ${home}`, marker: { run: "plan" } },
  });
  assert(
    provenanceDry.spec.includes("run <home>") &&
      provenanceDry.reviewedDigest ===
        reviewedDigestOf(provenanceDry.title, provenanceDry.spec, {
          provenance: { line: "run <home>", marker: { run: "plan" } },
        }),
    "the digest covers the same cleaned visible provenance as the shown body",
  );
  installCountingDispatch(GAP_HIGH);
  const provenanceConfirm = await run({
    descriptor: DESC,
    type: "chore",
    provenance: { line: `run ${home}`, marker: { run: "plan" } },
    reviewedDigest: provenanceDry.reviewedDigest,
  });
  assert(
    provenanceConfirm.filedFromDryRun !== undefined &&
      forgeStub.created[0] &&
      !forgeStub.created[0].body.includes(home),
    "verbatim confirm accepts the scrubbed provenance cache and files the same bytes",
  );

  const rawProvenance = { line: `run ${home}`, marker: { run: "plan" } };
  const cleanProvenance = { ...rawProvenance, line: "run <home>" };
  const cleanTitle = "fix thing";
  const cleanSpec = "spec";
  const cleanDigest = reviewedDigestOf(cleanTitle, cleanSpec, {
    provenance: cleanProvenance,
  });
  const held = heldForReview(
    {
      descriptor: DESC,
      type: "chore",
      provenance: rawProvenance,
      reviewedDigest: cleanDigest,
    } as Parameters<typeof heldForReview>[0],
    undefined,
    cleanTitle,
    cleanSpec,
    undefined,
    { hygiene: { ...options, repoRoot }, provenance: cleanProvenance },
  );
  assert(held === undefined, "the review hold hashes the same cleaned provenance as the dry run");

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const originalResult = planOriginal(`request ${home}/notes`, { session: "probe" });
  if ("error" in originalResult) throw new Error(originalResult.error);
  const originalDry = await run({
    descriptor: DESC,
    type: "chore",
    dryRun: true,
    original: originalResult,
  });
  const cleanOriginal = scrubPlanOriginal(originalResult, (text) =>
    scrubPlanPublicText(text, { ...options, repoRoot }).text,
  );
  assert(
    originalDry.filingFailure === undefined &&
      originalReadBack(originalDry.spec, cleanOriginal) === undefined &&
      originalDry.reviewedDigest ===
        reviewedDigestOf(originalDry.title, originalDry.spec, {
          original: cleanOriginal.sha256,
        }),
    "pipeline filing keeps the scrubbed original hash and digest in sync",
  );
  installCountingDispatch(GAP_HIGH);
  const originalConfirm = await run({
    descriptor: DESC,
    type: "chore",
    original: originalResult,
    reviewedDigest: originalDry.reviewedDigest,
  });
  assert(
    originalConfirm.filedFromDryRun !== undefined &&
      originalReadBack(forgeStub.created[0]?.body ?? "", cleanOriginal) === undefined &&
      !forgeStub.created[0]?.body.includes(home),
    "verbatim confirm keeps the scrubbed original block valid",
  );

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const spacedHome = path.join(root, "home with space");
  mkdirSync(spacedHome, { recursive: true });
  const spacedTitle = await run(
    {
      descriptor: DESC,
      type: "bug",
      title: `fix ${spacedHome}/retry ${"x".repeat(100)}`,
    },
    { homeDir: spacedHome },
  );
  const spacedFile = forgeStub.created[0];
  assert(
    spacedTitle.filed &&
      spacedFile &&
      spacedFile.title.includes("<home>") &&
      !spacedFile.title.includes(spacedHome),
    "the title is scrubbed before title derivation can clip a path",
  );

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const cleanDry = await run({ descriptor: DESC, type: "chore", dryRun: true });
  const badLabelConfirm = await run({
    descriptor: DESC,
    type: "chore",
    labels: [`label ${home}`],
    reviewedDigest: cleanDry.reviewedDigest,
  });
  assert(
    badLabelConfirm.filingFailure?.reason === "home-path-in-public-text" &&
      forgeStub.created.length === 0,
    "verbatim confirm refuses a home spelling in the current labels before filing",
  );
  const badProvenanceConfirm = await run({
    descriptor: DESC,
    type: "chore",
    provenance: { line: "automated", marker: { run: home } },
    reviewedDigest: cleanDry.reviewedDigest,
  });
  assert(
    badProvenanceConfirm.filingFailure?.reason === "home-path-in-public-text" &&
      forgeStub.created.length === 0,
    "verbatim confirm refuses a home spelling in the current provenance before filing",
  );

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const dry = await run({ descriptor, type: "bug", dryRun: true });
  assert(dry.reviewedDigest !== undefined, "verbatim fixture has a reviewed digest");
  // Raw cached bytes and their raw digest do not authorize different scrubbed
  // bytes; the confirm must fall back to a reviewed dry run instead.
  const rawTitle = `${dry.title} ${home}/title`;
  const rawSpec = dry.spec.replace('"problem": "', `"problem": "${home}/retry`);
  assert(rawSpec.includes(home), "the cached fixture puts the home spelling inside the pi-spec JSON");
  await mutateEntry((entry) => {
    if (entry.reviewed) {
      entry.reviewed.title = rawTitle;
      entry.reviewed.spec = rawSpec;
    }
  });
  installCountingDispatch(GAP_HIGH);
  const confirmed = await run({
    descriptor,
    type: "bug",
    reviewedDigest: reviewedDigestOf(rawTitle, rawSpec),
  });
  assert(
    confirmed.filedFromDryRun === undefined &&
      forgeStub.created.every(
        (file) => !file.title.includes(home) && !file.body.includes(home),
      ),
    "verbatim confirm does not authorize scrubbed bytes under the cached raw digest",
  );

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const labelRefused = await run({
    descriptor: DESC,
    type: "chore",
    dryRun: true,
    labels: [`label ${home}`],
  });
  assert(
    labelRefused.filingFailure?.reason === "home-path-in-public-text" &&
      (await cacheFiles()).length === 0 &&
      forgeStub.created.length === 0,
    "a home spelling in a label refuses before cache or forge",
  );

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const refused = await run({
    descriptor: DESC,
    type: "chore",
    dryRun: true,
    provenance: { line: "automated", marker: { run: home } },
  });
  const report = renderPlanResult(refused, true);
  assert(
    refused.filingFailure?.reason === "home-path-in-public-text" &&
      (await cacheFiles()).length === 0 &&
      forgeStub.created.length === 0,
    "provenance home spelling refuses before cache or forge",
  );
  assert(
    report.includes("Not filed (by policy)") && !report.includes(home),
    "the plan report renders a policy skip without quoting the path",
  );
  await newPlanCache();
  const clippedHome = path.join(root, "home", "dev", "x".repeat(80));
  mkdirSync(clippedHome, { recursive: true });
  const dashedHome = codebaseMemoryProject(clippedHome);
  installOverflowDispatch(`see ${"x".repeat(300)} ${dashedHome}`, 1);
  await withEnv(
    { PI_ENSEMBLE_PLAN_BODY_BYTES: "65536", PI_ENSEMBLE_PUBLIC_HYGIENE: "0" },
    async () => {
      const clipped = await run({ descriptor: DESC, type: "bug" }, { homeDir: clippedHome });
      assert(
        forgeStub.created.length > 0 || clipped.filingFailure?.reason === "home-path-in-public-text",
        "the clipped-home fixture reaches filing or the policy refusal",
      );
      for (const created of forgeStub.created) {
        assert(
          !created.body.includes(dashedHome.slice(0, 40)),
          "scrubbing precedes item clipping, so no dashed home fragment is filed",
        );
      }
    },
  );
} finally {
  await teardownPlanCache();
  rmSync(root, { recursive: true, force: true });
}

process.exit(exit);
