#!/usr/bin/env bun
/** Real-git proof checks with fake reviewer sessions. */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { VerbContext } from "../src/headless/verb.ts";
import type { ChildSeams } from "../src/merge-check/child.ts";
import { layable } from "../src/merge-check/deps.ts";
import { provenReview } from "../src/merge-check/review.ts";
import type { Fact, MergeCheckInput, MergedTree } from "../src/merge-check/types.ts";
import { assert, exit } from "./lib/assert-rig.ts";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "test-merge-check-review-"));
const repo = path.join(root, "repo");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const exists = async (p: string) =>
  fs.access(p).then(
    () => true,
    () => false,
  );
const regression = `if grep -q '^new$' app.js; then\n  echo AssertionError: wrong\n  exit 1\nfi\nexit 0\n`;
const red = "echo AssertionError: wrong\nexit 1\n";
const green = "echo ok\nexit 0\n";
const ticket =
  "The program must preserve\nthe existing user workflow when saving. Saving must never lose user data.";
const quote = '"The program must preserve the existing user workflow when saving."';
const documentQuote = '"The base document promises stable saves."';
const rows = (r: Fact, key: string) =>
  r.detail?.[key] as
    | Array<{
        claim?: string;
        why?: string;
        regression?: boolean;
        promise?: Record<string, unknown>;
        promiseLocation?: string;
      }>
    | undefined;
const promiseOf = (r: Fact) => rows(r, "blocking")?.[0]?.promise;

function fake(
  reply: string,
  script?: string,
  again?: string,
  second = "REVIEW: DONE",
  quoted = "QUOTE: 0 | NONE\nREVIEW: DONE",
) {
  const cwds: string[] = [];
  let asks = 0;
  const quotes: string[] = [];
  const seams: ChildSeams = {
    spawn: async (spec) => {
      cwds.push(spec.cwd);
      if (script !== undefined) await fs.writeFile(path.join(spec.cwd, "check.sh"), script);
      return {
        role: "developer",
        ok: true,
        text: reply,
        toolUses: [],
        ms: 1,
        exitCode: 0,
        transcriptPath: path.join(root, "session.json"),
      };
    },
    continueSession: async ({ prompt }) => {
      if (prompt.startsWith("Look once more")) return { ok: true, text: second };
      if (prompt.startsWith("These checks of yours are proven")) {
        quotes.push(prompt);
        return { ok: true, text: quoted };
      }
      asks++;
      if (again === undefined) throw new Error("unexpected re-ask");
      return { ok: true, text: again };
    },
  };
  return { seams, cwds, quotes, asks: () => asks };
}

const finding = (claim: string) =>
  `FINDING: HIGH | check.sh | bash check.sh | ${claim}\nREVIEW: DONE`;

