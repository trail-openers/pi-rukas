#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runPlanPipeline } from "../src/plan-driver.ts";
import { keptSpecDir } from "../src/plan-kept-spec.ts";
import {
  FILING_ROOT,
  forgeStub,
  installCountingDispatch,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  teardownPlanCache,
} from "./plan-test-stubs.ts";

const scratch = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "proof-kept-scrub-"));
const home = path.join(scratch, "home", "dev");
const common = path.join(scratch, "git-common");
mkdirSync(home, { recursive: true });
mkdirSync(common, { recursive: true });
const descriptor = `fix ${home}/retry`;
const input = { descriptor, type: "chore" as const, dryRun: false };
const options = { homeDir: home, gitCommonDir: common, realpath: (dir: string) => dir };

installOfflineVipuneStub();
installForgeStub();
installNoPlanCacheStub();
installCountingDispatch("GAP: HIGH — rollback\nVERDICT: READY");

try {
  const repoRoot = await FILING_ROOT;
  forgeStub.mode = "throw";
  const first = await runPlanPipeline({} as never, input, repoRoot, options);
  assert(first.filingFailure?.reason === "create-error", "the first create must fail and keep the spec");
  // Model a retry after the abandoned in-flight marker has expired.
  for (const name of readdirSync(keptSpecDir(repoRoot))) {
    if (name.startsWith("claim-")) rmSync(path.join(keptSpecDir(repoRoot), name), { force: true });
  }

  forgeStub.mode = "ok";
  forgeStub.created.length = 0;
  const second = await runPlanPipeline(
    {} as never,
    { ...input, reviewedDigest: "0".repeat(16) },
    repoRoot,
    options,
  );
  assert(second.filed === true, "a confirm must recover the kept spec written by the scrubbed first filing");
  assert(forgeStub.created.length === 1, "the recovered kept spec must be filed exactly once");
} finally {
  forgeStub.mode = "ok";
  await teardownPlanCache();
  rmSync(scratch, { recursive: true, force: true });
}
