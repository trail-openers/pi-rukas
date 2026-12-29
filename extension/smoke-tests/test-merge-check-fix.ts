#!/usr/bin/env bun
/** Real git, fake sessions: the one fix round and the check after it. */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { VerbContext } from "../src/headless/verb.ts";
import type { ChildSeams } from "../src/merge-check/child.ts";
import { fixRound, priorRound } from "../src/merge-check/fix.ts";
import { closeScratchTree, makeMergedTree } from "../src/merge-check/merge.ts";
import { provenReview } from "../src/merge-check/review.ts";
import type { MergeCheckInput } from "../src/merge-check/types.ts";
import { assert, exit } from "./lib/assert-rig.ts";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "test-merge-check-fix-"));
const repo = path.join(root, "repo");
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
const CHECK = "merge-check-proofs/check.sh";
const proof =
  "if grep -q '^bad$' app.txt; then\n  echo AssertionError: bad\n  exit 1\nfi\nexit 0\n";
const ticket = "The app file must never say that it is bad to anyone.";
const claim = '"The app file must never say that it is bad to anyone." is broken';

function session(text: string, work: (cwd: string) => Promise<void>, second?: string): ChildSeams {
  return {
    continueSession: async () =>
      second === undefined ? { ok: false, reason: "no-session" } : { ok: true, text: second },
    spawn: async (spec) => {
      await work(spec.cwd);
      return {
        role: "developer",
        ok: true,
        text,
        toolUses: [],
        ms: 1,
        exitCode: 0,
        transcriptPath: "s",
      };
    },
  };
}

let headSha = "";
async function evidence(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  const blocking = [
    { index: 0, severity: "HIGH", check: CHECK, command: `bash ${CHECK}`, claim, why: "red" },
  ];
  const facts = [
    { name: "merge", state: "ok", detail: { headSha: extra.headSha ?? headSha } },
    { name: "review", state: extra.state ?? "failed", detail: { blocking, ...extra } },
  ];
  await fs.writeFile(path.join(dir, "result.json"), JSON.stringify({ facts }));
  await fs.writeFile(path.join(dir, "review-check-0.txt"), proof);
  return dir;
}

