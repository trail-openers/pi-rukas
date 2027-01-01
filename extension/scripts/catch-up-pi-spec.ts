#!/usr/bin/env bun
/**
 * catch-up-pi-spec — repair open tickets that carry the plan block omission line.
 *
 * The default is a read-only report. `--write` is required before issueEdit is
 * called. A whole-body ticket is rebuilt through the current plan mapper and
 * placer after its disclosure line is removed; compacted tickets update their
 * marked overflow comment and description together. If the current
 * whole-criterion rule still refuses a ticket, the
 * original body is left alone and the report says why.
 */
import path from "node:path";
import { FORGE_LIST_LIMIT } from "../src/forge-commands.ts";
import {
  hasOverflowMarker,
  issueText as joinIssueText,
  overflowComment,
  overflowMarker,
  withoutMarkerLine,
} from "../src/forge-overflow.ts";
import type { IssueListOpts, NormalizedComment, NormalizedIssue } from "../src/forge-types.ts";
import {
  fencedBlocks,
  opensOriginalFence,
  outsideFences,
  parsePiSpec,
  unterminatedFenceLine,
} from "../src/lean/spec.ts";
import { overflowSpecText, planFiledBodies } from "../src/plan-body-budget.ts";
import { pointerLine } from "../src/plan-body-level.ts";
import { compactionWrapper, criteriaOf, sectionOf } from "../src/plan-body-readers.ts";
import { wrapAround } from "../src/plan-body-shed.ts";
import { type PlanOriginal, originalReadBack } from "../src/plan-original.ts";
import {
  PI_SPEC_HEADING,
  PI_SPEC_OMISSION_PREFIX,
  placePiSpecSection,
} from "../src/plan-pi-spec.ts";
import { PROVENANCE_MARKER_PREFIX } from "../src/plan-provenance.ts";
import { PLAN_TYPES, type PlanType } from "../src/plan-types.ts";
import { resolveCycleForge } from "../src/work-driver-forge-ctx.ts";

export interface CatchUpForge {
  issueList(opts?: IssueListOpts): Promise<NormalizedIssue[]>;
  issueListAll?(opts?: IssueListOpts): Promise<NormalizedIssue[]>;
  issueListPage?(opts?: IssueListOpts & { page: number }): Promise<NormalizedIssue[]>;
  issueView(number: number): Promise<NormalizedIssue>;
  issueText?(number: number): Promise<string>;
  issueComments?(number: number): Promise<NormalizedComment[]>;
  issueCommentEdit?(number: number, commentId: number, body: string): Promise<string>;
  issueEdit(number: number, body: string): Promise<NormalizedIssue>;
}

export interface CatchUpRewrite {
  body: string;
  rewritten: boolean;
  reason?: string;
}

export interface CatchUpReport {
  code: number;
  lines: string[];
  candidates: number;
  rewritten: number;
}

/** The lines a catch-up may treat as structure, with an unclosed fence kept closed off. */
function omissionStructure(body: string): { lines: string[]; outside: boolean[] } {
  const lines = body.split(/\r?\n/);
  const outside = outsideFences(lines);
  const unclosed = unterminatedFenceLine(body);
  // A catch-up write must not delete quoted prose merely because a fence was
  // left open. The general parser reads that shape as prose; the writer is
  // deliberately more conservative.
  if (unclosed !== undefined) outside.fill(false, unclosed - 1);
  return { lines, outside };
}

/** Whether an omission disclosure is a real depth-zero line, not quoted prose. */
export function hasOmissionLine(body: string): boolean {
  const { lines, outside } = omissionStructure(body);
  return outside.some(
    (isOutside, i) => isOutside && (lines[i] ?? "").startsWith(PI_SPEC_OMISSION_PREFIX),
  );
}

/** Remove the disclosure and one adjacent blank, leaving the ticket prose intact. */
function withoutOmissionLines(body: string): string {
  const { lines, outside } = omissionStructure(body);
  // Keep each surviving line's original terminator. Rebuilding with one join
  // would silently rewrite every CRLF ticket into LF while repairing its block.
  const chunks = body.split(/(?<=\n)/);
  const kept: { text: string; ending: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] ?? "";
    const chunk = chunks[i] ?? "";
    if (outside[i] === true && text.startsWith(PI_SPEC_OMISSION_PREFIX)) {
      if (kept.at(-1)?.text === "") kept.pop();
      if (lines[i + 1] === "") i++;
      continue;
    }
    kept.push({ text, ending: chunk.slice(text.length) });
  }
  return kept.map((row) => `${row.text}${row.ending}`).join("");
}

