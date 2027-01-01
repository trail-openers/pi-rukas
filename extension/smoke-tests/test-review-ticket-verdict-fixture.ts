import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseVerdict } from "../src/adversarial-verdict.ts";
import { writeVerbStubPi } from "./lib/lean-direct-verb-stub.ts";

const dir = mkdtempSync(join(tmpdir(), "review-ticket-verdict-"));
try {
  const stub = writeVerbStubPi(dir);
  const run = spawnSync(stub, {
    input: "kickoff\n",
    encoding: "utf8",
    env: { ...process.env, STUB_DIR: dir, PI_ENSEMBLE_ROLE: "adversarial-developer" },
  });
  assert.equal(run.status, 0, run.stderr);
  const event = JSON.parse(run.stdout.trim().split("\n")[0] ?? "");
  const text = event.messages[0].content[0].text as string;
  const verdict = parseVerdict(text);
  assert.equal(
    verdict.verdictParsed,
    true,
    "the verb stub's non-developer reply must remain a readable ticket-review verdict",
  );
  assert.equal(
    verdict.status,
    "APPROVED",
    "the clean stub reply must still approve the ticket review",
  );
  console.log("ticket reviewer stub grammar preserved");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
