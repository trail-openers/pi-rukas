/**
 * lean-direct-proof-record — the direct proof review's per-check evidence, kept (#2758).
 *
 * The review's reason carries counters and a clipped disclosure; the scratch tree that held the
 * checks is removed on every arm. What a bench needs to measure the review — each check's command,
 * its head and base runs, its failure output and the check file itself — is written here, ONE JSON line per finding the reviewer stated, to
 * `.pi/lean-state/<issue>-proof-<stamp>.jsonl` beside the run record, before the scratch tree closes.
 * The reason names the file (`checks=<path>`), or the failed write (`checksUnwritten=<path> (<why>)`).
 *
 * Best-effort and record-only: a failed write never changes the review's outcome, and nothing here
 * is read back by the driver. Output tails are clipped at `RUN_TAIL_MAX`, the check text at
 * `CHECK_TEXT_MAX`, always on a character boundary. A finding refused on its check path names the
 * rule (`pathRule`: tracked, missing, outside, absolute) and whether a re-ask re-pathed it (#2761).
 *
 * `kind` says what a row is: `finding`, the reviewer's stated check.
 * `command` is the reviewer's; `commandUsed` is the one the base and head runs used, the project's
 * own runner when `runnerFallback` (then `headRuns` opens with the reviewer's one failed start).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  PROOF_BLOCKING_MAX,
  PROOF_CHECK_TEXT_MAX,
  type ProofBlocking,
} from "./lean-direct-fields.ts";
import type { ProofFinding, ProofVerdict } from "./lean-direct-proof-review-checks.ts";
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import { leanStateDir } from "./lean/state-store.ts";
import { redactSecrets } from "./secret-patterns.ts";

/** The most of one run's output a record keeps: its tail. */
export const RUN_TAIL_MAX = 8 * 1024;
/** The most of a check file's text a record keeps: its head. */
export const CHECK_TEXT_MAX = 64 * 1024;

/** One run of a check, as the driver saw it. */
export interface ProofRunRecord {
  exit: number | null;
  /** Timed out or killed: the process group was killed. */
  killed: boolean;
  ms: number;
  tail: string;
  tailTruncated: boolean;
}

/** At most `max` bytes of `text`'s UTF-8, from its head or its tail, never splitting a character. */
export function clipUtf8(
  text: string | Buffer,
  max: number,
  from: "head" | "tail",
): { text: string; truncated: boolean } {
  const buf = typeof text === "string" ? Buffer.from(text, "utf8") : text;
  if (buf.length <= max) return { text: buf.toString("utf8"), truncated: false };
  const cont = (i: number): boolean => ((buf[i] ?? 0) & 0xc0) === 0x80;
  if (from === "tail") {
    let start = buf.length - max;
    while (start < buf.length && cont(start)) start++;
    return { text: buf.subarray(start).toString("utf8"), truncated: true };
  }
  let end = max;
  while (end > 0 && cont(end)) end--;
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}

/** Redact with the whole input visible before clipping, while retaining the original clip fact. */
function redactedClip(
  text: string | Buffer,
  max: number,
  from: "head" | "tail",
): { text: string; truncated: boolean } {
  const original = clipUtf8(text, max, from);
  const clean = redactSecrets(typeof text === "string" ? text : text.toString("utf8")).text;
  const clipped = clipUtf8(clean, max, from);
  return { text: clipped.text, truncated: original.truncated || clipped.truncated };
}

/** One run's record from what the driver saw. */
export function runRecord(run: {
  code: number | null;
  timedOut: boolean;
  ms: number;
  output: string;
}): ProofRunRecord {
  const tail = redactedClip(run.output, RUN_TAIL_MAX, "tail");
  return {
    exit: run.code,
    killed: run.timedOut,
    ms: run.ms,
    tail: tail.text,
    tailTruncated: tail.truncated,
  };
}

/** What the review collects while it runs, by finding (never by check path). */
export class ProofEvidence {
  readonly head = new Map<ProofFinding, ProofRunRecord[]>();
  readonly base = new Map<ProofFinding, ProofRunRecord[]>();

  headRuns(f: ProofFinding): ProofRunRecord[] {
    return got(this.head, f);
  }

  baseRuns(f: ProofFinding): ProofRunRecord[] {
    return got(this.base, f);
  }
}

function got<K, V>(m: Map<K, V[]>, k: K): V[] {
  const have = m.get(k);
  if (have !== undefined) return have;
  const fresh: V[] = [];
  m.set(k, fresh);
  return fresh;
}

/** Where issue `issue`'s review started at `stamp` keeps its records: beside the run record. */
export function proofRecordFile(repoRoot: string, issue: number, stamp: number): string {
  return path.join(leanStateDir(repoRoot), `${String(issue)}-proof-${String(stamp)}.jsonl`);
}

/**
 * The verdict as a word a reader can count, one word per meaning: `not-run` is over the cap,
 * `not-reached` a finding the step stopped before (`not-checked`, set by the review, one stated in
 * a reply the review ended on before any check ran), and `proven-base-unrunnable` a check red at the
 * head whose base run could not be read (the disclosure's "proven at the head, base unread").
 */
function verdictWord(v: ProofVerdict): string {
  if (v.notRun === true) return "not-run";
  if (v.stopped !== undefined) return "stopped";
  if (!v.proven) return "unproven";
  if (v.regression === true) return "regression";
  if (v.regression === false) return "red-at-base";
  return "proven-base-unrunnable";
}

/** What a stated finding with no verdict is recorded as, unless the review says otherwise. */
const NOT_REACHED = {
  verdict: "not-reached",
  why: "not reached: the review stopped before this check ran",
};