/** The plan type recorded in the ticket, or feature when it has no usable one. */
function planTypeOf(body: string): PlanType {
  const lines = body.split(/\r?\n/);
  const outside = outsideFences(lines);
  for (let i = 0; i < lines.length; i++) {
    if (outside[i] !== true) continue;
    const match = /^Type\s*:\s*(\w+)\s*$/.exec((lines[i] ?? "").trim());
    const value = match?.[1];
    if (value !== undefined && (PLAN_TYPES as readonly string[]).includes(value))
      return value as PlanType;
  }
  return "feature";
}

/** Keep an existing italic provenance line above the newly placed section. */
function splitProvenance(body: string): { body: string; line?: string } {
  const match = /^(_[^\r\n]*_)\r?\n\r?\n/.exec(body);
  const line = match?.[1];
  const prefix = match?.[0];
  if (line !== undefined && prefix !== undefined && body.includes(PROVENANCE_MARKER_PREFIX))
    return { body: body.slice(prefix.length), line };
  return { body };
}

/** Read and validate the original request reference, if the ticket has one. */
function originalOf(body: string): { original?: PlanOriginal; reason?: string } {
  const blocks = fencedBlocks(body).filter((block) => opensOriginalFence(block.info));
  if (blocks.length === 0) return {};
  if (blocks.length !== 1)
    return { reason: "the ticket does not carry exactly one original request block" };
  const block = blocks[0];
  const match = /^pi-original v1 id=([a-z0-9-]{1,64}) sha256=([0-9a-f]{64})$/.exec(
    block?.info.trim() ?? "",
  );
  const id = match?.[1];
  const sha256 = match?.[2];
  if (block === undefined || id === undefined || sha256 === undefined)
    return { reason: "the original request block has an invalid id or hash" };
  const original = { text: block.content, id, sha256 };
  if (originalReadBack(body, original) !== undefined)
    return { reason: "the original request block does not read back whole" };
  return { original };
}

/** List every open issue without guessing at an adapter's pagination contract. */
async function listCatchUpIssues(forge: CatchUpForge): Promise<NormalizedIssue[]> {
  if (forge.issueListAll !== undefined) return forge.issueListAll({ state: "open" });
  if (forge.issueListPage === undefined)
    throw new Error("the forge adapter does not expose a complete issue listing");
  const all: NormalizedIssue[] = [];
  const seen = new Set<number>();
  for (let page = 1; ; page++) {
    const rows = await forge.issueListPage({ state: "open", page });
    if (rows.length > FORGE_LIST_LIMIT)
      throw new Error(`issue list page ${String(page)} exceeded the page size`);
    for (const row of rows) {
      if (seen.has(row.number))
        throw new Error(`issue list page ${String(page)} repeated issue #${String(row.number)}`);
      seen.add(row.number);
      all.push(row);
    }
    if (rows.length < FORGE_LIST_LIMIT) return all;
  }
}

/**
 * Rebuild one omitted ticket, or return its original body with a skip reason.
 * In particular, placePiSpecSection remains the authority on over-long criteria:
 * catch-up never turns a refusal into a clipped acceptance criterion.
 */
export function rewritePiSpecCatchUp(body: string, title: string): CatchUpRewrite {
  if (!hasOmissionLine(body)) return { body, rewritten: false, reason: "no omission line" };
  const stripped = withoutOmissionLines(body);
  const { body: draft, line: provenanceLine } = splitProvenance(stripped);
  const original = originalOf(draft);
  if (original.reason !== undefined) return { body, rewritten: false, reason: original.reason };
  const ref = original.original
    ? { id: original.original.id, sha256: original.original.sha256 }
    : undefined;
  const placed = placePiSpecSection(draft, planTypeOf(draft), title, provenanceLine, ref);
  if (original.original !== undefined) {
    const fault = originalReadBack(placed.body, original.original);
    if (fault !== undefined)
      return { body, rewritten: false, reason: `the original request ${fault}` };
  }
  if (placed.omitted !== undefined || placed.spec === undefined)
    return {
      body,
      rewritten: false,
      reason: placed.omitted ?? "the plan mapper did not produce a block",
    };
  if (placed.body === body || hasOmissionLine(placed.body))
    return {
      body,
      rewritten: false,
      reason: "the rewritten body still carries an omission line",
    };
  const back = parsePiSpec(placed.body);
  if (!back.ok) return { body, rewritten: false, reason: back.reason };
  return { body: placed.body, rewritten: true };
}

interface OverflowEdit {
  id: number;
  body: string;
}

