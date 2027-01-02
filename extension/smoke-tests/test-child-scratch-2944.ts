#!/usr/bin/env bun
/** Per-child scratch allocation, guard access, privacy and cleanup (#2944). */

import assert from "node:assert";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { withEnv } from "./lib/env-scope.ts";
import { buildChildForgeEnv } from "../src/child-forge-env.ts";
import {
  CHILD_SCRATCH_ENV,
  assertChildScratchLocation,
  childScratchDir,
  childScratchEnv,
  removeSpawnTempDir,
} from "../src/child-scratch.ts";
import {
  buildChildEnv,
  buildResumedChildEnv,
  buildSpawnChildEnv,
} from "../src/spawn-child-env.ts";
import { childEnvFor } from "../src/write-fence-contract.ts";
import { buildCwdHint, spawnChildProcess, writeRolePromptFile } from "../src/spawn-support.ts";
import { UNISOLATED_CHILD_ENV } from "../src/reviewer-tree.ts";
import { judgeWrite, loadFenceConfig } from "../src/write-fence-path.ts";
import {
  CHILD_TMP_ENV,
  deletionRootsFrom,
  firstDeletionOutside,
} from "../src/write-fence-deletion.ts";
import {
  firstReviewerWriteOutside,
  reviewerRootsFrom,
} from "../src/write-fence-reviewer.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "child-scratch-2944-"));
const review = path.join(root, "review");
const outside = path.join(root, "outside");
const childTmp = path.join(root, "spawn-a");
const siblingTmp = path.join(root, "spawn-b");
for (const dir of [review, outside, childTmp, siblingTmp]) mkdirSync(dir, { recursive: true });

const plan = {
  forge: { socketPath: undefined, configDir: undefined, secret: undefined },
  ready: Promise.resolve(),
} as never;

