import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FileIssueOpts, NormalizedIssue } from "../src/forge-types.ts";
import { createVerbHost } from "../src/headless/host.ts";
import { type MergeAuditSeams, runMergeAuditVerb } from "../src/headless/merge-audit.ts";
import type { VerbContext } from "../src/headless/verb.ts";
import { mergingPaused } from "../src/merge-check/audit.ts";
import type { FactRunner } from "../src/merge-check/check.ts";
import type { Fact, FactName } from "../src/merge-check/types.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";

const env = gitTestEnv();
const NOW = Date.parse("2026-02-01T00:00:00Z");

function git(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8" }).trim();
}

function fixture(messages: string[], workJson?: string): { repo: string; shas: string[] } {
  const repo = trackedTempDir("merge-audit-test-");
  git(repo, ["init", "-q", "-b", "main"]);
  for (const [index, message] of messages.entries()) {
    if (index === messages.length - 1 && workJson !== undefined) {
      mkdirSync(path.join(repo, ".pi"), { recursive: true });
      writeFileSync(path.join(repo, ".pi", "work.json"), workJson);
    }
    writeFileSync(path.join(repo, "history.txt"), `${message}\n`);
    git(repo, ["add", "-A"]);
    git(repo, [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-q",
      "-m",
      message,
    ]);
  }
  const shas = git(repo, ["rev-list", "--reverse", "HEAD"]).split("\n");
  return { repo, shas };
}

function fact(name: FactName, state: Fact["state"] = "ok", why = `${name} ${state}`): Fact {
  return { name, state, why, seconds: 0, detail: { output: "raw fact output" } };
}

function runner(name: FactName, state: Fact["state"] = "ok", why?: string): FactRunner {
  return async () => fact(name, state, why);
}

function context(repo: string): VerbContext {
  return { repoRoot: repo, host: createVerbHost(() => undefined) };
}

async function verb(
  repo: string,
  seams: MergeAuditSeams,
  extra: string[] = [],
): ReturnType<typeof runMergeAuditVerb> {
  return await runMergeAuditVerb(
    ["--branch", "main", "--limit", "1", ...extra],
    context(repo),
    seams,
  );
}

function issue(
  number: number,
  labels: string[],
  state: "OPEN" | "CLOSED" = "OPEN",
  body = "",
  createdAt = new Date(NOW).toISOString(),
): NormalizedIssue {
  return {
    number,
    title: `issue ${number}`,
    body,
    state,
    url: `https://example.invalid/issues/${number}`,
    author: undefined,
    labels: labels.map((name) => ({
      name,
      id: undefined,
      color: undefined,
      description: undefined,
    })),
    createdAt,
    updatedAt: undefined,
  };
}

class FakeForge {
  readonly created: { title: string; body: string; labels: string[] }[] = [];
  unreadable = false;

  constructor(readonly issues: NormalizedIssue[] = []) {}

  async issueList(): Promise<NormalizedIssue[]> {
    if (this.unreadable) throw new Error("forge unavailable");
    return this.issues;
  }

  /** As GitLab answers for a label that is there: no reason to file nothing. */
  async labelCreate(): Promise<undefined> {
    throw new Error("label already exists");
  }

  async issueCreate(
    title: string,
    body: string,
    opts: FileIssueOpts = {},
  ): Promise<NormalizedIssue> {
    const labels = opts.labels ?? [];
    const created = issue(this.issues.length + 1, labels, "OPEN", body);
    created.title = title;
    this.issues.push(created);
    this.created.push({ title, body, labels });
    return created;
  }
}

const cleanDeps: MergeAuditSeams = {
  run: runner("run"),
  review: runner("review"),
  fullFact: async () => fact("full"),
};

