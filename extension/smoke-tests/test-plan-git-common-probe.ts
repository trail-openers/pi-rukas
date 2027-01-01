import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runPlanPipeline } from "../src/plan-driver.ts";
import {
  DESC,
  GAP_HIGH,
  forgeStub,
  installCountingDispatch,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  teardownPlanCache,
} from "./plan-test-stubs.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "proof-common-probe-"));
const repo = path.join(root, "not-a-git-repository");
const home = path.join(root, "home");
const common = path.join(root, "git-common");
mkdirSync(repo, { recursive: true });
mkdirSync(home, { recursive: true });
mkdirSync(common, { recursive: true });
installNoPlanCacheStub();
installOfflineVipuneStub();
installForgeStub();
installCountingDispatch(GAP_HIGH);
try {
  const result = await runPlanPipeline(
    {} as never,
    {
      descriptor: `${DESC} at ${common}/notes`,
      type: "chore",
      title: "fix thing",
    },
    repo,
    { homeDir: home, realpath: (dir: string) => dir },
  );
  assert.equal(
    result.filingFailure?.reason,
    "home-path-in-public-text",
    "a failed git common-dir probe must refuse filing rather than publish an unscrubbed path",
  );
  assert.equal(forgeStub.created.length, 0, "the failed probe must not file anything");
} finally {
  await teardownPlanCache();
  rmSync(root, { recursive: true, force: true });
}
