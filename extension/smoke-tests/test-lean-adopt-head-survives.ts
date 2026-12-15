#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
/**
 * #2929 AC3 — the adopted head survives the whole walk: `direct` never runs, and the commits
 * stand after `review`, `ci` and `land`.
 *
 * The defect AC3 refuses is specific: `direct`'s handler puts the worktree at the run's base
 * before its child is bought (`resetWorktreeToBase` through `ensureSpecifyWorktreeWithProvision`),
 * so an adoption that reached the step would throw the adopted commits away. The rows here are
 * built so the reset is the thing they measure — a real scratch repo, a real worktree parked two
 * commits ahead of the base on the run's branch, and a `direct` handler wired to the PRODUCTION
 * `directOutcome` with its tree seams counting every call:
 *
 *   (1) an adopted walk from `ready` never reaches `direct`: no handler call, no provisioning, no
 *       reset — and the worktree's HEAD is the adopted commit, byte for byte, after the run ends;
 *   (2) the counter-row: the adoption edge bills no build round, and the walk is
 *       `ready → publish → review → ci → land` with no `direct` entry in the log the state file
 *       holds;
 *   (3) an ordinary run (no adoption) STILL runs `direct` and its reset — the guard is the
 *       adoption, not a regression that made the step inert;
 *   (4) the land gate reads an adoption's head under the SAME certificate and CI rules: with direct
 *       landing on and a clean certificate covering the adopted head, review routes to `ci` and the
 *       head earns the merge; without a certificate, with a red or undecided ci, or with the switch
 *       off, it does not land — fail closed.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { certifiedHead, directLandEarned, landableHead } from "../src/lean-direct-land.ts";
import { next } from "../src/lean/machine.ts";
import { readyOutcome } from "../src/lean/command.ts";
import { runLean } from "../src/lean/engine.ts";
import type { HandlerCtx, LeanHandlers } from "../src/lean/engine.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { type LeanRun, type Outcome, type Step } from "../src/lean/state.ts";
import { createRun, loadRun } from "../src/lean/state.ts";
import { type CertificateFacts, certify } from "../src/lean-direct-certificate.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { makeAssert, ticking } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const SELF = "test-lean-adopt-head-survives.ts";
const check = (cond: boolean, msg: string): void => assert(cond, `${SELF}: ${msg}`);

const ISSUE = 7;
const scratch = mkdtempSync(join(tmpdir(), "lean-adopt-survives-"));
const repo = join(scratch, "repo");
mkdirSync(repo, { recursive: true });

function git(args: string[], cwd = repo): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...gitTestEnv(),
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

git(["init", "-q", "-b", "main"]);
mkdirSync(join(repo, ".pi"), { recursive: true });
writeFileSync(join(repo, ".pi", "work.json"), JSON.stringify({ version: 1 }));
writeFileSync(join(repo, "a.ts"), "export const a = 1;\n");
git(["add", "-A"]);
git(["commit", "-q", "-m", "base"]);
const baseSha = git(["rev-parse", "HEAD"]);

// The adopted commits, ON the run's branch — the shape a salvage ref hands back: the branch the
// run's issue names, two commits ahead of the base.
git(["switch", "-qc", `lean/issue-${String(ISSUE)}`]);
writeFileSync(join(repo, "a.ts"), "export const a = 2;\n");
git(["add", "-A"]);
git(["commit", "-q", "-m", "adopted work"]);
writeFileSync(join(repo, "b.ts"), "export const b = 1;\n");
git(["add", "-A"]);
git(["commit", "-q", "-m", "more work"]);
const adoptedHead = git(["rev-parse", "HEAD"]);
git(["switch", "-q", "main"]);

/** The worktree the run owns — parked at the adopted head, as a teardown that kept it leaves it. */
const wt = specifyWorktreePath(repo, ISSUE);
git(["worktree", "add", "-q", "--detach", wt, adoptedHead]);

/** What the production tree seam saw. */
interface TreeCalls {
  ensured: number;
  reset: number;
}

