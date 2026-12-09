/**
 * The GitLab create-body clip, as ONE battery over BOTH argv transports.
 *
 * `glab mr create` and `glab issue create` both put the body in a single `-d`
 * argv element, and Linux caps one argv string at `MAX_ARG_STRLEN` = 131072
 * BYTES — so a body at or over that ceiling makes the exec itself fail with
 * E2BIG and the create dies before `glab` starts. Each builder therefore clips
 * on its argv arm alone, under GitHub's own 65,536-character body limit.
 *
 * The two clips are the same code with two names, so the battery is written
 * once and run over an `Arm`: one per transport. A property holding for the MR
 * clip and not the issue clip is then a finding, and one battery asserting both
 * is what makes that difference visible — the issue clip shipped with eight
 * mutants passing every offline test precisely because nothing ran it.
 *
 * The battery drives the adapter (`forge.issueCreate` / `forge.prCreate`) and
 * not the builder alone: the clip sits inside the builder, so a dropped clip
 * call is only observable in what reaches the executor.
 */

import { readFileSync } from "node:fs";
import { execp } from "../../src/exec.ts";
import { createForge } from "../../src/forge.ts";
import type { ForgeExecFn } from "../../src/forge-types.ts";
import { glDetection } from "../forge-fixtures.ts";
import { readBackIsRead } from "../forge-fixtures.ts";

/** A GitLab issue row the `issue view` mapper can read, for the confirmation read. */
const GL_ISSUE_ROW = {
  iid: 42,
  title: "feat(glab): file the issue",
  description: "",
  state: "opened",
  web_url: "https://gitlab.com/acme/widget/-/issues/42",
  author: { username: "bot" },
  labels: [] as string[],
  created_at: "2026-09-03T00:00:00Z",
};

/** Text as the forge stores it: one trailing newline is the CLI's, not the author's. */
function stored(text: string): string {
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/** One create, invoked however the arm spells it, on the given forge. */
export type ArmInvoke = (
  forge: ReturnType<typeof createForge>,
  body: string,
) => Promise<unknown>;

/** One transport under test. */
export interface Arm {
  /** The transport, as every assertion names it. */
  label: string;
  /** The clip's cap, read from the shipped constant — never copied into a literal. */
  capBytes: number;
  /** `forge.issueCreate(…)` or `forge.prCreate(…)`. */
  invoke: ArmInvoke;
  /** A GitLab detection; a caller passes its own when the arm needs a switch set. */
  detection?: () => ReturnType<typeof glDetection>;
  /**
   * The module that holds THIS arm's clip, as the maximality child imports it.
   *
   * The maximality rows run each fixture in a child (the bound on a search that
   * stopped converging has to be a process the parent can stop, not a clock this
   * file can read), and the child reaches the builder by path rather than by the
   * import graph this battery already carries. A harness hands in the path of a
   * COPY of that module to show the rows failing; {@link runClipBattery} and
   * {@link runClipEdgeBattery} always drive the real adapter imports, so a copied
   * clip can never quietly stand in for the shipped one in those rows.
   */
  clipModule?: string;
  /**
   * The reply the exec fake answers with. A create whose mapper reads the reply
   * refuses a blank stdout by name, and that refusal would arrive as a throw
   * before the battery could judge the bytes it captured — so the battery hands
   * each arm a reply its own mapper accepts.
   */
  stdout?: string;
}

/** The truncation note, worded as both builders word it. It travels in the same element. */
export const clipNote = (dropped: number): string =>
  `[pi-rukas: body truncated, ${dropped} characters dropped]`;

/** The most bytes a note can add: a body longer than any fixture here could produce. */
export const NOTE_ROOM = clipNote(1_000_000).length;

/** The exec ceiling Linux refuses to copy into one argv slot. */
export const MAX_ARG_STRLEN = 131_072;

/** Count unpaired surrogate halves — the marker of a clip that split a code point. */
export function loneSurrogates(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
      else n++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      n++;
    }
  }
  return n;
}

/** The kept text of a clipped element: everything before its own note. */
export function keptOf(sent: string): string {
  return sent.slice(0, sent.lastIndexOf("\n["));
}

/** The dropped count the note claims. */
export function droppedOf(sent: string): number {
  return Number(/, (\d+) characters dropped\]$/.exec(sent)?.[1]);
}

/** Undo `shq` on one emitted token: one it left bare IS the string; a quoted one
 *  is the string with the `'\\''` escapes put back. */
export function unshq(token: string | undefined): string | undefined {
  if (token === undefined) return undefined;
  if (!token.startsWith("'")) return token;
  return token.slice(1, -1).replaceAll("'\\''", "'");
}

