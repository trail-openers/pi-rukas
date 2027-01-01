import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const prompts = mkdtempSync(join(tmpdir(), "review-unprepared-prompts-"));
const previousPrompts = process.env.PI_ENSEMBLE_PROMPTS_DIR;
for (const role of [
  "project-manager",
  "developer",
  "ops",
  "explore",
  "adversarial-developer",
  "code-review-specialist",
])
  writeFileSync(join(prompts, `${role}.md`), "");
process.env.PI_ENSEMBLE_PROMPTS_DIR = prompts;

const [{ PROJECT, commands }, { cleanupRoots }, { ISSUE, cleanupUnprepared, unpreparedRig }] =
  await Promise.all([
    import("./lib/lean-caller-verify-fixture.ts"),
    import("./lib/lean-review-fixtures.ts"),
    import("./lib/lean-unprepared-rig.ts"),
  ]);
const rig = await unpreparedRig({ files: PROJECT });
try {
  const result = await rig.verb([String(ISSUE), ...commands()]);
  const direct = result.run.steps.find((step) => step.state === "direct");
  const reason = direct?.outcome?.reason ?? "";
  assert(
    !reason.includes("Adversarial loop infrastructure failure"),
    `the prepared rig's adversarial ticket reviewer must receive its VERDICT grammar (${reason})`,
  );
} finally {
  cleanupUnprepared();
  cleanupRoots();
  if (previousPrompts === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_PROMPTS_DIR");
  else process.env.PI_ENSEMBLE_PROMPTS_DIR = previousPrompts;
  rmSync(prompts, { recursive: true, force: true });
}
