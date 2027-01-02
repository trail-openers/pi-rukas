#!/usr/bin/env bun
/**
 * #2929 AC1/AC3/AC4/AC5 — the verb, the check, and the record, over real git.
 *
 * `work-lean <issue> --adopt <rev>` in process, through the production verb, the production
 * engine, the production handlers and the production machine, against a scratch repo whose
 * worktree holds real commits (lib/lean-adopt-fixture.ts):
 *
 *   (1) an adoption whose head descends from the run's base, touches no gate file, and sits in a
 *       clean tree RUNS: exit 10 (a handback, as a default-config direct run), the log holds
 *       `ready:adopted` and never a `direct` entry, the state file keeps the head, and the
 *       worktree's HEAD is still the adopted commit after the run — review, ci and land never
 *       moved or reset it;
 *   (2) AC4 — each refusal: a head that does not descend, a head that touches a gate file, a
 *       dirty tree, and an unresolvable rev. Each refuses at 40 before a step is written; none
 *       posts, none pushes, none resets;
 *   (3) AC5 — the head may be the stop-salvage reference a handoff names, kept in the object
 *       store by nothing else; the run accepts it and records the resolved oid;
 *   (4) the resume: a second start of the finished run answers from its own record and the head
 *       still stands; and `direct` never ran in either round. A start WITHOUT `--adopt` on an
 *       issue of its own runs the ordinary walk, whose log holds the `direct` entry;
 *   (5) the handback of a withheld adopted certificate prints the certificate's own cause.
 *
 * The adopt-then-land rows — the clean certificate, the merged head, and the two certificate
 * refusals — live in `test-lean-adopt-certify-land.ts`, each in its own child process: a run
 * that earns the merge is graded on its own record alone, never on an earlier row's.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isAdoptedRun } from "../src/lean-direct-review-switch.ts";
import { adoptCheckDeps } from "../src/lean/adopt.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import type { Step } from "../src/lean/state.ts";
import { adoptRig } from "./lib/lean-adopt-fixture.ts";
import { ROW_RUNNER_SCRIPT } from "./lib/lean-adopt-land.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const SELF = "test-headless-work-lean-adopt.ts";
const check = (cond: boolean, msg: string): void => assert(cond, `${SELF}: ${msg}`);

// ── (1) The accepted adoption: the walk skips direct, the head survives every later step.
{
  const rig = await adoptRig({ issue: 7, commits: ["src/retry.ts", "src/backoff.ts"] });
  try {
    const before = rig.wtHead();
    check(
      rig.commits.length === 2 && before === rig.adoptedHead,
      `(setup) the branch holds two real commits (${before.slice(0, 12)})`,
    );
    const r = await rig.verb(["7", "--adopt", rig.adoptedHead]);
    check(
      r.code === 10,
      `(1) the adopted run answers at its engine code (${r.code}; doc ${JSON.stringify(r.doc).slice(0, 200)}; stderr ${r.stderr.slice(0, 200)})`,
    );
    check(
      r.walk.startsWith("ready:adopted publish:"),
      `(1) the walk is ready:adopted then publish — no direct (${r.walk})`,
    );
    check(
      r.walk.includes(" review:done "),
      `(1) the adopted head is reviewed to the end, never an errored review (${r.walk}: ${r.run?.steps.find((s) => s.state === "review")?.outcome?.reason ?? ""})`,
    );
    check(!r.walk.includes("direct"), `(1) the step log never holds a direct entry (${r.walk})`);
    check(
      r.run?.steps.find((s) => s.state === "ready")?.outcome?.adoptedHead === rig.adoptedHead,
      `(1) the record names the adopted head (${JSON.stringify(r.run?.steps[0]?.outcome).slice(0, 160)})`,
    );
    check(
      before === rig.adoptedHead && rig.wtHead() === rig.adoptedHead,
      `(1) the adopted commits stand after the whole walk (${rig.wtHead().slice(0, 12)})`,
    );
    check(
      rig.revList(rig.adoptedHead).includes(rig.baseSha),
      "(1) and they still descend from the base",
    );
    check(
      // The plain stub records EVERY seat's kickoff; this row counts only a builder's. The proof
      // reviewer (which the walk does dispatch) always quotes the grammar's own last-line rule in
      // its prompt, and a builder's prompt never does — the one shape that tells the two seats apart.
      rig.prompts().filter((p) => !(JSON.parse(p).message ?? "").includes("last line")).length ===
        0,
      `(1) no builder child was dispatched for the adopted head (${rig.prompts().length})`,
    );
    const f = rig.forge.read();
    check(
      f.opened,
      `(1) the adopted head still goes up for review (${JSON.stringify(f.calls).slice(0, 200)})`,
    );
    // The host's line names the adoption, so a host reading one sentence knows what ran.
    check(
      r.said.includes("adopt"),
      `(1) the host is told the run adopted (${r.said.slice(0, 200)})`,
    );
  } finally {
    rig.dispose();
  }
}

// ── (2) AC4: each refusal fails closed, before a step, before a push, before a reset.
{
  // (2a) A head that does not descend: the side branch git's own reflog would call unrelated.
  const rig = await adoptRig({ issue: 7 });
  try {
    // An unrelated ROOT commit: no ancestry at all, not merely a branch that forked before base.
    const unrelated = spawnSync(
      "git",
      ["commit-tree", "-m", "unrelated root", "4b825dc642cb6eb9a6060a55b8b7e8b4c1c9d1d5"],
      {
        cwd: rig.repoRoot,
        encoding: "utf8",
      },
    ).stdout.trim();
    const r = await rig.verb(["7", "--adopt", unrelated]);
    check(
      r.code === 40 && r.walk === "",
      `(2a) a head off the base's history is refused at 40 with no step at all (${r.code} "${r.walk}")`,
    );
    check(
      rig.forge.read().calls.every((c) => !String(c).includes("merge")) && !rig.forge.read().opened,
      "(2a) nothing was pushed or merged",
    );
    check(rig.wtHead() === rig.adoptedHead, "(2a) the tree was not reset");
  } finally {
    rig.dispose();
  }

  // (2b) A head that touches a gate file.
  const gf = await adoptRig({ issue: 7, commits: [".github/workflows/ci.yml"], gateFile: true });
  try {
    const r = await gf.verb(["7", "--adopt", gf.adoptedHead]);
    check(
      r.code === 40 && r.walk === "",
      `(2b) a head that touches a gate file is refused at 40 (${r.code} "${r.walk}")`,
    );
    check(!gf.forge.read().opened, "(2b) and no PR opened over it");
  } finally {
    gf.dispose();
  }

  // (2c) A dirty tree — bytes no commit holds cannot ride a record that says they were adopted.
  const dr = await adoptRig({ issue: 7, dirty: "scratch.ts" });
  try {
    const r = await dr.verb(["7", "--adopt", dr.adoptedHead]);
    check(
      r.code === 40 && r.walk === "",
      `(2c) a dirty worktree is refused at 40 (${r.code} "${r.walk}")`,
    );
  } finally {
    dr.dispose();
  }

  // (2d) A removed worktree has no dirt to adopt. The entry check must not mistake git's
  // missing-cwd ENOENT for an unreadable tree.
  const gone = await adoptRig({ issue: 7 });
  try {
    spawnSync("git", ["worktree", "remove", "--force", gone.wt], {
      cwd: gone.repoRoot,
      encoding: "utf8",
    });
    const r = await gone.verb(["7", "--adopt", gone.adoptedHead]);
    check(
      r.code === 10 && r.walk.startsWith("ready:adopted"),
      `(2d) a removed worktree is clean and the adoption goes on (${r.code} "${r.walk}"; ${r.stderr.slice(0, 160)})`,
    );
    // A link that leads nowhere is not a removed worktree: what it points at may hold work.
    symlinkSync(join(gone.repoRoot, "not-mounted"), gone.wt);
    const linked = await adoptCheckDeps(gone.repoRoot, 7)
      .dirty()
      .catch(() => "refused");
    check(linked === "refused", `(2d) a worktree link that leads nowhere is refused ("${linked}")`);
  } finally {
    gone.dispose();
  }

  // (2e) An existing worktree git cannot read is still a refusal.
  const unreadable = await adoptRig({ issue: 7 });
  try {
    const savedPath = process.env.PATH;
    let missingBinary: unknown;
    process.env.PATH = join(unreadable.repoRoot, ".worktrees");
    try {
      await adoptCheckDeps(unreadable.repoRoot, 7).dirty();
    } catch (err) {
      missingBinary = err;
    } finally {
      process.env.PATH = savedPath;
    }
    check(
      (missingBinary as { code?: unknown } | undefined)?.code === "ENOENT",
      `(2e) an existing worktree with no git binary is still refused (${String(missingBinary)})`,
    );

    chmodSync(unreadable.wt, 0o000);
    const r = await unreadable.verb(["7", "--adopt", unreadable.adoptedHead]);
    check(
      r.code === 40 && r.walk === "",
      `(2f) an unreadable existing worktree is refused (${r.code} "${r.walk}")`,
    );
  } finally {
    chmodSync(unreadable.wt, 0o700);
    unreadable.dispose();
  }

  // (2g) A rev the clone cannot resolve: no adoption, no record, 40.
  const un = await adoptRig({ issue: 7 });
  try {
    const r = await un.verb(["7", "--adopt", "no-such-branch-or-sha"]);
    check(
      r.code === 40 && r.walk === "",
      `(2g) an unresolvable rev is refused at 40 with nothing written (${r.code} "${r.walk}")`,
    );
    check(
      !r.stderr.includes("Traceback") && r.stderr.length < 4000,
      `(2g) the refusal is words, not a crash (${r.stderr.slice(0, 160)})`,
    );
  } finally {
    un.dispose();
  }
}

// ── (3) AC5: the stop-salvage reference is an accepted adoption input.
{
  const rig = await adoptRig({ issue: 7 });
  try {
    // A stop-salvage ref at the head no branch holds once the branch is dropped.
    const head = rig.commits.at(-1) as string;
    spawnSync("git", ["branch", "-D", "lean/issue-7"], { cwd: rig.repoRoot, encoding: "utf8" });
    const ref = `refs/pi-rukas/stop-salvage/issue-7/lean-7/${head}`;
    spawnSync("git", ["update-ref", ref, head], { cwd: rig.repoRoot, encoding: "utf8" });
    const r = await rig.verb(["7", "--adopt", ref]);
    check(
      r.code === 10 && r.walk.startsWith("ready:adopted"),
      `(3) the ref the handoff names is adopted (${r.code} ${r.walk})`,
    );
    check(
      r.run?.steps.find((s) => s.state === "ready")?.outcome?.adoptedHead === head,
      `(3) the record keeps the RESOLVED oid, not the ref (${String(r.run?.steps.find((s) => s.state === "ready")?.outcome?.adoptedHead)})`,
    );
  } finally {
    rig.dispose();
  }
}

// ── (4) The record: a finished adoption replays from its own log, and no start runs `direct`.
{
  // The rig carries the gate's config at the base and a runner in its bin: an ordinary start on
  // its own issue must get PAST the setup refusal to reach `direct`, and the seat that answers
  // every seat below writes nothing — the adopted rows read the commits off the disk, and a
  // builder that kept nothing falls through after the step ran, which is still the `direct` entry
  // this row asserts.
  const rig = await adoptRig({
    issue: 7,
    workJson: JSON.stringify({
      version: 1,
      verify: {
        full: "lean-row-runner {report} {dir}",
        roster: "lean-row-runner {report} {dir}",
        test: "lean-row-runner {file}",
        testDir: "tests",
        testGlob: "test_*.py",
      },
    }),
    baseFiles: { "tests/test_base.py": "def test_base():\n    assert True\n" },
  });
  installRowRunner(rig);
  try {
    const first = await rig.verb(["7", "--adopt", rig.adoptedHead]);
    check(first.walk.includes("ready:adopted"), `(4 setup) first run adopted (${first.walk})`);
    const again = await rig.verb(["7"]);
    check(
      again.code === first.code && again.walk === first.walk,
      `(4) the replay answers from the record (${again.code} "${again.walk}" vs "${first.walk}")`,
    );
    check(!again.walk.includes("direct"), "(4) and the replay never grew a direct entry");
    check(rig.wtHead() === rig.adoptedHead, "(4) the head still stands after the replay");
    // A plain start WITHOUT --adopt on an issue of its own runs the ordinary walk — adoption is an
    // entry the caller asks for, never a default — and the ordinary walk's log holds the `direct`
    // entry the adopted walk never grows. Its OWN issue number: the rig's first call resolved that
    // issue's title through the fake forge, which answers EVERY issue with it, so an adopted row's
    // record would be replayed for a fresh number and this row would read the wrong run's log.
    const plain = await rig.verb(["8"]);
    check(
      plain.run?.issue === 8 && plain.walk.includes("direct"),
      `(4) a start without --adopt runs the ordinary walk, direct and all (${plain.code} "${plain.walk}" issue ${String(plain.run?.issue)})`,
    );
  } finally {
    rig.dispose();
  }
}

/** The row's runner, answering the gate template committed at the base, in the rig's own bin. */
function installRowRunner(rig: Awaited<ReturnType<typeof adoptRig>>): void {
  const runner = join(dirname(rig.piStub), "lean-row-runner");
  writeFileSync(runner, ROW_RUNNER_SCRIPT);
  chmodSync(runner, 0o755);
}

// ── (5) The handback of a withheld adopted certificate prints the certificate's own cause.
{
  const head = "a".repeat(40);
  const steps = [
    { key: "7:ready:0", state: "ready", outcome: { kind: "adopted", adoptedHead: head } },
    { key: "7:publish:0", state: "publish", outcome: { kind: "ok", publishedHead: head } },
    {
      key: "7:review:0",
      state: "review",
      outcome: {
        kind: "done",
        reason: "direct proof review, disclose-only",
        directCertificate: { causes: ["criteria-unread"] },
      },
    },
  ] as unknown as Step[];
  check(isAdoptedRun(steps), "(5) the log is an adopted run's");
  const saved = process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
  process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
  try {
    const cause = neededFromLog(steps, head);
    check(
      cause.includes("criteria-unread"),
      `(5) the handback names the certificate's own cause (${cause.slice(0, 200)})`,
    );
  } finally {
    if (saved === undefined) delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
    else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = saved;
  }
}

process.exit(failures());
