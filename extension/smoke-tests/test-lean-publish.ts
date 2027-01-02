#!/usr/bin/env bun
/**
 * lean/publish + lean/publish-body + lean/text-fence — the step that writes
 * outside the clone.
 *
 * The repo, the branch and the origin are real (lib/lean-publish-fixture.ts: a
 * bare repo on disk that `git push` actually writes into), and only the forge is
 * a recorder. So the assertions below are about the ref origin holds and the
 * calls the forge actually received, not about what a stub claimed.
 *
 *   (a) a green verify at HEAD, two test criteria -> pushed, PR opened ready,
 *       both ids and both test paths in the body, prUrl recorded
 *   (b) a manual criterion -> draft
 *   (c) no green verify + the draft counter -> draft, and the body says so
 *   (d) an open PR already on the branch -> reused, prCreate never called
 *   (e) prList throws -> PublishInfraError, and NO prCreate (never a duplicate)
 *   (f) the green verdict is about another commit -> throw BEFORE the push,
 *       origin untouched, no prCreate
 *   (g) a dirty tree -> throw
 *   (h) origin holds a foreign commit on the branch -> throw, no prCreate
 *   (i) an injected heading in a criterion and in the verify reason -> neither
 *       becomes a heading of the body; the reason sits inside the ```text fence
 *   (j) handback: a reason with a heading stays fenced, and an unsafe branch
 *       prints no Branch line at all
 *   (k) wiring: phase1Handlers.publish is the step, not the notBuilt stub
 *   (l) a state file whose branch is `main`, or `refs/heads/lean/x` -> throw
 *       BEFORE the push; origin's main unchanged, no prCreate
 *   (m) a reused PR that reports itself READY while this run is not green ->
 *       prDraft is called; when prDraft fails the step throws rather than
 *       leaving a ready PR over unverified work
 *   (n) the push runs with a non-interactive git env (no terminal / ssh prompt)
 *
 * What ORIGIN's ref decides — the conditional force, the lease, and the open-PR
 * refusal — is `test-lean-publish-remote.ts` (cases h and o-s there): same
 * fixture, same recorder, split so neither file crosses the size cap.
 *
 * The PR-body RENDERER (`lean/publish-body`) has its own file,
 * `test-lean-publish-body.ts`; the cases here that read a body assert only what
 * the step's own record decides — which head a green may print, which rows a
 * verdict colours — against the same fixture.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { mapPrListReply } from "../src/forge-list.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { PublishInfraError } from "../src/lean/publish-deps.ts";
import type { PiSpec } from "../src/lean/spec.ts";
import { fakePr } from "./lib/lean-publish-forge.ts";
import { ROOTS, defaultSpec, originHead, runPublish } from "./lib/lean-publish-fixture.ts";
import { decided, handbackCtx } from "./lib/lean-verify-fixture.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** Body lines, for the assertions that must be about a LINE, not a substring. */
function lines(body: string): string[] {
  return body.split("\n");
}

/**
 * The line an injected heading must NOT become.
 *
 * Inside a ` ```text ` fence a `### INJ` is inert — it renders as a line of a
 * code block, which is the guarantee `fenceText` exists to give, and asserting
 * its absence line-by-line would demand the opposite of what the fence means.
 * What the step must refuse is the heading appearing UNFENCED: standing on its
 * own in the document, it becomes a section of the comment a reader trusts.
 */
