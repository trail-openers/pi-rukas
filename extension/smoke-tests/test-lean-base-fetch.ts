#!/usr/bin/env bun
/**
 * The lean base is the FETCHED remote default branch, never the clone's own ref.
 *
 * A lean cycle used to take `baseSha` from whatever remote-tracking ref the clone last saw. Started after a
 * landing, while the root checkout sat behind, it pinned a stale commit: the developer re-implemented modules
 * the landing had already added and the PR came out conflicting. The resolution now fetches the detected
 * default branch before it reads anything, so the only shape that can answer is a commit the remote holds
 * now. These rows own that promise:
 *
 *   (q) a clone one commit BEHIND its origin seeds the REMOTE tip, records `baseRef` on the new run, and
 *       leaves the root's `refs/heads/main`, HEAD, index and porcelain status byte-identical — so a
 *       fast-forward that also "fixed" the staleness cannot pass;
 *   (r) the launch line names the base sha and the ref it came from (through `baseSummary`, the same helper
 *       `summarize()` prints);
 *   (s) a fetch that cannot be completed marks the seed `infra` and the run hands back at exit 10 with a
 *       named cause, with `decline` never running and no develop or direct dispatch — a stale base is the
 *       failure being fixed, so the run stops rather than resolving off the local ref;
 *   (t) `origin/<default>` wins over a bare local branch of the same name;
 *   (u) the fetch is issued through `runNetGit`, the fetch code carries no timeout knob of its own, and a
 *       RESUMED run keeps the base and ref its first round pinned;
 *   (v) a record written before `baseRef` existed still loads and resumes;
 *   (w) a remote whose default branch does not exist keeps the unmarked refusal route at exit 11.
 *
 * Everything is offline: `origin` is a local bare repo, the behind-commit is pushed to it from a scratch
 * worktree (see `behind` in the fixtures), and the failing fetch is STAGED through the fixture's `git`
 * stand-in rather than attempted over a network.
 */

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handlersFor, leanSeed, summarize } from "../src/lean/command.ts";
import { runLean } from "../src/lean/engine.ts";
import { baseSummary } from "../src/lean/seed-base.ts";
import { loadRun, saveRun } from "../src/lean/state-store.ts";
import { type LeanRun, createRun } from "../src/lean/state.ts";
import { countingGitDir } from "./lib/counting-git.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { makeAssert, tempDir } from "./lib/lean-engine-fixtures.ts";
import {
  BODY,
  MAINLINE_FETCHED_REF,
  fakeGhDir,
  originRepo,
  withGh,
  withGitBin,
  withStubForge,
} from "./lib/lean-seed-fixtures.ts";

const { assert, failures } = makeAssert();

const SRC_LEAN = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/lean");

/** One git read of a repository the case names. The target is REQUIRED, so a fixture can never commit into
 * the checkout it happens to run from — this repo has been bitten by one that did. */
