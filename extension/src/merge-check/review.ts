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
  insideGitDir,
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
import { CHECK_DIR, proofDeps as deps, layable, trustSetup } from "./deps.ts";
import { saveEvidence } from "./evidence.ts";
import { git } from "./merge.ts";
import { type PromiseHit, promiseHits } from "./promise.ts";
import type { Fact, FactState, MergeCheckInput, MergedTree } from "./types.ts";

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

const QUOTE_ASK =
  'These checks of yours are proven: red with the change, green without it. Yet none blocks, because no quote in its claim stands word for word in the ticket, or in a line of a document, help comment or test that was there before the change and still is. For each one reply with a line QUOTE: <number> | "<at least 20 characters copied from such a place>" when the check shows that very promise broken, or QUOTE: <number> | NONE when there is none, above all when the ticket asks for the new behaviour. End with REVIEW: DONE.';

/** What the reviewer quotes, by finding, when asked once for the promise behind its proven checks. */
async function askQuotes(
  session: ChildSession,
  open: readonly { index: number; finding: ProofFinding }[],
  save: (name: string, data: string) => void,
): Promise<Map<number, string>> {
  const list = open.map((r) => `${String(r.index)}. ${r.finding.check}: ${r.finding.claim}`);
  const reply = await session
    .continue(`${QUOTE_ASK}\n\n${fenceText(list.join("\n"), 12_000)}`)
    .catch((err: unknown) => ({ ok: false as const, reason: message(err) }));
  save("review-quote-reply.txt", reply.ok ? reply.text : JSON.stringify(reply));
  const lines = reply.ok ? reply.text.matchAll(/^\s*QUOTE:\s*(\d+)\s*\|(.*)$/gm) : [];
  return new Map([...lines].map((m) => [Number(m[1]), m[2] ?? ""]));
}

