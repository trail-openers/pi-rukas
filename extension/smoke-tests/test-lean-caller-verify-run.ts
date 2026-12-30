#!/usr/bin/env bun
/**
 * `work-lean` with the caller's test commands, end to end, in a repository with no pi-rukas file (#2676,
 * #2800): the real verb, engine, handlers, git and forge adapter over `lib/lean-unprepared-rig.ts`. The
 * project's own scripts are plain shell files that write a JUnit report.
 *
 * The rows whose commands the BASE COMMIT states live in
 * `test-lean-caller-verify-run-committed.ts` (#2892 split the file along that seam because the
 * per-test ceiling measures this one, and the committed rows' cost is the git scaffolding a real
 * commit at the base needs). The rows about a run's own record and its resume live in
 * `test-lean-caller-verify-run-record.ts`, split along that seam for the same ceiling. The project
 * every part runs inside is `lib/lean-caller-verify-fixture.ts`, so none of them restates it.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { PROJECT, commands, gateOf } from "./lib/lean-caller-verify-fixture.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { ISSUE, cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";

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

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
