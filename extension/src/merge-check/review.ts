/** Review findings are accepted only after the driver runs their checks. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { VerbContext } from "../headless/verb.ts";
import { ProofEvidence } from "../lean-direct-proof-record.ts";
import {
  type ProofFinding,
  type ProofVerdict,
  parseProofReply,
  proofCheckEnv,
  treeRelative,
} from "../lean-direct-proof-review-checks.ts";
import { judgeFindings } from "../lean-direct-proof-review-judge.ts";
import { PROOF_REASK_PROMPT } from "../lean-direct-proof-review-reask.ts";
import { pathRefusals } from "../lean-direct-proof-review-repath.ts";
import {
  closeScratch,
  layChecks,
  openScratch,
  readChecks,
  trackedAt,
} from "../lean-direct-proof-review-tree.ts";
import { fenceText } from "../lean/text-fence.ts";
import { type ChildSeams, type ChildSession, dispatchChild } from "./child.ts";
import { proofDeps as deps, insideGitDir, layable } from "./deps.ts";
import { saveEvidence } from "./evidence.ts";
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

/** Where the reviewer puts its check files, relative to the tree root. */
const CHECK_DIR = "merge-check-proofs";

function prompt(ticket: string, tree: MergedTree): string {
  const range = `${tree.baseSha}..${tree.mergedSha}`;
  return [
    "You are the one reviewer of this change. Do not fix anything; write checks for real defects.",
    `Ticket:\n${fenceText(ticket, 12_000)}`,
    `Your whole scope is ${range}. Read it with git diff ${range}; changed paths:\n${fenceText(tree.changed.join("\n"), 8_000)}`,
    `For each defect, write a NEW check file under ${CHECK_DIR}/ in this tree, never in a temporary directory, and never edit a tracked file. Each check is ONE self-contained file: no helper file of yours is carried along. Its command runs from the tree root. When the defect is present it prints a line starting with 'AssertionError: ' that names what was expected and what happened, and exits 1; without the defect it exits 0. Any other failure counts as a broken check and drops the finding. Exercise the behaviour; do not search the source for words. The driver runs the check three times on the merged tree and once on the base; only three assertion failures count as red.`,
    "For each finding, quote a promise of at least 20 characters verbatim in double quotes in the claim. A finding without such a quote is only logged. Quotes from the ticket, project documents, help comments and tests on the unchanged base count; a check that demands old behaviour the ticket asks to change is not a finding. The driver blocks only after three red merged runs and a quote found in one of those places.",
    "TICKET: WRONG is an opinion and does not block by itself. It blocks only when its reason quotes two contradictory promises, one verbatim from the ticket and one from an unchanged base document, help comment or test; otherwise it is logged in detail.ticketWrong and any findings are judged as usual. End with one line per finding, then REVIEW: DONE as the last line:",
    "FINDING: <CRITICAL|HIGH|MEDIUM|LOW> | <new check path> | <command> | <one-line claim>",
    "With no findings and no TICKET: WRONG, reply with REVIEW: DONE alone on its last line.",
  ].join("\n\n");
}

function moveChecksPrompt(scratch: string, strays: readonly string[]): string {
  return [
    `These check files are outside the tree and cannot be run:\n${fenceText(strays.join("\n"), 4_000)}`,
    `Move each one to a new file under ${CHECK_DIR}/ in ${scratch}, make its command run from the tree root, and run it once there.`,
    "Then repeat your whole final answer: every FINDING line with its new path and command, a TICKET line if you had one, and REVIEW: DONE as the last line.",
  ].join("\n\n");
}

function ticketWrong(text: string): string | undefined | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("TICKET:"));
  if (lines.length === 0) return undefined;
  if (lines.length !== 1) return null;
  const m = /^TICKET: WRONG \| (.+)$/.exec(lines[0] ?? "");
  return m === null ? null : (m[1] ?? "").trim();
}

function substantiatedTicketWrong(hits: readonly PromiseHit[]): boolean {
  const ticketQuotes = new Set(
    hits.filter((hit) => hit.source === "ticket").map((hit) => hit.quote),
  );
  return hits.some(
    (hit) => hit.source === "file" && [...ticketQuotes].some((quote) => quote !== hit.quote),
  );
}