/** What one create put on the wire. */
export interface Sent {
  /** The `-d` element (argv arm) or the body file's contents (file arm). */
  text: string;
  argv: string[];
  calls: number;
}

/**
 * Run one create through the adapter and report what reached the executor.
 *
 * The body is captured INSIDE the exec fake: the adapter tears its temp body
 * file down in its own `finally`, so a read after the create resolves finds the
 * path already unlinked and an empty read would read as "not clipped" for the
 * wrong reason. `flag` names the file-taking flag whose operand the arm's file
 * transport carries (absent on an argv arm, which allocates no file at all).
 */
export async function send(
  arm: Arm,
  body: string,
  opts: { fileFlag?: string; stdout?: string } = {},
): Promise<Sent> {
  let calls = 0;
  let argv: string[] = [];
  let file: string | undefined;
  const fn: ForgeExecFn = async (cmd, o) => {
    const asArgv = (o?.argv as string[] | undefined) ?? [];
    // #2936 — this battery's subject is what the CLIP put on the wire, so the write
    // is answered as the forge answered it and the confirmation read that follows is
    // answered with those same bytes: a row about the clip must not fail because the
    // adapter asked the honest question this issue adds. The clip's own evidence is
    // captured from the WRITE below, never from a reply, so the confirmation cannot
    // put words in the clip's mouth.
    const read = readBackIsRead(cmd, asArgv);
    if (!read) {
      calls++;
      argv = asArgv;
      if (opts.fileFlag) {
        const token = new RegExp(`${opts.fileFlag} ('[^']+'|\\S+)`).exec(cmd)?.[1];
        const path = unshq(token);
        file = path === undefined ? undefined : readFileSync(path, "utf8");
      }
    }
    if (read) {
      const carried = argv[argv.indexOf("-d") + 1] ?? file;
      // The notes endpoint answers a THREAD (a bare array); the issue view answers
      // one object. The two shapes are answered apart for the same reason the
      // production reader reads them apart: an array where an object belongs is
      // reported unconfirmed rather than compared against nothing.
      const text = carried === undefined ? undefined : stored(carried);
      if (text === undefined) return { stdout: opts.stdout ?? arm.stdout ?? "" };
      if (/\/notes/.test(cmd)) {
        return { stdout: JSON.stringify([{ id: 1, body: text, author: { username: "bot" } }]) };
      }
      return { stdout: JSON.stringify({ ...GL_ISSUE_ROW, description: text }) };
    }
    return { stdout: opts.stdout ?? arm.stdout ?? "" };
  };
  const forge = createForge((arm.detection ?? (() => glDetection("acme", "widget")))(), {
    execFn: fn,
  });
  await arm.invoke(forge, body);
  const fromArgv = argv[argv.indexOf("-d") + 1];
  return { text: file ?? fromArgv ?? "", argv, calls };
}

export type Assert = (cond: unknown, msg: string) => void;

/**
 * True when the body's next code point could have joined the kept text inside
 * the budget — which means the clip stopped short of the longest fitting prefix.
 *
 * The note is sized for the dropped count that keeping one more really leaves,
 * so this is the element the clip COULD have published rather than a note of the
 * test's own invention. The kept text is re-cut from the body by code-point
 * count, so a clip that dropped characters from the MIDDLE would fail the
 * prefix row and this one together.
 */
function oneCodePointMoreFits(body: string, kept: string, cap: number): boolean {
  const cps = Array.from(body);
  const keptCount = Array.from(kept).length;
  if (keptCount >= cps.length) return false;
  const candidate = cps.slice(0, keptCount + 1).join("");
  if (candidate === kept) return false;
  return (
    Buffer.byteLength(
      `${candidate}\n${clipNote(cps.length - keptCount - 1)}`,
      "utf8",
    ) <= cap
  );
}