function prompt(ticket: string, tree: MergedTree): string {
  const range = `${tree.baseSha}..${tree.mergedSha}`;
  return [
    "You are the one reviewer of this change. Do not fix anything; write checks for real defects.",
    `Ticket:\n${fenceText(ticket, 12_000)}`,
    `Your whole scope is ${range}. Read it with git diff ${range}; changed paths:\n${fenceText(tree.changed.join("\n"), 8_000)}`,
    `For each defect, write a NEW check file under ${CHECK_DIR}/ in this tree, never in a temporary directory, and never edit a tracked file. Each check is ONE self-contained file: no helper file of yours is carried along. Its command runs from the tree root. When the defect is present it prints a line starting with 'AssertionError: ' that names what was expected and what happened, and exits 1; without the defect it exits 0. Any other failure counts as a broken check and drops the finding. Exercise the behaviour; do not search the source for words. The driver runs the check three times on the merged tree and once on the base, without network; git reaches only repositories your check makes itself; only three assertion failures count as red.`,
    "For each finding, quote a promise of at least 20 characters verbatim in double quotes in the claim. A finding without such a quote is only logged. Quotes from the ticket, project documents, help comments and tests on the unchanged base count; a check that demands old behaviour the ticket asks to change is not a finding. The driver blocks only after three red merged runs, a green run on the base and a quote found in one of those places.",
    "If the ticket itself is wrong, add one line TICKET: WRONG | <reason>. That is an opinion: it blocks nothing and is logged; when a proven fault cannot be fixed either, the change goes back with it. End with one line per finding, then REVIEW: DONE as the last line:",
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
    // Nobody reads the fix, so nothing else may ride on it.
    if (prior !== undefined && prior.sha !== tree.headSha)
      return fact(started, "unavailable", "the head is not the recorded fix");
    // A check counts as it was when its finding was first reported: a later turn cannot rewrite it.
    const reported = new Map<string, Buffer>();
    const file = (rel: string) => path.resolve(scratch, rel);
    const keep = (some: readonly ProofFinding[]) => {
      const rels = some.map((f) => treeRelative(scratch, f).check);
      for (const [rel, bytes] of readChecks(scratch, rels))
        if (!reported.has(file(rel))) reported.set(file(rel), bytes);
    };
    let text = "";
    let found: ProofFinding[] = [];
    let reasked = false;
    let lookedTwice = true;
    // After a fix nobody looks for new faults: on past changes such late findings were small, and they
    // held up what the first round had already settled. Its proofs, the real run and the full check decide.
    if (prior === undefined) {
      const brief = prompt(input.ticket, tree);
      save("review-prompt.txt", brief);
      session = await dispatchChild(brief, scratch, input.repoRoot, seams);
      save("review-reply.txt", session.result.text ?? "");
      if (!session.result.ok) return fact(started, "unavailable", "the review child failed");
      const first = await readFindings(session, session.result.text ?? "", "review", save, keep);
      if (!("findings" in first))
        return fact(started, "unavailable", `review reply was unreadable: ${first.unread}`);
      ({ text, findings: found, reasked } = first);
      // The first look stops early: on past changes it missed faults that the same reviewer found when asked on.
      const more = await session.continue(SECOND_LOOK);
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
    const misplaced = new Map<ProofFinding, PathRefusal>();
    for (const f of findings) {
      const known = await trackedAt(deps, source, [tree.mergedSha, tree.baseSha], f.check);
      const gone = reported.has(file(f.check)) ? undefined : checkPathRule(scratch, f.check);
      const refusal = known ? TRACKED : gone;
      if (refusal !== undefined) misplaced.set(f, refusal);
    }
    if (session !== undefined && misplaced.size > 0) {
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
    findings = [...earlier, ...findings];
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
    // As in the real run: a check may make a repository of its own and push to it.
    checkEnv.env.GIT_ALLOW_PROTOCOL = "file";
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
    // Each finding gets a new tree (`layChecks`): nothing one check leaves may reach the next.
    const judge = async (some: readonly ProofFinding[]) => {
      const verdicts: Awaited<ReturnType<typeof judgeOne>> = [];
      for (const finding of some) verdicts.push(...(await judgeOne(finding)));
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
    const promised = async (claim: string) => {
      const { baseSha, mergedSha } = tree;
      const at = { cwd: source, base: baseSha, merged: mergedSha, ticket: input.ticket };
      const hits = await promiseHits({ ...at, claim });
      return hits.find((hit) => hit.source === "ticket") ?? hits[0];
    };
    const rows = await Promise.all(
      findings.map(async (finding, index) => {
        const verdict =
          judged.find((j) => j.finding === finding)?.verdict ??
          ({ proven: false, why: "the check was not judged" } satisfies ProofVerdict);
        const promise = verdict.proven === true ? await promised(finding.claim) : undefined;
        return { index, finding, verdict, promise, blocking: false };
      }),
    );
    const open = rows.filter(
      (r) => r.verdict.proven && r.verdict.regression === true && r.promise === undefined,
    );
    if (session !== undefined && open.length > 0) {
      const quoted = await askQuotes(session, open, save);
      for (const r of open) r.promise = await promised(quoted.get(r.index) ?? "");
    }
    // An earlier proof is settled only by a clean pass: one that no longer runs shows nothing.
    for (const r of rows)
      r.blocking = earlier.includes(r.finding)
        ? evidence.headRuns(r.finding).length < PROOF_RUNS ||
          evidence.headRuns(r.finding).some((run) => run.exit !== 0)
        : // A check nobody has seen pass may only be broken: it has to be green on the base.
          r.verdict.proven && r.verdict.regression === true && r.promise !== undefined;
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
    if (!lookedTwice)
      return fact(
        started,
        "unavailable",
        "the reviewer's second look gave no readable answer",
        detail,
      );
    const why =
      prior === undefined
        ? "review completed with no blocking finding"
        : `${String(earlier.length)} earlier proofs pass; nobody read the fix`;
    return fact(started, "ok", why, detail);
  } catch (err) {
    return fact(started, "unavailable", `review could not be established: ${message(err)}`);
  } finally {
    checkEnv?.dispose();
    session?.close();
    closeScratch(scratch);
  }
}