function git(repoRoot: string, args: string[], commit = false): string {
  if (repoRoot === "") throw new Error("git: a repository target is required");
  const r = spawnSync("git", ["-C", repoRoot, ...args], {
    encoding: "utf8",
    env: {
      ...gitTestEnv(),
      // The commit identity the fixture's own builder uses. `gitTestEnv` deliberately blanks HOME and the
      // global config, which is the isolation the suite exists for, and it also leaves git no identity — so
      // any row that commits supplies one, exactly as `lib/lean-seed-fixtures.ts` does.
      ...(commit
        ? {
            GIT_AUTHOR_NAME: "t",
            GIT_AUTHOR_EMAIL: "t@t",
            GIT_COMMITTER_NAME: "t",
            GIT_COMMITTER_EMAIL: "t@t",
          }
        : {}),
    },
  });
  if (r.status !== 0)
    throw new Error(`git -C ${repoRoot} ${args.join(" ")} failed: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

/** Everything a row compares across base resolution: the refs, the staged tree, and the operator's status. */
function rootState(repoRoot: string): string {
  return JSON.stringify([
    git(repoRoot, ["rev-parse", "refs/heads/main"]),
    git(repoRoot, ["rev-parse", "HEAD"]),
    // The index by its CONTENTS, not its file hash: `git status` refreshes stat data and rewrites the index
    // bytes without changing a single staged path, which is not the write this row forbids.
    git(repoRoot, ["ls-files", "-s", "--", "."]),
    git(repoRoot, ["status", "--porcelain"]),
  ]);
}

// ── (q) the base is the remote tip while the clone lags, and the clone is not written.
{
  const repo = originRepo({ behind: 1 });
  try {
    const before = rootState(repo.repoRoot);
    assert(
      repo.tip !== repo.remoteTip,
      `the fixture made the clone stale (tip ${repo.tip}, remote ${repo.remoteTip})`,
    );
    // The clone's stale `origin/main` is not re-read here: `git fetch` would refresh it and the read would
    // answer about the post-fetch world. `behind` asks the BARE repo what it holds (see the fixture), and the
    // row's own assertion is about the value the resolution returned — which cannot be the stale tip because
    // the two differ, as the fixture line above just proved.
    const seed = await leanSeed(repo.repoRoot);
    assert(
      seed.baseSha === repo.remoteTip,
      `the base is the fetched remote tip, not the stale local ref (got ${JSON.stringify(seed.baseSha)}, remote ${repo.remoteTip}, stale ${repo.tip})`,
    );
    assert(
      seed.baseRef === MAINLINE_FETCHED_REF,
      `the seed names the ref the base was read from (got ${JSON.stringify(seed.baseRef)})`,
    );
    assert(seed.infra !== true, `a successful fetch is not a fault (got ${JSON.stringify(seed)})`);
    // The root's refs, index and status are byte-identical: the cycle bases on the remote without moving the
    // checkout that is reading it.
    assert(
      rootState(repo.repoRoot) === before,
      `base resolution wrote nothing in the root (before ${before}, after ${rootState(repo.repoRoot)})`,
    );
  } finally {
    repo.dispose();
  }
}

// ── (r) the pair reaches the record through the production start path, and the launch line prints it.
{
  const repo = originRepo({ behind: 1 });
  try {
    const seed = await leanSeed(repo.repoRoot);
    const dir = tempDir();
    try {
      const handlers = handlersFor(dir.dir, 4220, {}, seed);
      const result = await withStubForge(fakeGhDir(BODY), () =>
        runLean({
          repoRoot: dir.dir,
          issue: 4220,
          handlers: { ...handlers, ready: async () => ({ kind: "ok" }) },
          seed: { version: seed.version, baseSha: seed.baseSha, baseRef: seed.baseRef },
          now: () => 4,
        }),
      );
      assert(
        result.run.baseSha === repo.remoteTip,
        `the record carries the fetched base (got ${JSON.stringify(result.run.baseSha)})`,
      );
      assert(
        result.run.baseRef === MAINLINE_FETCHED_REF,
        `a NEW run records the remote ref it came from (got ${JSON.stringify(result.run.baseRef)})`,
      );
      // The line the COMMAND prints, through the same `summarize` the verb prints: a row against
      // `baseSummary` alone would stay green while the printer dropped the pair.
      const line = summarize(
        { run: result.run, code: result.code, state: result.state },
        4220,
      );
      assert(
        line.includes(repo.remoteTip) && line.includes(MAINLINE_FETCHED_REF),
        `the launch line names the base sha and the remote ref (got ${JSON.stringify(line)})`,
      );
      assert(
        line.startsWith(`work-lean #4220: ${result.state} (exit ${result.code})`),
        `the launch line keeps the shape the verb already printed (got ${JSON.stringify(line)})`,
      );
    } finally {
      dir.cleanup();
    }
  } finally {
    repo.dispose();
  }
}

// ── (s) a fetch that cannot be completed is a named STOP, not a local-ref fallback.
{
  const repo = originRepo({ behind: 1, fakeGit: "<fetch-fail>" });
  try {
    const seed = await withGitBin(repo, () => leanSeed(repo.repoRoot));
    assert(
      seed.baseSha === "" && seed.infra === true,
      `a refused fetch seeds no base and marks the seed infra (got ${JSON.stringify(seed)})`,
    );
    assert(
      (seed.why ?? "").includes("could not fetch"),
      `the seed's cause names the fetch as the fault (got ${JSON.stringify(seed.why)})`,
    );
    const dir = tempDir();
    try {
      let declineRan = 0;
      const dispatched: string[] = [];
      // The stop the row is about happens INSIDE `ready` — the command threads the seed's fault through
      // `handlersFor`'s `seedInfra`, and `readyOutcome` then throws rather than refusing. So the row installs
      // no `ready` of its own (a stub would replace the very throw being asserted) and hands `ready` an empty
      // base, exactly as a refused seed leaves the record. `direct`/`develop` are spies: the machine reaches
      // them only by an `ok` verdict, so a dispatch from either is the bug this row exists to catch.
      const handlers = {
        ...handlersFor(dir.dir, 4221, { seedWhy: seed.why, seedInfra: true }, seed),
        direct: async () => {
          dispatched.push("direct");
          return { kind: "delivered" } as const;
        },
        develop: async () => {
          dispatched.push("develop");
          return { kind: "delivered" } as const;
        },
        decline: async () => {
          declineRan++;
          return { kind: "done" } as const;
        },
      };
      const result = await withStubForge(fakeGhDir(BODY), () =>
        runLean({
          repoRoot: dir.dir,
          issue: 4221,
          handlers,
          seed: { version: seed.version, baseSha: "" },
          now: () => 5,
        }),
      );
      assert(
        result.state === "handed-back" && result.code === 10,
        `a refused fetch hands the run back at exit 10 (got ${result.state} exit ${result.code})`,
      );
      assert(declineRan === 0, `nothing is posted for a fetch fault (decline ran ${declineRan}×)`);
      assert(
        dispatched.length === 0,
        `no develop or direct dispatch ran (dispatched ${JSON.stringify(dispatched)})`,
      );
      const reason = result.run.result?.reason ?? "";
      assert(
        reason.includes("could not fetch"),
        `the handback names the fetch as the cause (got ${JSON.stringify(reason)})`,
      );
      assert(
        !reason.includes(repo.tip),
        `the handback does not quietly report the stale local tip as the base (got ${JSON.stringify(reason)})`,
      );
    } finally {
      dir.cleanup();
    }
  } finally {
    repo.dispose();
  }
}