try {
  await fs.mkdir(repo);
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  await fs.writeFile(path.join(repo, "app.txt"), "good\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  await fs.writeFile(path.join(repo, "app.txt"), "bad\n");
  git("commit", "-qam", "head");
  const head = git("rev-parse", "HEAD");
  headSha = head;
  const input: MergeCheckInput = { repoRoot: repo, base, head, ticket };
  const ctx = {
    repoRoot: repo,
    host: { sendUserMessage: () => undefined, emit: () => undefined },
  } as VerbContext;
  const edit = (text: string) => (cwd: string) => fs.writeFile(path.join(cwd, "app.txt"), text);
  const refsBefore = git("for-each-ref");

  const dir = await evidence("first");
  let sawProof = false;
  const fixed = await fixRound(
    input,
    dir,
    ctx,
    session("FIX: DONE", async (cwd) => {
      sawProof = (await fs.readFile(path.join(cwd, CHECK), "utf8")) === proof;
      await fs.writeFile(path.join(cwd, "app.txt"), "better\n");
      const hooks = path.join(`${cwd}.main`, ".git", "hooks");
      await fs.mkdir(hooks, { recursive: true });
      await fs.writeFile(path.join(hooks, "pre-commit"), "exit 1\n", { mode: 0o755 });
    }),
  );
  assert(fixed.state === "fixed" && sawProof, "the session gets the proof and its change is kept");
  if (fixed.state !== "fixed") throw new Error(fixed.why);
  assert(
    git("diff", "--name-only", fixed.from, fixed.sha) === "app.txt",
    "the commit holds the change and not the check file",
  );
  git("merge-base", "--is-ancestor", head, fixed.sha);
  git("merge-base", "--is-ancestor", base, fixed.sha);
  assert(
    git("for-each-ref") === refsBefore,
    "the round leaves no branch in the caller's repository",
  );
  const second = await fixRound(input, dir, ctx, session("FIX: DONE", edit("again\n")));
  assert(second.state === "none", "a second round for the same evidence is refused");

  const none: ChildSeams = {
    spawn: async () => {
      throw new Error("no session may start");
    },
  };
  // Nobody looks for new faults after a fix: the proofs of the first round decide.
  const recheck = async (sha: string, from: string, ancestor = sha) => {
    const merged = await makeMergedTree({ ...input, head: sha });
    if (merged.tree === undefined) throw new Error(merged.fact.why);
    const evidenceDir = path.join(root, `recheck-${sha.slice(0, 8)}`);
    const prior = { ...priorRound(dir), from, sha: ancestor };
    try {
      return await provenReview(
        { ...input, head: sha, prior, evidenceDir },
        merged.tree,
        ctx,
        none,
      );
    } finally {
      closeScratchTree(merged.tree);
    }
  };
  const good = await recheck(fixed.sha, fixed.from);
  assert(good.state === "ok", `a fix that turns the proof green passes, unread (${good.why})`);
  const runs = await fs.readdir(path.join(root, `recheck-${fixed.sha.slice(0, 8)}`));
  assert(
    runs.filter((name) => name.startsWith("review-check-0-head-")).length === 3,
    "an earlier proof has to pass three times, not once",
  );
  const recorded = JSON.parse(await fs.readFile(path.join(dir, "result.json"), "utf8"));
  const again = async (state: string, corrected: boolean) => {
    const facts = [
      ...recorded.facts,
      { name: "run", state, detail: { script: "r.sh", corrected } },
    ];
    await fs.writeFile(path.join(dir, "result.json"), JSON.stringify({ facts }));
    return priorRound(dir).run?.text;
  };
  await fs.writeFile(path.join(dir, "run-script.sh"), "first\n");
  await fs.writeFile(path.join(dir, "run-script-corrected.sh"), "corrected\n");
  assert((await again("ok", false)) === "first\n", "the script that passed runs again");
  assert((await again("ok", true)) === "corrected\n", "its corrected version, if there was one");
  assert((await again("failed", false)) === undefined, "a red run gets a new script");
  await fs.writeFile(path.join(dir, "result.json"), JSON.stringify(recorded));
  const still = await recheck(head, base);
  assert(still.state === "failed", "a proof that is still red blocks again");
  git("checkout", "-q", "--detach", fixed.sha);
  await fs.writeFile(path.join(repo, "more.txt"), "unread\n");
  git("add", "more.txt");
  git("commit", "-qm", "on top");
  const onTop = await recheck(git("rev-parse", "HEAD"), fixed.from, fixed.sha);
  assert(onTop.state === "unavailable", "a commit on top of the fix is not let through unread");
  const other = await recheck(head, base, fixed.sha);
  assert(other.state === "unavailable", "a head without the recorded fix is not re-checked");
  git("checkout", "-q", "--detach", head);
  git("rm", "-q", "app.txt");
  await fs.writeFile(path.join(repo, "app.txt.moved"), "bad\n");
  git("add", ".");
  git("commit", "-qm", "moved");
  const priorBytes = Buffer.from("cat app.txt || exit 2\n");
  const moved = await makeMergedTree({ ...input, head: git("rev-parse", "HEAD") });
  if (moved.tree === undefined) throw new Error(moved.fact.why);
  const finding = priorRound(dir).findings[0]?.finding;
  if (finding === undefined) throw new Error("no recorded finding");
  const broken = await provenReview(
    {
      ...input,
      prior: { from: head, sha: moved.tree.headSha, findings: [{ finding, bytes: priorBytes }] },
    },
    moved.tree,
    ctx,
    none,
  );
  closeScratchTree(moved.tree);
  assert(broken.state === "failed", "an earlier proof that no longer runs does not count as fixed");

  const foreign = await fixRound(input, await evidence("other", { headSha: base }), ctx, none);
  assert(foreign.state === "none", "evidence of another head is refused");
  const unread = await evidence("unread", { state: "unavailable" });
  await fs.copyFile(path.join(dir, "fix.json"), path.join(unread, "fix.json"));
  let refused = "";
  try {
    priorRound(unread);
  } catch (err) {
    refused = String(err);
  }
  assert(refused.includes("never finished"), "a fix without a finished first review is refused");
  const half = await evidence("half", { secondLook: "failed" });
  await fs.copyFile(path.join(dir, "fix.json"), path.join(half, "fix.json"));
  let halfRefused = "";
  try {
    priorRound(half);
  } catch (err) {
    halfRefused = String(err);
  }
  assert(halfRefused.includes("never finished"), "nor one whose second look gave no answer");
  const wrong = await evidence("ticket", { ticketWrong: "it asks for the opposite" });
  const back = await fixRound(
    input,
    wrong,
    ctx,
    session("FIX: NONE | it needs a decision", async () => undefined),
  );
  assert(
    back.state === "ticket" &&
      back.why === "it asks for the opposite Not fixed: it needs a decision",
    "a fault nobody can fix under a doubted ticket goes back with both reasons",
  );
  const doubted = await evidence("doubted", { ticketWrong: "it names an old file" });
  const despite = await fixRound(input, doubted, ctx, session("FIX: DONE", edit("good again\n")));
  assert(
    despite.state === "fixed",
    "a doubt about the ticket alone keeps no fault from being fixed",
  );
  const silent = await fixRound(
    input,
    await evidence("silent"),
    ctx,
    session("All checks pass.", edit("good once more\n"), "FIX: DONE"),
  );
  assert(silent.state === "fixed", "a session that left out its last line is asked for it once");
  for (const [name, reply, work] of [
    ["declined", "FIX: NONE | right as it is", edit("x\n")],
    ["unchanged", "FIX: DONE", async () => undefined],
    ["went on", "FIX: DONE\nWait, there is more to do", edit("half\n")],
    ["unfinished", "I changed it and will now", edit("half\n")],
    ["link", "FIX: DONE", (cwd: string) => fs.symlink("/etc", path.join(cwd, "out"))],
  ] as const) {
    const r = await fixRound(input, await evidence(name), ctx, session(reply, work));
    assert(r.state === "none", `${name}: no commit (${"why" in r ? r.why : r.sha})`);
  }
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
process.exit(exit);