/** Find the one author-owned overflow comment that makes up the full text. */
async function overflowEditOf(
  forge: CatchUpForge,
  current: NormalizedIssue,
  fullText: string,
): Promise<OverflowEdit | undefined> {
  if (forge.issueComments === undefined || forge.issueCommentEdit === undefined) return undefined;
  const comments = await forge.issueComments(current.number);
  const marked = comments.filter(
    (comment) =>
      current.author !== undefined &&
      comment.author !== undefined &&
      comment.author === current.author &&
      hasOverflowMarker(comment.body),
  );
  if (marked.length !== 1) return undefined;
  const comment = marked[0];
  if (comment?.id === undefined) return undefined;
  const bodies = marked.map((row) => row.body).filter((body) => body !== current.body);
  const reconstructed = bodies.length === 0 ? current.body : joinIssueText(current.body, bodies);
  return reconstructed === fullText ? { id: comment.id, body: comment.body } : undefined;
}

/** Split a rewritten full ticket back into its description and marked overflow.
 * Keep every criterion in the description's live block. A second ordinary
 * compaction may shed them to the overflow, so only the contract sections are
 * offered to the budget fitter; the complete rewritten text stays in the comment.
 */
function compactedRewrite(
  fullText: string,
): { description: string; comment: string; fullText: string } | undefined {
  const wrap = compactionWrapper(fullText);
  const description = wrapAround(
    wrap,
    [
      sectionOf(wrap.inner, PI_SPEC_HEADING),
      sectionOf(wrap.inner, "## Context & motivation"),
      sectionOf(wrap.inner, "## Acceptance criteria"),
      pointerLine(0, overflowMarker()),
    ]
      .filter((part) => part.trim() !== "")
      .join("\n\n"),
  );
  const filed = planFiledBodies(description, overflowMarker());
  // If the contract sections need compaction, the fitter would shed criteria.
  // Refuse that rewrite rather than reporting a successful loss of contract.
  if (filed.body === undefined || filed.overflow !== undefined) return undefined;
  const comment = overflowComment(overflowSpecText(fullText));
  return { description: filed.body, comment, fullText: joinIssueText(filed.body, [comment]) };
}

export function parseCatchUpArgs(argv: readonly string[]): { write: boolean } | string {
  let write = false;
  for (const arg of argv) {
    if (arg === "--write") write = true;
    else return `unknown option ${arg}; usage: catch-up-pi-spec.ts [--write]`;
  }
  return { write };
}

