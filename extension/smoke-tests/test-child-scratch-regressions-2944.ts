#!/usr/bin/env bun
/** Regression rows for nested scratch and pid-less re-asks (#2944). */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnVerdictReaskChild } from "../src/adversarial-verdict-reask-child.ts";
import { CHILD_SCRATCH_ENV, childScratchEnv, removeSpawnTempDir } from "../src/child-scratch.ts";
import { _resetPiBinaryCache } from "../src/pi-binary-resolve.ts";
import { writeRolePromptFile } from "../src/spawn-support.ts";
import { spawnExploreReaskChild } from "../src/work-driver-explore-reask.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const root = mkdtempSync(path.join(os.tmpdir(), "child-scratch-regression-2944-"));
const parentTmp = path.join(root, "parent-tmp");
const review = path.join(root, "review");
mkdirSync(parentTmp, { recursive: true });
mkdirSync(review, { recursive: true });
const inside = (child: string, parent: string): boolean => {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};
let nestedTmp = "";

try {
  // A nested dispatch inherits its parent's TMPDIR. Its own per-spawn tree must
  // not be below the tree whose finally recursively removes the parent.
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: parentTmp,
      TMPDIR: parentTmp,
      TMP: parentTmp,
      TEMP: parentTmp,
    },
    async () => {
      const written = await writeRolePromptFile("code-review-specialist", "prompt\n");
      nestedTmp = written.tmpDir;
      assert(
        !inside(nestedTmp, parentTmp),
        `nested spawn allocates outside the parent temp tree (${nestedTmp})`,
      );
      const nestedScratch = childScratchEnv("code-review-specialist", nestedTmp)[
        CHILD_SCRATCH_ENV
      ]!;
      const probe = path.join(nestedScratch, "probe");
      writeFileSync(probe, "keep\n");
      await removeSpawnTempDir(parentTmp, "code-review-specialist");
      assert(existsSync(probe), "parent cleanup cannot remove the nested child's scratch");
      await removeSpawnTempDir(nestedTmp, "code-review-specialist");
    },
  );

  const session = path.join(root, "session.json");
  writeFileSync(session, '{"type":"session"}\n');
  const badPi = path.join(root, "bad-pi");
  writeFileSync(badPi, "#!/definitely/not/a/real/interpreter\n", { mode: 0o755 });

  // An executable with a bad shebang emits an asynchronous spawn error and has
  // no pid. There is no process group to reap, so cleanup must still remove the
  // prompt and scratch trees on both re-ask paths.
  for (const kind of ["verdict", "explore"] as const) {
    const tmpRoot = path.join(root, `${kind}-tmp`);
    mkdirSync(tmpRoot, { recursive: true });
    await withEnv(
      {
        TMPDIR: tmpRoot,
        PI_ENSEMBLE_PI_BIN: badPi,
        PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
        PI_ENSEMBLE_CHILD_TMP: undefined,
      },
      async () => {
        _resetPiBinaryCache();
        const outcome =
          kind === "verdict"
            ? await spawnVerdictReaskChild({
                transcriptPath: session,
                role: "adversarial-developer",
                cwd: review,
                boundMs: 1_000,
                prompt: "reply",
              })
            : await spawnExploreReaskChild({
                transcriptPath: session,
                role: "explore",
                cwd: review,
                boundMs: 1_000,
                prompt: "reply",
              });
        assert(
          outcome.ok === false && outcome.reason === "spawn-failed",
          `${kind}: spawn failure outcome`,
        );
      },
    );
    const leftovers = readdirSync(tmpRoot).filter(
      (name) => name.startsWith("pi-rukas-reask-") || name.startsWith("pi-rukas-explore-reask-"),
    );
    assert(
      leftovers.length === 0,
      `${kind}: pid-less spawn leaves no prompt/scratch tree (${leftovers.join(", ")})`,
    );
  }
} finally {
  if (nestedTmp !== "") rmSync(nestedTmp, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
}

console.log(`child scratch regressions (#2944): ${failures() === 0 ? "green" : "RED"}`);
process.exit(failures());
