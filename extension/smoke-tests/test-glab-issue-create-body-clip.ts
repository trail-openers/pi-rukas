#!/usr/bin/env bun
/**
 * The GitLab ISSUE create's body must stay under Linux's per-argument ceiling.
 *
 * `glab issue create` takes the body as ONE argv element of `-d`, and Linux caps
 * a single argv string at `MAX_ARG_STRLEN` = 131072 BYTES. A body at or over
 * that ceiling makes the exec itself fail with E2BIG and the create dies before
 * `glab` starts — where the file transport the argv path replaced survived any
 * size. `issueCreateCmd` clips the body on the argv arm alone, below GitHub's
 * own 65,536-character issue-body limit, so no driver body any forge
 * legitimately accepts is affected.
 *
 * The ceiling is measured in BYTES, so the clip counts bytes: a body of CJK
 * text is three UTF-8 bytes per character, and a cap on the character count
 * would let a body 1.4× over the exec ceiling through. The kept text is the
 * longest prefix whose UTF-8 encoding fits the budget, cut on a whole code
 * point — never a surrogate pair, which would put a lone surrogate into the
 * published description.
 *
 * The battery is the MR clip's, parameterised over the transport
 * (`lib/glab-create-clip-battery.ts`) rather than copied: the two clips are the
 * same code with two names, and the eight clip mutants this file exists to
 * catch passed every offline test precisely because nothing ran the issue one.
 * The rows on the two FILE transports — the GitHub arm and the switch's off arm
 * — are here too, because "the clip belongs to the argv arm alone" is a property
 * of this transport pair and not of either builder.
 */