/** List open omission tickets, report them, and edit only when write is true. */
export async function runCatchUp(forge: CatchUpForge, write = false): Promise<CatchUpReport> {
  const lines: string[] = [];
  let code = 0;
  let candidates = 0;
  let rewritten = 0;
  let listed: NormalizedIssue[];
  try {
    listed = await listCatchUpIssues(forge);
  } catch (error) {
    return {
      code: 1,
      lines: [`could not list open issues: ${(error as Error).message}`],
      candidates,
      rewritten,
    };
  }

  const fullTextOf = async (current: NormalizedIssue): Promise<string> =>
    forge.issueText === undefined ? current.body : forge.issueText(current.number);

  // Both write paths replace existing text. Re-read immediately before either
  // one so a ticket changed after the full read is not silently overwritten.
  const reReadBeforeWrite = async (
    original: NormalizedIssue,
    originalText: string,
  ): Promise<boolean> => {
    let latest: NormalizedIssue;
    let latestText: string;
    try {
      latest = await forge.issueView(original.number);
      if (String(latest.state).toUpperCase() !== "OPEN") {
        lines.push(`skipped #${String(original.number)}: ticket is no longer open`);
        return false;
      }
      latestText = await fullTextOf(latest);
    } catch (error) {
      code = 1;
      lines.push(
        `skipped #${String(original.number)}: could not re-read before writing: ${(error as Error).message}`,
      );
      return false;
    }
    if (
      latest.body !== original.body ||
      latestText !== originalText ||
      latest.title !== original.title
    ) {
      code = 1;
      lines.push(`skipped #${String(original.number)}: stale ticket body; re-run catch-up`);
      return false;
    }
    return true;
  };

  for (const row of listed) {
    if (String(row.state).toUpperCase() !== "OPEN") continue;
    let current: NormalizedIssue;
    let fullText: string;
    let bodyHasOmission = false;
    try {
      current = await forge.issueView(row.number);
      if (String(current.state).toUpperCase() !== "OPEN") continue;
      bodyHasOmission = hasOmissionLine(current.body);
      if (!bodyHasOmission && !current.body.includes(overflowMarker())) continue;
      // The description alone is not the ticket's contract when it has an
      // author-marked overflow comment. Never rebuild from that partial text.
      fullText = await fullTextOf(current);
    } catch (error) {
      code = 1;
      lines.push(
        `skipped #${String(row.number)}: could not read the full text: ${(error as Error).message}`,
      );
      continue;
    }
    if (!bodyHasOmission && !hasOmissionLine(fullText)) continue;
    candidates++;
    const compacted = current.body.includes(overflowMarker()) || fullText !== current.body;
    let overflow: OverflowEdit | undefined;
    if (compacted) {
      try {
        overflow = await overflowEditOf(forge, current, fullText);
      } catch (error) {
        code = 1;
        lines.push(
          `skipped #${String(current.number)}: could not read the overflow comment: ${(error as Error).message}`,
        );
        continue;
      }
    }
    const overflowText =
      overflow === undefined ? undefined : withoutMarkerLine(overflow.body);
    // The overflow carries the original full draft. Rebuild from it whenever it
    // has criteria: the compact description only contains the first few. If the
    // disclosure is only in the description, add it temporarily so the normal
    // rewrite can remove it and install the block from the complete draft.
    const source =
      overflowText !== undefined && criteriaOf(overflowText).length > 0
        ? hasOmissionLine(overflowText)
          ? overflowText
          : `${overflowText}\n\n${PI_SPEC_OMISSION_PREFIX} catch-up`
        : fullText;
    const rewrite = rewritePiSpecCatchUp(source, current.title);
    if (!rewrite.rewritten) {
      lines.push(`skipped #${String(current.number)}: ${rewrite.reason ?? "not repairable"}`);
      continue;
    }
    if (compacted) {
      const compact = overflow === undefined ? undefined : compactedRewrite(rewrite.body);
      if (overflow === undefined || compact === undefined) {
        code = 1;
        lines.push(
          `skipped #${String(current.number)}: compacted ticket needs one editable author-owned overflow comment`,
        );
        continue;
      }
      const expected = parsePiSpec(compact.fullText);
      if (!expected.ok || hasOmissionLine(compact.fullText)) {
        code = 1;
        lines.push(`skipped #${String(current.number)}: the compacted rewrite did not read back`);
        continue;
      }
      if (!write) {
        rewritten++;
        lines.push(`would rewrite #${String(current.number)}`);
        continue;
      }
      if (!(await reReadBeforeWrite(current, fullText))) continue;
      try {
        if (forge.issueCommentEdit === undefined)
          throw new Error("the forge adapter cannot edit an overflow comment");
        await forge.issueCommentEdit(current.number, overflow.id, compact.comment);
        await forge.issueEdit(current.number, compact.description);
        const actual = await fullTextOf(current);
        const back = parsePiSpec(actual);
        if (
          !back.ok ||
          hasOmissionLine(actual) ||
          JSON.stringify(back.spec) !== JSON.stringify(expected.spec)
        )
          throw new Error("the description and overflow comment did not read back consistently");
        rewritten++;
        lines.push(`rewrote #${String(current.number)}`);
      } catch (error) {
        code = 1;
        lines.push(`failed #${String(current.number)}: ${(error as Error).message}`);
      }
      continue;
    }
    if (!write) {
      rewritten++;
      lines.push(`would rewrite #${String(current.number)}`);
      continue;
    }
    if (!(await reReadBeforeWrite(current, fullText))) continue;
    try {
      await forge.issueEdit(current.number, rewrite.body);
      rewritten++;
      lines.push(`rewrote #${String(current.number)}`);
    } catch (error) {
      code = 1;
      lines.push(`failed #${String(current.number)}: ${(error as Error).message}`);
    }
  }

  lines.unshift(
    `${write ? "write" : "dry run"}: ${String(candidates)} open issue(s) carry the omission line`,
  );
  lines.push(
    write
      ? `rewrote ${String(rewritten)} issue(s)`
      : `would rewrite ${String(rewritten)} issue(s); pass --write to apply`,
  );
  return { code, lines, candidates, rewritten };
}

async function main(): Promise<void> {
  const args = parseCatchUpArgs(process.argv.slice(2));
  if (typeof args === "string") {
    console.error(args);
    process.exit(2);
  }
  const forge = await resolveCycleForge(process.cwd());
  if (forge === undefined) {
    console.error("no forge adapter: cannot read or rewrite issues");
    process.exit(1);
  }
  const report = await runCatchUp(forge, args.write);
  for (const line of report.lines) console.log(line);
  process.exit(report.code);
}

if (process.argv[1] && path.basename(process.argv[1]) === "catch-up-pi-spec.ts") await main();