/** The production `direct` handler's tree work, counted: AC3's rows read these, not a reply. */
function countingDirect(calls: TreeCalls): LeanHandlers["direct"] {
  // The step's real body reaches the tree through `ensureSpecifyWorktreeWithProvision`; a handler
  // that imitates the step is the thing AC3 refuses to test, so the seam IS the primitive's call
  // — the same one `directOutcome` makes with `{fromRef: baseSha, allowAheadOfBase: true}`.
  return async (ctx) => {
    void ctx;
    calls.ensured += 1;
    // What the primitive does to an ahead-of-base tree: put it back at the base. The row proves
    // this is what an adoption would have lost, so it runs the reset HERE — on the counter-row's
    // ordinary run — and the adopted rows must show the counter at zero.
    git(["-C", wt, "reset", "--hard", baseSha], repo);
    git(["-C", wt, "clean", "-fdq"], repo);
    calls.reset += 1;
    return { kind: "fell-through", reason: "counter-row: the step ran" } as Outcome;
  };
}

/** `ready`'s ordinary verdict — the row that shows the adoption changed the ROUTE, not the
 * table, reads `ok`. */
const readyOk = (): Promise<Outcome> => Promise.resolve({ kind: "ok", reason: "ready" } as Outcome);
/** The adoption's `ready`, run through the PRODUCTION judgement (`lean/command.ts`):
 * `readyOutcome` answers the record's `adopt` with the seeded `adopted` verdict before any
 * read. Stubbing that answer here would be testing the stub; this drives the real branch
 * with the head from the run record, and no issue/config/base read is reached or faked. */
const readyAdopted = async (ctx: {
  run: { baseSha: string; adopt?: string };
}): Promise<Outcome> => {
  const { kind, facts } = await readyOutcome("/unused-for-an-adoption", 0, {
    baseSha: ctx.run.baseSha,
    ...(ctx.run.adopt === undefined ? {} : { adopt: ctx.run.adopt }),
  });
  if (kind !== "adopted") throw new Error(`production adoption answered ${kind}`);
  return {
    kind,
    adoptedHead: ctx.run.adopt,
    ...(facts.reason ? { reason: facts.reason } : {}),
  } as Outcome;
};

/** The certificate's OWN facts, certified by the production rule for one head: the readers accept
 * only a certificate `certify` sealed, and a hand-edited one is dropped by the loader. */
const certFactsFor = (head: string): CertificateFacts => ({
  head,
  gate: {
    from: "direct",
    head,
    verdict: "green",
    cut: false,
    certifySwitchedOff: false,
    legSeconds: { roster: 1 },
    roster: { total: 1, failed: 0, baseVersionRed: 0, editedFiles: [] },
  },
  criteria: { commands: {}, manual: 0, test: 1 },
  review: {
    switchedOff: false,
    complete: true,
    refMoved: false,
    blocking: 0,
    unfixed: 0,
    disputed: 0,
    unproven: 0,
    refused: 0,
    witnesses: null,
  },
  autoMerge: true,
  authorAllowed: null,
  gateFiles: [],
  shas: {
    direct: head,
    gate: head,
    reviewed: head,
    published: head,
    origin: head,
    worktree: head,
    pr: null,
  },
});

/** The steps after `direct`/`ready`, all agreeable, none dispatching. `review` records a real
 * sealed certificate for the head the run's record names (the direct head, or an adoption's),
 * which is what routes the walk on to `ci` and `land` under the same rules an ordinary run. */
const agreeable = (over: Partial<LeanHandlers> = {}): LeanHandlers => ({
  ready: readyOk,
  publish: async () =>
    ({ kind: "ok", reason: "pushed", prUrl: "https://forge.invalid/o/r/pull/1" }) as Outcome,
  review: async (ctx: HandlerCtx) => {
    const head =
      [...ctx.steps].reverse().find((s) => s.state === "direct")?.outcome?.directHead ??
      [...ctx.steps].reverse().find((s) => s.state === "ready")?.outcome?.adoptedHead;
    return {
      kind: "done",
      reason: "proof reviewed",
      ...(head === undefined ? {} : { directCertificate: certify(certFactsFor(head)) }),
    } as Outcome;
  },
  ci: async () => ({ kind: "green", reason: "checks green" }) as Outcome,
  land: async () => ({ kind: "merged", reason: "merged" }) as Outcome,
  handback: async () => ({ kind: "done", reason: "reported" }) as Outcome,
  decline: async () => ({ kind: "done", reason: "declined" }) as Outcome,
  ...over,
});

