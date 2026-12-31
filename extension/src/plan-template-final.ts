/**
 * plan-template-final — the drafted prose's own block labels taken away, and the last
 * check on a body `plan --template` fills (plan-template.ts).
 *
 * The readers of a body do not agree on every fence: the contract reader (`fencedBlocks`
 * in `lean/spec.ts`, and the renamer's `depthZeroLines`) opens a backtick fence whose info
 * string holds a backtick, GitHub and `proseFences` do not, and neither follows a fence in
 * a quote or a list item as GitHub does. A drafted `pi-spec v1` line one reader sees as
 * quoted text can be a live block to another once the slots move the sections around.
 * So two things, neither of which depends on how the prose is read:
 *
 *   - `renameDraftedPiFences`: every drafted line that runs a fence whose info string
 *     starts with `pi-spec` or `pi-original`, at any depth (inside another fence, a quote,
 *     a list item, indented), with backticks or tildes, is renamed to its `-example` form;
 *     any drafted line that holds, anywhere on it, a run of 3+ backticks or tildes
 *     followed later on the line by a backslash or an ampersand, which GitHub decodes in
 *     an info string, is refused (`ENCODED_RUN`), wherever the run stands (a fence line,
 *     a footnote's `[^1]: ```pi\-spec v1`, a code span in a sentence): nothing is
 *     decoded, so the raw info string is what GitHub reads for every fence that is
 *     placed; and any drafted line that still holds, anywhere on it, a run of 3+
 *     backticks or tildes followed by `pi-spec` or `pi-original` not in the `-example`
 *     form (a GFM footnote's `[^1]: ```pi-spec v1`, a run in a sentence) is refused,
 *     naming the line;
 *   - `finalBodyInvariant`: the filled body holds exactly as many live `pi-spec v1` blocks
 *     as the planner placed, counted by the contract reader AND as GitHub reads the body,
 *     and the one block reads back as the planner's spec; with an original, exactly one
 *     `pi-original v1` block, counted both ways, that reads back whole; without one, none.
 *     Anything else is refused: no fallback files the body.
 */
import {
  SPEC_INFO,
  closesFenceLine,
  fencedBlocks,
  opensOriginalFence,
  parsePiSpec,
} from "./lean/spec.ts";
import type { PiSpec } from "./lean/spec.ts";
import { type PlanOriginal, withOriginalReadBack } from "./plan-original.ts";
import { stripHidden } from "./plan-template-plain.ts";

/** A line that runs a fence at any depth: its prefix (quotes, list markers, indent), run, space, info. */
const DRAFTED_FENCE = /^([\s>*+\-.)0-9]*)(`{3,}|~{3,})(\s*)(.*)$/s;
/**
 * A fence run at any depth as GitHub may read it: `DRAFTED_FENCE`'s prefixes and a GFM
 * footnote definition's own label (`[^1]: `), which GitHub opens a fence after. The
 * renamer does not take it: a drafted label there is refused (`LABEL_RUN`, and
 * `ENCODED_RUN` for one spelled with `\` or `&`).
 */
const ANY_FENCE = /^((?:[\s>*+\-.)0-9]|\[\^[^\]]*\]:)*)(`{3,}|~{3,})(\s*)(.*)$/s;
/**
 * A fence run, then `pi-spec` or `pi-original`, anywhere on a line, not in the renamed
 * `-example` form (`pi-spec-example`, `pi-spec v1-example`, `pi-original v1-example`).
 */
const LABEL_RUN = /(`{3,}|~{3,})\s*pi-(?:spec|original)\b(?!(?: v1)?-example)/;
/**
 * A run of 3+ backticks or tildes, then a backslash or an ampersand later on the same line,
 * wherever the run stands: GitHub decodes both in an info string, a footnote's included.
 */
const ENCODED_RUN = /(`{3,}|~{3,})[^\n]*[\\&]/;
const LABELS = ["pi-spec", "pi-original"] as const;

/** The info string in its `-example` form; unchanged when it is one already or names no block. */
function exampleInfo(info: string): string {
  for (const label of LABELS) {
    if (!info.startsWith(label)) continue;
    const named = info.startsWith(`${label} v1`) ? `${label} v1` : label;
    return info.startsWith(`${named}-example`)
      ? info
      : `${named}-example${info.slice(named.length)}`;
  }
  return info;
}

