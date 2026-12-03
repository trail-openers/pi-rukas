#!/usr/bin/env bun
/**
 * lean/land — who may say that a run merges (#2676): a read that fails is not an absence, and a
 * record the repository ships grants nothing.
 */
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { landGrant } from "../src/lean-land-grant.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { createRun, saveRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { type LandRig, cleanupRigs } from "./lib/lean-land-review-rig.ts";
import { BRANCH, cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import {
  YES,
  NO,
  says,
  granting,
  json,
  type Case,
  rigFor,
  drive,
  md,
} from "./lib/lean-merge-permission-rig.ts";

const { assert, failures } = makeAssert();

// ── a read that fails is not an absence ────────────────────────────────────
const lose = (file: string) => (rig: LandRig, ctx: HandlerCtx) => {
  const oid = git(rig.repoRoot, "rev-parse", `${ctx.run.baseSha}:${file}`);
  git(rig.repoRoot, "-c", "core.hooksPath=/dev/null", "update-ref", "refs/keep", ctx.run.baseSha);
  put(rig.repoRoot, "unused", "");
  rmSync(`${rig.repoRoot}/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`, { force: true });
};
for (const [name, c] of [
  ["work.json, --merge allowed", { caller: "allowed", before: lose(".pi/work.json") }],
  ["work.json true", { workJson: json({ autoMerge: true }), before: lose(".pi/work.json") }],
  ["work.json false, granting prose", { workJson: json({ autoMerge: false }), base: md(YES), judge: granting, before: lose(".pi/work.json") }],
  ["AGENTS.md beside a granting CLAUDE.md", { base: { ...md(NO), "CLAUDE.md": `${YES}\n` }, judge: says({ verdict: "permitted", quote: YES, sourceFile: "CLAUDE.md" }), before: lose("AGENTS.md") }],
] as [string, Case][]) {
  const { f, judged, r } = await drive("github", c);
  const why = r.run.steps.find((s) => s.state === "land")?.outcome?.reason ?? "";
  assert(
    !f.merged && judged.length === 0 && /could not be read/.test(why),
    `unreadable ${name}: refused as unreadable (${why})`,
  );
}

{
  const gone = (rig: LandRig) => void git(rig.repoRoot, "remote", "set-url", "origin", "/nonexistent");
  const { f, r } = await drive("github", { caller: "allowed", before: gone });
  const why = r.run.steps.find((s) => s.state === "land")?.outcome?.reason ?? "";
  assert(!f.merged && /paths this change touches could not be read/.test(why), `unreadable paths: refused (${why})`);
}

// ── a symbolic link: the same document twice is one, anything else is unreadable ──
for (const [target, lands] of [
  ["AGENTS.md", true],
  ["docs/rules.md", false],
] as [string, boolean][]) {
  const { rig, judged } = await rigFor("github", { base: md(YES), judge: granting });
  symlinkSync(target, `${rig.repoRoot}/CLAUDE.md`);
  git(rig.repoRoot, "add", "CLAUDE.md");
  git(rig.repoRoot, "commit", "-q", "-m", "chore: a link");
  rig.baseSha = git(rig.repoRoot, "rev-parse", "HEAD");
  const base = rig.handlers.land as NonNullable<typeof rig.handlers.land>;
  rig.handlers.land = (ctx) => base({ ...ctx, run: { ...ctx.run, baseSha: rig.baseSha } });
  await rig.drive();
  assert(rig.forge.read().merged === lands && judged.length === (lands ? 1 : 0), `CLAUDE.md -> ${target}: lands ${lands}`);
}

// ── a record the repository ships grants nothing ───────────────────────────
{
  const { f, r } = await drive("github", {
    caller: "allowed",
    before: (rig) => void git(rig.repoRoot, "add", "-f", ".pi/lean-state/7.json"),
  });
  const why = r.run.steps.find((s) => s.state === "land")?.outcome?.reason ?? "";
  assert(!f.merged && /run record/.test(why), `a tracked run record: the stored grant is refused (${why})`);
}

// ── where the record lies: outside every repository it is not tracked, a git that fails is no answer ──
const elsewhere: string[] = [];
const movedTo = (prepare: (dir: string) => void) => (rig: LandRig) => {
  const dir = mkdtempSync(path.join(tmpdir(), "lean-state-elsewhere-"));
  elsewhere.push(dir);
  renameSync(`${rig.repoRoot}/.pi/lean-state`, `${dir}/state`);
  symlinkSync(`${dir}/state`, `${rig.repoRoot}/.pi/lean-state`);
  prepare(dir);
};
for (const [name, prepare, lands] of [
  ["outside every repository", () => undefined, true],
  ["in another repository, untracked", (dir) => void git(dir, "init", "-q"), true],
  ["in another repository, tracked", (dir) => void (git(dir, "init", "-q"), git(dir, "add", "-f", "state/7.json")), false],
  ["under a broken .git", (dir) => writeFileSync(`${dir}/.git`, "gitdir: /nonexistent\n"), false],
  ["in a repository with a broken index", (dir) => void (git(dir, "init", "-q"), writeFileSync(`${dir}/.git/index`, "x")), false],
] as [string, (dir: string) => void, boolean][]) {
  const { f, r } = await drive("github", { caller: "allowed", before: movedTo(prepare) });
  const why = r.run.steps.find((s) => s.state === "land")?.outcome?.reason ?? "";
  assert(f.merged === lands, `state directory ${name}: lands ${String(lands)} (${why})`);
}

// ── the two reads, asked of the grant itself ───────────────────────────────
{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-state-elsewhere-"));
  elsewhere.push(dir);
  const run = createRun({ issue: 7, version: "t", models: {}, baseSha: "a".repeat(40), branch: BRANCH, callerMerge: "allowed" });
  const deps = { loadConfig: async () => ({}), judge: () => Promise.reject(new Error("not asked")) } as never;
  const noBase = await landGrant({ repoRoot: dir, issue: 7, run }, deps);
  assert(
    noBase.ok && !/prose/.test(noBase.why),
    `an existence read that fails stops nothing and claims nothing (${noBase.why})`,
  );
  saveRun(dir, run);
  mkdirSync(`${dir}/bin`);
  writeFileSync(`${dir}/bin/git`, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${dir}/bin:${PATH}`;
  const failing = await landGrant({ repoRoot: dir, issue: 7, run }, deps);
  process.env.PATH = PATH;
  assert(!failing.ok && /could not be read/.test(failing.why), `a git that fails otherwise refuses (${failing.why})`);
}
for (const dir of elsewhere) rmSync(dir, { recursive: true, force: true });

cleanupRigs();
cleanupRoots();
process.exit(failures());
