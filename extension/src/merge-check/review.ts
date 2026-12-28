/** Review findings are accepted only after the driver runs their checks. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { VerbContext } from "../headless/verb.ts";
import { ProofEvidence } from "../lean-direct-proof-record.ts";
import {
  PROOF_RUNS,
  type PathRefusal,
  type ProofFinding,
  type ProofVerdict,
  checkPathRule,
  parseProofReply,
  proofCheckEnv,
  proofReplyEvidence,
  treeRelative,
} from "../lean-direct-proof-review-checks.ts";
import { judgeFindings } from "../lean-direct-proof-review-judge.ts";
import { PROOF_REASK_PROMPT } from "../lean-direct-proof-review-reask.ts";
import {
  TRACKED,
  pathRefusals,
  readAnswer,
  repathPrompt,
} from "../lean-direct-proof-review-repath.ts";
import {
  closeScratch,
  layChecks,
  openScratch,
  readChecks,
  trackedAt,
} from "../lean-direct-proof-review-tree.ts";
import { fenceText } from "../lean/text-fence.ts";
import { type ChildSeams, type ChildSession, dispatchChild } from "./child.ts";
import { CHECK_DIR, proofDeps as deps, insideGitDir, layable, trustSetup } from "./deps.ts";
import { saveEvidence } from "./evidence.ts";
import { git } from "./merge.ts";
import { type PromiseHit, promiseHits } from "./promise.ts";
import type { Fact, FactState, MergeCheckInput, MergedTree, PriorRound } from "./types.ts";

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function fact(
  started: number,
  state: FactState,
  why: string,
  detail?: Record<string, unknown>,
): Fact {
  return {
    name: "review",
    state,
    why,
    seconds: (Date.now() - started) / 1000,
    ...(detail === undefined ? {} : { detail }),
  };
}

/** Every finding's check is run, so their number is what bounds the time a review may take. */
const MAX_FINDINGS = 24;

const SECOND_LOOK = [
  "Look once more, now as the person who will use this change tomorrow. Take the ticket's main purpose and each of its examples and walk them from start to end through the real program: ordinary input, a second run, a failure half way, two at once, large or odd data, an existing installation. Read the callers of what changed, and what the change stopped doing.",
  "Report only NEW defects that would make a careful owner hold the merge, each with its own new check file under a name you have not used, in the same format and with a quoted promise. End with REVIEW: DONE. If there are none, reply with REVIEW: DONE alone.",
].join("\n\n");

const TIME_UP =
  "Time is up. Run and write nothing more. Report the new defects for which you have already written a check file, one finding line each in the same format, then REVIEW: DONE. If there are none, reply with REVIEW: DONE alone.";

function prompt(
  ticket: string,
  tree: MergedTree,
  prior: PriorRound | undefined,
  changed: readonly string[],
): string {
  const range =
    prior === undefined ? `${tree.baseSha}..${tree.mergedSha}` : `${prior.from}..${tree.headSha}`;
  return [
    "You are the one reviewer of this change. Do not fix anything; write checks for real defects.",
    `Ticket:\n${fenceText(ticket, 12_000)}`,
    ...(prior === undefined
      ? []
      : [
          "An earlier review covered the whole change. You see only the fix made after it: look for what the fix itself breaks, and report nothing older.",
        ]),
    `Your whole scope is ${range}. Read it with git diff ${range}; changed paths:\n${fenceText(changed.join("\n"), 8_000)}`,
    `For each defect, write a NEW check file under ${CHECK_DIR}/ in this tree, never in a temporary directory, and never edit a tracked file. Each check is ONE self-contained file: no helper file of yours is carried along. Its command runs from the tree root. When the defect is present it prints a line starting with 'AssertionError: ' that names what was expected and what happened, and exits 1; without the defect it exits 0. Any other failure counts as a broken check and drops the finding. Exercise the behaviour; do not search the source for words. The driver runs the check three times on the merged tree and once on the base, without network or git transports; only three assertion failures count as red.`,
    "For each finding, quote a promise of at least 20 characters verbatim in double quotes in the claim. A finding without such a quote is only logged. Quotes from the ticket, project documents, help comments and tests on the unchanged base count; a check that demands old behaviour the ticket asks to change is not a finding. The driver blocks only after three red merged runs, a green run on the base and a quote found in one of those places.",
    "If the ticket itself is wrong, add one line TICKET: WRONG | <reason>. That is an opinion: it blocks nothing, it is logged, and with a proven finding it sends the change back to its ticket. End with one line per finding, then REVIEW: DONE as the last line:",
    "FINDING: <CRITICAL|HIGH|MEDIUM|LOW> | <new check path> | <command> | <one-line claim>",
    "With no findings and no TICKET: WRONG, reply with REVIEW: DONE alone on its last line.",
  ].join("\n\n");
}