/**
 * The drafted prose with every fence line whose info string starts with `pi-spec` or
 * `pi-original` renamed to the `-example` form (`pi-spec v1` → `pi-spec v1-example`,
 * `pi-original v1 id=…` → `pi-original v1-example id=…`), at any depth. A line that
 * holds, anywhere on it, a run of 3+ backticks or tildes followed later by a backslash or
 * an ampersand is refused (`refuse`'s error, `ENCODED_RUN`), naming the line: GitHub
 * decodes entity references and backslash escapes in an info string, a footnote
 * definition's fence included, so such a string could spell a label, and it is never
 * decoded or guessed; a code span in a sentence (`run ```make && make test``` now`) is
 * refused too, by design. After renaming, a
 * line that still holds a fence run followed by `pi-spec` or `pi-original` anywhere on
 * it (`LABEL_RUN`: a footnote definition's fence, which GitHub opens, or a run in a
 * sentence) is refused too, naming the line. Only the planner's
 * own blocks carry the live labels. Run after the hidden characters are stripped, so a
 * label they disguised is renamed too.
 */
export function renameDraftedPiFences(prose: string, refuse: (why: string) => Error): string {
  return prose
    .split("\n")
    .map((line, i) => {
      const shown = line.length > 120 ? `${line.slice(0, 120)}…` : line;
      if (ENCODED_RUN.test(line))
        throw refuse(
          `line ${i + 1} of the drafted prose ("${shown}") holds a run of three or more backticks or tildes followed on the same line by a backslash or an ampersand, which GitHub decodes in a fence's info string (a footnote's too); such a line is refused, not decoded`,
        );
      const m = DRAFTED_FENCE.exec(line);
      let out = line;
      if (m) {
        const [, prefix, run, space, info] = m as unknown as [
          string,
          string,
          string,
          string,
          string,
        ];
        const renamed = exampleInfo(info);
        if (renamed !== info) out = `${prefix}${run}${space}${renamed}`;
      }
      if (LABEL_RUN.test(out))
        throw refuse(
          `line ${i + 1} of the drafted prose ("${shown}") holds a fence run followed by a pi-spec or pi-original label that is not renamed (a footnote's fence, or such a run in a sentence); a block label anywhere on a drafted line is refused, not guessed`,
        );
      return out;
    })
    .join("\n");
}

/** Every fence run and the `pi-spec`/`pi-original` label after it (`LABEL_RUN`), a ` v1` taken along. */
const LABEL_RUNS = /(`{3,}|~{3,})(\s*)(pi-(?:spec|original))\b(?!(?: v1)?-example)( v1)?/g;

/**
 * The drafted prose as the DEFAULT layout files it (plan-body-layout.ts): every fence
 * run followed by a `pi-spec` or `pi-original` label not in the `-example` form is
 * renamed to it, on any line and at any depth (a fence line, a footnote definition's
 * `[^1]: ```pi-spec v1`, a run in a sentence), as `renameDraftedPiFences` names them.
 * The labels are found with the line's hidden characters stripped, so one they disguise
 * (a BOM or a ZWSP before `pi-original v1`) is renamed too; only the span from the end
 * of the run to the end of the label loses them, so the run and the rest of the line
 * stay as written (an emoji keeps its joiners, and a line no reader opened as a fence
 * is not made into one). Nothing is refused, as the default layout files every plan,
 * and every line with no such label is kept byte for byte.
 */
export function neutraliseDraftedPiLabels(prose: string): string {
  return prose.split("\n").map(renameLabelsOnLine).join("\n");
}

/**
 * Width added by the default layout's drafted-label renamer, without rendering
 * the spec block.
 */
export function draftedPiLabelGrowth(prose: string): number {
  let growth = 0;
  for (const line of prose.split("\n")) {
    growth += Math.max(0, renameLabelsOnLine(line).length - line.length);
  }
  return growth;
}

