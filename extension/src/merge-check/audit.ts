/** Audit merged first-parent commits with merge-check facts and optional forge reporting. */
import { readFileSync } from "node:fs";
import type { Forge, NormalizedIssue } from "../forge.ts";
import { type FactRunner, publicFact } from "./check.ts";
import { fullFact } from "./full.ts";
import { closeScratchTree, git, makeMergedTree, openScratchTree } from "./merge.ts";
import type { Fact, FactName, MergeCheckInput, MergedTree } from "./types.ts";

export interface AuditInput {
  repoRoot: string;
  branch: string;
  limit: number;
}

export interface AuditDeps {
  run: FactRunner;
  review: FactRunner;
  makeMergedTree?: typeof makeMergedTree;
  openScratchTree?: typeof openScratchTree;
  fullFact?: typeof fullFact;
}

export interface AuditFinding {
  sha: string;
  fact: Fact;
}

export interface AuditCommit {
  sha: string;
  base: string;
  facts: Fact[];
}

export interface AuditReport {
  created: NormalizedIssue[];
  duplicates: string[];
  error?: string;
}

export interface AuditResult {
  branch: string;
  limit: number;
  tip: string | undefined;
  commits: AuditCommit[];
  skipped: { sha: string; why: string }[];
  faults: AuditFinding[];
  unchecked: AuditFinding[];
  report?: AuditReport;
}

export type AuditForge = Pick<Forge, "issueList" | "issueCreate" | "labelCreate">;
type IssueReader = Pick<Forge, "issueList">;

