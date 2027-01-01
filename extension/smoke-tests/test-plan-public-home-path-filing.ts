#!/usr/bin/env bun
/** Filed-byte coverage for the /plan home-path fold on pipeline and verify paths. */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readSession, sessionProvenance, writeSession } from "../src/headless/plan-session.ts";
import { createForge } from "../src/forge.ts";
import { runPlanPipeline } from "../src/plan-driver.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { fileKeptSpec } from "../src/plan-kept-filing.ts";
import { writeKeptSpec } from "../src/plan-kept-spec.ts";
import { reviewedDigestOf } from "../src/plan-filing-claim.ts";
import { planOriginal } from "../src/plan-original.ts";
import { renderPlanResult } from "../src/plan-report.ts";
import { classifyPlanType, planTitle } from "../src/plan-types.ts";
import { runVerb } from "./headless-verb-harness.ts";
import { bodyEcho } from "./lib/forge-body-echo.ts";
import { ghDetection, mkExec } from "./forge-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";
import {
  DESC,
  FILING_ROOT,
  GAP_HIGH,
  cacheFiles,
  forgeStub,
  installCountingDispatch,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  installOverflowDispatch,
  mutateEntry,
  newPlanCache,
  teardownPlanCache,
} from "./plan-test-stubs.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "h-"));
const home = path.join(root, "home", "example-person");
const opts = { homeDir: home, realpath: (dir: string) => dir };
const input = {
  descriptor: `${DESC} at ${home}/notes`,
  type: "feature" as const,
  title: `title ${home}`,
};
let failures = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    failures += 1;
    console.error(`✗ ${message}`);
  }
}

