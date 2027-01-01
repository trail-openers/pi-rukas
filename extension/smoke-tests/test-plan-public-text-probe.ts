#!/usr/bin/env bun
/** A failed common-dir probe must not turn into an unscrubbed filing. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepareShownPlan, publicPlanOriginal } from "../src/headless/plan-public-text.ts";
import { runPlanPipeline } from "../src/plan-driver.ts";
import { planOriginal } from "../src/plan-original.ts";
import {
  GAP_HIGH,
  installCountingDispatch,
  installForgeStub,
  installOfflineVipuneStub,
  newPlanCache,
  forgeStub,
  teardownPlanCache,
} from "./plan-test-stubs.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "plan-public-text-probe-"));
const repo = path.join(root, "repo");
const common = path.join(root, "common");
const home = path.join(root, "home");
mkdirSync(path.join(repo, ".git"), { recursive: true });
mkdirSync(common, { recursive: true });
mkdirSync(home, { recursive: true });

installOfflineVipuneStub();
installForgeStub();

try {
  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const result = await runPlanPipeline(
    {} as never,
    { descriptor: `fix ${common}/retry`, type: "chore", title: "fix thing" },
    repo,
    { homeDir: home, realpath: (d) => d },
  );
  assert(!result.filed && forgeStub.created.length === 0, "a failed common-dir probe files nothing");
  assert(!result.spec.includes(common), "the refusal does not carry the unresolved repository path");

  const prepared = await prepareShownPlan({
    title: "fix thing",
    spec: "body",
    repoRoot: repo,
    provenance: { line: "planned", marker: {} },
  });
  assert(
    prepared.homeFailure?.reason === "home-path-in-public-text" &&
      !prepared.homeFailure.detail.includes(common),
    "headless shown-byte preparation also refuses a failed common-dir probe",
  );
  const original = planOriginal("request", { session: "probe" });
  if ("error" in original) throw new Error(original.error);
  const cleanedOriginal = await publicPlanOriginal(original, repo);
  assert(
    "error" in cleanedOriginal && !cleanedOriginal.error.includes(common),
    "headless original preparation also refuses a failed common-dir probe",
  );
} finally {
  await teardownPlanCache();
  rmSync(root, { recursive: true, force: true });
}

process.exit(exit);