try {
  const scratch = childScratchDir(childTmp);
  const env = childScratchEnv("code-review-specialist", childTmp);
  assert.equal(CHILD_SCRATCH_ENV, "PI_ENSEMBLE_CHILD_SCRATCH");
  assert.equal(env[CHILD_SCRATCH_ENV], scratch);
  assert.ok(existsSync(scratch), "the scratch exists before the child starts");
  assert.equal(statSync(scratch).mode & 0o777, 0o700);
  assert.ok(scratch.startsWith(`${childTmp}${path.sep}`));
  assert.ok(!scratch.startsWith(`${review}${path.sep}`));
  assert.doesNotThrow(() => assertChildScratchLocation(childTmp, review));
  assert.throws(() => assertChildScratchLocation(path.join(review, "tmp"), review), /overlaps/);
  assert.throws(() => assertChildScratchLocation(root, review), /overlaps/);
  assert.throws(() => assertChildScratchLocation("relative-tmp", review), /not private and absolute/);
  const hostHome = path.join(root, "host-home");
  const hostTmp = path.join(hostHome, "scratch", "machinetmp");
  mkdirSync(hostTmp, { recursive: true });
  await withEnv({ HOME: hostHome }, async () => {
    assert.doesNotThrow(() =>
      assertChildScratchLocation(path.join(hostTmp, "pi-rukas-child"), review),
    );
    assert.throws(() => assertChildScratchLocation(hostHome, review), /overlaps/);
    mkdirSync(path.join(hostHome, ".git"));
    assert.doesNotThrow(
      () => assertChildScratchLocation(path.join(hostTmp, "pi-rukas-child"), review),
      "a home that is a dotfiles repository does not stop every dispatch",
    );
    mkdirSync(path.join(hostHome, "scratch", ".git"));
    assert.throws(
      () => assertChildScratchLocation(path.join(hostTmp, "pi-rukas-child"), review),
      /overlaps/,
      "a checkout below that home still does",
    );
  });
  const loop = path.join(root, "loop");
  symlinkSync("loop", loop);
  assert.throws(() => assertChildScratchLocation(childTmp, loop), /overlaps/);

  assert.equal(
    childScratchEnv("developer", childTmp)[CHILD_SCRATCH_ENV],
    scratch,
    "developer and the lean proof reviewer receive a private scratch",
  );
  assert.deepEqual(childScratchEnv("ops", childTmp), {}, "ops keeps its existing contract");
  const developerEnv = buildChildEnv(
    "developer",
    plan,
    { root: review, repo: review, scratch: outside },
    childTmp,
  );
  assert.equal(developerEnv[CHILD_SCRATCH_ENV], scratch);
  assert.equal(developerEnv.PI_ENSEMBLE_WRITE_SCRATCH, outside);

  const cycleScratch = path.join(root, "cycle-scratch");
  mkdirSync(cycleScratch, { recursive: true });
  assert.throws(
    () =>
      buildSpawnChildEnv(
        { role: "code-review-specialist" },
        plan,
        {
          writeFence: { root: review, repo: review, scratch: cycleScratch },
        } as never,
        path.join(cycleScratch, "spawn"),
        review,
      ),
    /overlaps/,
    "the fenced cycle scratch is a protected location",
  );

  const blockedTmp = path.join(root, "blocked-scratch");
  mkdirSync(blockedTmp, { recursive: true });
  writeFileSync(childScratchDir(blockedTmp), "not a directory\n");
  assert.throws(() => childScratchEnv("code-review-specialist", blockedTmp), /could not create/);
  const linkedTmp = path.join(root, "linked-spawn");
  mkdirSync(linkedTmp, { recursive: true });
  symlinkSync(outside, path.join(linkedTmp, "scratch"));
  assert.throws(() => childScratchEnv("code-review-specialist", linkedTmp), /could not create/);
  assert.throws(() => childScratchEnv("code-review-specialist", "relative-tmp"), /could not create/);
  assert.throws(() => childScratchEnv("code-review-specialist", path.parse(root).root), /could not create/);

  const childEnv = buildChildEnv("code-review-specialist", plan, undefined, childTmp);
  assert.equal(childEnv[CHILD_SCRATCH_ENV], scratch);
  assert.ok(buildCwdHint(review, childEnv).includes(scratch), "the kickoff brief names scratch");
  assert.equal(
    buildResumedChildEnv("code-review-specialist", childTmp)[CHILD_SCRATCH_ENV],
    scratch,
    "the out-of-spawn resumed path receives its own scratch",
  );
  assert.equal(
    buildResumedChildEnv("developer", childTmp)[CHILD_SCRATCH_ENV],
    scratch,
    "a resumed developer receives its own scratch",
  );
  assert.equal(
    buildChildForgeEnv({ [CHILD_SCRATCH_ENV]: path.join(root, "ambient") }, "developer", "")[CHILD_SCRATCH_ENV],
    undefined,
    "a child never inherits another dispatch's scratch",
  );
  assert.equal(
    childEnvFor({ [CHILD_SCRATCH_ENV]: path.join(root, "ambient") }, "developer")[CHILD_SCRATCH_ENV],
    undefined,
    "the fence env inventory strips an inherited scratch root",
  );

  const roots = reviewerRootsFrom({ ...childEnv, [CHILD_TMP_ENV]: childTmp }, review);
  assert.equal(firstReviewerWriteOutside(`touch ${scratch}/probe.py`, roots), undefined);
  assert.ok(firstReviewerWriteOutside(`touch ${outside}/probe.py`, roots) !== undefined);
  const unisolated = reviewerRootsFrom(
    { ...childEnv, [CHILD_TMP_ENV]: childTmp, [UNISOLATED_CHILD_ENV]: "1" },
    review,
  );
  assert.equal(firstReviewerWriteOutside(`touch ${scratch}/probe.py`, unisolated), undefined);
  assert.ok(firstReviewerWriteOutside(`touch ${review}/probe.py`, unisolated) !== undefined);

  const fenced = loadFenceConfig({
    ...childEnv,
    PI_ENSEMBLE_WRITE_ROOT: review,
    PI_ENSEMBLE_WRITE_REPO: review,
    PI_ENSEMBLE_WRITE_SCRATCH: outside,
  });
  assert.ok(fenced !== undefined, "the developer fence is active");
  assert.equal(judgeWrite(`${scratch}/probe.py`, review, fenced).ok, true, "the fence allows scratch");
  assert.equal(judgeWrite(`${root}/elsewhere/probe.py`, review, fenced).ok, false, "the fence still refuses elsewhere");
  const missingScratch = path.join(root, "missing-child-scratch");
  const missingFence = loadFenceConfig({
    ...childEnv,
    PI_ENSEMBLE_WRITE_ROOT: review,
    PI_ENSEMBLE_WRITE_REPO: review,
    [CHILD_SCRATCH_ENV]: missingScratch,
  });
  assert.ok(missingFence !== undefined && !missingFence.allowed.includes(missingScratch));

  const deletable = deletionRootsFrom({ ...childEnv, [CHILD_TMP_ENV]: childTmp }, review);
  assert.equal(firstDeletionOutside(`rm ${scratch}/probe.py`, deletable), undefined);
  assert.ok(firstDeletionOutside(`rm -rf ${outside}`, deletable) !== undefined);
  const probe = path.join(scratch, "probe.py");
  writeFileSync(probe, "probe\n");
  assert.ok(existsSync(probe));
  rmSync(probe);
  assert.ok(!existsSync(probe), "the reviewer can delete its probe");

  const otherScratch = childScratchEnv("adversarial-developer", siblingTmp)[CHILD_SCRATCH_ENV];
  assert.ok(otherScratch !== undefined && otherScratch !== scratch);
  assert.ok(firstDeletionOutside(`rm -rf ${otherScratch}`, deletable) !== undefined);
  await removeSpawnTempDir(siblingTmp, "adversarial-developer");
  assert.ok(existsSync(scratch), "one spawn does not remove its sibling");

  const [spawnA, spawnB] = await Promise.all([
    writeRolePromptFile("code-review-specialist", "a"),
    writeRolePromptFile("adversarial-developer", "b"),
  ]);
  const scratchA = childScratchEnv("code-review-specialist", spawnA.tmpDir)[CHILD_SCRATCH_ENV];
  const scratchB = childScratchEnv("adversarial-developer", spawnB.tmpDir)[CHILD_SCRATCH_ENV];
  assert.ok(scratchA && scratchB && scratchA !== scratchB, "concurrent spawns are distinct");
  const probeB = path.join(scratchB, "probe");
  writeFileSync(probeB, "keep\n");
  await removeSpawnTempDir(spawnA.tmpDir, "code-review-specialist");
  assert.ok(!existsSync(spawnA.tmpDir));
  assert.ok(existsSync(probeB), "cross-cleanup cannot remove the sibling");
  await removeSpawnTempDir(spawnB.tmpDir, "adversarial-developer");
  assert.ok(!existsSync(spawnB.tmpDir));

  const throwTmp = path.join(root, "spawn-throw");
  mkdirSync(throwTmp, { recursive: true });
  let teardown = false;
  await assert.rejects(
    spawnChildProcess("\0", [], throwTmp, "code-review-specialist", {
      stdio: ["pipe", "pipe", "pipe"],
      onThrow: () => {
        teardown = true;
      },
    }),
  );
  assert.ok(teardown, "a synchronous spawn throw runs its teardown callback");
  assert.ok(!existsSync(throwTmp), "a synchronous spawn throw removes the scratch tree");

  const warnings: string[] = [];
  const originalWrite = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    warnings.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    await removeSpawnTempDir(childTmp, "code-review-specialist", async () => {
      throw new Error("injected removal failure");
    });
    const noopTmp = path.join(root, "noop-removal");
    mkdirSync(noopTmp, { recursive: true });
    childScratchEnv("code-review-specialist", noopTmp);
    await removeSpawnTempDir(noopTmp, "code-review-specialist", async () => {});
    await removeSpawnTempDir(noopTmp, "code-review-specialist");
  } finally {
    process.stderr.write = originalWrite;
  }
  assert.ok(warnings.join("").includes(scratch), "a cleanup warning names the path");
  assert.ok(warnings.join("").includes("injected removal failure"), "a cleanup warning names the cause");
  assert.ok(warnings.join("").includes("directory still exists"), "a no-op removal is not silent");
  await removeSpawnTempDir(childTmp, "code-review-specialist");
  assert.ok(!existsSync(childTmp));

  const doc = readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "docs/troubleshooting.md"),
    "utf8",
  ).toLowerCase();
  for (const needle of [
    "classic and lean",
    "explore",
    "code-review-specialist",
    "adversarial-developer",
    "developer-role children",
    "lean direct proof reviewer",
    "ops",
    "developer continuation",
    "refused before the child starts",
    "verdict re-ask",
    "tmp/issue-<N>",
    "test temp helpers",
  ]) {
    assert.ok(doc.includes(needle.toLowerCase()), `troubleshooting scope names ${needle}`);
  }

  console.log("child scratch (#2944): all groups passed");
} finally {
  rmSync(root, { recursive: true, force: true });
}