try {
  installNoPlanCacheStub();
  installOfflineVipuneStub();
  installForgeStub();
  installCountingDispatch(GAP_HIGH);
  const repo = await FILING_ROOT;
  const dry = await runPlanPipeline({} as never, { ...input, dryRun: true }, repo, opts);
  assert(
    !dry.title.includes(home) &&
      dry.title.includes("<home>") &&
      !dry.spec.includes(home) &&
      reviewedDigestOf(dry.title, dry.spec, {
        labels: input.labels,
        provenance: input.provenance,
      }) === dry.reviewedDigest,
    "pipeline dry-run title and body are scrubbed before the digest",
  );
  const provenance = { line: `run ${home} notes`, marker: { run: "plan" } };
  const provenanceDry = await runPlanPipeline(
    {} as never,
    { ...input, dryRun: true, provenance },
    repo,
    opts,
  );
  const provenanceFirst = provenanceDry.spec.split("\n")[0] ?? "";
  const visibleProvenanceLine =
    provenanceFirst.startsWith("_") && provenanceFirst.endsWith("_")
      ? provenanceFirst.slice(1, -1)
      : provenanceFirst;
  assert(
    provenanceDry.reviewedDigest !== undefined &&
      provenanceDry.spec.includes("<home>") &&
      reviewedDigestOf(provenanceDry.title, provenanceDry.spec, {
        provenance: { ...provenance, line: visibleProvenanceLine },
      }) === provenanceDry.reviewedDigest,
    "the digest covers the visible scrubbed provenance line",
  );
  forgeStub.created.length = 0;
  const filed = await runPlanPipeline({} as never, input, repo, opts);
  assert(
    filed.filed &&
      forgeStub.created[0]?.title === filed.title &&
      forgeStub.created[0]?.body === filed.spec &&
      !forgeStub.created[0]?.title.includes(home) &&
      !forgeStub.created[0]?.body.includes(home),
    "pipeline filing posts the same scrubbed title and body it showed",
  );

  await withEnv({ PI_ENSEMBLE_PUBLIC_HYGIENE: "0" }, async () => {
    const hatch = await runPlanPipeline({} as never, { ...input, dryRun: true }, repo, opts);
    assert(
      !hatch.title.includes(home) && !hatch.spec.includes(home),
      "the pipeline scrub still runs with PUBLIC_HYGIENE=0",
    );
  });

  let visibilityCalls = 0;
  let privateBody: string | undefined;
  const privateExec = mkExec(
    { "gh issue create": { stdout: "https://github.com/acme/widget/issues/42\n" } },
    (cmd, argv) => {
      const echoed = bodyEcho(cmd, argv);
      if (cmd.includes("gh issue create")) privateBody = echoed;
      return echoed;
    },
  );
  const privateForge = createForge(ghDetection("acme", "widget"), {
    cwd: repo,
    execFn: privateExec.fn,
    visibility: async () => {
      visibilityCalls += 1;
      return true;
    },
  });
  setPlanForge(() => Promise.resolve(privateForge));
  const privateFiled = await runPlanPipeline({} as never, input, repo, opts);
  assert(
    privateFiled.filed &&
      visibilityCalls > 0 &&
      privateBody?.includes("<home>") &&
      !privateBody.includes(home),
    "a positively private forge target still receives the plan-scrubbed bytes",
  );
  installForgeStub();

  forgeStub.created.length = 0;
  const provenanceRefusal = await runPlanPipeline(
    {} as never,
    {
      ...input,
      dryRun: true,
      provenance: { line: "test attribution", marker: { run: home } },
    },
    repo,
    opts,
  );
  assert(
    provenanceRefusal.filingFailure?.reason === "home-path-in-public-text" &&
      !provenanceRefusal.reviewedDigest &&
      forgeStub.created.length === 0 &&
      !renderPlanResult(provenanceRefusal, true).includes(home),
    "a home spelling in provenance values refuses before digest without quoting it",
  );

  const original = planOriginal(`request ${home}/notes`, {});
  if ("error" in original) throw new Error(original.error);
  forgeStub.created.length = 0;
  const originalRefusal = await runPlanPipeline(
    {} as never,
    { ...input, dryRun: true, original },
    repo,
    opts,
  );
  assert(
    originalRefusal.filingFailure?.reason === "home-path-in-public-text" &&
      forgeStub.created.length === 0,
    "a home spelling in the hash-bound original request refuses instead of corrupting its read-back",
  );

  forgeStub.created.length = 0;
  const labelRefusal = await runPlanPipeline(
    {} as never,
    { ...input, dryRun: true, labels: [`run-${home}`] },
    repo,
    opts,
  );
  assert(
    labelRefusal.filingFailure?.reason === "home-path-in-public-text" &&
      forgeStub.created.length === 0,
    "a home spelling in labels refuses without rewriting the label",
  );

  forgeStub.created.length = 0;
  installOverflowDispatch(`prefix${home}`, 1);
  const residualRefusal = await runPlanPipeline(
    {} as never,
    { ...input, dryRun: true },
    repo,
    opts,
  );
  const residualReport = renderPlanResult(residualRefusal, true);
  assert(
    residualRefusal.filingFailure?.reason === "home-path-in-public-text" &&
      residualReport.includes("Not filed (by policy)") &&
      !residualReport.includes(home),
    "an unrewritable residual home substring refuses with a path-free report",
  );

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const cachedDry = await runPlanPipeline({} as never, { ...input, dryRun: true }, repo, opts);
  assert(
    !!cachedDry.reviewedDigest && (await cacheFiles()).length === 1,
    "verbatim fixture cached",
  );
  const injected = `${cachedDry.spec}\n\n${home}/notes`;
  await mutateEntry((entry) => {
    if (entry.reviewed) entry.reviewed.spec = injected;
  });
  const injectedDigest = reviewedDigestOf(cachedDry.title, injected);
  forgeStub.created.length = 0;
  const confirmed = await runPlanPipeline(
    {} as never,
    { ...input, reviewedDigest: injectedDigest },
    repo,
    opts,
  );
  assert(
    confirmed.filingFailure?.reason === "home-path-in-public-text" &&
      !confirmed.reviewedDigest &&
      forgeStub.created.length === 0 &&
      !renderPlanResult(confirmed, true).includes(home),
    "verbatim confirm refuses cached bytes that would change under the reviewed digest",
  );

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const residualDry = await runPlanPipeline({} as never, { ...input, dryRun: true }, repo, opts);
  const residualCached = `${residualDry.spec}\n\nprefix${home}`;
  await mutateEntry((entry) => {
    if (entry.reviewed) entry.reviewed.spec = residualCached;
  });
  forgeStub.created.length = 0;
  const residualConfirm = await runPlanPipeline(
    {} as never,
    {
      ...input,
      reviewedDigest: reviewedDigestOf(residualDry.title, residualCached),
    },
    repo,
    opts,
  );
  assert(
    residualConfirm.filingFailure?.reason === "home-path-in-public-text" &&
      !residualConfirm.reviewedDigest &&
      forgeStub.created.length === 0 &&
      !renderPlanResult(residualConfirm, true).includes(home),
    "verbatim confirm refuses an unrewritable cached home spelling without leaking it",
  );

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const cleanDry = await runPlanPipeline({} as never, { ...input, dryRun: true }, repo, opts);
  forgeStub.created.length = 0;
  const badLabelConfirm = await runPlanPipeline(
    {} as never,
    {
      ...input,
      reviewedDigest: cleanDry.reviewedDigest,
      labels: [`run-${home}`],
    },
    repo,
    opts,
  );
  assert(
    badLabelConfirm.filingFailure?.reason === "home-path-in-public-text" &&
      forgeStub.created.length === 0,
    "verbatim confirm refuses a home spelling in the call's labels before filing",
  );

  await mutateEntry((entry) => {
    if (entry.reviewed) {
      entry.reviewed.provenance = { line: "cached attribution", marker: { run: home } };
    }
  });
  installCountingDispatch(GAP_HIGH);
  forgeStub.created.length = 0;
  const cachedProvenanceConfirm = await runPlanPipeline(
    {} as never,
    { ...input, reviewedDigest: cleanDry.reviewedDigest },
    repo,
    opts,
  );
  assert(
    cachedProvenanceConfirm.filingFailure?.reason === "home-path-in-public-text" &&
      forgeStub.created.length === 0,
    "verbatim confirm refuses cached provenance before digest verification",
  );

  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  await runPlanPipeline({} as never, { ...input, dryRun: true }, repo, opts);
  const cachedBeforeRefusal = await cacheFiles();
  const badProvenanceDry = await runPlanPipeline(
    {} as never,
    {
      ...input,
      dryRun: true,
      provenance: { line: "test attribution", marker: { run: home } },
    },
    repo,
    opts,
  );
  assert(
    badProvenanceDry.filingFailure?.reason === "home-path-in-public-text" &&
      (await cacheFiles()).length === cachedBeforeRefusal.length,
    "a provenance refusal does not drop or create a cached dry run",
  );

  const keptRepo = path.join(root, "kept-repo");
  const keptTitle = planTitle(
    input.descriptor,
    classifyPlanType(input.descriptor, input.type),
    input.title,
  );
  await writeKeptSpec(
    keptRepo,
    keptTitle,
    `## Acceptance criteria\n\n- inspect ${home}/notes`,
    "home-path",
  );
  installForgeStub();
  forgeStub.created.length = 0;
  const keptFiled = await fileKeptSpec(input, keptRepo, () => [], undefined, {
    repoRoot: keptRepo,
    homeDir: home,
    realpath: (dir) => dir,
  });
  assert(
    keptFiled !== undefined &&
      forgeStub.created[0]?.title === keptFiled.title &&
      forgeStub.created[0]?.body === keptFiled.spec &&
      !forgeStub.created[0]?.title.includes(home) &&
      !forgeStub.created[0]?.body.includes(home),
    "the kept-spec filing path also posts scrubbed title and body bytes",
  );
  if (keptFiled) {
    const recoveredRepo = path.join(root, "kept-scrubbed-repo");
    const recoveredBody = keptFiled.spec;
    await writeKeptSpec(recoveredRepo, keptFiled.title, recoveredBody, "home-path-scrubbed");
    forgeStub.created.length = 0;
    const recovered = await fileKeptSpec(
      { ...input, reviewedDigest: reviewedDigestOf(keptFiled.title, recoveredBody) },
      recoveredRepo,
      () => [],
      undefined,
      { repoRoot: recoveredRepo, homeDir: home, realpath: (dir) => dir },
    );
    assert(
      recovered?.filed &&
        forgeStub.created[0]?.title === keptFiled.title &&
        forgeStub.created[0]?.body === recoveredBody,
      "a kept artifact written under the scrubbed title remains recoverable",
    );

    const rawKeptRepo = path.join(root, "kept-raw-repo");
    const rawBody = `body ${home}/notes`;
    const rawDigest = reviewedDigestOf(keptTitle, rawBody);
    await writeKeptSpec(rawKeptRepo, keptTitle, rawBody, "home-path-raw-digest");
    forgeStub.created.length = 0;
    const rawKept = await fileKeptSpec(
      { ...input, reviewedDigest: rawDigest },
      rawKeptRepo,
      () => [],
      undefined,
      { repoRoot: rawKeptRepo, homeDir: home, realpath: (dir) => dir },
    );
    assert(
      rawKept?.filingFailure?.reason === "home-path-in-public-text" &&
        forgeStub.created.length === 0,
      "a kept artifact cannot file rewritten bytes under its raw digest",
    );
  }

  await withEnv({ HOME: home, PI_ENSEMBLE_PLAN_SESSION_DIR: root }, async () => {
    installNoPlanCacheStub();
    installOfflineVipuneStub();
    installForgeStub();
    installCountingDispatch(GAP_HIGH);
    forgeStub.created.length = 0;
    const started = await runVerb("plan", [input.descriptor, "--start"], repo);
    const sessionId = (started.doc.session as { id?: string } | undefined)?.id ?? "";
    const session = await readSession(root, sessionId);
    assert(
      started.code === 12 && typeof session === "object" && !!session.shown,
      "headless fixture shows a scrubbed plan",
    );
    if (typeof session === "object" && session.shown) {
      const rawSpec = `${session.shown.spec}\n\n${home}/notes`;
      const rawDigest = reviewedDigestOf(session.shown.title, rawSpec, {
        provenance: sessionProvenance(sessionId),
      });
      await writeSession(root, {
        ...session,
        shown: { ...session.shown, spec: rawSpec, digest: rawDigest },
      });
      const headless = await runVerb("plan", ["--resume", sessionId, "--confirm"], repo);
      assert(
        headless.code === 40 &&
          headless.doc.status === "policy-skip" &&
          forgeStub.created.length === 0 &&
          !JSON.stringify(headless.doc).includes(home),
        "headless confirm refuses shown bytes that would change under the shown digest",
      );
    }

    installCountingDispatch(GAP_HIGH);
    forgeStub.created.length = 0;
    const secondStart = await runVerb("plan", [input.descriptor, "--start"], repo);
    const secondId = (secondStart.doc.session as { id?: string } | undefined)?.id ?? "";
    const second = await readSession(root, secondId);
    if (typeof second === "object" && second.shown) {
      const rawSpec = `${second.shown.spec}\n\nprefix${home}`;
      const rawDigest = reviewedDigestOf(second.shown.title, rawSpec, {
        provenance: sessionProvenance(secondId),
      });
      await writeSession(root, {
        ...second,
        shown: { ...second.shown, spec: rawSpec, digest: rawDigest },
      });
      const refused = await runVerb("plan", ["--resume", secondId, "--confirm"], repo);
      const failure = refused.doc.failure as { reason?: string; detail?: string } | undefined;
      assert(
        refused.code === 40 &&
          refused.doc.status === "policy-skip" &&
          failure?.reason === "home-path-in-public-text" &&
          !(failure.detail ?? "").includes(home) &&
          !JSON.stringify(refused.doc).includes(home) &&
          forgeStub.created.length === 0,
        "headless residual refusal is a path-free policy skip",
      );
    }
  });
} finally {
  await teardownPlanCache();
  rmSync(root, { recursive: true, force: true });
}

process.exit(failures === 0 ? 0 : 1);
