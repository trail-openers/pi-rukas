/**
 * plan-original — the person's request kept verbatim in the planned body (`plan --original <file>`).
 *
 * The caller hands over the request as it was approved. The planner keeps it whole in a
 * fenced block of its own, above all prose:
 *
 *   <fence>pi-original v1 id=<id> sha256=<hex>
 *   <the text, exactly as handed>
 *   <fence>
 *
 * - THE FENCE is one backtick longer than the longest run of backticks anywhere in the
 *   text, and at least four, so no line of the text can close it: a `pi-spec v1` fence
 *   pasted into the request stays content, and the body keeps ONE contract.
 * - THE ID is minted here from a strict character set (`req-<issue or session or hash
 *   prefix>-1`, `[a-z0-9-]`), never from caller text: it stands in a fence's info string
 *   and an HTML attribute, where a newline or a quote would inject lines.
 * - THE HASH is SHA-256 over the UTF-8 text with every line break as LF (a CRLF and a
 *   lone CR are line breaks, as CommonMark reads them), exactly as the caller handed it
 *   otherwise (nothing trimmed). The block's content, as `fencedBlocks`
 *   reads it, is that same text, so a reader can check it. The hash is advisory: whoever
 *   edits the body can edit it.
 *
 * The contract names the original by `"original": {"id", "sha256"}` (plan-pi-spec.ts).
 * With no template the block goes right after the contract, folded in
 * `<details data-pi="original" data-id="<id>">`; a template places it at its `{{original}}`
 * slot. The fitter holds the folded section's width back from the body budget
 * (`originalReservation`); a filing over the byte budget files the compact description and
 * the whole body, the original whole and with the same label, as its overflow comment
 * (plan-body-budget.ts). The original is never cut: one whose folded section is wider
 * than `PLAN_ORIGINAL_MAX_CHARS` is refused before planning, so the fitter always has room
 * for it. A `pi-original v1` fence in the drafted prose is renamed
 * (`neutraliseDraftedOriginalFences`), so the body holds one. The NEVER CLAIM check skips
 * that one block and only it (`keptOriginalInfo`, plan-validate.ts): it is the person's
 * text, not a claim the plan makes.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ORIGINAL_INFO, fencedBlocks, opensOriginalFence } from "./lean/spec.ts";
import { neutraliseFenceInfo } from "./plan-pi-spec-fences.ts";

/**
 * The widest the original's folded section (`originalReservation`) may be: a quarter of the
 * forge body limit. The fitter holds it back from the body budget, so it must leave room
 * for the widest template, the contract and the drafted prose; a wider one is refused.
 */
export const PLAN_ORIGINAL_MAX_CHARS = 16_384;

/** The info string a `pi-original v1` fence in the drafted prose is renamed to. */
export const ORIGINAL_EXAMPLE_INFO = `${ORIGINAL_INFO}-example`;

/** The id's shape: what may stand in an info string and an HTML attribute. */
export const ORIGINAL_ID = /^[a-z0-9-]{1,64}$/;

/** The request as handed, its minted id and its hash. */
export interface PlanOriginal {
  text: string;
  id: string;
  sha256: string;
}

/** The hash a body's block carries: SHA-256 over the UTF-8 text. */
export function originalSha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * The original from the caller's raw text: its line breaks made LF, its hash, and an id
 * minted from the issue the plan is for, else the planning session, else the hash.
 */
export function planOriginal(
  raw: string,
  seed: { issue?: number; session?: string },
): PlanOriginal | { error: string } {
  const over = `the original request, folded, is over ${PLAN_ORIGINAL_MAX_CHARS} characters`;
  if (raw.length > PLAN_ORIGINAL_MAX_CHARS) return { error: over };
  const text = raw.replace(/\r\n?/g, "\n");
  const sha256 = originalSha256(text);
  const from =
    seed.issue !== undefined
      ? String(seed.issue)
      : (seed.session?.toLowerCase().replace(/[^a-z0-9-]/g, "") ?? "") || sha256.slice(0, 12);
  const id = `req-${from}-1`.slice(0, 64);
  if (!ORIGINAL_ID.test(id)) return { error: "the original request's id could not be minted" };
  const original = { text, id, sha256 };
  return originalReservation(original) > PLAN_ORIGINAL_MAX_CHARS ? { error: over } : original;
}