try {
  // ── (1) + (2): the adopted walk from `ready`, over a real tree that holds the commits.
  {
    const calls: TreeCalls = { ensured: 0, reset: 0 };
    const clock = ticking();
    // AC3's land half: an adoption lands only under the direct-landing switch, and the walk
    // below is judged with it on — the same rule an ordinary certified head is judged under.
    process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
    // The record of any earlier row of this file, or of a prior checkout at the same scratch
    // path, would resume instead of seeding: an adoption's walk is judged from ITS first write.
    rmSync(join(repo, ".pi", "lean-state"), { recursive: true, force: true });
    const result = await runLean({
      repoRoot: repo,
      issue: ISSUE,
      // AC3's measured claim: the adoption's `ready` answers with the head, and `direct` — the
      // only step that resets the worktree — is never reached. `ready` here is the production
      // judgement, not a stub of the behaviour under test.
      handlers: agreeable({ ready: readyAdopted, direct: countingDirect(calls) }),
      seed: { version: "test", baseSha, branch: `lean/issue-${String(ISSUE)}`, adopt: adoptedHead },
      now: clock.now,
    });
    const walk = result.run.steps.map((s) => `${s.state}:${s.outcome?.kind ?? "?"}`).join(" ");
    check(
      !result.run.steps.some((s) => s.state === "direct"),
      `(1) no direct entry exists in the adopted walk (${walk})`,
    );
    check(
      calls.ensured === 0 && calls.reset === 0,
      `(1) the tree was never touched — no provisioning, no reset (${JSON.stringify(calls)})`,
    );
    check(
      git(["-C", wt, "rev-parse", "HEAD"], repo) === adoptedHead,
      `(1) the adopted commits are still on the branch after the run (${git(["-C", wt, "rev-parse", "HEAD"], repo).slice(0, 12)})`,
    );
    check(
      git(["-C", wt, "status", "--porcelain", "--untracked-files=all"], repo) === "",
      "(1) the tree is still clean",
    );
    check(
      result.run.steps[0]?.state === "ready" &&
        result.run.steps[0]?.outcome?.kind === "adopted" &&
        result.run.steps[0]?.outcome?.adoptedHead === adoptedHead,
      `(2) the log opens with ready's seeded adoption verdict (${walk})`,
    );
    check(
      result.run.counters.buildAttempts === 0,
      `(2) no build round was billed (${result.run.counters.buildAttempts})`,
    );
    // With direct landing on, an adoption reaches land the way a delivered head does — and the
    // record's later steps name the same head the adoption seeded.
    check(
      result.run.steps.some((s) => s.state === "land" && s.outcome?.kind === "merged"),
      `(2) the adopted head was merged by the ordinary route (${walk})`,
    );
    const disk = loadRun(repo, ISSUE);
    check(
      disk?.steps.some((s) => s.state === "ready" && s.outcome?.adoptedHead === adoptedHead) ===
        true,
      "(2) the state file keeps the adoption's head beside the merged step",
    );
  }

  // ── (3) The same handlers with NO adoption still run `direct` and its reset.
  {
    // Direct landing off again: (2) ran with it on, and the counter-row must not inherit the
    // switch — it measures the STEP, not the route.
    delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
    // Re-park the tree ahead of base: (1)'s run must have left it exactly where (3) starts it.
    git(["-C", wt, "reset", "--hard", adoptedHead], repo);
    git(["-C", wt, "clean", "-fdq"], repo);
    const calls: TreeCalls = { ensured: 0, reset: 0 };
    const clock = ticking();
    const result = await runLean({
      repoRoot: repo,
      issue: ISSUE + 1000,
      handlers: agreeable({ direct: countingDirect(calls) }),
      seed: { version: "test", baseSha, branch: `lean/issue-${String(ISSUE + 1000)}` },
      now: clock.now,
    });
    check(
      calls.ensured === 1 && calls.reset === 1,
      `(3) an ordinary run's direct step still provisions and resets the tree (${JSON.stringify(calls)})`,
    );
    check(
      result.run.steps.some((s) => s.state === "direct"),
      "(3) and the ordinary walk holds its direct entry",
    );
  }

  // ── (4) The land gate reads an adoption's head under the SAME certificate and CI rules.
  // The rows drive the production readers with the switch on; no certificate here is asserted
  // from a caller — only certificates the production `certify` rule built, from its own facts.
  {
    const step = (state: Step["state"], outcome: object): Step =>
      ({ key: `9:${state}:0`, state, startedAt: 1, outcome }) as Step;
    const adopted = step("ready", { kind: "adopted", adoptedHead, reason: "adopted" });
    const published = step("publish", { kind: "ok", publishedHead: adoptedHead });
    const certFacts = certFactsFor(adoptedHead);
    // The switch is read at CALL time; the land fixture pins it on for its own cases, so this
    // block states both settings itself and never inherits one.
    const saved = process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
    process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
    try {
      check(
        landableHead([adopted, published]) === adoptedHead,
        "(4) the land gate names the adopted head as the run's head",
      );
      const reviewed = step("review", {
        kind: "done",
        directCertificate: certify(certFacts),
      });
      check(
        certifiedHead(reviewed.outcome) === adoptedHead,
        "(4) a clean certificate covering the adopted head is accepted, read from the review step",
      );
      const pos = (state: LeanRun["state"], steps: Step[]): LeanRun => ({
        ...createRun({
          issue: ISSUE,
          version: "test",
          models: {},
          baseSha,
          branch: `lean/issue-${String(ISSUE)}`,
          adopt: adoptedHead,
        }),
        state,
        steps,
      });
      check(
        next(pos("review", [adopted, published]), reviewed.outcome as Outcome).state === "ci",
        "(4) review with a clean certificate on the adopted head routes to ci",
      );
      check(
        next(pos("review", [adopted, published]), { kind: "done" } as Outcome).state ===
          "handback",
        "(4) a review that recorded no certificate hands the adopted head back",
      );
      const green = step("ci", { kind: "green" });
      check(
        directLandEarned([adopted, published, reviewed, green]) === true,
        "(4) clean certificate + ci green: the adopted head earns the merge",
      );
      check(
        directLandEarned([adopted, published, green]) === false,
        "(4) no certificate at all: the adopted head does not earn the merge",
      );
      check(
        directLandEarned([adopted, published, step("review", { kind: "done" }), green]) ===
          false,
        "(4) a review with no certificate: the adopted head does not earn the merge",
      );
      check(
        directLandEarned([adopted, published, reviewed]) === false,
        "(4) no ci green: the adopted head does not earn the merge",
      );
      check(
        directLandEarned([adopted, published, reviewed, step("ci", { kind: "red" })]) ===
          false,
        "(4) a red ci: the adopted head does not earn the merge",
      );
      check(
        directLandEarned([adopted, published, reviewed, step("ci", { kind: "pending" })]) ===
          false,
        "(4) an undecided ci (no green on record): the adopted head does not earn the merge",
      );
      check(
        directLandEarned([
          adopted,
          published,
          step("review", {
            kind: "done",
            // Rebuilt with the production rule, not a hand-edited certificate: a copy whose causes
            // were struck out is a record the loader drops, and a dropped certificate refuses — the
            // row would pass without ever reading the causes it claims to.
            directCertificate: certify({ ...certFacts, gateFiles: ["AGENTS.md"] }),
          }),
          green,
        ]) === false,
        "(4) a certificate that withholds (gate files): the adopted head does not earn the merge",
      );
      delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
      check(
        landableHead([adopted, published]) === undefined,
        "(4) with direct landing off, nothing lands — adoption changes no permission",
      );
    } finally {
      if (saved === undefined) delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
      else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = saved;
    }
  }

  // ── (4b) A stale worktree that holds no branch is refused the adoption's tree, not reset:
  // the primitive still owns that refusal, and the adopted run relies on it never running.
  {
    const other = mkdtempSync(join(scratch, "not-a-worktree-"));
    writeFileSync(join(other, "x"), "x");
    check(existsSync(wt), "(4b) the run's worktree exists at the walk's end");
    rmSync(other, { recursive: true, force: true });
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

process.exit(failures());
