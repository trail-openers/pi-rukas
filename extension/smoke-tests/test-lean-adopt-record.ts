#!/usr/bin/env bun
/**
 * #3084 — what `--adopt` does with a record the issue already has, over real git.
 *
 * The verb, the engine and the record are the production ones (lib/lean-adopt-fixture.ts):
 *
 *   (1) a finished adoption of ANOTHER head is superseded: the newer commit, already on the open
 *       pull request's branch, is reviewed by a run of its own, and the record is that run's. One
 *       that was never pushed meets publish's own refusal to rewrite a branch under review;
 *   (2) the same head again answers from its record: no child, no push;
 *   (3) a finished run that adopted nothing is superseded too;
 *   (4) an unfinished run of another head refuses at 40 and its record is left byte for byte;
 *   (5) an unfinished run of the SAME head is resumed, never refused;
 *   (6) `--restart`, which rides the same question, drops a finished record and refuses one in
 *       flight through the verb, not only in its own unit rows.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LeanAdoptRefusal, adoptSupersedes } from "../src/lean/adopt.ts";
import { type LeanRun, leanStateFile, saveRun } from "../src/lean/state.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { type AdoptRig, adoptRig } from "./lib/lean-adopt-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const check = (cond: boolean, msg: string): void =>
  assert(cond, `test-lean-adopt-record.ts: ${msg}`);

function git(dir: string, ...args: string[]): string {
  const who = { NAME: "adopt", EMAIL: "adopt@invalid" };
  const env = { ...gitTestEnv() } as Record<string, string>;
  for (const [k, v] of Object.entries(who)) env[`GIT_AUTHOR_${k}`] = env[`GIT_COMMITTER_${k}`] = v;
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** One more commit on the run's branch. */
function newer(rig: AdoptRig, file = "later.ts"): string {
  writeFileSync(path.join(rig.wt, file), "export const later = 1;\n");
  git(rig.wt, "add", file);
  git(rig.wt, "commit", "-qm", "a newer commit");
  return git(rig.wt, "rev-parse", "HEAD");
}

const pushed = (rig: AdoptRig): string =>
  git(rig.repoRoot, "ls-remote", "origin", "refs/heads/lean/issue-7").split("\t")[0] ?? "";

// ── (1) and (2): another head runs, the same head replays.
{
  const rig = await adoptRig({ issue: 7 });
  try {
    const first = await rig.verb(["7", "--adopt", rig.adoptedHead]);
    check(first.walk.includes("review:done"), `(1 setup) the first run ended (${first.walk})`);
    const seats = rig.prompts().length;

    const unpushed = newer(rig);
    const held = await rig.verb(["7", "--adopt", unpushed]);
    const why = held.run?.steps.find((s) => s.state === "publish")?.outcome?.message ?? "";
    check(
      held.run?.adopt === unpushed && why.includes("refusing to rewrite"),
      `(1) an unpushed commit gets a run and publish's own refusal (${held.walk}: ${why})`,
    );
    check(pushed(rig) === rig.adoptedHead, "(1) and the branch under review did not move");

    const head = newer(rig, "latest.ts");
    git(rig.wt, "push", "-q", "origin", `${head}:refs/heads/lean/issue-7`);
    const second = await rig.verb(["7", "--adopt", head]);
    check(
      second.code === 10,
      `(1) the newer commit's run answers (${second.code} ${second.stderr.slice(0, 300)})`,
    );
    check(
      second.run?.adopt === head && second.run?.steps[0]?.outcome?.adoptedHead === head,
      `(1) the record is the newer commit's (${String(second.run?.adopt)})`,
    );
    check(
      second.walk.includes("review:done"),
      `(1) and it was reviewed to the end (${second.walk})`,
    );
    check(
      rig.prompts().length > seats,
      `(1) by a reviewer of its own (${seats} → ${rig.prompts().length})`,
    );
    check(pushed(rig) === head, `(1) and the remote branch holds it (${pushed(rig).slice(0, 12)})`);
    check(rig.wtHead() === head, "(1) and the tree still stands at it");

    const before = rig.prompts().length;
    const again = await rig.verb(["7", "--adopt", head]);
    check(
      again.code === second.code && again.walk === second.walk && again.run?.adopt === head,
      `(2) the same commit answers from its record (${again.code} ${again.walk})`,
    );
    check(rig.prompts().length === before, "(2) and starts no child");
  } finally {
    rig.dispose();
  }
}

// ── (3), (4) and (5): the rule over records written by hand, through the verb.
{
  const rig = await adoptRig({ issue: 7 });
  try {
    const done = (await rig.verb(["7", "--adopt", rig.adoptedHead])).run as LeanRun;
    const file = leanStateFile(rig.repoRoot, 7);
    const head = newer(rig);

    // The walk stopped after publish: a run of the first head still in flight.
    const { result: _result, ...rest } = done;
    const counters = { ...done.counters, reviewDone: false };
    const steps = done.steps.slice(0, 2);
    const cut = { ...rest, state: "review", counters, steps } as LeanRun;
    saveRun(rig.repoRoot, cut);
    const bytes = readFileSync(file, "utf8");
    const seats = rig.prompts().length;
    const r = await rig.verb(["7", "--adopt", head]);
    check(r.code === 40, `(4) a run in flight on another head refuses (${r.code} ${r.walk})`);
    const said = JSON.stringify(r.doc);
    check(
      said.includes(rig.adoptedHead.slice(0, 12)) && said.includes(head.slice(0, 12)),
      `(4) and names both heads (${said.slice(0, 400)})`,
    );
    check(readFileSync(file, "utf8") === bytes, "(4) the record is left byte for byte");
    check(rig.prompts().length === seats, "(4) and no child started");
    check(pushed(rig) === rig.adoptedHead, "(4) and nothing was pushed");

    const restart = await rig.verb(["7", "--restart"]);
    check(
      restart.code === 40 && readFileSync(file, "utf8") === bytes,
      `(6) --restart refuses a run in flight (${restart.code} ${restart.walk})`,
    );

    // The tree back at the recorded head: the same start now resumes that run to its end.
    git(rig.wt, "reset", "-q", "--hard", rig.adoptedHead);
    const same = await rig.verb(["7", "--adopt", rig.adoptedHead]);
    check(
      same.code === 10 && same.run?.adopt === rig.adoptedHead && same.walk.includes("review:done"),
      `(5) the same head resumes its run (${same.code} ${same.walk})`,
    );

    const anew = await rig.verb(["7", "--restart"]);
    check(
      anew.run !== undefined && anew.run.adopt === undefined && anew.walk !== same.walk,
      `(6) --restart drops the finished record for a run of its own (${anew.code} ${anew.walk})`,
    );
  } finally {
    rig.dispose();
  }
}
{
  const H = "a".repeat(40);
  const of = (state: string, adopt?: string): LeanRun =>
    ({ issue: 7, state, ...(adopt === undefined ? {} : { adopt }) }) as unknown as LeanRun;
  for (const end of ["landed", "handed-back", "not-ready"]) {
    check(adoptSupersedes(of(end), H), `(3) a run that built its head and is ${end} gives way`);
    check(!adoptSupersedes(of(end, H), H), `(3) a run of this head that is ${end} answers`);
    check(!adoptSupersedes(of(end), undefined), `(3) without --adopt a run that is ${end} answers`);
  }
  let threw: unknown;
  try {
    adoptSupersedes(of("direct"), H);
  } catch (err) {
    threw = err;
  }
  check(
    threw instanceof LeanAdoptRefusal && threw.kind === "unfinished",
    `(4) a build in flight refuses the adoption (${String(threw)})`,
  );
}

process.exit(failures());