/** The clip's core contract: the cap, the E2BIG ceiling, the note, maximality, prefix. */
export async function runClipBattery(arm: Arm, assert: Assert): Promise<void> {
  const cap = arm.capBytes;
  const L = arm.label;

  // The cap is one named constant and its unit is part of the contract: the
  // exec ceiling is in BYTES, so a cap on the character count is not a cap.
  assert(
    Number.isInteger(cap) && cap > 0 && cap <= 60_000,
    `${L}: the cap is a positive integer at most 60,000 BYTES (got ${cap})`,
  );
  assert(
    cap <= 65_536,
    `${L}: the cap sits under GitHub's own body limit, so no legitimate body is shortened (got ${cap})`,
  );

  const HUGE = "x".repeat(200_000);
  assert(
    Buffer.byteLength(HUGE) > MAX_ARG_STRLEN,
    `${L}: the fixture really is a body the exec could never have carried (${Buffer.byteLength(HUGE)} bytes)`,
  );
  const seen = await send(arm, HUGE);
  assert(seen.calls === 1, `${L}: the huge body still performed one exec (${seen.calls})`);
  const sent = seen.text;
  const bytes = Buffer.byteLength(sent);
  assert(
    bytes <= cap + NOTE_ROOM,
    `${L}: -d is at most the byte cap plus the note (got ${bytes})`,
  );
  assert(
    bytes < MAX_ARG_STRLEN,
    `${L}: -d stays under MAX_ARG_STRLEN — the whole point of the clip (${bytes} bytes)`,
  );
  assert(
    bytes < Buffer.byteLength(HUGE),
    `${L}: -d is shorter than the body it was given (${bytes} < ${Buffer.byteLength(HUGE)} bytes)`,
  );

  const kept = keptOf(sent);
  const dropped = droppedOf(sent);
  assert(
    Number.isFinite(dropped) && dropped > 0,
    `${L}: the note names a dropped count (${sent.slice(-60)})`,
  );
  // The note must name what was ACTUALLY dropped, not merely a positive number.
  // `keptChars` is `Array.from(body).slice(0, CAP)`, so the builder's own claim
  // is `min(bodyCps, cap) − keptCps`: the code points beyond the search window
  // were never candidates, so the note does not count them and neither may this
  // row. A note that printed the KEPT count is the mutant this distinguishes —
  // it reads as a real disclosure and passes every row that only asks whether a
  // digit is present.
  const bodyCps = Array.from(HUGE).length;
  const keptCps = Array.from(kept).length;
  const claimedDropped = Math.min(bodyCps, cap) - keptCps;
  assert(
    dropped === claimedDropped,
    `${L}: the note's count IS what the clip dropped of its own window (${dropped} claimed, ${claimedDropped} dropped)`,
  );
  assert(
    dropped !== keptCps,
    `${L}: the note names the DROPPED count and not the kept one (${dropped} vs ${keptCps} kept)`,
  );
  assert(
    Buffer.byteLength(HUGE) - Buffer.byteLength(kept) >= dropped,
    `${L}: the note's count is covered by what is missing from the kept text (${dropped} claimed)`,
  );
  assert(
    Buffer.byteLength(kept) + Buffer.byteLength(`\n${clipNote(dropped)}`) <= cap,
    `${L}: the note it printed is one the budget affords (${Buffer.byteLength(kept)} kept plus a ${Buffer.byteLength(`\n${clipNote(dropped)}`)}-byte note)`,
  );
  // Maximality judged against the note the clip actually printed, so it is not
  // confabulated from a digit count the note never had.
  assert(
    bytes <= cap && cap - bytes < 4,
    `${L}: one code point more would have overflowed the budget — the kept text is the LONGEST prefix that fits (${bytes} kept of the ${cap}-byte cap)`,
  );
  // The row above cannot tell an exact search from one that stopped one step
  // short: a search that never backtracks off an oversized mid leaves slack the
  // budget could have paid for, and "≤ cap, <4 slack" reads as a pass. This is
  // the direct test — take the body's own next code point, add it to what the
  // clip kept with a note for the count that keeps its length, and require THAT
  // to break the budget. If it fits, the clip could have kept more than it did.
  assert(
    !oneCodePointMoreFits(HUGE, kept, cap),
    `${L}: the next code point genuinely does not fit the budget — nothing longer could have been kept (${bytes} kept, ${cap - bytes} slack)`,
  );
  assert(
    HUGE.startsWith(kept),
    `${L}: the kept text is the untouched prefix of the body — still covered by the public-text check`,
  );
  assert(
    seen.argv.filter((a) => a.startsWith("x")).length === 1,
    `${L}: the body still appears once and only as the -d value (${seen.argv.filter((a) => a.startsWith("x")).length})`,
  );
}