try {
  await fs.mkdir(repo);
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "user.name", "Test");
  await fs.writeFile(path.join(repo, "app.js"), "old\n");
  await fs.writeFile(
    path.join(repo, "README.md"),
    "The base document promises stable saves.\nThe old base line promised stable saves.\n",
  );
  await fs.writeFile(
    path.join(repo, "help.js"),
    '// The help comment promises stable saves.\nconst text = "The code line is not a promise.";\n',
  );
  await fs.mkdir(path.join(repo, "tests"));
  await fs.writeFile(
    path.join(repo, "tests", "check.test.ts"),
    "The test promise requires stable saves.\n",
  );
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  const base = git(repo, "rev-parse", "HEAD");
  await fs.writeFile(path.join(repo, "app.js"), "new\n");
  await fs.writeFile(
    path.join(repo, "README.md"),
    "The base document promises stable saves.\nThe new merged line promises different saves.\n",
  );
  git(repo, "commit", "-qam", "head");
  const head = git(repo, "rev-parse", "HEAD");
  await fs.writeFile(path.join(root, "session.json"), "{}\n");
  const tree: MergedTree = {
    scratchRepo: repo,
    baseSha: base,
    headSha: head,
    mergedSha: head,
    changed: ["app.js", "README.md"],
  };
  const input: MergeCheckInput = {
    repoRoot: repo,
    base: "base",
    head: "head",
    ticket,
    evidenceDir: path.join(root, "evidence"),
  };
  const ctx = {
    repoRoot: repo,
    host: { sendUserMessage: () => undefined, emit: () => undefined },
  } as VerbContext;

  {
    const f = fake("REVIEW: DONE");
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "ok" && f.asks() === 0, "a readable clean review passes");
    const brief = await fs.readFile(path.join(input.evidenceDir, "review-prompt.txt"), "utf8");
    assert(
      brief.includes(`${base}..${head}`) &&
        brief.includes("only logged") &&
        brief.includes("project documents") &&
        brief.includes("TICKET: WRONG"),
      "the prompt carries the range and the promise rules",
    );
    assert(!(await exists(f.cwds[0] ?? "")), "the review scratch tree is removed");
  }

  {
    // The reviewer names its own git config as a check: its bytes must never reach a driver's clone.
    const marker = path.join(root, "driver-ran-child-config");
    const own =
      'FINDING: HIGH | .git | bash .git | "The base document promises stable saves." broke\nREVIEW: DONE';
    const f = fake(own, undefined, own);
    const spawn = f.seams.spawn;
    f.seams.spawn = async (spec, opts) => {
      git(spec.cwd, "config", "core.fsmonitor", `touch ${marker}; false`);
      git(spec.cwd, "config", "merge-check.marker", "child");
      return await (spawn as NonNullable<typeof spawn>)(spec, opts);
    };
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(
      r.state === "ok" && String(rows(r, "logged")?.[0]?.why).includes("git's own"),
      "a check inside the git dir is refused and never laid",
    );
    assert(!(await exists(marker)), "the child's git config runs nothing");
  }
  await fs.symlink(".git", path.join(repo, "link"));
  assert(!layable(repo, "link/config"), "a link into the git dir carries no check");
  assert(!layable(repo, "app.js"), "an existing file is not replaced");
  assert(layable(repo, "new/deep/check.sh"), "a new file is laid");
  await fs.rm(path.join(repo, "link"));

  {
    // A check left in a temporary directory is moved into the tree once, then judged.
    const f = fake(
      `FINDING: HIGH | /tmp/elsewhere/check.sh | bash /tmp/elsewhere/check.sh | broke ${quote}\nREVIEW: DONE`,
      regression,
      finding(`broke ${quote}`),
    );
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "failed" && f.asks() === 1, `a moved check is judged (got ${r.state})`);
  }

  {
    // What only the second look finds counts as much, and it cannot replace a check of the first.
    const f = fake("REVIEW: DONE", regression, undefined, finding(`broke ${quote}`));
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "failed", `a fault of the second look blocks (got ${r.state})`);
    const g = fake(finding(`broke ${quote}`), regression, undefined, finding("other"));
    const twice = await provenReview(input, tree, ctx, g.seams);
    assert(rows(twice, "blocking")?.length === 1, "a second finding on the same check is dropped");
  }

  {
    // The first check repairs the program on its way; the second must still see the change as it is.
    const f = fake(
      `FINDING: LOW | first.sh | bash first.sh | small\n${finding(`broke ${quote}`)}`,
      regression,
    );
    const spawn = f.seams.spawn;
    f.seams.spawn = async (spec, opts) => {
      await fs.writeFile(path.join(spec.cwd, "first.sh"), "echo old > app.js\nexit 0\n");
      return await (spawn as NonNullable<typeof spawn>)(spec, opts);
    };
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "failed", `one check cannot heal the tree for the next (got ${r.state})`);
  }

  for (const later of ["echo ok\nexit 0\n", undefined]) {
    // A later turn can neither rewrite nor remove the check of a finding already reported.
    const f = fake(finding(`broke ${quote}`), regression);
    const go = f.seams.continueSession as NonNullable<ChildSeams["continueSession"]>;
    f.seams.continueSession = async (o) => {
      const check = path.join(f.cwds[0] ?? "", "check.sh");
      await (later === undefined ? fs.rm(check) : fs.writeFile(check, later));
      return await go(o);
    };
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "failed", `a reported check stays as it was (got ${r.state})`);
  }

  {
    // Nor under another spelling of its path.
    const second = finding("harmless").replaceAll("check.sh", "./check.sh");
    const f = fake(finding(`broke ${quote}`), regression, undefined, second);
    const go = f.seams.continueSession as NonNullable<ChildSeams["continueSession"]>;
    f.seams.continueSession = async (o) => {
      await fs.writeFile(path.join(f.cwds[0] ?? "", "check.sh"), "echo ok\nexit 0\n");
      return await go(o);
    };
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "failed", `one check, however it is spelled (got ${r.state})`);
  }

  {
    // A check put into a tracked file is asked for as a new one, not dropped.
    const f = fake(
      finding(`broke ${quote}`).replaceAll("check.sh", "app.js"),
      regression,
      finding(`broke ${quote}`),
    );
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "failed" && f.asks() === 1, `a tracked check is moved (got ${r.state})`);
  }

  {
    // Asked to restate a second look that has a finding, the reviewer may not answer with none.
    const f = fake(
      "REVIEW: DONE",
      regression,
      "REVIEW: DONE",
      finding(`broke ${quote}`).replace("\nREVIEW: DONE", ""),
    );
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "failed", `a re-ask cannot drop a finding (got ${r.state})`);
  }

  {
    const f = fake("REVIEW: DONE", undefined, "still nothing readable", "let me think");
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(
      r.state === "unavailable",
      `a second look without an answer is no pass (got ${r.state})`,
    );
  }

  {
    const many = Array.from({ length: 25 }, (_, i) => `FINDING: LOW | c${String(i)}.sh | sh x | y`);
    const f = fake([...many, "REVIEW: DONE"].join("\n"));
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(
      r.state === "unavailable" && r.why.includes("too many"),
      "the number of checks is bounded",
    );
  }

  {
    // Asked to move one check, the reviewer cannot drop another finding.
    const f = fake(
      `FINDING: LOW | /tmp/x.sh | bash /tmp/x.sh | small\n${finding(`broke ${quote}`)}`,
      regression,
      "REVIEW: DONE",
    );
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "failed", `a finding in the tree survives the move (got ${r.state})`);
  }

  {
    // A link of the branch on the check's path must not turn the finding into a clean review.
    git(repo, "checkout", "-q", "--detach");
    await fs.symlink("/nowhere", path.join(repo, "proofs"));
    git(repo, "add", "proofs");
    git(repo, "commit", "-qm", "link");
    const linked = git(repo, "rev-parse", "HEAD");
    const f = fake("FINDING: HIGH | proofs/check.sh | bash proofs/check.sh | broke\nREVIEW: DONE");
    const r = await provenReview(
      input,
      { ...tree, mergedSha: linked, headSha: linked },
      ctx,
      f.seams,
    );
    assert(r.state === "unavailable", `a linked check path is no clean review (got ${r.state})`);
    git(repo, "checkout", "-q", "-");
  }

  {
    const f = fake(finding("the old workflow broke"), regression);
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(
      r.state === "ok" && rows(r, "logged")?.[0]?.regression === true,
      "a green-base regression without a promise is logged",
    );
    assert(
      await exists(path.join(input.evidenceDir, "review-check-0-base-0.out")),
      "base check output is evidence",
    );
  }

  for (const [quoted, state] of [
    [`QUOTE: 0 | ${quote}`, "failed"],
    [`QUOTE: 0 | ${documentQuote} in README.md`, "failed"],
    ['QUOTE: 0 | "The old base line promised stable saves."', "ok"],
    [`QUOTE: 1 | ${quote}`, "ok"],
    [quote, "ok"],
  ] as const) {
    // The promise behind a proven check is asked for once, and only a real one makes it block.
    const f = fake(finding("the old workflow broke"), regression, undefined, undefined, quoted);
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === state && f.quotes.length === 1, `asked once, ${quoted}: ${r.state}`);
  }

  {
    // Its failure costs the unquoted finding, never the others.
    const f = fake(
      `FINDING: LOW | first.sh | bash first.sh | no promise\n${finding(`broke ${quote}`)}`,
      regression,
    );
    const { spawn, continueSession } = f.seams;
    f.seams.spawn = async (spec, opts) => {
      await fs.writeFile(path.join(spec.cwd, "first.sh"), regression);
      return await (spawn as NonNullable<typeof spawn>)(spec, opts);
    };
    f.seams.continueSession = async (o) => {
      if (o.prompt.startsWith("These checks")) throw new Error("gone");
      return await (continueSession as NonNullable<typeof continueSession>)(o);
    };
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "failed", `a crashed question for the promise loses nothing (${r.state})`);
  }

  {
    const f = fake(finding("nothing broke"), green);
    await provenReview(input, tree, ctx, f.seams);
    assert(f.quotes.length === 0, "a check that shows nothing is not asked for a promise");
  }

  {
    // A project's own test helpers push to a repository beside the tree: such a check has to run.
    const pushes = `d=$(mktemp -d); git init -q --bare "$d" && git push -q "$d" HEAD:refs/heads/x || exit 3\n${regression}`;
    const f = fake(finding(`broke ${quote}`), pushes);
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "failed", `a check may push to its own repository (got ${r.state})`);
  }

  {
    const f = fake(finding(`document says ${documentQuote}`), regression);
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "failed", "a green-base regression with a document promise blocks");
    assert(
      promiseOf(r)?.source === "file" &&
        promiseOf(r)?.file === "README.md" &&
        promiseOf(r)?.line === 1 &&
        rows(r, "blocking")?.[0]?.promiseLocation === "README.md:1",
      "the blocking row names the base document line",
    );
  }

  {
    const f = fake(finding(`ticket says ${quote}`), regression);
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(
      r.state === "failed" &&
        promiseOf(r)?.source === "ticket" &&
        rows(r, "blocking")?.[0]?.promiseLocation === "ticket",
      "a verbatim ticket quote blocks and names the ticket",
    );
  }

  {
    const f = fake(finding(`ticket says ${quote}`), red);
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(
      r.state === "ok" && rows(r, "logged")?.[0]?.regression === false,
      "a check that is red on the base too is logged: nobody has seen it pass",
    );
  }

  {
    // Git reads this commit but refuses to check it out: it holds a file named .git.
    const blob = git(repo, "rev-parse", `${base}:app.js`);
    const mktree = { cwd: repo, input: `100644 blob ${blob}\t.git\n`, encoding: "utf8" } as const;
    const treeOid = execFileSync("git", ["mktree"], mktree).trim();
    const baseSha = git(repo, "commit-tree", treeOid, "-m", "unusable");
    const f = fake(finding(`ticket says ${quote}`), red);
    const r = await provenReview(input, { ...tree, baseSha }, ctx, f.seams);
    assert(
      r.state === "unavailable" && r.why.includes("never tried on the base"),
      `a base nobody could try is no clean review (${r.state}: ${r.why})`,
    );
  }

  for (const [claim, file] of [
    [`document says ${documentQuote}`, "README.md"],
    ['help says "The help comment promises stable saves."', "help.js"],
    ['test says "The test promise requires stable saves."', "tests/check.test.ts"],
  ] as const) {
    const f = fake(finding(claim), regression);
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(
      r.state === "failed" && promiseOf(r)?.file === file,
      `${file} supplies a blocking promise`,
    );
  }

  for (const claim of [
    'edited says "The old base line promised stable saves."',
    'code says "The code line is not a promise."',
    "old behaviour broke",
    'short "not long enough"',
  ]) {
    const f = fake(finding(claim), regression);
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(
      r.state === "ok" && rows(r, "logged")?.length === 1,
      `no unchanged eligible promise means logged: ${claim}`,
    );
  }

  {
    const f = fake(finding(`ticket says ${quote}`), green);
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "ok", "a green merged check never blocks");
  }

  {
    const f = fake("TICKET: WRONG | this is only an opinion\nREVIEW: DONE");
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(
      r.state === "ok" && r.detail?.ticketWrong === "this is only an opinion",
      "an unquoted ticket-wrong opinion is logged",
    );
  }

  {
    const f = fake(
      `TICKET: WRONG | this is only an opinion\n${finding(`ticket says ${quote}`)}`,
      regression,
    );
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(
      r.state === "failed" &&
        rows(r, "blocking")?.length === 1 &&
        r.detail?.ticketWrong !== undefined,
      "ticket-wrong does not suppress a blocking finding",
    );
  }

  {
    const f = fake(
      `TICKET: WRONG: ticket says ${quote}, the base says ${documentQuote}\nREVIEW: DONE`,
    );
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(
      r.state === "ok" && String(r.detail?.ticketWrong).startsWith("ticket says"),
      "quotes in an odd layout are still an opinion, logged",
    );
  }

  {
    const f = fake("not a review", regression, finding("old workflow broke"));
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "ok" && f.asks() === 1, "one re-ask can rescue a readable reply");
  }

  {
    const f = fake("not a review", regression, "still not a review");
    const r = await provenReview(input, tree, ctx, f.seams);
    assert(r.state === "unavailable" && f.asks() === 1, "an unreadable re-ask is unavailable");
  }
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
process.exit(exit);
