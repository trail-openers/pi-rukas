#!/usr/bin/env bun
/**
 * The GitLab MR create's body must stay under Linux's per-argument ceiling.
 *
 * `glab mr create` takes the body as ONE argv element of `-d`, and Linux caps a
 * single argv string at `MAX_ARG_STRLEN` = 131072 BYTES. A body at or over that
 * ceiling therefore makes the exec itself fail with E2BIG and the create dies
 * before `glab` starts — where the file transport the argv path replaced survived
 * any size. `prCreateCmd` clips the body on the argv arm alone, below GitHub's own
 * 65,536-character PR-body limit, so no driver body any forge legitimately accepts
 * is affected.
 *
 * The ceiling is measured in BYTES, so the clip counts bytes: a body of CJK text
 * is three UTF-8 bytes per character, and a cap on the character count would let a
 * body 1.4× over the exec ceiling through. The kept text is therefore the longest
 * prefix whose UTF-8 encoding fits the budget, cut on a whole code point — never a
 * surrogate pair, which would put a lone surrogate into the published description.
 *
 * Split from `test-glab-mr-create-argv.ts` at that seam: this file is the clip and
 * the two file transports it must NOT touch; that one is the argv shape, the reply
 * read, the refusals, and the switch.
 */

import { createForge } from "../src/forge.ts";
import { GLAB_MR_CREATE_BODY_MAX_BYTES } from "../src/forge-commands-pr.ts";
import { readFileSync } from "node:fs";
import type { ForgeExecFn } from "../src/forge-types.ts";
import type { ForgeDetection } from "../src/forge-detect.ts";
import { glDetection } from "./forge-fixtures.ts";
import {
  NOTE_ROOM,
  runClipBattery,
  runClipEdgeBattery,
  runClipExecBattery,
  type Arm,
} from "./lib/glab-create-clip-battery.ts";
import { withEnv } from "./lib/env-scope.ts";