// ── (t) `origin/<default>` wins over a bare local branch of the same name.
{
  const repo = originRepo({ behind: 1 });
  try {
    // A LOCAL commit on main that the remote does not hold, so the bare branch and the fetched ref genuinely
    // disagree and the winner is observable. Built in a scratch worktree so the clone's tracked tree, index
    // and status stay exactly as the fixture left them.
    const work = path.join(path.dirname(repo.repoRoot), "lean-seed-local-ahead");
    git(repo.repoRoot, ["worktree", "add", "--detach", work, repo.tip]);
    writeFileSync(path.join(work, "local.txt"), "local\n", "utf8");
    git(work, ["add", "-A"]);
    git(work, ["commit", "-q", "-m", "local only"], true);
    const localOnly = git(work, ["rev-parse", "HEAD"]);
    git(repo.repoRoot, ["update-ref", "refs/heads/main", localOnly]);
    git(repo.repoRoot, ["worktree", "remove", "--force", work]);
    assert(
      git(repo.repoRoot, ["rev-parse", "main"]) === localOnly,
      `the fixture made a bare local main the remote does not hold (got ${git(repo.repoRoot, ["rev-parse", "main"])})`,
    );
    const seed = await leanSeed(repo.repoRoot);
    assert(
      seed.baseSha === repo.remoteTip && seed.baseRef === MAINLINE_FETCHED_REF,
      `the fetched ${MAINLINE_FETCHED_REF} beats the bare local branch of the same name (base ${JSON.stringify(seed.baseSha)}, ref ${JSON.stringify(seed.baseRef)}; local ${localOnly}, remote ${repo.remoteTip})`,
    );
  } finally {
    repo.dispose();
  }
}

