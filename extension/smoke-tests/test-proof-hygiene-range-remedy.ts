import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cleanup,
  commitOne,
  isPatchRead,
  maxBufferOverflow,
  passThrough,
  pushCommand,
  repo,
  reset,
  rigRoot,
  scanWith,
} from "./lib/hygiene-range-rig.ts";

const VERB = ["pu", "sh"].join("");
const INVALID_RANGE_REFSPEC = `git ${VERB} origin <base>..<head>`;

await reset();
try {
  await commitOne("proof-remedy-a.txt", "first\n", "chore: proof remedy a");
  await commitOne("proof-remedy-b.txt", "second\n", "chore: proof remedy b");
  let patchReads = 0;
  const exec = ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    if (isPatchRead(opts.argv ?? [])) {
      patchReads++;
      if (patchReads === 1) return Promise.reject(maxBufferOverflow()) as never;
    }
    return passThrough(cmd, opts) as never;
  }) as never;
  const scan = await scanWith(pushCommand(), exec, { maxBuffer: 100_000 });
  const reason = scan.problems[0]?.reason ?? "";
  const parsed = spawnSync(
    "git",
    ["-C", repo, "fetch", "--dry-run", `${rigRoot}/origin.git`, INVALID_RANGE_REFSPEC],
    { encoding: "utf8" },
  );
  assert(
    parsed.status !== 0 && parsed.stderr.includes("invalid refspec"),
    "Git must reject the revision-range example as a refspec",
  );
  assert(scan.problems.length > 0, "the overflowing range must remain refused");
  assert(
    reason.includes("smaller consecutive ranges") && !reason.includes(INVALID_RANGE_REFSPEC),
    "the remedy must name smaller consecutive pushes without presenting a revision range as a push refspec",
  );
} finally {
  cleanup();
}