/** Read the caller's `--original` file as text; an error when it cannot be read. */
export async function readOriginalFile(
  file: string,
): Promise<{ text: string } | { error: string }> {
  try {
    return { text: await readFile(file, "utf8") };
  } catch (err) {
    return { error: `cannot read the original request file: ${(err as Error).message}` };
  }
}

/** The block's info string. */
function infoOf(o: PlanOriginal): string {
  return `${ORIGINAL_INFO} id=${o.id} sha256=${o.sha256}`;
}

/** The fenced block: a backtick fence longer than any backtick run in the text, at least four. */
export function renderOriginalBlock(o: PlanOriginal): string {
  const longest = Math.max(0, ...(o.text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(Math.max(4, longest + 1));
  return `${fence}${infoOf(o)}\n${o.text}\n${fence}`;
}

/** The block folded, as the default layout files it right after the contract. */
export function renderOriginalSection(o: PlanOriginal): string {
  return [
    `<details data-pi="original" data-id="${o.id}">`,
    "<summary>The original request</summary>",
    "",
    renderOriginalBlock(o),
    "",
    "</details>",
  ].join("\n");
}

/**
 * What the body fitter holds back for the original (plan-driver-phase3.ts): the folded
 * section and the blank line under it, wider than the bare block a template takes. 0
 * without one.
 */
export function originalReservation(o: PlanOriginal | undefined): number {
  return o ? renderOriginalSection(o).length + 2 : 0;
}

/**
 * The read-back of a final body: exactly one `pi-original v1` block, with this original's
 * info string and its text whole. Undefined when it holds; the fault otherwise.
 */
export function originalReadBack(body: string, o: PlanOriginal): string | undefined {
  const blocks = fencedBlocks(body).filter((b) => opensOriginalFence(b.info));
  if (blocks.length !== 1) return `${blocks.length} pi-original v1 blocks, expected 1`;
  const [block] = blocks;
  if (block?.info !== infoOf(o)) return "the pi-original v1 block carries another id or hash";
  if (originalSha256(block.content) !== o.sha256) return "the pi-original v1 text does not hash";
  return undefined;
}

/**
 * The drafted prose with every `pi-original v1` fence it opens renamed to
 * `pi-original v1-example`, the rest of its info string kept: only the planner's block is
 * the original. Unchanged without an original.
 */
export function neutraliseDraftedOriginalFences(
  prose: string,
  o: PlanOriginal | undefined,
): string {
  return o ? neutraliseFenceInfo(prose, ORIGINAL_INFO, ORIGINAL_EXAMPLE_INFO, true) : prose;
}

/**
 * The info string of the body's kept original, the one block the NEVER CLAIM check skips:
 * the body holds exactly one `pi-original v1` block, it carries the hash `sha256` of this
 * run's original, and its text hashes to it. Undefined otherwise, and without an original.
 */
export function keptOriginalInfo(body: string, sha256: string | undefined): string | undefined {
  if (sha256 === undefined || !/^[0-9a-f]{64}$/.test(sha256)) return undefined;
  const blocks = fencedBlocks(body).filter((b) => opensOriginalFence(b.info));
  const [block] = blocks;
  if (blocks.length !== 1 || block === undefined) return undefined;
  const kept = new RegExp(`^${ORIGINAL_INFO} id=[a-z0-9-]{1,64} sha256=${sha256}$`);
  return kept.test(block.info) && originalSha256(block.content) === sha256 ? block.info : undefined;
}

/**
 * The final body, or a thrown error (`refuse`'s) when the original did not read back
 * whole: it is never filed cut.
 */
export function withOriginalReadBack(
  body: string,
  o: PlanOriginal | undefined,
  refuse: (why: string) => Error = (why) => new Error(why),
): string {
  const fault = o ? originalReadBack(body, o) : undefined;
  if (fault !== undefined) throw refuse(`plan-original: the original request ${fault}`);
  return body;
}