let exit = 0;
function assert(cond: unknown, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/**
 * Undo `shq` on one emitted token: one it left bare IS the string; a quoted one is
 * the string with the `'\\''` escapes put back. `shq` leaves a path made of
 * `[A-Za-z0-9_@./:=,-]` BARE, so a body-file path arrives either way.
 */
function unshq(token: string | undefined): string | undefined {
  if (token === undefined) return undefined;
  if (!token.startsWith("'")) return token;
  return token.slice(1, -1).replaceAll("'\\''", "'");
}

const TITLE = "feat(glab): create the merge request";
const BRANCH = "feature/issue-2342-glab-mr-create";
const BODY = "## Summary\n\n- a body with 'quotes', \"doubles\" and $(not-a-subshell)\n";
const MR_URL = "https://gitlab.com/acme/widget/-/merge_requests/17\n";
const HUGE = "x".repeat(200_000);

/**
 * The argv arm, driven through the adapter exactly as production does.
 *
 * Sections 1, 2, 2b and 2c of this file used to hand-write the same measures the
 * shared battery now runs — over and over, for one transport. The battery is
 * what makes the sibling issue clip observable: the two clips are the same code
 * with two names, and a property that holds for one and not the other is a
 * finding only a file that runs both can report. `note` and `loneSurrogates` now
 * live there.
 */
const mrArm: Arm = {
  label: "mr create argv arm",
  capBytes: GLAB_MR_CREATE_BODY_MAX_BYTES,
  invoke: (forge, body) => forge.prCreate(TITLE, BRANCH, body, {}),
  // The create's mapper reads its reply, so the fake answers with what a real
  // `glab mr create` prints — the clip rows judge the bytes, not the refusal.
  stdout: MR_URL,
};

await runClipBattery(mrArm, assert);
await runClipEdgeBattery(mrArm, assert);

{
  // Two rows the shared battery does not carry: the huge body must still be a
  // working create on the MR transport (its number and url come from the URL
  // line glab prints), and the arm must be the argv arm rather than a file
  // transport that happened to escape the clip.
  const seen: { cmd: string; argv?: string[] }[] = [];
  const fn: ForgeExecFn = async (cmd, opts) => {
    seen.push({ cmd, argv: opts?.argv });
    return { stdout: MR_URL };
  };
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const body = `<!-- work-lean v1 -->\nCloses #2963\n${HUGE}`;
  const mr = await forge.prCreate(TITLE, BRANCH, body, { baseBranch: "main" });
  const call = seen.find((c) => c.argv !== undefined);
  assert(call?.cmd === "glab", "the huge body still went down the argv arm");
  const description = call?.argv?.[call.argv.indexOf("-d") + 1];
  assert(
    description?.startsWith("<!-- work-lean v1 -->\nCloses #2963\n") === true,
    "the front closing line survives the GitLab argv clip",
  );
  assert(mr.number === 17, `and the create still reported the MR (${mr.number})`);
  assert(mr.url === MR_URL.trim(), `and its url is that line (${mr.url})`);
}

await runClipExecBattery(mrArm, assert);

// ── 3. the file transports are NOT clipped ─────────────────────────────────

{
  // The GitHub arm and the off arm carry the body in a FILE, which has no
  // per-argument ceiling, so neither may be clipped: a truncated body reaching the
  // file transport would silently publish less than the driver wrote.
  //
  // The body file is torn down in the adapter's own `finally`, so the bytes are
  // captured INSIDE the exec fake — while the create still holds the file. A read
  // after `prCreate` resolves finds the path already unlinked, and an empty read
  // would pass as "not clipped" for the wrong reason.
  const readBodyFile = async (
    det: ForgeDetection,
    flag: string,
    match: (cmd: string) => boolean,
  ): Promise<{ cmd: string; body: string | undefined }> => {
    const captured: { cmd: string; body: string | undefined }[] = [];
    const fn: ForgeExecFn = async (cmd) => {
      const file = unshq(cmd.match(new RegExp(`${flag} ('[^']+'|\\S+)`))?.[1]);
      captured.push({ cmd, body: file ? readFileSync(file, "utf8") : undefined });
      return { stdout: MR_URL };
    };
    // The forge is built HERE so the fake above is the one the create actually
    // calls: a fake handed to `createForge` elsewhere and a `prCreate` on a
    // different instance records nothing, and the empty result reads as "no clip".
    await createForge(det, { execFn: fn }).prCreate(TITLE, BRANCH, HUGE, {
      baseBranch: "main",
    });
    const hit = captured.find((c) => match(c.cmd));
    return hit ?? { cmd: "", body: undefined };
  };

  const gh = await readBodyFile(
    { ...glDetection("acme", "widget"), forge: "github" },
    "--body-file",
    (c) => c.includes("--body-file"),
  );
  assert(gh.cmd.includes("--body-file"), "GitHub still takes a body file");
  assert(gh.body !== undefined, `the command names the body file (${gh.cmd.slice(0, 80)})`);
  assert(
    gh.body === HUGE,
    `the GitHub body file carries ALL ${HUGE.length} characters, unclipped (got ${String(gh.body).length})`,
  );

  await withEnv({ PI_ENSEMBLE_GLAB_MR_CREATE: "0" }, async () => {
    const off = await readBodyFile(
      glDetection("acme", "widget"),
      " --description-file",
      (c) => c.startsWith("glab mr create "),
    );
    assert(
      !off.cmd.includes("[pi-rukas: body truncated") && off.cmd.includes("--description-file"),
      `the off arm still takes a body file and carries no truncation note (${off.cmd.slice(0, 90)})`,
    );
    assert(
      off.body === HUGE,
      "the off arm's body file is the whole body too — the clip belongs to the argv arm alone",
    );
  });
}

console.log(`\n${exit === 0 ? "glab mr create body clip green" : "glab mr create body clip RED"} — exit ${exit}`);
process.exit(exit);