/** The reviewer's reason for calling the ticket wrong. An opinion in an odd layout is still only one. */
function ticketWrong(text: string): string | undefined {
  const reasons = text
    .split(/\r?\n/)
    .map((l) => /^\s*TICKET:\s*WRONG\b[\s|:.-]*(.*)$/.exec(l)?.[1]?.trim())
    .filter((r) => r !== undefined);
  return reasons.length === 0 ? undefined : reasons.join(" ");
}

function row(index: number, finding: ProofFinding, verdict: ProofVerdict, promise?: PromiseHit) {
  const promiseLocation =
    promise === undefined
      ? undefined
      : promise.source === "ticket"
        ? "ticket"
        : `${promise.file}:${String(promise.line)}`;
  return {
    index,
    severity: finding.severity,
    check: finding.check,
    command: finding.command,
    claim: finding.claim,
    why: verdict.why,
    ...(verdict.regression === undefined ? {} : { regression: verdict.regression }),
    ...(promise === undefined ? {} : { promise, promiseLocation }),
  };
}

/** The findings of one reply. An unreadable one is asked for once more, and that answer may not drop a finding. */
async function readFindings(
  session: ChildSession,
  text: string,
  name: string,
  save: (name: string, data: string) => void,
  keep: (findings: readonly ProofFinding[]) => void,
): Promise<{ findings: ProofFinding[]; text: string; reasked: boolean } | { unread: string }> {
  const reply = parseProofReply(text);
  const { valid, shaped } = proofReplyEvidence(text);
  keep(reply.ok ? reply.findings : valid);
  if (reply.ok) return { findings: reply.findings, text, reasked: false };
  save(`${name}-reask-prompt.txt`, PROOF_REASK_PROMPT);
  const again = await session.continue(PROOF_REASK_PROMPT);
  save(`${name}-reask-reply.txt`, again.ok ? again.text : JSON.stringify(again));
  if (!again.ok) return { unread: `re-ask failed: ${again.reason}` };
  const answer = parseProofReply(again.text);
  if (!answer.ok) return { unread: `still after one re-ask: ${answer.why}` };
  // What the reply already wrote in the right form stands as written, and the answer may only add to it.
  keep(answer.findings);
  const named = new Set(valid.map((f) => f.check));
  const findings = [...valid, ...answer.findings.filter((f) => !named.has(f.check))];
  return findings.length < shaped
    ? { unread: `${String(shaped)} findings became ${String(findings.length)} in the re-ask` }
    : { findings, text: `${text}\n${again.text}`, reasked: true };
}

