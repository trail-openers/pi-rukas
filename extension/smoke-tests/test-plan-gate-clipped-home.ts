import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runPlanPipeline } from "../src/plan-driver.ts";
import {
  DESC,
  FILING_ROOT,
  forgeStub,
  installCountingDispatch,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  teardownPlanCache,
} from "./plan-test-stubs.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "proof-gate-clipped-"));
const home = path.join(root, "a".repeat(180), "b".repeat(180), "private-home");
const fragment = home.slice(0, 100);
const reply = `GAP: HIGH — see ${home}/notes — proposed resolution: remove the private path\nVERDICT: NEEDS_ITERATION`;
try {
  installNoPlanCacheStub();
  installOfflineVipuneStub();
  installForgeStub();
  installCountingDispatch(reply);
  const result = await runPlanPipeline(
    {} as never,
    { descriptor: DESC, type: "feature" },
    await FILING_ROOT,
    { homeDir: home, gitCommonDir: path.join(root, "git-common"), realpath: (dir: string) => dir },
  );
  if (result.filed) {
    const filed = forgeStub.created[0]?.body ?? "";
    assert.ok(!filed.includes(fragment), "the filed body must not contain a clipped home-path fragment");
  } else {
    assert.equal(forgeStub.created.length, 0, "an unsafe clipped gap must not be filed");
  }
} finally {
  await teardownPlanCache();
  rmSync(root, { recursive: true, force: true });
}