import { GLAB_ISSUE_CREATE_BODY_MAX_BYTES } from "../src/forge-commands-issue-create.ts";
import type { ForgeExecFn } from "../src/forge-types.ts";
import { createForge, forgeCommands } from "../src/forge.ts";
import { readFileSync } from "node:fs";
import { glDetection } from "./forge-fixtures.ts";
import {
  MAX_ARG_STRLEN,
  NOTE_ROOM,
  runClipBattery,
  runClipEdgeBattery,
  runClipExecBattery,
  unshq,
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

const TITLE = "feat(glab): file the issue";
const ISSUE_URL = "https://gitlab.com/acme/widget/-/issues/42\n";
const HUGE = "x".repeat(200_000);

/** The argv arm: the shipped builder, the shipped clip, the shipped cap. */
const argvArm: Arm = {
  label: "issue create argv arm",
  capBytes: GLAB_ISSUE_CREATE_BODY_MAX_BYTES,
  invoke: (forge, body) => forge.issueCreate(TITLE, body),
  stdout: ISSUE_URL,
};

await runClipBattery(argvArm, assert);
await runClipEdgeBattery(argvArm, assert);

{
  // The clip must be maximal AND under the cap at the same time, so the pair of
  // rows above is checked against the note the clip actually printed. A cap
  // raised to 200,000 satisfies "the note is self-consistent" while putting the
  // element past the exec ceiling; the row below is the one such a cap cannot
  // survive, and it is asserted on the bytes the executor was handed rather than
  // on the constant.
  const seen: string[] = [];
  const fn: ForgeExecFn = async (_cmd, o) => {
    seen.push(((o?.argv as string[] | undefined) ?? []).join("\0"));
    return { stdout: ISSUE_URL };
  };
  await createForge(glDetection("acme", "widget"), { execFn: fn }).issueCreate(
    TITLE,
    "中".repeat(200_000),
  );
  const argv = seen[0]?.split("\0") ?? [];
  const element = argv[argv.indexOf("-d") + 1] ?? "";
  assert(
    Buffer.byteLength(element) < MAX_ARG_STRLEN,
    `a 600,000-byte CJK body still yields an exec-able -d (${Buffer.byteLength(element)} bytes < ${MAX_ARG_STRLEN})`,
  );
  assert(
    GLAB_ISSUE_CREATE_BODY_MAX_BYTES < MAX_ARG_STRLEN / 2,
    `the cap leaves room for the note under the exec ceiling (cap ${GLAB_ISSUE_CREATE_BODY_MAX_BYTES})`,
  );
}

await runClipExecBattery(argvArm, assert);

// ── the file transports are NOT clipped ────────────────────────────────────

{
  // The GitHub arm and the off arm carry the body in a FILE, which has no
  // per-argument ceiling, so neither may be clipped: a truncated body reaching
  // the file transport would silently publish less than the driver wrote. The
  // bytes are captured INSIDE the exec fake, while the create still holds the
  // file — a read after the create resolves finds it already unlinked, and an
  // empty read would pass as "not clipped" for the wrong reason.
  const readBodyFile = async (
    detection: ReturnType<typeof glDetection>,
    flag: string,
    match: (cmd: string) => boolean,
  ): Promise<{ cmd: string; body: string | undefined }> => {
    const captured: { cmd: string; body: string | undefined }[] = [];
    const fn: ForgeExecFn = async (cmd) => {
      // `-d` takes an `@`-prefixed path on this arm and a bare one on GitHub, so
      // the flag's operand is matched as one quoted-or-bare token and the `@` a
      // path may carry is stripped — not part of the flag spelling.
      const token = new RegExp(`${flag} ('[^']+'|\\S+)`).exec(cmd)?.[1];
      const path = unshq(token)?.replace(/^@/, "");
      captured.push({ cmd, body: path === undefined ? undefined : readFileSync(path, "utf8") });
      return { stdout: ISSUE_URL };
    };
    // The forge is built HERE so the fake above is the one the create actually
    // calls: a fake handed to `createForge` elsewhere and an `issueCreate` on a
    // different instance records nothing, and the empty result reads as "no clip".
    await createForge(detection, { execFn: fn }).issueCreate(TITLE, HUGE);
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
  assert(
    !String(gh.body).includes("[pi-rukas: body truncated"),
    "the GitHub arm carries no truncation note either",
  );

  await withEnv({ PI_ENSEMBLE_GLAB_ISSUE_CREATE: "0" }, async () => {
    const off = await readBodyFile(
      glDetection("acme", "widget"),
      "-d",
      (c) => c.startsWith("glab issue create "),
    );
    assert(
      off.cmd.includes("-d @"),
      `the off arm still names its body file behind '-d @' (${off.cmd.slice(0, 90)})`,
    );
    assert(
      !off.cmd.includes("[pi-rukas: body truncated"),
      `the off arm carries no truncation note (${off.cmd.slice(0, 90)})`,
    );
    assert(
      off.body === HUGE,
      "the off arm's body file is the whole body too — the clip belongs to the argv arm alone",
    );
  });
}

// ── the clip is the builder's own, not the adapter's ───────────────────────

{
  // The clip sits inside the builder so a call site that builds the command
  // directly cannot bypass the ceiling. This row drives the builder alone: an
  // adapter-only clip would pass every adapter-driven row above and fail here.
  const built = forgeCommands.issueCreateCmd("gitlab", TITLE, HUGE);
  const argv = built.argv ?? [];
  const element = argv[argv.indexOf("-d") + 1] ?? "";
  assert(
    Buffer.byteLength(element) <= GLAB_ISSUE_CREATE_BODY_MAX_BYTES + NOTE_ROOM,
    `the builder alone clips: -d is ≤ the cap plus the note (${Buffer.byteLength(element)} bytes)`,
  );
  assert(
    Buffer.byteLength(element) < MAX_ARG_STRLEN,
    `the builder alone keeps -d under the exec ceiling (${Buffer.byteLength(element)} bytes)`,
  );
  assert(
    element.includes("characters dropped]"),
    `and the builder's own clip names what it dropped (${element.slice(-52)})`,
  );
}

console.log(`\n${exit === 0 ? "glab issue create body clip green" : "glab issue create body clip RED"} — exit ${exit}`);
process.exit(exit);