/** A branch or commit that git could not read; the verb reports this as unchecked. */
export class AuditReadError extends Error {
  override readonly name = "AuditReadError";
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function unavailable(name: FactName, why: string): Fact {
  return { name, state: "unavailable", why, seconds: 0 };
}

async function factInTree(
  name: FactName,
  input: MergeCheckInput,
  tree: MergedTree,
  runner: FactRunner,
  deps: AuditDeps,
): Promise<Fact> {
  let own: MergedTree | undefined;
  try {
    own = await (deps.openScratchTree ?? openScratchTree)(
      tree,
      name,
      tree.mergedSha,
      input.repoRoot,
    );
    return await runner(input, own);
  } catch (err) {
    return unavailable(name, errorText(err));
  } finally {
    if (own !== undefined) closeScratchTree(own);
  }
}

async function auditCommit(
  input: MergeCheckInput,
  sha: string,
  base: string,
  isTip: boolean,
  deps: AuditDeps,
): Promise<AuditCommit> {
  const facts: Fact[] = [];
  let tree: MergedTree | undefined;
  let preparation = "";
  try {
    const merged = await (deps.makeMergedTree ?? makeMergedTree)(input);
    tree = merged.tree;
    preparation = merged.fact.why;
  } catch (err) {
    preparation = errorText(err);
  }
  try {
    if (tree === undefined) {
      facts.push(unavailable("run", preparation), unavailable("review", preparation));
      if (isTip) facts.push(unavailable("full", preparation));
      return { sha, base, facts };
    }
    const [run, review] = await Promise.all([
      factInTree("run", input, tree, deps.run, deps),
      factInTree("review", input, tree, deps.review, deps),
    ]);
    facts.push(run, review);
    if (isTip) {
      let full: Fact;
      try {
        full = await (deps.fullFact ?? fullFact)(input, tree);
      } catch (err) {
        full = unavailable("full", errorText(err));
      }
      if (full.why === "main is red already") {
        full = { ...full, state: "failed", why: "main is red already on the mainline tip" };
      }
      facts.push(full);
    }
    return { sha, base, facts };
  } finally {
    if (tree !== undefined) closeScratchTree(tree);
  }
}

async function commitsOf(input: AuditInput): Promise<string[]> {
  try {
    const { stdout } = await git(input.repoRoot, [
      "rev-list",
      "--first-parent",
      `--max-count=${input.limit}`,
      "--end-of-options",
      input.branch,
      "--",
    ]);
    return stdout.split(/\r?\n/).filter((line) => line !== "");
  } catch (err) {
    throw new AuditReadError(`could not read ${input.branch}: ${errorText(err)}`);
  }
}

async function commitOf(
  repoRoot: string,
  sha: string,
): Promise<{ parents: string[]; ticket: string }> {
  try {
    const { stdout } = await git(repoRoot, ["cat-file", "commit", sha]);
    const split = stdout.indexOf("\n\n");
    if (split < 0) throw new Error("commit has no header/message separator");
    const headers = stdout.slice(0, split);
    const parents = [...headers.matchAll(/^parent ([0-9a-f]+)$/gm)].map(
      (match) => match[1] as string,
    );
    return { parents, ticket: stdout.slice(split + 2) };
  } catch (err) {
    throw new AuditReadError(`could not read commit ${sha}: ${errorText(err)}`);
  }
}

function publicResult(result: Omit<AuditResult, "report">): AuditResult {
  return {
    ...result,
    commits: result.commits.map((commit) => ({
      ...commit,
      facts: commit.facts.map(publicFact),
    })),
    faults: result.faults.map((finding) => ({ ...finding, fact: publicFact(finding.fact) })),
    unchecked: result.unchecked.map((finding) => ({ ...finding, fact: publicFact(finding.fact) })),
  };
}

/** Audit newest first, one commit at a time; only the tip receives the full check. */
export async function auditMainline(input: AuditInput, deps: AuditDeps): Promise<AuditResult> {
  const shas = await commitsOf(input);
  const commits: AuditCommit[] = [];
  const skipped: AuditResult["skipped"] = [];
  const unread: AuditFinding[] = [];
  for (const [index, sha] of shas.entries()) {
    let commit: Awaited<ReturnType<typeof commitOf>>;
    try {
      commit = await commitOf(input.repoRoot, sha);
    } catch (err) {
      // One unreadable commit must not lose the faults of the others.
      unread.push({ sha, fact: unavailable("merge", errorText(err)) });
      continue;
    }
    const base = commit.parents[0];
    if (base === undefined) {
      skipped.push({ sha, why: "commit has no parent" });
      continue;
    }
    const checkInput: MergeCheckInput = {
      repoRoot: input.repoRoot,
      base,
      head: sha,
      ticket: commit.ticket,
    };
    commits.push(await auditCommit(checkInput, sha, base, index === 0, deps));
  }
  const faults: AuditFinding[] = [];
  const unchecked: AuditFinding[] = [...unread];
  for (const commit of commits) {
    for (const fact of commit.facts) {
      if (fact.state === "failed") faults.push({ sha: commit.sha, fact });
      if (fact.state === "unavailable") unchecked.push({ sha: commit.sha, fact });
    }
  }
  return publicResult({
    branch: input.branch,
    limit: input.limit,
    tip: shas[0],
    commits,
    skipped,
    faults,
    unchecked,
  });
}

/**
 * Read the result an earlier run printed, so that run needs no forge login. It ran the audited
 * commits' own code, so the file must cover exactly the commits this call reads from the branch.
 */
export async function readAudit(input: AuditInput, file: string): Promise<AuditResult> {
  const shas = await commitsOf(input);
  const window: string[] = [];
  for (const sha of shas)
    if ((await commitOf(input.repoRoot, sha)).parents.length > 0) window.push(sha);
  try {
    const doc = JSON.parse(readFileSync(file, "utf8")) as { commits?: unknown };
    if (!Array.isArray(doc.commits)) throw new Error("no audit result");
    const rows = doc.commits as ({ sha?: unknown; facts?: unknown } | null)[];
    const faults: AuditFinding[] = [];
    const unchecked: AuditFinding[] = [];
    if (rows.length !== window.length) throw new Error("it covers other commits");
    for (const [index, sha] of window.entries()) {
      const row = rows[index];
      if (row?.sha !== sha || !Array.isArray(row.facts)) throw new Error("it covers other commits");
      const facts = row.facts as (Partial<Record<keyof Fact, unknown>> | null)[];
      // As the audit itself: the full check runs on the tip alone.
      for (const name of (sha === shas[0]
        ? ["run", "review", "full"]
        : ["run", "review"]) as FactName[]) {
        const fact = facts.find((one) => one?.name === name);
        const why = typeof fact?.why === "string" ? fact.why.slice(0, 1_000) : "no such fact";
        if (fact?.state === "failed")
          faults.push({ sha, fact: { name, state: "failed", why, seconds: 0 } });
        else if (fact?.state !== "ok" && fact?.state !== "notNeeded")
          unchecked.push({ sha, fact: unavailable(name, why) });
      }
    }
    return { ...input, tip: shas[0], commits: [], skipped: [], faults, unchecked };
  } catch (err) {
    throw new AuditReadError(`could not use ${file}: ${errorText(err)}`);
  }
}

/** GitHub matches label names without regard to case: a `Merge-Paused` issue is in its answer and counts. */
function labelled(issue: NormalizedIssue, name: string): boolean {
  const wanted = name.toLowerCase();
  return issue.labels.some((label) => label.name.toLowerCase() === wanted);
}

/** Newest first, as every forge lists them: a page of one label is enough for the recent ones. */
async function issuesWith(
  forge: IssueReader | undefined,
  label: string,
  state = "all",
): Promise<NormalizedIssue[]> {
  if (forge === undefined) throw new Error("the forge could not be resolved");
  return (await forge.issueList({ state, label })).filter((i) => labelled(i, label));
}

/** Open pause issue, or an unreadable forge: merging is paused. */
export async function mergingPaused(
  forge: IssueReader | undefined,
): Promise<{ paused: boolean; why: string }> {
  try {
    const open = (await issuesWith(forge, "merge-paused", "open")).find((i) => i.state === "OPEN");
    return open === undefined
      ? { paused: false, why: "no open merge-paused issue" }
      : { paused: true, why: `open merge-paused issue #${open.number}` };
  } catch (err) {
    return { paused: true, why: `the forge could not be read: ${errorText(err)}` };
  }
}

function oneLine(text: string): string {
  // No line break of any kind and no markup: the words must not leave their code span or pass for the
  // marker of another commit.
  return text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ")
    .replace(/</g, "‹")
    .replace(/>/g, "›");
}

function openedAt(issue: NormalizedIssue): number {
  const at = Date.parse(issue.createdAt ?? "");
  if (!Number.isFinite(at)) throw new Error(`issue #${issue.number} has no readable creation time`);
  return at;
}

function recentFaultCount(issues: NormalizedIssue[], cutoff: number, now: number): number {
  let count = 0;
  for (const issue of issues) {
    const at = openedAt(issue);
    if (at > cutoff && at <= now) count++;
  }
  return count;
}

/**
 * Report each faulty commit once, then pause at the configured recent-fault threshold. What only the
 * review holds against a commit is a finding: proven, but on past changes mostly too small to stop merging.
 */
export async function reportMergeFaults(
  forge: AuditForge | undefined,
  result: AuditResult,
  mergePauseAt: number,
  now = Date.now(),
): Promise<AuditReport> {
  const created: NormalizedIssue[] = [];
  const duplicates: string[] = [];
  try {
    if (forge === undefined) throw new Error("the forge could not be resolved");
    const issues = await issuesWith(forge, "merge-fault");
    const known = [...issues, ...(await issuesWith(forge, "merge-finding"))];
    const pauses = await issuesWith(forge, "merge-paused");
    // Faults that a person has seen in an earlier pause do not pause again. Read before anything is filed.
    const since = Math.max(now - 14 * 24 * 60 * 60 * 1000, ...pauses.map(openedAt));
    const before = recentFaultCount(issues, since, now);
    let faults = 0;
    const byCommit = new Map<string, Fact[]>();
    for (const finding of result.faults) {
      const facts = byCommit.get(finding.sha) ?? [];
      facts.push(finding.fact);
      byCommit.set(finding.sha, facts);
    }
    for (const [sha, facts] of byCommit) {
      const marker = `<!-- pi-rukas:merge-fault ${sha} -->`;
      const fault = facts.some((fact) => fact.name !== "review");
      // A fault is filed even where an earlier audit had only a finding.
      if ((fault ? issues : known).some((issue) => issue.body.split(/\r?\n/).includes(marker))) {
        duplicates.push(sha);
        continue;
      }
      const body = `commit ${sha}\n${facts
        // A code span: a reviewer's words are data here, no mention and no link.
        .map((fact) => `${fact.name}: \`${oneLine(fact.why).replaceAll("`", "'")}\``)
        .join("\n")}\n${marker}`;
      const label = fault ? "merge-fault" : "merge-finding";
      await forge.labelCreate(label, fault ? "b60205" : "fbca04").catch(() => undefined);
      const issue = await forge.issueCreate(`${label} ${sha.slice(0, 12)}`, body, {
        labels: [label],
      });
      if (fault) faults++;
      created.push(issue);
    }
    const recent = before + faults;
    const paused = pauses.some((issue) => issue.state === "OPEN");
    if (recent >= mergePauseAt && !paused) {
      await forge.labelCreate("merge-paused", "b60205").catch(() => undefined);
      const issue = await forge.issueCreate(
        "merge-paused",
        `Merging paused: ${recent} merge-fault issues were opened in the last 14 days.`,
        { labels: ["merge-paused"] },
      );
      created.push(issue);
    }
    return { created, duplicates };
  } catch (err) {
    return { created, duplicates, error: errorText(err) };
  }
}