/** One line of `neutraliseDraftedPiLabels`: each label found in the stripped line, renamed in place. */
function renameLabelsOnLine(line: string): string {
  // `at[k]` is the index in `line` of the k-th character left once the hidden ones go.
  const at: number[] = [];
  let bare = "";
  for (let i = 0; i < line.length; ) {
    const ch = String.fromCodePoint(line.codePointAt(i) as number);
    if (stripHidden(ch) !== "") {
      for (let k = 0; k < ch.length; k++) at.push(i + k);
      bare += ch;
    }
    i += ch.length;
  }
  let out = "";
  let kept = 0;
  for (const m of bare.matchAll(LABEL_RUNS)) {
    const [all, run] = m as unknown as [string, string];
    const from = (at[(m.index as number) + run.length - 1] as number) + 1;
    const to = (at[(m.index as number) + all.length - 1] as number) + 1;
    out += `${line.slice(kept, from)}${bare.slice((m.index as number) + run.length, (m.index as number) + all.length)}-example`;
    kept = to;
  }
  return kept === 0 ? line : out + line.slice(kept);
}

/** A fence opener as GitHub reads it: at most three spaces in, no backtick in a backtick fence's info. */
const GITHUB_OPEN = /^( {0,3})(`{3,}(?!.*`)|~{3,})(.*)$/s;

/**
 * The blocks GitHub shows: each opener's info (trimmed, as written: the drafted prose
 * holds no info string GitHub would decode, `renameDraftedPiFences`) and its lines up to
 * the closer (`closesFenceLine`), each with up to the opener's indentation taken off as
 * GitHub does, undefined for one left open. A fence
 * run outside them that is no such opener (in a quote, a list item, indented) counts as
 * a block whose lines are not read, so a label there is counted, never missed.
 */
function githubBlocks(body: string): { info: string; content: string | undefined }[] {
  const lines = body.split("\n");
  const blocks: { info: string; content: string | undefined }[] = [];
  const infoOf = (raw: string) => raw.trim();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const m = GITHUB_OPEN.exec(line);
    if (!m) {
      const any = ANY_FENCE.exec(line);
      if (any) blocks.push({ info: infoOf(any[4] as string), content: undefined });
      continue;
    }
    const indent = new RegExp(`^ {0,${(m[1] as string).length}}`);
    const run = m[2] as string;
    const close = lines.findIndex(
      (l, j) => j > i && closesFenceLine(l, run[0] as string, run.length),
    );
    const end = close < 0 ? lines.length : close;
    blocks.push({
      info: infoOf(m[3] as string),
      content:
        close < 0
          ? undefined
          : lines
              .slice(i + 1, end)
              .map((l) => l.replace(indent, ""))
              .join("\n"),
    });
    i = end;
  }
  return blocks;
}

/** A live contract label: `pi-spec v1`, alone or followed by a space. */
const opensSpec = (info: string) => info === SPEC_INFO || info.startsWith(`${SPEC_INFO} `);

/** The blocks both readers find for a label, or the fault when they or the planner's count differ. */
function counted(
  body: string,
  live: (info: string) => boolean,
  what: string,
  want: number,
): string | undefined {
  const machine = fencedBlocks(body).filter((b) => live(b.info));
  const github = githubBlocks(body).filter((b) => live(b.info));
  if (machine.length !== want || github.length !== want)
    return `the filled body holds ${machine.length} live ${what} blocks to the contract reader and ${github.length} as GitHub reads it, and the planner placed ${want}`;
  if (want === 1 && machine[0]?.content !== github[0]?.content)
    return `GitHub reads the lines of the ${what} block otherwise than the contract reader`;
  return undefined;
}

/**
 * The filled body, or a thrown error (`refuse`'s): exactly the planner's live blocks,
 * counted by both readers (`counted`), the contract read back by `parsePiSpec` equal to
 * `spec` (as the placer compares it), and the original read back whole
 * (`withOriginalReadBack`). The last step before a body is returned.
 */
export function finalBodyInvariant(
  body: string,
  spec: PiSpec | undefined,
  original: PlanOriginal | undefined,
  refuse: (why: string) => Error,
): string {
  const fault =
    counted(body, opensSpec, "pi-spec v1", spec ? 1 : 0) ??
    counted(body, opensOriginalFence, "pi-original v1", original ? 1 : 0);
  if (fault !== undefined) throw refuse(fault);
  if (spec) {
    const back = parsePiSpec(body);
    if (!back.ok) throw refuse(`the pi-spec v1 block does not read back: ${back.reason}`);
    if (JSON.stringify(back.spec) !== JSON.stringify(spec))
      throw refuse("the pi-spec v1 block reads back different from the one the planner placed");
  }
  return withOriginalReadBack(body, original, refuse);
}