function row(finding: ProofFinding, verdict: ProofVerdict, promise?: PromiseHit) {
  const promiseLocation =
    promise === undefined
      ? undefined
      : promise.source === "ticket"
        ? "ticket"
        : `${promise.file}:${String(promise.line)}`;
  return {
    severity: finding.severity,
    check: finding.check,
    claim: finding.claim,
    why: verdict.why,
    ...(verdict.regression === undefined ? {} : { regression: verdict.regression }),
    ...(promise === undefined ? {} : { promise, promiseLocation }),
  };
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
    if (!(await openScratch(deps, source, scratch, tree.mergedSha)))
      throw new Error("could not open the review scratch tree");
    const brief = prompt(input.ticket, tree);
    save("review-prompt.txt", brief);
    session = await dispatchChild(brief, scratch, input.repoRoot, seams);
    save("review-reply.txt", session.result.text ?? "");
    if (!session.result.ok) return fact(started, "unavailable", "the review child failed");
    let text = session.result.text ?? "";
    let reply = parseProofReply(text);
    let reasked = false;
    if (!reply.ok) {
      reasked = true;
      save("review-reask-prompt.txt", PROOF_REASK_PROMPT);
      const again = await session.continue(PROOF_REASK_PROMPT);
      save("review-reask-reply.txt", again.ok ? again.text : JSON.stringify(again));
      if (!again.ok)
        return fact(
          started,
          "unavailable",
          `review reply was unreadable; re-ask failed: ${again.reason}`,
        );
      text = again.text;
      reply = parseProofReply(text);
    }
    if (!reply.ok)
      return fact(
        started,
        "unavailable",
        `review reply was unreadable after one re-ask: ${reply.why}`,
      );
    // A check beside the tree can never be laid: the reviewer gets one chance to move it.
    const strays = reply.findings
      .map((f) => treeRelative(scratch, f).check)
      .filter((rel) => path.isAbsolute(rel) || path.posix.normalize(rel).startsWith("../"));
    if (strays.length > 0) {
      const again = await session.continue(moveChecksPrompt(scratch, strays));
      save("review-move-reply.txt", again.ok ? again.text : JSON.stringify(again));
      const moved = again.ok ? parseProofReply(again.text) : undefined;
      if (again.ok && moved?.ok) {
        // The second answer moves checks; it cannot take back a finding or the ticket line.
        const kept = reply.findings.filter(
          (f) =>
            !strays.includes(treeRelative(scratch, f).check) &&
            !moved.findings.some((m) => m.check === f.check),
        );
        reply = { ...moved, findings: [...kept, ...moved.findings] };
        if (ticketWrong(text) === undefined) text = again.text;
      }
    }
    const wrong = ticketWrong(text);
    if (wrong === null) return fact(started, "unavailable", "the ticket-wrong line was unreadable");
    const wrongHits =
      wrong === undefined
        ? []
        : await promiseHits({
            cwd: source,
            base: tree.baseSha,
            merged: tree.mergedSha,
            ticket: input.ticket,
            claim: wrong,
          });
    const wrongProven = wrong !== undefined && substantiatedTicketWrong(wrongHits);
    if (wrongProven)
      return fact(started, "failed", `ticket: ${wrong}`, {
        ticketWrong: wrong,
        ticketWrongPromises: wrongHits,
        ...(reasked ? { reask: true } : {}),
      });
    const wrongDetail = wrong === undefined ? {} : { ticketWrong: wrong };
    const findings = reply.findings.map((f) => treeRelative(scratch, f));
    // Only new check files leave the reviewer's tree: its git dir is untrusted, so a fresh clone takes
    // its place, and a tracked path or one inside `.git` is refused before anything is laid.
    const checks = readChecks(
      scratch,
      findings.map((f) => f.check),
    );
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
    const judged = await judgeFindings(deps, {
      repoRoot: source,
      scratch,
      head: tree.mergedSha,
      base: tree.baseSha,
      findings,
      checks,
      refusals,
      refused: (f) => ({
        proven: false,
        refused: true,
        why: refusals.get(f)?.why ?? "the check path was refused",
      }),
      testRunner: undefined,
      env: checkEnv.env,
      clock: { stop: () => undefined },
      evidence,
    });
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
      findings.map(async (finding) => {
        const verdict =
          judged.judged.find((j) => j.finding === finding)?.verdict ??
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
        return { finding, verdict, promise, blocking: verdict.proven && promise !== undefined };
      }),
    );
    const blocking = rows.filter((r) => r.blocking);
    const logged = rows.filter((r) => !r.blocking).map((r) => row(r.finding, r.verdict));
    const detail = {
      ...wrongDetail,
      logged,
      ...(blocking.length === 0
        ? {}
        : {
            blocking: blocking.map((r) => row(r.finding, r.verdict, r.promise)),
          }),
      ...(reasked ? { reask: true } : {}),
    };
    if (blocking.length > 0)
      return fact(
        started,
        "failed",
        `review: ${blocking[0]?.finding.claim ?? "a finding blocked"}`,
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