export async function provenReview(
  input: MergeCheckInput,
  tree: MergedTree,
  ctx: VerbContext,
  seams: ChildSeams = {},
): Promise<Fact> {
  const started = Date.now();
  const source = tree.scratchRepo;
  const scratch = mkdtempSync(path.join(tmpdir(), "merge-check-review-"));
  let session: ChildSession | undefined;
  let checkEnv: ReturnType<typeof proofCheckEnv> | undefined;
  const save = (name: string, data: string | Buffer) => saveEvidence(input.evidenceDir, name, data);
  try {
    ctx.host.sendUserMessage("merge-check: proven review", { deliverAs: "steer" });
    trustSetup(source, input.repoRoot);
    if (!(await openScratch(deps, source, scratch, tree.mergedSha)))
      throw new Error("could not open the review scratch tree");
    const { prior } = input;
    if (prior !== undefined)
      await git(source, ["merge-base", "--is-ancestor", prior.sha, tree.headSha]);
    const changed =
      prior === undefined
        ? tree.changed
        : (await git(source, ["diff", "--name-only", prior.from, tree.headSha])).stdout.split("\n");
    const brief = prompt(input.ticket, tree, prior, changed);
    save("review-prompt.txt", brief);
    // A check counts as it was when its finding was first reported: a later turn cannot rewrite it.
    const reported = new Map<string, Buffer>();
    const file = (rel: string) => path.resolve(scratch, rel);
    const keep = (some: readonly ProofFinding[]) => {
      const rels = some.map((f) => treeRelative(scratch, f).check);
      for (const [rel, bytes] of readChecks(scratch, rels))
        if (!reported.has(file(rel))) reported.set(file(rel), bytes);
    };
    session = await dispatchChild(brief, scratch, input.repoRoot, seams);
    save("review-reply.txt", session.result.text ?? "");
    if (!session.result.ok) return fact(started, "unavailable", "the review child failed");
    const first = await readFindings(session, session.result.text ?? "", "review", save, keep);
    if (!("findings" in first))
      return fact(started, "unavailable", `review reply was unreadable: ${first.unread}`);
    const { reasked } = first;
    let { text, findings: found } = first;
    let lookedTwice = true;
    if (prior === undefined) {
      // The first look stops early: on past changes it missed faults that the same reviewer found when asked on.
      let more = await session.continue(SECOND_LOOK);
      if (!more.ok && more.reason === "timeout") more = await session.continue(TIME_UP);
      save("review-second-reply.txt", more.ok ? more.text : JSON.stringify(more));
      const second = more.ok
        ? await readFindings(session, more.text, "review-second", save, keep)
        : { unread: more.reason };
      lookedTwice = "findings" in second;
      if ("findings" in second) {
        const seen = new Set(found.map((f) => f.check));
        found = [...found, ...second.findings.filter((f) => !seen.has(f.check))];
        text = `${text}\n${second.text}`;
      }
    }
    if (found.length > MAX_FINDINGS)
      return fact(started, "unavailable", `${String(found.length)} findings are too many to run`);
    const wrong = ticketWrong(text);
    const wrongDetail = wrong === undefined ? {} : { ticketWrong: wrong };
    let findings = found.map((f) => treeRelative(scratch, f));
    // A check that is no new file of the tree cannot be laid: the reviewer gets one chance to move it.
    // The answer can change only the refused findings' path and command (`readAnswer`).
    const earlier = (prior?.findings ?? []).map((p) => p.finding);
    const taken = new Set(earlier.map((f) => file(f.check)));
    const misplaced = new Map<ProofFinding, PathRefusal>();
    for (const f of findings) {
      const known = await trackedAt(deps, source, [tree.mergedSha, tree.baseSha], f.check);
      const gone = reported.has(file(f.check)) ? undefined : checkPathRule(scratch, f.check);
      const refusal = known || taken.has(file(f.check)) ? TRACKED : gone;
      if (refusal !== undefined) misplaced.set(f, refusal);
    }
    if (misplaced.size > 0) {
      const again = await session.continue(repathPrompt([...misplaced]));
      save("review-move-reply.txt", again.ok ? again.text : JSON.stringify(again));
      if (again.ok) {
        const refused = [...misplaced.keys()];
        const others = findings.filter((f) => !misplaced.has(f));
        const answers = readAnswer(parseProofReply(again.text), scratch, refused, others);
        findings = findings.map((f) => {
          const answer = answers[refused.indexOf(f)];
          return answer === undefined || typeof answer === "string" ? f : answer;
        });
      }
    }
    // Only new check files leave the reviewer's tree: its git dir is untrusted, so a fresh clone takes
    // its place, and a tracked path or one inside `.git` is refused before anything is laid.
    // One file has one content, however its path is spelled, and the earliest wins: the first round's
    // proofs, then a check as it was first reported, then one that was moved.
    const contents = new Map((prior?.findings ?? []).map((p) => [file(p.finding.check), p.bytes]));
    const moved = readChecks(
      scratch,
      findings.map((f) => f.check),
    );
    for (const [at, bytes] of [
      ...reported,
      ...[...moved].map(([rel, bytes]) => [file(rel), bytes] as const),
    ])
      if (!contents.has(at)) contents.set(at, bytes);
    const unjudged = findings.filter((f) => taken.has(file(f.check)));
    findings = [...earlier, ...findings.filter((f) => !unjudged.includes(f))];
    const checks = new Map<string, Buffer>();
    for (const { check } of findings) {
      const bytes = contents.get(file(check));
      if (bytes !== undefined) checks.set(check, bytes);
    }
    closeScratch(scratch);
    if (!(await openScratch(deps, source, scratch, tree.mergedSha)))
      throw new Error("could not open a fresh tree for the checks");
    for (const rel of new Set(findings.map((f) => f.check))) {
      const known = await trackedAt(
        deps,
        source,
        [tree.mergedSha, tree.baseSha],
        path.posix.normalize(rel),
      );
      const inside = !path.isAbsolute(rel) && !path.posix.normalize(rel).startsWith("../");
      if (!known && inside && !insideGitDir(rel) && !layable(scratch, rel))
        // The branch put a link in the way: dropping the finding would let the branch silence it.
        return fact(started, "unavailable", `a check could not be laid at ${rel}`);
      if (known || !inside || insideGitDir(rel)) checks.delete(rel);
    }
    if (!(await layChecks(deps, source, scratch, tree.mergedSha, checks)))
      throw new Error("could not lay the checks on a fresh tree");
    const refusals = await pathRefusals(deps, scratch, [tree.mergedSha, tree.baseSha], findings);
    for (const f of findings)
      if (!checks.has(f.check) && !refusals.has(f))
        refusals.set(f, { rule: "outside", why: "the check path is not a new file of the tree" });
    findings.forEach((f, i) => {
      const bytes = checks.get(f.check);
      if (bytes !== undefined) save(`review-check-${String(i)}.txt`, bytes);
    });
    checkEnv = proofCheckEnv();
    const evidence = new ProofEvidence();
    const env = checkEnv.env;
    const judgeOne = async (finding: ProofFinding) =>
      (
        await judgeFindings(deps, {
          repoRoot: source,
          scratch,
          head: tree.mergedSha,
          base: tree.baseSha,
          findings: [finding],
          checks,
          refusals,
          refused: (f) => ({
            proven: false,
            refused: true,
            why: refusals.get(f)?.why ?? "the check path was refused",
          }),
          testRunner: undefined,
          env,
          clock: { stop: () => undefined },
          evidence,
        })
      ).judged;
    // Each finding gets a new clone: neither files nor git settings one check leaves may reach the next.
    const judge = async (some: readonly ProofFinding[]) => {
      const verdicts: Awaited<ReturnType<typeof judgeOne>> = [];
      for (const finding of some) {
        closeScratch(scratch);
        if (!(await openScratch(deps, source, scratch, tree.mergedSha)))
          throw new Error("could not open a fresh tree for a check");
        verdicts.push(...(await judgeOne(finding)));
      }
      return verdicts;
    };
    // An earlier proof was red three times, so it has to pass as often; one call stops at the first pass.
    const judged: Awaited<ReturnType<typeof judge>> = [];
    for (let round = 0; round < PROOF_RUNS; round++) judged.push(...(await judge(earlier)));
    judged.push(...(await judge(findings.slice(earlier.length))));
    findings.forEach((f, i) => {
      for (const [kind, runs] of [
        ["head", evidence.headRuns(f)],
        ["base", evidence.baseRuns(f)],
      ] as const)
        runs.forEach((r, j) =>
          save(`review-check-${String(i)}-${kind}-${String(j)}.out`, JSON.stringify(r, null, 2)),
        );
    });
    const rows = await Promise.all(
      findings.map(async (finding, index) => {
        const verdict =
          judged.find((j) => j.finding === finding)?.verdict ??
          ({ proven: false, why: "the check was not judged" } satisfies ProofVerdict);
        const hits =
          verdict.proven === true
            ? await promiseHits({
                cwd: source,
                base: tree.baseSha,
                merged: tree.mergedSha,
                ticket: input.ticket,
                claim: finding.claim,
              })
            : [];
        const promise = hits.find((hit) => hit.source === "ticket") ?? hits[0];
        // An earlier proof is settled only by a clean pass: one that no longer runs shows nothing.
        const blocking = earlier.includes(finding)
          ? evidence.headRuns(finding).length < PROOF_RUNS ||
            evidence.headRuns(finding).some((run) => run.exit !== 0)
          : // A check nobody has seen pass may only be broken: it has to be green on the base.
            verdict.proven && verdict.regression === true && promise !== undefined;
        return { index, finding, verdict, promise, blocking };
      }),
    );
    const blocking = rows.filter((r) => r.blocking);
    const untried = rows.find(
      (r) =>
        r.promise !== undefined &&
        r.verdict.regression === undefined &&
        evidence.baseRuns(r.finding).length === 0,
    );
    if (blocking.length === 0 && untried !== undefined)
      return fact(
        started,
        "unavailable",
        `a red check was never tried on the base: ${untried.verdict.why}`,
      );
    const logged = rows.filter((r) => !r.blocking).map((r) => row(r.index, r.finding, r.verdict));
    const detail = {
      ...wrongDetail,
      logged,
      ...(blocking.length === 0
        ? {}
        : {
            blocking: blocking.map((r) => row(r.index, r.finding, r.verdict, r.promise)),
          }),
      ...(reasked ? { reask: true } : {}),
      ...(lookedTwice ? {} : { secondLook: "failed" }),
    };
    if (blocking.length > 0)
      return fact(
        started,
        "failed",
        `review: ${blocking[0]?.finding.claim ?? "a finding blocked"}`,
        detail,
      );
    if (unjudged.length > 0)
      return fact(
        started,
        "unavailable",
        `a new finding has the path of an earlier proof: ${unjudged[0]?.claim ?? ""}`,
        detail,
      );
    if (!lookedTwice)
      return fact(
        started,
        "unavailable",
        "the reviewer's second look gave no readable answer",
        detail,
      );
    return fact(started, "ok", "review completed with no blocking finding", detail);
  } catch (err) {
    return fact(started, "unavailable", `review could not be established: ${message(err)}`);
  } finally {
    checkEnv?.dispose();
    session?.close();
    closeScratch(scratch);
  }
}
