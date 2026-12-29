/** The one fix round: proven faults go to one session, and its change becomes one commit. */
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { VerbContext } from "../headless/verb.ts";
import type { ProofFinding } from "../lean-direct-proof-review-checks.ts";
import { NO_HOOKS } from "../lean/submodule-reads.ts";
import { fenceText } from "../lean/text-fence.ts";
import { type ChildSeams, type ChildSession, dispatchChild } from "./child.ts";
import { CHECK_DIR, layable } from "./deps.ts";
import { saveEvidence } from "./evidence.ts";
import { closeScratchTree, git, makeMergedTree, openScratchTree } from "./merge.ts";
import type { Fact, MergeCheckInput, MergedTree, PriorRound } from "./types.ts";

export type FixOutcome =
  | { state: "fixed"; sha: string; from: string }
  | { state: "ticket" | "none"; why: string };

/** What the review records for each blocking finding (`review.ts`, `row`). */
type Recorded = ProofFinding & { index: number };

const LOG_TAIL = 12_000;
const tail = (text: string): string => text.slice(-LOG_TAIL);
const read = (dir: string, name: string): string | undefined => {
  const file = path.join(dir, name);
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
};

function recordedFacts(dir: string): Map<string, Fact> {
  const text = read(dir, "result.json");
  if (text === undefined) throw new Error(`no result.json in ${dir}`);
  const { facts } = JSON.parse(text) as { facts?: Fact[] };
  if (!Array.isArray(facts)) throw new Error(`no facts in ${dir}/result.json`);
  return new Map(facts.map((f) => [f.name, f]));
}

function provenFindings(dir: string, facts: Map<string, Fact>): PriorRound["findings"] {
  const rows = (facts.get("review")?.detail?.blocking ?? []) as Recorded[];
  return rows.map(({ severity, check, command, claim, index }) => ({
    finding: { severity, check, command, claim },
    bytes: readFileSync(path.join(dir, `review-check-${String(index)}.txt`)),
  }));
}

/** The first round as the second check needs it: its proofs, and the commit the fix started from. */
export function priorRound(dir: string): PriorRound {
  const fix = JSON.parse(read(dir, "fix.json") ?? "{}") as Partial<FixOutcome>;
  // Both go into git commands, and the file is the caller's: nothing but a commit id is taken.
  const commit = /^[0-9a-f]{40,64}$/;
  if (fix.state !== "fixed" || !commit.test(fix.from ?? "") || !commit.test(fix.sha ?? ""))
    throw new Error(`no finished fix in ${dir}`);
  const facts = recordedFacts(dir);
  // Without a finished first review nobody has looked at the whole change, and the second sees the fix alone.
  const review = facts.get("review");
  if (!["ok", "failed"].includes(review?.state ?? "") || review?.detail?.secondLook !== undefined)
    throw new Error("the first review was never finished");
  const findings = provenFindings(dir, facts);
  if (facts.get("review")?.state === "failed" && findings.length === 0)
    throw new Error("the first review failed, but its proofs are missing");
  const { state, detail } = facts.get("run") ?? {};
  const text = read(dir, detail?.corrected === true ? "run-script-corrected.sh" : "run-script.sh");
  const run =
    state === "ok" && typeof detail?.script === "string" && text !== undefined
      ? { path: detail.script, text }
      : undefined;
  return {
    from: String(fix.from),
    sha: String(fix.sha),
    findings,
    ...(run === undefined ? {} : { run }),
  };
}

const DONE = /(?:^|\n)\s*FIX:\s*DONE\s*$/;

function prompt(ticket: string, base: string, faults: readonly string[]): string {
  return [
    `Fix the proven faults of this change. Your cwd is a clone at the change merged with current main; the change itself is git diff ${base}..HEAD.`,
    `Ticket:\n${fenceText(ticket, 12_000)}`,
    ...faults,
    "Each fault was shown by a run, not by an opinion. Make the smallest change to the product that removes it, keep everything the ticket asks for, and touch nothing else. Change behaviour, never recognise a check. Do not edit a check file, and do not edit, delete or weaken a test that was there before this change; a test this change itself added may be corrected where it contradicts the ticket. Add or extend a project test where the fault had none. Run the checks and the tests near your change before you finish. Do not commit.",
    "End with FIX: DONE on the last line, or FIX: NONE | <why> when the change is right as it is or the fault cannot be removed without breaking the ticket.",
  ].join("\n\n");
}

/** Commit the child's files through a clean clone's git: the child's own git dir is never read. */
async function commitFix(clean: string, child: string, checks: readonly string[], from: string) {
  const at = (...args: string[]) =>
    git(clean, [
      ...NO_HOOKS,
      `--git-dir=${path.join(clean, ".git")}`,
      `--work-tree=${child}`,
      ...args,
    ]);
  await at(
    "add",
    "-A",
    "--",
    ".",
    ...[...checks, CHECK_DIR].map((rel) => `:(exclude,literal)${rel}`),
  );
  const staged = (await at("diff", "--cached", "--raw", "--no-renames", from)).stdout;
  if (staged.trim() === "") return undefined;
  if (/^:\d+ (?:160000|120000) /m.test(staged))
    throw new Error("the fix adds or changes a link or a submodule");
  const treeOid = (await at("write-tree")).stdout.trim();
  const { stdout } = await git(clean, [
    ...["-c", "user.name=merge-check", "-c", "user.email=merge-check@invalid"],
    ...["commit-tree", treeOid, "-p", from, "-m", "fix: proven faults from the merge check"],
  ]);
  return stdout.trim();
}

