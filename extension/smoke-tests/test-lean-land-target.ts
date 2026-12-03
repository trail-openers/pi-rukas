#!/usr/bin/env bun
/**
 * lean/land — what the PR merges into, where it comes from, and two spellings of a protected file.
 *
 * Every landing row is a real run over the production handlers and a fake forge, with the merge granted,
 * a complete review and a green CI, so the row under test is the one thing that can refuse.
 */
import { rmSync } from "node:fs";
import { gatherMergeEvidence } from "../src/work-driver-merge-evidence.ts";
import { reviewOutcome } from "../src/lean/review.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { type LandRig, cleanupRigs, landRig, walk } from "./lib/lean-land-review-rig.ts";
import { BRANCH, cleanupRoots, depsWith, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
type Forge = "github" | "gitlab";
type Opts = Omit<Parameters<typeof landRig>[0], "forge" | "review">;

async function land(forge: Forge, opts: Opts, before: (rig: LandRig) => void = () => undefined) {
  const rig = await landRig({ forge, review: (ctx) => reviewOutcome(ctx, depsWith({})), ...opts });
  rig.handlers.ci = async () => ({ kind: "green", reason: "scripted" });
  before(rig);
  const r = await rig.drive({ callerMerge: "allowed" });
  const f = rig.forge.read();
  const why = r.run.steps.find((s) => s.state === "land")?.outcome?.reason ?? "";
  return { r, f, why, said: f.comments.at(-1) ?? "", head: git(rig.origin, "rev-parse", `refs/heads/${BRANCH}`) };
}

// ── the target branch and the source repository ─────────────────────────────
/** A clone whose `origin/HEAD` names `branch`, which origin has unless `gone`. */
const mainline = (branch: string, gone = false) => (rig: LandRig) => {
  if (!gone) git(rig.repoRoot, "push", "-q", "origin", `main:${branch}`);
  git(rig.repoRoot, "symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${branch}`);
};
const target = (forge: Forge, branch: unknown) =>
  forge === "github" ? { baseRefName: branch } : { target_branch: branch };
const crossed = (forge: Forge) =>
  forge === "github" ? { isCrossRepository: true } : { source_project_id: 10 };
const unknownSource = (forge: Forge) =>
  forge === "github" ? { isCrossRepository: null } : { source_project_id: null };
const bothUnknown = (forge: Forge) =>
  forge === "github" ? { isCrossRepository: "false" } : { source_project_id: null, target_project_id: null };

type Row = [name: string, row: (f: Forge) => Record<string, unknown>, before: ((r: LandRig) => void) | undefined, why: RegExp | undefined];
const rows: Row[] = [
  ["the mainline, same repository", () => ({}), undefined, undefined],
  ["a fork that merges into itself, default branch trunk", (f) => target(f, "trunk"), mainline("trunk"), undefined],
  ["a mainline with a slash in its name", (f) => target(f, "release/2"), mainline("release/2"), undefined],
  // The path read fetches the mainline by name, so a name origin no longer has refuses there.
  ["a renamed default branch this clone still calls old", (f) => target(f, "main"), mainline("old", true), /couldn't find remote ref old/],
  ["a renamed default branch, origin/HEAD set again", (f) => target(f, "new"), mainline("new"), undefined],
  ["another branch", (f) => target(f, "release"), undefined, /a person merges this PR: it targets release, and this run's mainline is main/],
  ["main, where the mainline is trunk", (f) => target(f, "main"), mainline("trunk"), /targets main, and this run's mainline is trunk/],
  ["the mainline in another case", (f) => target(f, "Main"), undefined, /targets Main/],
  ["no target branch", (f) => target(f, null), undefined, /no target branch/],
  ["an empty target branch", (f) => target(f, ""), undefined, /no target branch/],
  ["another repository", crossed, undefined, /comes from another repository/],
  ["an unreadable source repository", unknownSource, undefined, /did not say which repository/],
  ["a source repository of the wrong type", bothUnknown, undefined, /did not say which repository/],
];
for (const forge of ["github", "gitlab"] as Forge[])
  for (const [name, row, before, why] of rows) {
    const got = await land(forge, {}, (rig) => {
      before?.(rig);
      rig.forge.patch({ row: row(forge) });
    });
    const label = `${forge}, ${name}`;
    if (why === undefined)
      assert(got.f.merged && got.f.mergedAt === got.head && got.r.state === "landed", `${label}: lands (${got.why})`);
    else
      assert(
        !got.f.merged && got.r.code === 10 && why.test(got.why) && why.test(got.said),
        `${label}: refused, and the record and the comment say why (${got.why} ${got.said.slice(0, 200)} ${walk(got.r.run)})`,
      );
    const reads = got.f.calls.filter((c) => /mergeStateStatus,mergeable|^glab api \/projects\/:id\/merge_requests\/42$/.test(c.join(" "))).length;
    assert(reads === 1, `${label}: the evidence is read once (${reads})`);
  }

// ── a mainline nobody can name ──────────────────────────────────────────────
for (const forge of ["github", "gitlab"] as Forge[]) {
  const got = await land(forge, {}, (rig) => {
    rig.handlers.ci = async () => {
      git(rig.repoRoot, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
      return { kind: "green", reason: "scripted" };
    };
  });
  assert(!got.f.merged && /cannot resolve the mainline/.test(got.why), `${forge}: an unreadable mainline refuses (${got.why})`);
}

// ── the old driver's read of the same evidence decides nothing new ──────────
{
  const head = "a".repeat(40);
  const ghRow = { mergeStateStatus: "CLEAN", mergeable: "MERGEABLE", state: "OPEN", headRefOid: head, author: { login: "x" } };
  const glRow = { iid: 42, state: "opened", merge_status: "can_be_merged", detailed_merge_status: "mergeable", has_conflicts: false, blocking_discussions_resolved: true, draft: false, sha: head, head_pipeline: { id: 5, sha: head, status: "success" } };
  const read = (forge: Forge, over: Record<string, unknown>) =>
    gatherMergeEvidence(
      async (cmd: string) => ({
        stdout: JSON.stringify(
          /pr checks/.test(cmd) ? [{ name: "ci", state: "SUCCESS", bucket: "pass" }]
          : /\/jobs/.test(cmd) ? [{ name: "ci", status: "success" }]
          : /\/pipelines/.test(cmd) ? [{ id: 5, sha: head, status: "success" }]
          : { ...(forge === "github" ? ghRow : glRow), ...over },
        ),
        stderr: "",
      }),
      "/r", 42, forge,
    );
  for (const [forge, over] of [
    ["github", { baseRefName: "release", isCrossRepository: true }],
    ["gitlab", { target_branch: "release", source_project_id: 1, target_project_id: 2 }],
  ] as [Forge, Record<string, unknown>][]) {
    const silent = await read(forge, {});
    const { baseBranch, crossRepository, ...rest } = await read(forge, over);
    assert(silent.ok && !("baseBranch" in silent) && !("crossRepository" in silent), `${forge}: a row without the fields is still ok (${JSON.stringify(silent)})`);
    assert(
      baseBranch === "release" && crossRepository === true && JSON.stringify(rest) === JSON.stringify(silent),
      `${forge}: the two facts are reported and nothing else differs (${JSON.stringify(rest)})`,
    );
  }
}

// ── the project's own protected paths, in any case ──────────────────────────
const protects = (glob: string) => JSON.stringify({ version: 1, lean: { protectedPaths: [glob] }, verify: { full: "true" } });
for (const forge of ["github", "gitlab"] as Forge[])
  for (const [glob, file, lands] of [
    ["secrets/**", "Secrets/a.txt", false],
    ["Theme/", "theme/a.css", false],
    ["LICENSE*", "license.md", false],
    ["notes/İ?.md", "notes/İİ.md", false],
    ["secrets/**", "secret/a.txt", true],
  ] as [string, string, boolean][]) {
    const got = await land(forge, { workJson: protects(glob), change: { [file]: "x\n" } });
    assert(
      got.f.merged === lands && (lands || /a person merges a change to/.test(got.why)),
      `${forge}, ${glob} and ${file}: ${lands ? "lands" : "held"} (${got.why})`,
    );
  }

// ── a root document that is a link: the file it leads to is held too ────────
for (const forge of ["github", "gitlab"] as Forge[])
  for (const [name, link, to, file, lands] of [
    ["the linked file", "AGENTS.md", "docs/rules.md", "docs/rules.md", false],
    ["a ./ spelling, another case", "CLAUDE.md", "./docs/rules.md", "docs/Rules.md", false],
    ["a file beside it", "AGENTS.md", "docs/rules.md", "docs/other.md", true],
    ["a link out of the repository", "AGENTS.md", "../rules.md", "rules.md", true],
  ] as [string, string, string, string, boolean][]) {
    const got = await land(forge, { base: { "docs/rules.md": "r\n" }, change: { [file]: "changed\n" }, link: [link, to] });
    assert(
      got.f.merged === lands && (lands || /a person merges a change to docs\/rules/i.test(got.why)),
      `${forge}, linked rules, ${name}: ${lands ? "lands" : "held"} (${got.why})`,
    );
  }

{
  const got = await land("github", { link: ["AGENTS.md", "docs/rules.md"] }, (rig) => {
    rig.handlers.ci = async () => {
      const oid = git(rig.repoRoot, "rev-parse", `${rig.baseSha}:AGENTS.md`);
      rmSync(`${rig.repoRoot}/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`);
      return { kind: "green", reason: "scripted" };
    };
  });
  assert(!got.f.merged && /root documents.*could not be read/.test(got.why), `a link that cannot be read refuses (${got.why})`);
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