/** The exact boundary, the multibyte cases, and the code-point cut. */
export async function runClipEdgeBattery(arm: Arm, assert: Assert): Promise<void> {
  const cap = arm.capBytes;
  const L = arm.label;

  const SMALL = "## Summary\n\n- a body with 'quotes' and $(not-a-subshell)\n";
  const small = await send(arm, SMALL);
  assert(
    small.text === SMALL,
    `${L}: a body under the cap is byte-identical (got ${JSON.stringify(String(small.text).slice(-40))})`,
  );

  const atCap = await send(arm, "y".repeat(cap));
  assert(
    atCap.text === "y".repeat(cap) && !atCap.text.includes("[pi-rukas:"),
    `${L}: a body of exactly the byte cap is NOT clipped and carries no note — the cap is not off by one`,
  );

  const over = await send(arm, "y".repeat(cap + 1));
  const overKept = keptOf(over.text);
  const overDropped = droppedOf(over.text);
  assert(
    over.text === `${overKept}\n${clipNote(overDropped)}` &&
      Buffer.byteLength(overKept) >= cap - 54 &&
      Buffer.byteLength(overKept) < cap,
    `${L}: one byte over the cap keeps as much as the budget affords and says what it dropped (${Buffer.byteLength(overKept)} kept, ${overDropped} dropped)`,
  );
  assert(
    Buffer.byteLength(overKept) + 1 + Buffer.byteLength(clipNote(1)) <= cap,
    `${L}: the kept prefix is as long as the budget allows (${Buffer.byteLength(overKept)} bytes kept)`,
  );

  // The defect the byte unit exists for: a cap on the CHARACTER count lets a
  // CJK body through at three bytes per character, over the exec ceiling.
  const CJK = "中".repeat(59_999);
  assert(
    Buffer.byteLength(CJK) > MAX_ARG_STRLEN,
    `${L}: the CJK fixture could never have been exec'd (${Buffer.byteLength(CJK)} bytes)`,
  );
  const cjk = await send(arm, CJK);
  assert(
    Buffer.byteLength(cjk.text) <= cap + NOTE_ROOM,
    `${L}: the 59,999-char CJK body is clipped — its -d is ≤ the byte cap plus the note (got ${Buffer.byteLength(cjk.text)})`,
  );
  assert(
    Buffer.byteLength(cjk.text) < MAX_ARG_STRLEN,
    `${L}: the clipped CJK -d could actually be exec'd (${Buffer.byteLength(cjk.text)} bytes)`,
  );
  assert(
    CJK.startsWith(keptOf(cjk.text)),
    `${L}: the kept CJK text is still a prefix of the body it was given`,
  );
  assert(
    /\d+ characters dropped\]/.test(cjk.text),
    `${L}: the note names the dropped count for the multibyte body (${cjk.text.slice(-56)})`,
  );

  // Four-byte emoji: the budget boundary falls inside a surrogate pair, so the
  // cut must back off to the previous whole code point rather than put half a
  // character into the published description.
  const EMOJI = "😀".repeat(30_000) + "TAIL";
  const emoji = await send(arm, EMOJI);
  const emojiKept = keptOf(emoji.text);
  assert(
    Buffer.byteLength(emoji.text) <= cap + NOTE_ROOM,
    `${L}: the emoji body's -d is ≤ the byte cap plus the note (got ${Buffer.byteLength(emoji.text)})`,
  );
  assert(
    loneSurrogates(emojiKept) === 0,
    `${L}: no lone surrogate in the kept text (${loneSurrogates(emojiKept)}) — the cut is on a code point`,
  );
  assert(
    EMOJI.startsWith(emojiKept),
    `${L}: the kept emoji text is a prefix cut on a whole code point (${JSON.stringify(emojiKept.slice(-4))})`,
  );

  // A multibyte body just UNDER the byte budget is not touched at all.
  const FIT = "中".repeat(Math.floor(cap / 3));
  assert(
    Buffer.byteLength(FIT) <= cap,
    `${L}: the fitting fixture is under the byte budget (${Buffer.byteLength(FIT)} bytes)`,
  );
  const fit = await send(arm, FIT);
  assert(
    fit.text === FIT,
    `${L}: a multibyte body just under the byte budget is byte-identical (${String(fit.text).length} chars back)`,
  );
}

/**
 * The clipped argv of a huge multibyte body through the SAME exec the adapter
 * uses: a clip that counted the wrong unit fails here with a real E2BIG rather
 * than an assertion. `prefixArgv` carries any element the arm needs before the
 * captured argv (a shell-form arm needs its subcommand words).
 */
export async function runClipExecBattery(
  arm: Arm,
  assert: Assert,
  prefixArgv: string[] = [],
): Promise<void> {
  const seen = await send(arm, "中".repeat(200_000));
  assert(
    seen.argv.length > 0,
    `${arm.label}: the create reached the executor with an argv (${seen.argv.length} elements)`,
  );
  const bodyElement = seen.argv[seen.argv.indexOf("-d") + 1] ?? "";
  const real = await execp("true", { argv: [...prefixArgv, ...seen.argv] });
  assert(
    real.stdout === "" && Buffer.byteLength(bodyElement) <= arm.capBytes + NOTE_ROOM,
    `${arm.label}: execp ran the clipped multibyte argv with no E2BIG (${Buffer.byteLength(bodyElement)} bytes in -d)`,
  );
}