// Clean: newest first, the root is named and skipped, and only the tip gets full.
{
  const { repo, shas } = fixture(["root", "middle", "tip"]);
  const tickets: string[] = [];
  let fullCalls = 0;
  const out = await verb(
    repo,
    {
      run: async (input) => {
        tickets.push(input.ticket);
        return fact("run");
      },
      review: runner("review"),
      fullFact: async (input) => {
        fullCalls++;
        assert(input.head === shas.at(-1), "full check receives the newest commit");
        return fact("full");
      },
    },
    ["--limit", "3"],
  );
  assert(out.exitCode === 0, "clean audit exits 0");
  assert((out.doc?.commits as { sha: string }[]).length === 2, "two non-root commits are audited");
  assert(
    (out.doc?.skipped as { sha: string }[])[0]?.sha === shas[0],
    "root commit is named as skipped",
  );
  assert(
    fullCalls === 1 && tickets.every((ticket) => ticket.endsWith("\n")),
    "full runs once and tickets are commit messages",
  );
  assert(!JSON.stringify(out.doc).includes("raw fact output"), "printed facts omit raw output");
}

// A red mainline is a fault, not an unchecked fact.
{
  const { repo } = fixture(["root", "tip"]);
  const out = await verb(repo, {
    ...cleanDeps,
    fullFact: async () => fact("full", "unavailable", "main is red already"),
  });
  const faults = out.doc?.faults as { fact: Fact }[];
  assert(
    out.exitCode === 10 && faults[0]?.fact.name === "full",
    "mainline red exits 10 as a full fault",
  );
  assert(
    faults[0]?.fact.state === "failed" && faults[0].fact.why.includes("mainline"),
    "mainline red is named as a fault",
  );
}

// An unavailable fact is reported separately from a fault.
{
  const { repo } = fixture(["root", "tip"]);
  const out = await verb(repo, {
    ...cleanDeps,
    review: runner("review", "unavailable", "review unread"),
  });
  assert(out.exitCode === 20, "unchecked fact exits 20");
  assert(
    (out.doc?.unchecked as { fact: Fact }[])[0]?.fact.name === "review",
    "unchecked fact is named",
  );
  assert((out.doc?.faults as unknown[]).length === 0, "unchecked fact is not a fault");
}

// A repeated report does not duplicate a commit's open or closed fault issue.
{
  const { repo, shas } = fixture(["root", "tip"]);
  const forge = new FakeForge();
  const seams: MergeAuditSeams = {
    ...cleanDeps,
    run: runner("run", "failed", "run failed"),
    resolveForge: async () => forge,
    now: () => NOW,
  };
  const first = await verb(repo, seams, ["--report"]);
  const second = await verb(repo, seams, ["--report"]);
  const faults = forge.created.filter((row) => row.labels.includes("merge-fault"));
  assert(first.exitCode === 10 && second.exitCode === 10, "reporting a fault preserves exit 10");
  assert(faults.length === 1, "repeated report opens no second fault issue");
  assert(
    (second.doc?.report as { duplicates: string[] }).duplicates.includes(shas.at(-1) ?? ""),
    "duplicate is recorded",
  );
  assert(
    faults[0]?.body.includes(shas.at(-1) ?? "") && faults[0].body.includes("run: `run failed`"),
    "fault body names sha, fact and reason",
  );
  assert(
    faults[0]?.body.includes(`<!-- pi-rukas:merge-fault ${shas.at(-1)} -->`),
    "fault body carries its marker",
  );
}