// ── (u) the fetch rides the network wrapper, and a resumed run keeps its base.
{
  const repo = originRepo({ behind: 1 });
  try {
    const first = await leanSeed(repo.repoRoot);
    assert(first.baseSha === repo.remoteTip, `the first seed fetched (got ${first.baseSha})`);
    // The fetch and the branch probe are issued through the wrapper, never a bare executor. The enumeration
    // gate (`test-driver-network-git-env.ts`) is what makes a bare `git fetch` fail the build outright; this
    // row pins the two things that gate cannot see: the file routes EVERY network read it makes, and it did
    // not mint a timeout knob of its own to dodge the wrapper's bound.
    const src = readFileSync(path.join(SRC_LEAN, "base-fetch.ts"), "utf8");
    const netReads = (src.match(/\b(fetch|ls-remote)\b/g) ?? []).length;
    assert(
      /runNetGit\(/.test(src) && netReads > 0,
      "the lean fetch module uses runNetGit",
    );
    assert(
      !/exec\w*\(\s*["']git["']\s*,\s*\{[^}]*argv:\s*\[\s*["'](fetch|ls-remote)["']/.test(src) &&
        !/exec\w*\(\s*["']git (fetch|ls-remote)/.test(src),
      "the lean fetch issues no bare network git",
    );
    assert(
      !/PI_ENSEMBLE_[A-Z_]*FETCH[A-Z_]*|FETCH[A-Z_]*TIMEOUT/.test(src),
      "the fetch adds no timeout knob of its own",
    );

    // A RESUMED run asks the remote NOTHING FURTHER. The base is a run-start fact, so a resume that re-fetched
    // would both pay for a network call the run does not need and let a remote that moved mid-cycle change what
    // the run builds on. The counter is real git behind a logging PATH entry, so the assertion is about calls
    // the code issued, not about a stub that was asked nicely.
    const dir = tempDir();
    const counter = countingGitDir();
    try {
      saveRun(
        dir.dir,
        createRun({
          issue: 4222,
          version: "1",
          models: {},
          baseSha: first.baseSha,
          baseRef: first.baseRef,
          branch: "feature/issue-4222",
        }),
      );
      const loaded = loadRun(dir.dir, 4222);
      assert(
        loaded?.baseSha === first.baseSha && loaded?.baseRef === first.baseRef,
        `a resumed run keeps the base and ref its first round pinned (got ${JSON.stringify([loaded?.baseSha, loaded?.baseRef])}, expected ${first.baseSha}/${first.baseRef})`,
      );
      const handlers = handlersFor(dir.dir, 4222, {}, { version: "1", baseSha: first.baseSha });
      const before = counter.calls().length;
      const result = await withStubForge(fakeGhDir(BODY), () =>
        withGh(counter.binDir, () =>
          runLean({
            repoRoot: dir.dir,
            issue: 4222,
            handlers: { ...handlers, ready: async () => ({ kind: "ok" }) },
            // A fresh seed beside an existing record: the run must keep what it recorded, not this.
            seed: { version: "2", baseSha: "f".repeat(40), baseRef: "origin/other" },
            now: () => 7,
          }),
        ),
      );
      assert(
        result.run.baseSha === first.baseSha && result.run.baseRef === first.baseRef,
        `a drive of the resumed record kept its pinned base (got ${JSON.stringify([result.run.baseSha, result.run.baseRef])})`,
      );
      const after = counter.calls();
      assert(
        after.length === before,
        `a resumed run issued no network git (new calls: ${JSON.stringify(after.slice(before))})`,
      );
    } finally {
      counter.dispose();
      dir.cleanup();
    }
  } finally {
    repo.dispose();
  }
}

// ── (v) a record written before the ref was recorded still loads and resumes.
{
  const dir = tempDir();
  try {
    const base = "0123456789abcdef0123456789abcdef01234567";
    const run = createRun({
      issue: 4223,
      version: "1",
      models: {},
      baseSha: base,
      baseRef: MAINLINE_FETCHED_REF,
      branch: "feature/issue-4223",
    });
    // The bytes an OLD build wrote: no `baseRef` key at all.
    const old = JSON.parse(JSON.stringify(run)) as Record<string, unknown>;
    delete old.baseRef;
    saveRun(dir.dir, old as unknown as LeanRun);
    const loaded = loadRun(dir.dir, 4223);
    assert(loaded !== undefined, "an old record without baseRef still loads");
    assert(
      loaded?.baseSha === base,
      `the sha the old record carried still carries the run (got ${JSON.stringify(loaded?.baseSha)})`,
    );
    assert(
      loaded?.baseRef === undefined,
      `an absent ref reads as unknown rather than a refusal (got ${JSON.stringify(loaded?.baseRef)})`,
    );
    // And the launch line says so plainly instead of printing an empty ref.
    const line = baseSummary(loaded ?? { baseSha: "" });
    assert(
      line.includes(base) && !line.includes("undefined") && line.includes("not recorded"),
      `the launch line discloses an unrecorded ref (got ${JSON.stringify(line)})`,
    );
  } finally {
    dir.cleanup();
  }
}

// ── (w) a remote whose default branch does not exist stays the unmarked refusal (exit 11).
{
  // The fetch is refused AND `ls-remote` answers that the branch is simply not there: that is an ordinary
  // "this repository has no such branch", which the operator can act on, not a machine fault. Collapsing it
  // into the infra route would hand back a run whose issue was never startable and post nothing.
  const repo = originRepo({ fakeGit: "!" + MAINLINE_FETCHED_REF + "=" });
  try {
    const seed = await withGitBin(repo, () => leanSeed(repo.repoRoot));
    assert(
      seed.infra !== true,
      `a remote with no such branch is not marked a fault (got ${JSON.stringify(seed)})`,
    );
    const dir = tempDir();
    try {
      let declineRan = 0;
      const handlers = handlersFor(dir.dir, 4224, {}, seed);
      const result = await withStubForge(fakeGhDir(BODY), () =>
        runLean({
          repoRoot: dir.dir,
          issue: 4224,
          handlers: {
            ...handlers,
            decline: async () => {
              declineRan++;
              return { kind: "done" };
            },
          },
          seed: { version: seed.version, baseSha: seed.baseSha },
          now: () => 8,
        }),
      );
      assert(
        result.state === "not-ready" && result.code === 11,
        `a missing remote default branch still ends not-ready at exit 11 (got ${result.state} exit ${result.code}, seed ${JSON.stringify(seed)})`,
      );
      assert(
        declineRan === 1,
        `the refusal is still reported on the issue (decline ran ${declineRan}×)`,
      );
    } finally {
      dir.cleanup();
    }
  } finally {
    repo.dispose();
  }
}

process.exit(failures());
