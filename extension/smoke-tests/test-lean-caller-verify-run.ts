#!/usr/bin/env bun
/**
 * `work-lean` with the caller's test commands, end to end, in a repository with no pi-rukas file (#2676,
 * #2800): the real verb, engine, handlers, git and forge adapter over `lib/lean-unprepared-rig.ts`. The
 * project's own scripts are plain shell files that write a JUnit report.
 *
 * The rows whose commands the BASE COMMIT states live in
 * `test-lean-caller-verify-run-committed.ts` (#2892 split the file along that seam because the
 * per-test ceiling measures this one, and the committed rows' cost is the git scaffolding a real
 * commit at the base needs). The project both halves run inside is
 * `lib/lean-caller-verify-fixture.ts`, so neither half restates it.
 */
import { ciDeps } from "../src/lean/ci-deps.ts";
import { inCallerVerify } from "../src/lean-caller-verify.ts";
import { createRun, saveRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { PROJECT, commands, gateOf } from "./lib/lean-caller-verify-fixture.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import { BRANCH, ISSUE, cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

// ── prepared by the caller: the gate runs the commands and colours the head ────────────────────────
for (const forge of ["github", "gitlab"] as const)
  for (const extra of [[], ["--unprepared", "draft"]]) {
    const label = `${forge} ${extra.join(" ")}`;
    const rig = await unpreparedRig({ forge, files: PROJECT });
    const r = await rig.verb([String(ISSUE), ...commands(), ...extra]);
    const f = rig.forge.read();
    assert(
      r.code === 10 && r.walk === "ready:ok direct:delivered publish:ok review:done handback:done" && f.draft && !f.merged,
      `${label}: a reviewed draft (${r.code} ${r.walk} ${JSON.stringify(r.doc).slice(0, 600)})`,
    );
    assert(gateOf(r)?.verdict === "green", `${label}: the caller's commands graded the head (${JSON.stringify(gateOf(r))})`);
    assert(
      JSON.stringify(r.issue.callerCommands) ===
        JSON.stringify({ used: ["--verify-full", "--verify-test", "--verify-roster", "--test-dir", "--test-glob"], ignored: [] }),
      `${label}: the result says whose they are (${JSON.stringify(r.issue.callerCommands)})`,
    );
    assert(
      r.issue.localVerification === undefined && !`${f.prBody}${f.comments.join()}`.includes("Not verified locally"),
      `${label}: not an unprepared run`,
    );
    assert(rig.status() === "", `${label}: git status is clean (${rig.status()})`);
  }

// ── a record in the checkout: only a run that took a step has commands of its own ─────────────────
{
  const block = { full: "exit 3", test: "sh {file}", roster: "sh t/suite.sh {report}", testDir: "t", testGlob: "*.check.sh" };
  const rig = await unpreparedRig({ files: PROJECT });
  const forge = (over: object) =>
    saveRun(rig.repoRoot, {
      ...createRun({ issue: ISSUE, version: "t", models: {}, baseSha: rig.baseSha, branch: "", directFirst: true, callerVerify: block }),
      ...over,
    } as never);
  forge({});
  const none = await rig.verb([String(ISSUE)]);
  assert(
    none.walk === "ready:setup" && !("callerVerify" in none.run) && !("callerCommands" in none.issue) && rig.prompts().length === 0,
    `a record no step ran, no option: its commands are not taken (${none.walk} ${JSON.stringify(none.issue.callerCommands)})`,
  );
  assert(/no step/.test(none.stderr), `and stderr says so (${none.stderr.slice(0, 400)})`);
  forge({});
  const given = await rig.verb([String(ISSUE), ...commands()]);
  assert(
    gateOf(given)?.verdict === "green" && given.run.callerVerify?.full === "sh t/all.sh",
    `the same record and options: the options are the run's (${JSON.stringify(gateOf(given))})`,
  );
}
{
  // A record of a started run keeps them. It cannot carry what decides which of them count.
  const block = { full: "exit 3", test: "sh {file}", roster: "sh t/suite.sh {report}", testDir: "t", testGlob: "*.check.sh" };
  const rig = await unpreparedRig({ files: PROJECT });
  const run = createRun({ issue: ISSUE, version: "t", models: {}, baseSha: rig.baseSha, branch: "", directFirst: true, callerVerify: block });
  const asked = { ...run, steps: [{ key: `${String(ISSUE)}:ready:0`, state: "ready", startedAt: 1 }] };
  saveRun(rig.repoRoot, { ...asked, callerVerify: { ...block, ignored: ["--verify-full"] } } as never);
  const forged = await rig.verb([String(ISSUE)]).catch((err: unknown) => ({ threw: String(err) }));
  assert(/callerVerify/.test(JSON.stringify(forged)) && rig.prompts().length === 0, `an ignored list in the record is refused at load (${JSON.stringify(forged).slice(0, 300)})`);
  saveRun(rig.repoRoot, asked as never);
  const wrong = await rig.verb([String(ISSUE), ...commands()]);
  assert(wrong.code === 40 && wrong.walk === "ready:pending" && rig.prompts().length === 0, `its first step not decided, and a start with commands of its own: the stored ones do not run (${wrong.code} ${wrong.walk})`);
  const r = await rig.verb([String(ISSUE)]);
  assert(gateOf(r)?.verdict === "unknown" && (r.issue.callerCommands as { used?: string[] })?.used?.length === 5, `a started run resumed without options keeps its own, guard included (${JSON.stringify(gateOf(r))})`);
}

// ── a resume keeps its own; a setup refusal gives way to a run that brings commands ────────────────
{
  const rig = await unpreparedRig({ files: PROJECT });
  const refused = await rig.verb([String(ISSUE)]);
  assert(refused.walk === "ready:setup", `no option: the setup refusal (${refused.walk})`);
  const typo = await rig.verb([String(ISSUE), ...commands({ full: "no-such-runner-x1 -v" })]);
  assert(
    typo.walk === "ready:setup" && /--verify-full cannot start/.test(String((typo.issue.failure as { message?: string })?.message)) &&
      (typo.issue.failure as { kind?: string })?.kind === "setup" && rig.prompts().length === 0 && rig.forge.read().comments.length === 0,
    `a program that is not there: setup, no model call (${JSON.stringify(typo.issue.failure)})`,
  );
  const first = await rig.verb([String(ISSUE), ...commands()]);
  assert(gateOf(first)?.verdict === "green", `then the right command starts fresh (${first.walk})`);
  const { result: _r, ...rest } = first.run;
  const [ready, direct] = rest.steps;
  saveRun(rig.repoRoot, {
    ...rest,
    state: "direct",
    counters: { ...rest.counters, draft: false, reviewDone: false },
    steps: [ready, { key: direct?.key, state: direct?.state, startedAt: direct?.startedAt }],
  } as never);
  git(rig.repoRoot, "push", "-q", "origin", `:refs/heads/${BRANCH}`);
  rig.forge.patch({ opened: false, prBody: undefined });
  const asked = rig.prompts().length;
  const other = await rig.verb([String(ISSUE), ...commands({ full: "exit 3" }), "--merge", "never"]);
  assert(
    other.code === 40 && JSON.stringify(other.doc.callerCommands) === JSON.stringify({ differ: ["--verify-full"] }) && rig.prompts().length === asked && rig.forge.read().opened === false,
    `a resume with another command: exit 40, nothing ran (${JSON.stringify(other.doc)})`,
  );
  assert(
    other.run.callerVerify?.full === "sh t/all.sh" && other.run.callerMerge === "never" && other.walk.endsWith("direct:pending"),
    `the record keeps its commands and its place, and takes --merge never all the same (${other.run.callerMerge} ${other.walk})`,
  );
  const resumed = await rig.verb([String(ISSUE), ...commands()]);
  assert(gateOf(resumed)?.verdict === "green", `the same commands: the run goes on (${resumed.walk} ${JSON.stringify(resumed.doc).slice(0, 300)})`);
}

// ── ci reads the same full tier on the frozen route ────────────────────────────────────────────────
{
  const rig = await unpreparedRig({ files: PROJECT });
  const at = { repoRoot: rig.repoRoot, baseSha: rig.baseSha };
  const load = () => ciDeps().loadConfig(at.repoRoot, at.baseSha);
  const given = await inCallerVerify({ ...at, caller: { full: "sh t/all.sh" } }, load);
  assert(given.verify.full === "sh t/all.sh" && (await load()).verify.full === undefined, "ci has the caller's full tier, and only in that run");
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