// A result printed without a login is reported by a second call, which runs none of the audited code.
{
  const { repo, shas } = fixture(["root", "tip"]);
  const forge = new FakeForge();
  const never: FactRunner = async () => {
    throw new Error("the second call ran a fact");
  };
  const audited = await verb(repo, { ...cleanDeps, run: runner("run", "failed", "run failed") });
  const file = path.join(trackedTempDir("merge-audit-result-"), "result.json");
  const report = async (doc: unknown, extra: string[] = ["--report"]) => {
    writeFileSync(file, typeof doc === "string" ? doc : JSON.stringify(doc));
    return await runMergeAuditVerb(
      ["--branch", "main", "--limit", "1", "--from", file, ...extra],
      context(repo),
      {
        run: never,
        review: never,
        resolveForge: async () => forge,
        now: () => NOW,
      },
    );
  };
  const out = await report(audited.doc);
  assert(
    out.exitCode === 10 && forge.created.length === 1,
    `the earlier fault is filed (${String(out.exitCode)})`,
  );
  assert(forge.created[0]?.body.includes(shas.at(-1) ?? "none") === true, "for its own commit");
  assert((await report(audited.doc)).exitCode === 10 && forge.created.length === 1, "and once");
  const facts = [
    { name: "run", state: "ok", why: "" },
    { name: "review", state: "ok", why: "" },
  ];
  const full = { name: "full", state: "ok", why: "" };
  const tip = shas.at(-1);
  for (const [name, doc] of [
    ["a commit the branch does not have", { commits: [{ sha: "0".repeat(40), facts }] }],
    ["a result that leaves the commit out", { commits: [] }],
    ["a result that names one commit twice", { commits: Array(2).fill({ sha: tip, facts }) }],
    ["a missing full check", { commits: [{ sha: tip, facts }] }],
    ["an unknown state", { commits: [{ sha: tip, facts: [...facts, { ...full, state: "x" }] }] }],
    ["a crashed audit", { error: { code: "crash" } }],
    ["no JSON", "{"],
  ] as const) {
    const refused = await report(doc);
    assert(refused.exitCode === 20 && forge.created.length === 1, `${name} is refused`);
  }
  assert((await report(audited.doc, [])).exitCode === 40, "--from without --report is refused");
  const clean = await report({ commits: [{ sha: tip, facts: [...facts, full] }] });
  assert(clean.exitCode === 0 && forge.created.length === 1, "a clean result files nothing");
  forge.issues.length = 0;
  const why = `a\r\r@someone \`x\` <!<!----\u2028${"y".repeat(5_000)}`;
  await report({
    commits: [{ sha: tip, facts: [...facts, { name: "full", state: "failed", why }] }],
  });
  const said = forge.created.at(-1)?.body.split("\n")[1] ?? "";
  assert(
    /^full: `a @someone 'x' [^`<>\r\u2028]+`$/.test(said) && said.length < 1_100,
    `foreign words stay in one short code span (${said.slice(0, 60)})`,
  );
}

// What only the review holds against a commit is reported once, and it never pauses.
{
  const { repo } = fixture(["root", "tip"], '{"version":1,"mergePauseAt":1}');
  const forge = new FakeForge();
  const found: MergeAuditSeams = {
    ...cleanDeps,
    review: runner("review", "failed", "a small fault"),
    now: () => NOW,
    resolveForge: async () => forge,
  };
  const first = await verb(repo, found, ["--report"]);
  assert(
    first.exitCode === 10 &&
      forge.created.map((row) => row.labels.join()).join() === "merge-finding",
    `a review finding is no merge fault (${JSON.stringify(forge.created)})`,
  );
  await verb(repo, found, ["--report"]);
  assert(forge.created.length === 1, "a finding is reported once");
  const later = new FakeForge([...forge.issues]);
  await verb(
    repo,
    { ...found, run: runner("run", "failed", "it broke"), resolveForge: async () => later },
    ["--report"],
  );
  assert(
    later.created.map((row) => row.labels.join()).join() === "merge-fault,merge-paused",
    "a fault on a commit with a finding is filed and counts",
  );
  for (const row of forge.issues) row.labels = issue(1, ["merge-fault"]).labels;
  await verb(repo, found, ["--report"]);
  assert(forge.created[1]?.labels.join() === "merge-paused", "relabelled as a fault it counts");
}

// The threshold counts recent closed issues too and opens one pause issue.
{
  const { repo } = fixture(["root", "tip"], '{"version":1,"mergePauseAt":2}');
  const old = issue(
    1,
    ["merge-fault"],
    "CLOSED",
    "old fault",
    new Date(NOW - 86_400_000).toISOString(),
  );
  const forge = new FakeForge([old]);
  const out = await verb(
    repo,
    {
      ...cleanDeps,
      run: runner("run", "failed", "run failed"),
      resolveForge: async () => forge,
      now: () => NOW,
    },
    ["--report"],
  );
  assert(out.exitCode === 10, "threshold report still reports its fault");
  assert(
    forge.created.some((row) => row.labels.includes("merge-paused")),
    "threshold opens merge-paused",
  );
  assert((await mergingPaused(forge)).paused, "open pause issue pauses merging");
  old.state = "CLOSED";
  for (const row of forge.issues)
    if (row.labels.some((label) => label.name === "merge-paused")) row.state = "CLOSED";
  assert(!(await mergingPaused(forge)).paused, "closed pause issue does not pause merging");
  const before = forge.created.length;
  await verb(repo, { ...cleanDeps, resolveForge: async () => forge, now: () => NOW + 60_000 }, [
    "--report",
  ]);
  assert(forge.created.length === before, "faults of a pause a person closed do not pause again");
}

// GitHub matches labels without regard to case; the audit must not discard a pause row.
for (const [index, label] of ["merge-paused", "Merge-Paused", "MERGE-PAUSED"].entries()) {
  const number = 700 + index;
  const decision = await mergingPaused(new FakeForge([issue(number, [label])]));
  assert(
    decision.paused && decision.why.includes(`#${number}`),
    `${label} pauses merging like merge-paused (${JSON.stringify(decision)})`,
  );
}