/**
 * Run the round for the check recorded in `dir`. The commit lands in the caller's repository without a
 * branch: nothing is pushed, and whoever asked decides what happens to it.
 */
export async function fixRound(
  input: MergeCheckInput,
  dir: string,
  ctx: VerbContext,
  seams: ChildSeams = {},
): Promise<FixOutcome> {
  if (read(dir, "fix.json") !== undefined)
    return { state: "none", why: "the one fix round was already used" };
  const facts = recordedFacts(dir);
  const findings = provenFindings(dir, facts);
  const wrong = facts.get("review")?.detail?.ticketWrong;
  const failed = (name: string) => facts.get(name)?.state === "failed";
  // One reviewer's opinion sends nothing back: the ticket is at fault only when the fix fails on it too.
  // The session is not told, so that it drops no requirement because of a doubt.
  const doubt = typeof wrong === "string" ? wrong : undefined;
  const faults = findings.map(
    ({ finding: f }) =>
      `Fault (run: ${f.command}; check file: ${f.check}):\n${fenceText(f.claim, 4_000)}`,
  );
  if (failed("run")) {
    const script = read(dir, "run-script-corrected.sh") ?? read(dir, "run-script.sh") ?? "";
    const seen = read(dir, "run-merged-2.out") ?? read(dir, "run-merged-1.out") ?? "";
    faults.push(
      `Fault: this script runs the change for real and fails.\n${fenceText(script, LOG_TAIL)}\nIt printed:\n${fenceText(tail(seen), LOG_TAIL)}`,
    );
  }
  if (failed("full"))
    faults.push(
      `Fault: the project's full check is red with this change and green without it. The end of its log:\n${fenceText(tail(read(dir, "full.log") ?? ""), LOG_TAIL)}`,
    );
  const finish = (outcome: FixOutcome): FixOutcome => {
    saveEvidence(dir, "fix.json", `${JSON.stringify(outcome, null, 2)}\n`);
    return outcome;
  };
  if (faults.length === 0) return finish({ state: "none", why: "no proven fault to fix" });
  const merged = await makeMergedTree(input);
  if (merged.tree === undefined) return finish({ state: "none", why: merged.fact.why });
  const { tree } = merged;
  if (facts.get("merge")?.detail?.headSha !== tree.headSha) {
    closeScratchTree(tree);
    return finish({ state: "none", why: "the evidence belongs to another head" });
  }
  let child: MergedTree | undefined;
  let session: ChildSession | undefined;
  try {
    child = await openScratchTree(tree, "fix", tree.mergedSha, input.repoRoot);
    // Taken before the session starts: it names the dependency links that are no part of a fix.
    const excludes = (repo: string) =>
      git(repo, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"]);
    const own = (await excludes(child.scratchRepo)).stdout.trim();
    if (existsSync(own)) copyFileSync(own, (await excludes(tree.scratchRepo)).stdout.trim());
    ctx.host.sendUserMessage("merge-check: fix round", { deliverAs: "steer" });
    for (const { finding, bytes } of findings)
      if (layable(child.scratchRepo, finding.check))
        saveEvidence(
          path.join(child.scratchRepo, path.dirname(finding.check)),
          path.basename(finding.check),
          bytes,
        );
    const brief = prompt(input.ticket, tree.baseSha, faults);
    saveEvidence(dir, "fix-prompt.txt", brief);
    session = await dispatchChild(brief, child.scratchRepo, input.repoRoot, seams);
    let reply = session.result.text ?? "";
    saveEvidence(dir, "fix-reply.txt", reply);
    if (!session.result.ok) return finish({ state: "none", why: "the fix session failed" });
    if (!/^\s*FIX:\s*NONE\b/m.test(reply) && !DONE.test(reply)) {
      const again = await session.continue(
        "Your answer has no last line FIX: DONE or FIX: NONE | <why>. If something is unfinished, finish it first. Then end with that line.",
      );
      reply = again.ok ? again.text : reply;
      saveEvidence(dir, "fix-reply-2.txt", again.ok ? again.text : JSON.stringify(again));
    }
    const none = /^\s*FIX:\s*NONE\b[\s|:.-]*(.*)$/m.exec(reply);
    if (none !== null)
      return finish(
        doubt === undefined
          ? { state: "none", why: `not fixed: ${none[1] ?? ""}` }
          : { state: "ticket", why: `${doubt} Not fixed: ${none[1] ?? ""}` },
      );
    if (!DONE.test(reply))
      return finish({ state: "none", why: "the fix session ended without saying it was done" });
    const checks = findings.map((f) => f.finding.check);
    const sha = await commitFix(tree.scratchRepo, child.scratchRepo, checks, tree.mergedSha);
    if (sha === undefined) return finish({ state: "none", why: "the fix session changed nothing" });
    const patch = await git(tree.scratchRepo, ["diff", "--no-ext-diff", tree.mergedSha, sha]);
    saveEvidence(dir, "fix.patch", patch.stdout);
    await git(tree.scratchRepo, ["update-ref", "refs/heads/merge-check-fix", sha]);
    await git(input.repoRoot, [
      ...["fetch", "--quiet", "--no-tags", "--no-write-fetch-head"],
      ...[tree.scratchRepo, "refs/heads/merge-check-fix"],
    ]);
    return finish({ state: "fixed", sha, from: tree.mergedSha });
  } catch (err) {
    return finish({ state: "none", why: err instanceof Error ? err.message : String(err) });
  } finally {
    session?.close();
    if (child !== undefined) closeScratchTree(child);
    closeScratchTree(tree);
  }
}