/** Whether one row's check is among the paths the step read without verifying against the head
 *  tree (#3017); `null` on every row of a review that verified all of its checks by running them. */
function unverifiedCheck(i: ProofRecordInput, f: ProofFinding): string | null {
  return i.unverifiedChecks?.includes(f.check) ? f.check : null;
}

/** The command as the reviewer wrote it, whatever the runs used (`lean-direct-proof-runner.ts`). */
const stated = (f: ProofFinding): string => f.reviewerCommand ?? f.command;

const same = (a: ProofFinding, b: ProofFinding): boolean =>
  a.severity === b.severity &&
  a.check === b.check &&
  stated(a) === stated(b) &&
  a.claim === b.claim;

/** The repair brief's rows, from the findings the driver proved and the checks it laid. */
export function proofBlockingRows(
  findings: readonly ProofFinding[],
  checks: ReadonlyMap<string, Buffer>,
  judged: readonly Judged[] = [],
): ProofBlocking[] {
  return findings.slice(0, PROOF_BLOCKING_MAX).map((f) => {
    const text = f.checkText ?? checks.get(f.check)?.toString("utf8") ?? "";
    const regression = judged.find((j) => j.finding === f)?.verdict.regression;
    return {
      severity: f.severity as ProofBlocking["severity"],
      claim: redactSecrets(f.claim).text,
      check: redactSecrets(f.check).text,
      command: redactSecrets(f.command).text,
      checkText: redactSecrets(text).text.slice(0, PROOF_CHECK_TEXT_MAX),
      ...(regression === undefined ? {} : { regression }),
    };
  });
}

export interface ProofRecordInput {
  repoRoot: string;
  issue: number;
  stamp: number;
  head: string;
  base: string;
  /** Every finding the reviewer stated, in the order the driver took them. */
  findings: readonly ProofFinding[];
  judged: readonly { finding: ProofFinding; verdict: ProofVerdict }[];
  checks: ReadonlyMap<string, Buffer>;
  evidence: ProofEvidence;
  /** The first reply's grammar-valid findings when the review was re-asked, else `undefined`. */
  firstReply: readonly ProofFinding[] | undefined;
  /** What a finding without a verdict is: by default `not-reached`. */
  unjudged?: { verdict: string; why: string };
  /** #3017: the check paths whose bytes the step read out of a scratch tree WITHOUT verifying them
   *   against the head tree — a bound-end salvage runs nothing, so every check file it laid is
   *   unverified. Recorded on each of its findings' rows, so a reader of the record cannot take a
   *   laid check for one the head holds. */
  unverifiedChecks?: readonly string[];
  /** #2761: the path rule that refused a finding's first check, and whether a re-ask re-pathed it. */
  paths?: ReadonlyMap<ProofFinding, { rule: string; repathed: boolean }>;
}

/** The records, one line per stated finding. */
export function proofRecordLines(i: ProofRecordInput): string[] {
  return i.findings.map((f) => findingLine(i, f));
}

function findingLine(i: ProofRecordInput, f: ProofFinding): string {
  const verdict = i.judged.find((j) => j.finding === f)?.verdict;
  const bytes = i.checks.get(f.check);
  const text = bytes === undefined ? undefined : redactedClip(bytes, CHECK_TEXT_MAX, "head");
  // The finding, command, check text and run tails are all reviewer- or tool-controlled. Redact the
  // completed JSON row so no field can bypass the display-row redaction on the durable record.
  return redactSecrets(
    JSON.stringify({
      kind: "finding",
      issue: i.issue,
      head: i.head,
      base: i.base,
      severity: f.severity,
      check: f.check,
      command: stated(f),
      commandUsed: f.command,
      runnerFallback: f.reviewerCommand !== undefined,
      claim: f.claim,
      unverifiedCheck: unverifiedCheck(i, f),
      reask: i.firstReply !== undefined && !i.firstReply.some((g) => same(f, g)),
      reviewReasked: i.firstReply !== undefined,
      pathRule: i.paths?.get(f)?.rule ?? null,
      repathed: i.paths?.get(f)?.repathed ?? false,
      verdict: verdict === undefined ? (i.unjudged ?? NOT_REACHED).verdict : verdictWord(verdict),
      why: verdict?.why ?? (i.unjudged ?? NOT_REACHED).why,
      listed: verdict?.listed ?? false,
      headRuns: i.evidence.head.get(f) ?? [],
      baseRun: i.evidence.base.get(f)?.[0] ?? null,
      checkText: text?.text ?? null,
      checkTextTruncated: text?.truncated ?? false,
    }),
  ).text;
}

/**
 * Write the records and return the reason's token: ` checks=<path>`, ` checksUnwritten=<path>
 * (<why>)` when the write failed, or `""` when the reviewer stated no finding; either path token is
 * followed by ` runnerFallback=N` when the project's runner replaced N commands. Never throws.
 */
export function writeProofRecords(i: ProofRecordInput): string {
  if (i.findings.length === 0) return "";
  const file = proofRecordFile(i.repoRoot, i.issue, i.stamp);
  const rel = path.relative(i.repoRoot, file);
  const replaced = i.findings.filter((f) => f.reviewerCommand !== undefined).length;
  const count = replaced === 0 ? "" : ` runnerFallback=${String(replaced)}`;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${proofRecordLines(i).join("\n")}\n`);
    return ` checks=${rel}${count}`;
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    const why = (e?.code ?? String(e?.message ?? err)).replace(/[()\n]/g, " ").slice(0, 120);
    return ` checksUnwritten=${rel} (${why})${count}`;
  }
}
