#!/usr/bin/env bun
/** Filed bytes for the /plan pipeline, verbatim confirm and protected-data refusals. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Forge } from "../src/forge.ts";
import { reviewedDigestOf } from "../src/plan-filing-claim.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { fileKeptSpec } from "../src/plan-kept-filing.ts";
import { writeKeptClaim, writeKeptSpec } from "../src/plan-kept-spec.ts";
import { renderPlanResult } from "../src/plan-report.ts";
import { type RegisteredPlanTool, registerPlanTool } from "../src/plan-tool.ts";
import { classifyPlanType, planTitle } from "../src/plan-types.ts";
import { withEnv } from "./lib/env-scope.ts";
import {
  cacheFiles,
  forgeStub,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  invokePlanTool,
  makeJobDeliverer,
  mutateEntry,
  newPlanCache,
  pipeline,
  setPlanDispatch,
} from "./plan-test-stubs.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "p-"));
const home = path.join(root, "home", "dev");
mkdirSync(home, { recursive: true });
let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

function installPathDispatch(): void {
  setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0 };
    if (spec.role === "adversarial-developer")
      return Promise.resolve({ ...base, role: spec.role, text: "VERDICT: READY" });
    if (spec.prompt.includes("DUPLICATE RISK CHECK"))
      return Promise.resolve({ ...base, role: "explore", text: "DUPLICATE_RISK: none" });
    return Promise.resolve({
      ...base,
      role: "explore",
      text: `reference ${home}/notes`,
      toolUses: [
        {
          name: "report_plan_item",
          arguments: { kind: "acceptance-criterion", text: `handle ${home}/notes`, angle: "x" },
        },
      ],
    });
  }) as never);
}

await withEnv({ HOME: home, PI_ENSEMBLE_PUBLIC_HYGIENE: "0" }, async () => {
  installOfflineVipuneStub();
  installForgeStub();
  const title = `fix ${home}/notes`;

  await newPlanCache();
  installPathDispatch();
  const filed = await pipeline({ type: "feature", title });
  const created = forgeStub.created[0];
  assert(filed.filed && !!created, "the pipeline files with the hygiene hatch off");
  assert(
    created?.title === filed.title && created?.body === filed.spec,
    "the pipeline's shown, cached and filed title/body are one string",
  );
  assert(
    !created?.title.includes(home) &&
      !created?.body.includes(home) &&
      created?.body.includes("<home>"),
    "absolute home paths are scrubbed from the filed title and body",
  );

  await newPlanCache();
  installPathDispatch();
  const provenance = { line: `run ${home}/notes`, marker: { run: "ok" } };
  const provenanceDry = await pipeline({ type: "feature", title, dryRun: true, provenance });
  assert(
    provenanceDry.filingFailure?.reason === "home-path-in-public-text" &&
      provenanceDry.reviewedDigest === undefined &&
      forgeStub.created.length === 0 &&
      (await cacheFiles()).length === 0,
    "a visible provenance path refuses before the digest, cache, or filing",
  );

  await newPlanCache();
  installPathDispatch();
  const dry = await pipeline({ type: "feature", title, dryRun: true });
  assert(!!dry.reviewedDigest && !dry.filingFailure, "the scrubbed dry run is fileable");
  const rawTitle = dry.title.replaceAll("<home>", home);
  const rawSpec = dry.spec.replaceAll("<home>", home);
  installPathDispatch();
  const confirmed = await pipeline({
    type: "feature",
    title: rawTitle,
    reviewedDigest: dry.reviewedDigest,
  });
  assert(confirmed.filedFromDryRun !== undefined, "the verbatim confirm takes the cached path");
  assert(
    forgeStub.created[0]?.title === dry.title && forgeStub.created[0]?.body === dry.spec,
    "verbatim confirm files the exact scrubbed bytes it digested",
  );

  await newPlanCache();
  installPathDispatch();
  const cachedDry = await pipeline({ type: "feature", title, dryRun: true });
  const cachedRawTitle = cachedDry.title.replaceAll("<home>", home);
  const cachedRawSpec = cachedDry.spec.replaceAll("<home>", home);
  await mutateEntry((entry) => {
    if (entry.reviewed) {
      entry.reviewed.title = cachedRawTitle;
      entry.reviewed.spec = cachedRawSpec;
    }
  });
  installPathDispatch();
  const scrubbedConfirm = await pipeline({
    type: "feature",
    title: cachedRawTitle,
    reviewedDigest: cachedDry.reviewedDigest,
  });
  assert(
    scrubbedConfirm.filedFromDryRun !== undefined &&
      forgeStub.created[0]?.title === cachedDry.title &&
      forgeStub.created[0]?.body === cachedDry.spec,
    "verbatim confirm files raw cached bytes only under the scrubbed bytes' digest",
  );

  await newPlanCache();
  installPathDispatch();
  await pipeline({ type: "feature", title, dryRun: true });
  await mutateEntry((entry) => {
    if (entry.reviewed) {
      entry.reviewed.title = rawTitle;
      entry.reviewed.spec = rawSpec;
    }
  });
  installPathDispatch();
  const changed = await pipeline({
    type: "feature",
    title: rawTitle,
    reviewedDigest: reviewedDigestOf(rawTitle, rawSpec),
  });
  assert(
    !changed.filed && forgeStub.created.length === 0,
    "verbatim confirm does not file scrubbed bytes under the raw bytes' digest",
  );

  for (const [kind, extra] of [
    ["label", { labels: [home] }],
    ["provenance value", { provenance: { line: "ok", marker: { run: home } } }],
  ] as const) {
    await newPlanCache();
    installPathDispatch();
    const refused = await pipeline({ type: "feature", title, ...extra });
    assert(
      refused.filingFailure?.reason === "home-path-in-public-text",
      `${kind}: home spelling refuses with the dedicated reason`,
    );
    assert(
      forgeStub.created.length === 0 && (await cacheFiles()).length === 0,
      `${kind}: nothing is cached or filed`,
    );
    const report = renderPlanResult(refused, false);
    assert(!report.includes(home), `${kind}: the rendered policy skip does not quote the path`);
  }

  const tools: RegisteredPlanTool[] = [];
  registerPlanTool({
    registerTool: (def: RegisteredPlanTool) => tools.push(def),
    ...makeJobDeliverer(),
  } as never);
  installNoPlanCacheStub();
  installPathDispatch();
  forgeStub.created.length = 0;
  const toolOut = await invokePlanTool(tools, {
    descriptor: "add a start_plan_driver tool for the plan pipeline in extension",
    type: "feature",
    title: "fix hygiene",
    labels: [home],
  });
  assert(
    toolOut.details.filingFailure?.reason === "home-path-in-public-text" &&
      !toolOut.text.includes(home) &&
      forgeStub.created.length === 0,
    "the tool input gate routes a home-bearing label to the path-free policy refusal",
  );
  const provenanceToolOut = await invokePlanTool(tools, {
    descriptor: "add a start_plan_driver tool for the plan pipeline in extension",
    type: "feature",
    title: "fix hygiene",
    provenance: { line: "ok", marker: { run: `${home} notes` } },
  });
  assert(
    provenanceToolOut.details.filingFailure?.reason === "home-path-in-public-text" &&
      !provenanceToolOut.text.includes(home) &&
      forgeStub.created.length === 0,
    "the tool input gate routes a home-bearing marker value to the same policy refusal",
  );

  const keptRoot = mkdtempSync(path.join(root, "kept-"));
  const descriptor = "add a kept-spec hygiene check";
  const input = { descriptor, title: `fix ${home}/notes` };
  const keptRawTitle = planTitle(descriptor, classifyPlanType(descriptor, undefined), input.title);
  const keptScrubbedTitle = keptRawTitle.replaceAll(home, "<home>");
  await writeKeptSpec(keptRoot, keptScrubbedTitle, "body <home>/notes", "hygiene");
  const keptCreated: { title: string; body: string }[] = [];
  setPlanForge(() =>
    Promise.resolve({
      issueCreate: (title: string, body: string) => {
        keptCreated.push({ title, body });
        return Promise.resolve({ url: "https://github.com/test/test/issues/9", number: 9 });
      },
    } as unknown as Forge),
  );
  const kept = await fileKeptSpec(input, keptRoot, () => []);
  assert(
    kept?.filed === true && keptCreated.length === 1,
    "the kept-spec path finds the scrubbed title stored by a normal filing",
  );
  assert(
    keptCreated[0]?.title === kept?.title &&
      keptCreated[0]?.body === kept?.spec &&
      !keptCreated[0]?.body.includes(home),
    "the kept-spec result and forge bytes are the same scrubbed strings",
  );

  const legacyRoot = mkdtempSync(path.join(root, "kept-legacy-"));
  await writeKeptSpec(legacyRoot, keptRawTitle, `body ${home}/notes`, "legacy");
  await writeKeptClaim(legacyRoot, "legacy", {
    title: keptRawTitle,
    at: new Date().toISOString(),
  });
  keptCreated.length = 0;
  const legacy = await fileKeptSpec(input, legacyRoot, () => []);
  assert(
    legacy?.filed !== true && keptCreated.length === 0,
    "a legacy raw-title kept row still honours its raw in-flight marker",
  );
});

rmSync(root, { recursive: true, force: true });
process.exit(exit);