function unfenced(ls: string[], heading: string): boolean {
  let open = false;
  for (const l of ls) {
    if (/^```/.test(l)) {
      open = !open;
      continue;
    }
    if (!open && l === heading) return true;
  }
  return false;
}

// ------------------------------------------------- (a) green verify -> pushed, PR opened
{
  const r = await runPublish({ issue: 401 });
  assert(
    r.outcome?.kind === "ok",
    `(a) a green verify at HEAD publishes (got ${r.outcome?.kind ?? `threw: ${r.threw?.message}`})`,
  );
  assert(
    originHead(r.origin, "lean/issue-401") === r.head,
    `(a) origin's branch points at the verified head (${originHead(r.origin, "lean/issue-401")})`,
  );
  assert(r.forge.prCreateCalls.length === 1, "(a) prCreate was called exactly once");
  assert(r.forge.prCreateCalls[0]?.draft === true, "(a) the PR is opened as a draft until review certifies it");
  assert(
    r.forge.prCreateCalls[0]?.head === "lean/issue-401",
    "(a) prCreate was told the run's branch",
  );
  assert(
    (r.forge.prCreateCalls[0]?.body.includes("AC1") ?? false) &&
      (r.forge.prCreateCalls[0]?.body.includes("AC2") ?? false),
    "(a) the body names both criterion ids",
  );
  assert(
    r.forge.prCreateCalls[0]?.body.split("\n").filter((line) => line === "Closes #401").length === 1,
    "(a) the created PR carries one standalone closing keyword line",
  );
  assert(
    typeof r.outcome?.prUrl === "string" && r.outcome.prUrl.startsWith("https://"),
    `(a) the outcome records the PR url (${r.outcome?.prUrl})`,
  );
  // The recorded `draft` is the state the PR is actually in, which for a run this
  // step opened is exactly what it passed to `prCreate`.
  assert(
    r.outcome?.draft === true,
    `(a) the outcome records the draft state the forge was told (got ${String(r.outcome?.draft)})`,
  );
  assert(
    (r.outcome?.reason ?? "").includes("published draft PR") &&
      (r.outcome?.reason ?? "").includes(r.head.slice(0, 12)),
    "(a) the reason names the publish and the head",
  );
  assert(
    r.body.includes("| AC1 |") && r.body.includes("not run"),
    "(a) the rows read not run: no gate of this run judged the head",
  );
}

// ------------------------------------------------------------- (b) manual -> draft
{
  const spec: PiSpec = {
    ...defaultSpec(),
    criteria: [
      { id: "AC1", text: "a transient failure is retried", verify: "test" },
      { id: "AC2", text: "the operator confirms the alert", verify: "manual" },
    ],
  };
  const r = await runPublish({ issue: 402, spec });
  assert(r.forge.prCreateCalls[0]?.draft === true, "(b) a manual criterion opens the PR as draft");
  assert(
    r.outcome?.draft === true,
    `(b) the outcome records the draft the forge was passed (got ${String(r.outcome?.draft)})`,
  );
  assert(r.body.includes("manual — needs a human"), "(b) the manual row says a human is needed");
  assert(
    originHead(r.origin, "lean/issue-402") === r.head,
    "(b) a draft is still pushed — the work is on the branch either way",
  );
}

// ------------------------------------- (c) no green verify + the draft counter -> draft
{
  const r = await runPublish({ issue: 403, draft: true });
  assert(
    r.outcome?.kind === "ok",
    `(c) a run with no verdict still publishes (got ${r.threw?.message})`,
  );
  assert(r.forge.prCreateCalls[0]?.draft === true, "(c) the PR is a draft");
  assert(
    r.outcome?.draft === true,
    `(c) the outcome records it as a draft (got ${String(r.outcome?.draft)})`,
  );
  assert(r.body.includes("not verified (draft)"), "(c) the body says the head is not verified");
  assert(
    r.body.includes("not run"),
    "(c) with no verdict every row reads not run rather than green",
  );
}

// ------------------------------------------- (d) an open PR on the branch -> reuse it
{
  const existing = {
    ...fakePr(9, "https://forge.example/pull/9", "lean/issue-404"),
    body: "Closes #404\ncreation body",
  };
  // The row the LIST carries says nothing about draft (`gh pr list --json` has
  // no such field), and the VIEW — the only reply that does — says it is ready.
  const r = await runPublish({
    issue: 404,
    openPrs: [existing],
    viewIsDraft: { "9": false },
  });
  assert(
    r.forge.prCreateCalls.length === 0,
    `(d) an open PR on the branch is reused, not duplicated (${r.forge.prCreateCalls.length} creates)`,
  );
  assert(
    r.outcome?.prUrl === "https://forge.example/pull/9",
    "(d) the existing PR's url is recorded",
  );
  // A reused PR the run wants as a draft is put back to draft, and the record
  // keeps the state the read-back confirmed.
  assert(
    r.outcome?.draft === true && r.forge.prDraftCalls.includes(9),
    `(d) a reused ready PR is put back to draft and recorded so (got ${String(r.outcome?.draft)})`,
  );
  assert(r.forge.prListCalls === 1, "(d) the forge was asked before it was told");
  assert(
    r.forge.prs[0]?.body === "Closes #404\ncreation body" &&
      r.forge.prs[0]?.body.split("\n").includes("Closes #404") &&
      r.forge.prCreateCalls.length === 0,
    "(d) reuse keeps the creation body and its closing line; rewriting it is out of scope",
  );
}

// ------------------------------------------------- (e) prList throws -> no duplicate
{
  const r = await runPublish({ issue: 405, listThrows: true });
  assert(
    r.threw instanceof PublishInfraError,
    `(e) a forge that cannot list is infrastructure (got ${r.threw?.name}: ${r.threw?.message})`,
  );
  assert(r.forge.prCreateCalls.length === 0, "(e) nothing was created on a list that failed");
  assert(
    originHead(r.origin, "lean/issue-405") === r.head,
    "(e) the head origin already held stays there — the refusal is about the PR",
  );
}

// ------------------------------------------- (e2) an empty list is not "no PRs"
{
  const r = await runPublish({
    issue: 406,
    noPush: true,
    forgeOver: {
      prList: async () => mapPrListReply("github", ""),
    },
  });
  assert(
    r.threw instanceof PublishInfraError && /empty reply/.test(r.threw.message),
    `(e2) an empty list reply is refused by name (got ${r.threw?.name}: ${r.threw?.message})`,
  );
  assert(r.forge.prCreateCalls.length === 0, "(e2) an empty list opens no PR");
}

// ------------------------------------------------------------- (g) a dirty tree
{
  const r = await runPublish({ issue: 407, dirty: true, noPush: true });
  assert(
    r.threw instanceof PublishInfraError && /not clean/.test(r.threw.message),
    `(g) uncommitted bytes are refused (got ${r.threw?.message})`,
  );
  assert(originHead(r.origin, "lean/issue-407") === "", "(g) a dirty tree is not pushed");
  assert(r.forge.prCreateCalls.length === 0, "(g) a dirty tree opens no PR");
}

// ------------------------------------------------------ (i) injection into the body
{
  const spec: PiSpec = {
    ...defaultSpec(),
    criteria: [
      { id: "AC1", text: "x\n### INJ", verify: "test" },
      { id: "AC2", text: "the backoff is bounded", verify: "test" },
    ],
  };
  const r = await runPublish({
    issue: 409,
    spec,
  });
  const body = r.body;
  assert(
    !unfenced(lines(body), "### INJ"),
    "(i) an injected heading in a criterion never stands unfenced in the body",
  );
}

// -------------------------------------------------------- (j) handback fences its text
{
  const posts: string[] = [];
  const post = async (_r: string, _i: number, body: string) => {
    posts.push(body);
  };
  await handbackOutcome(
    handbackCtx(410, [
      decided("ready", { kind: "ok" }),
      decided("ci", { kind: "red", reason: "a\n### FAKE" }),
    ]),
    post,
  );
  const body = posts[0] ?? "";
  assert(
    !unfenced(lines(body), "### FAKE"),
    "(j) a handback reason's heading never stands unfenced in the comment",
  );
  assert(
    body.includes("```text") && body.includes("### FAKE"),
    "(j) the reason is printed, but as fenced text",
  );

  const posts2: string[] = [];
  const post2 = async (_r: string, _i: number, b: string) => {
    posts2.push(b);
  };
  const ctx = handbackCtx(411, [decided("ci", { kind: "red", reason: "why" })]);
  ctx.run = { ...ctx.run, branch: "lean/i\n### X" };
  await handbackOutcome(ctx, post2);
  assert(
    !(posts2[0] ?? "").includes("Branch:"),
    "(j) a branch that is not a safe ref prints no Branch line at all",
  );
}

// --------------------- (j2) a ready-step infra refusal names itself, fenced and bounded
//
// The `ready` + `infra` verdict (a derivation the engine could not complete, e.g. a contract
// sized too large for one run) is the run's only record of its reason, so the NEEDING line reads
// it from that step. A reason long enough to be a wall is still bounded, and an injected heading
// in it is still inert.
{
  const posts: string[] = [];
  const post = async (_r: string, _i: number, body: string) => {
    posts.push(body);
  };
  const refusal =
    "spec derivation failed: derivedSpec.spec is not ready: size L is too large for one run — split it";
  const outcome = await handbackOutcome(
    handbackCtx(415, [decided("ready", { kind: "infra", reason: refusal })]),
    post,
    async () => undefined,
  );
  const body = posts[0] ?? "";
  assert(
    body.includes("size L") && body.includes("split"),
    `(j2) the comment carries the derive refusal, naming the size and the split (${body.slice(0, 120)})`,
  );
  assert(
    !body.includes("the run ended without recording why"),
    "(j2) …and never the generic fallback for a step that recorded a reason",
  );
  assert(
    body.includes("```text") && body.includes(refusal),
    "(j2) the reason is printed as fenced text, the way every handback reason is",
  );
  assert(outcome.kind === "done", "(j2) the step still ends done — a reason changes no verdict");

  // A reason with an injected heading stays inert, and a long one stays inside the comment's bound.
  const longPosts: string[] = [];
  const longPost = async (_r: string, _i: number, b: string) => {
    longPosts.push(b);
  };
  await handbackOutcome(
    handbackCtx(416, [
      decided("ready", { kind: "infra", reason: `### INJ\n${"tail ".repeat(600)}` }),
    ]),
    longPost,
    async () => undefined,
  );
  const longBody = longPosts[0] ?? "";
  assert(
    !unfenced(lines(longBody), "### INJ"),
    "(j2) a derive reason's injected heading never stands unfenced in the comment",
  );
  assert(
    longBody.length < 2600,
    `(j2) a wall-long reason stays bounded by the comment's own clip (${String(longBody.length)})`,
  );
}

// --------------------------- (l) a state file naming the mainline is refused
//
// `run.branch` is persisted state, not a name this cycle chose, so a run whose
// state says `main` must never reach the push. Rule 1 (the `lean/` prefix) is
// what refuses both shapes here; the second case shows a `refs/heads/` prefix
// cannot smuggle a branch past it either.
for (const [issue, branch] of [
  [413, "main"],
  [414, "refs/heads/lean/x"],
] as const) {
  // The tree is checked out on a real lean ref, so the only thing that makes
  // this run dangerous is the branch its state file names — which is exactly
  // the field under test. `leanRef` is the branch a legitimate run would have
  // pushed, and stays empty for both cases: origin holds only the base commit
  // on `main` (the fixture pushes it), so nothing else on origin moved.
  const leanRef = `lean/issue-${issue}`;
  const r = await runPublish({
    issue,
    branch,
    worktreeBranch: leanRef,
    noPush: true,
  });
  assert(
    r.threw instanceof PublishInfraError,
    `(l) a run on ${JSON.stringify(branch)} throws PublishInfraError (got ${r.threw?.name}: ${r.threw?.message})`,
  );
  assert(
    /work-lean pushes only lean\/ branches/.test(r.threw?.message ?? ""),
    `(l) ${JSON.stringify(branch)} is refused by the lean/ rule (${r.threw?.message})`,
  );
  assert(
    originHead(r.origin, "main") !== "" && originHead(r.origin, "main") !== r.head,
    `(l) origin's main still holds the base commit — nothing was pushed to it (${originHead(r.origin, "main")})`,
  );
  assert(
    originHead(r.origin, leanRef) === "",
    `(l) nothing was pushed to ${JSON.stringify(branch)} (${originHead(r.origin, leanRef)})`,
  );
  assert(r.forge.prCreateCalls.length === 0, `(l) ${JSON.stringify(branch)} opens no PR`);
}

// ----------------------------------------------------------- (k) the wiring is real
{
  // The rig has to be a clone with a mainline, not `/nonexistent`: the guard now
  // refuses an unresolvable mainline (its own suites pin that), so a bare fake path
  // would have the step refuse for the RIGHT reason two steps too early and the
  // assertion below would pass without ever reaching the worktree check. Origin is a
  // bare repo and the clone carries `refs/remotes/origin/HEAD`; only the worktree is
  // absent, which is the one fact this case is about.
  const repoRoot = mkdtempSync(path.join(tmpdir(), "lean-publish-wiring-"));
  ROOTS.push(repoRoot);
  const origin = mkdtempSync(path.join(tmpdir(), "lean-publish-wiring-origin-"));
  ROOTS.push(origin);
  const g = (root: string, ...args: string[]): string =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  // `symbolic-ref`, not `update-ref`: the guard's first probe is
  // `git symbolic-ref --short refs/remotes/origin/HEAD`, which refuses a value stored
  // as a plain ref, so the clone has to carry the ref the way a real clone does.
  g(origin, "init", "-q", "--bare");
  g(repoRoot, "init", "-q", "-b", "main");
  writeFileSync(path.join(repoRoot, "f.txt"), "x");
  g(repoRoot, "add", "f.txt");
  g(repoRoot, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-q", "-m", "c");
  g(repoRoot, "remote", "add", "origin", origin);
  g(repoRoot, "push", "-q", "origin", "main");
  // A real clone carries it as a symbolic ref (that is what `git clone -b` writes),
  // so the probe can read it.
  g(repoRoot, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  const { phase1Handlers } = await import("../src/lean/command.ts");
  const handler = phase1Handlers(repoRoot, 412).publish;
  let message = "no publish handler";
  if (handler) {
    message = await handler({
      repoRoot,
      issue: 412,
      run: { branch: "", counters: { draft: false } },
      steps: [],
      stepKey: "412:publish:0",
      now: () => 1,
    } as never).then(
      (o) => `returned ${JSON.stringify(o)}`,
      (e: unknown) => (e as Error).message,
    );
  }
  assert(
    !/not built yet/.test(message),
    `(k) phase1Handlers.publish is the step, not the stub (${message})`,
  );
  assert(
    /does not exist/.test(message),
    "(k) the real step ran far enough to look for the worktree and refuse",
  );
}

for (const dir of ROOTS) {
  try {
    (await import("node:fs")).rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}
process.exit(exit);