// The merging manual names every spelling and says what an open ticket does.
for (const manual of ["headless.md", "lean.md"]) {
  const text = readFileSync(path.resolve(import.meta.dirname, "../../docs", manual), "utf8");
  assert(
    text.includes(
      "open ticket labelled `merge-paused`, `Merge-Paused`, or `MERGE-PAUSED` pauses merging",
    ),
    `${manual} documents all pause-label spellings and their effect`,
  );
}

// An unreadable forge fails closed, including an explicitly requested report.
{
  const { repo } = fixture(["root", "tip"]);
  const forge = new FakeForge();
  forge.unreadable = true;
  assert((await mergingPaused(undefined)).paused, "missing forge is paused");
  assert((await mergingPaused(forge)).paused, "unreadable forge is paused");
  const out = await verb(repo, { ...cleanDeps, resolveForge: async () => undefined }, ["--report"]);
  assert(
    out.exitCode === 20 && (out.doc?.report as { error?: string }).error !== undefined,
    "unresolved report forge exits 20",
  );
}

// Bad arguments are refused before any repository work.
{
  const { repo } = fixture(["root"]);
  for (const args of [
    [],
    ["--branch", "main"],
    ["--branch", "main", "--from", "x", "--report"],
    ["--branch", "main", "--limit", "0"],
    ["--unknown"],
  ]) {
    const out = await runMergeAuditVerb(args, context(repo));
    assert(out.exitCode === 40, `bad arguments ${JSON.stringify(args)} exit 40`);
  }
}

// Git read failures are unchecked; an unexpected host failure is a crash.
{
  const { repo } = fixture(["root"]);
  const missing = await runMergeAuditVerb(
    ["--branch", "missing", "--limit", "1"],
    context(repo),
    cleanDeps,
  );
  assert(missing.exitCode === 20, "an unreadable branch exits 20");
  const ctx = context(repo);
  ctx.host.sendUserMessage = () => {
    throw new Error("host crashed");
  };
  const crashed = await runMergeAuditVerb(["--branch", "main", "--limit", "1"], ctx, cleanDeps);
  assert(crashed.exitCode === 30, "an unexpected host failure exits 30");
}

process.exit(exit);
