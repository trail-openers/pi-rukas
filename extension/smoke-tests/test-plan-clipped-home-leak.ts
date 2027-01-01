import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runPlanPipeline } from "../src/plan-driver.ts";
import {
  FILING_ROOT,
  forgeStub,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  installOverflowDispatch,
  teardownPlanCache,
} from "./plan-test-stubs.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "proof-clipped-home-"));
const home = path.join(root, "a".repeat(200), "b".repeat(200), "private-home-marker");
mkdirSync(home, { recursive: true });
installNoPlanCacheStub();
installOfflineVipuneStub();
installForgeStub();
installOverflowDispatch(`see ${home}/notes`, 1);
try {
  const repo = await FILING_ROOT;
  const result = await runPlanPipeline(
    {} as never,
    { descriptor: "add a plan pipeline with enough detail to investigate", type: "bug" },
    repo,
    { homeDir: home, realpath: (dir: string) => dir },
  );
  assert.equal(result.filed, true, "the clipped-home fixture should reach filing");
  const filedBody = forgeStub.created[0]?.body ?? "";
  assert.equal(
    filedBody.includes(home.slice(0, 100)),
    false,
    "clipping must not leave a private home-path fragment in the filed body",
  );
} finally {
  await teardownPlanCache();
  rmSync(root, { recursive: true, force: true });
}
