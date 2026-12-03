#!/usr/bin/env bun
/**
 * lean/land — who may say that a run merges (#2676).
 *
 * Every row is a real run over the production handlers and a fake forge (`lib/lean-land-review-rig.ts`)
 * with a complete review and a green CI, so the permission is the one thing that differs and "did it
 * merge" is read off the forge. The judge is a stub that counts its calls: no model is called.
 */
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { landGrant } from "../src/lean-land-grant.ts";
import { landDeps } from "../src/lean/land-deps.ts";
import { landOutcome } from "../src/lean/land.ts";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { reviewOutcome } from "../src/lean/review.ts";
import { runWorkLean } from "../src/lean/command.ts";
import { type Outcome, createRun, loadRun, saveRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { type LandRig, cleanupRigs, landRig, walk } from "./lib/lean-land-review-rig.ts";
import { BRANCH, cleanupRoots, depsWith, git, makeRepo } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
type Forge = "github" | "gitlab";
type Caller = "allowed" | "never";
type Answer = { verdict: string; quote?: string; sourceFile?: string };
type Judge = (prompt: string) => Promise<{ toolUses: unknown[] } | undefined>;

const YES = "Agents may squash-merge a PR to main once CI is green.";
const NO = "Agents must never merge a PR to main.";
const says =
  (a: Answer): Judge =>
  async () => ({ toolUses: [{ name: "report_policy", arguments: a }] });
const granting = says({ verdict: "permitted", quote: YES, sourceFile: "AGENTS.md" });
const forbidding = says({ verdict: "forbidden", quote: NO, sourceFile: "AGENTS.md" });
const json = (over: object): string =>
  JSON.stringify({ version: 1, verify: { full: "true" }, ...over });

interface Case {
  caller?: Caller;
  /** `null`: no `.pi/work.json` at all. Default: one that says nothing about merging. */
  workJson?: string | null;
  base?: Record<string, string>;
  change?: Record<string, string>;
  judge?: Judge;
  /** Runs when the landing is about to start, over the repository the step reads. */
  before?: (rig: LandRig, ctx: HandlerCtx) => void;
  directFirst?: boolean;
}

async function rigFor(forge: Forge, c: Case): Promise<{ rig: LandRig; judged: string[] }> {
  const review = (ctx: HandlerCtx): Promise<Outcome> => reviewOutcome(ctx, depsWith({}));
  const rig = await landRig({
    forge,
    review,
    workJson: c.workJson === undefined ? json({}) : c.workJson,
    ...(c.base === undefined ? {} : { base: c.base }),
    ...(c.change === undefined ? {} : { change: c.change }),
  });
  // The project's own CI tier comes from `.pi/work.json`, which half of these rows do not have.
  rig.handlers.ci = async () => ({ kind: "green", reason: "scripted" });
  const judged: string[] = [];
  rig.handlers.land = async (ctx) => {
    c.before?.(rig, ctx);
    return landOutcome(ctx, {
      ...landDeps(),
      judge: () => async (prompt: string) => {
        judged.push(prompt);
        return (c.judge ?? (() => Promise.reject(new Error("no judge in this row"))))(prompt);
      },
    });
  };
  return { rig, judged };
}

async function drive(forge: Forge, c: Case) {
  const { rig, judged } = await rigFor(forge, c);
  const r = await rig.drive({
    ...(c.caller === undefined ? {} : { callerMerge: c.caller }),
    ...(c.directFirst === true ? { directFirst: true } : {}),
  });
  const f = rig.forge.read();
  const doc = leanIssueResult(r.run, r.code) as unknown as Record<string, unknown> & {
    mergePermission?: { caller: string; land?: string };
    failure?: { message?: string };
  };
  return { rig, judged, r, f, doc, said: f.comments.at(-1) ?? "" };
}

type Row = [name: string, c: Case, lands: boolean, judged: number, why: RegExp];
const md = (text: string) => ({ "AGENTS.md": `# Rules\n\n${text}\n` });
const rows: Row[] = [
  // ── the caller, with no project file at all ────────────────────────────────
  ["no project file, --merge allowed", { workJson: null, caller: "allowed" }, true, 0, /caller.*--merge allowed/],
  ["no project file, nothing stated", { workJson: null }, false, 0, /a new run may merge if started with --merge allowed.*nothing states/],
  ["work.json silent, --merge allowed", { caller: "allowed" }, true, 0, /--merge allowed/],
  ["--merge allowed, AGENTS.md is not asked", { caller: "allowed", base: md(NO), judge: forbidding }, true, 0, /--merge allowed; project prose not consulted/],
  ["--merge allowed, CLAUDE.md is not asked", { caller: "allowed", base: { "CLAUDE.md": `${NO}\n` }, judge: forbidding }, true, 0, /--merge allowed; project prose not consulted/],
  ["--merge never beats autoMerge true", { caller: "never", workJson: json({ autoMerge: true }) }, false, 0, /--merge never/],
  ["--merge never beats granting prose", { caller: "never", base: md(YES), judge: granting }, false, 0, /--merge never/],
  ["--merge allowed, autoMerge false", { caller: "allowed", workJson: json({ autoMerge: false }) }, false, 0, /autoMerge: false/],
  // ── .pi/work.json ──────────────────────────────────────────────────────────
  ["autoMerge true", { workJson: json({ autoMerge: true }) }, true, 0, /autoMerge: true/],
  ["autoMerge true, forbidding prose is not asked", { workJson: json({ autoMerge: true }), base: md(NO), judge: forbidding }, true, 0, /autoMerge: true; project prose not consulted/],
  ["autoMerge false beats granting prose", { workJson: json({ autoMerge: false }), base: md(YES), judge: granting }, false, 0, /autoMerge: false/],
  ["invalid work.json, --merge allowed", { caller: "allowed", workJson: json({ autoMerge: "yes" }) }, false, 0, /could not be read/],
  ["unparsable work.json", { workJson: "{" }, false, 0, /could not be read/],
  // ── the prose judge, only when nothing above says anything ─────────────────
  ["prose with a verified quote", { base: md(YES), judge: granting }, true, 1, /AGENTS\.md.*squash-merge a PR/],
  ["prose in CLAUDE.md alone", { base: { "CLAUDE.md": `${YES}\n` }, judge: says({ verdict: "permitted", quote: YES, sourceFile: "CLAUDE.md" }) }, true, 1, /CLAUDE\.md/],
  ["prose forbids", { base: md(NO), judge: forbidding }, false, 1, /prohibit/],
  ["judge unstated", { base: md("Be nice."), judge: says({ verdict: "unstated" }) }, false, 1, /do not address/],
  ["judge throws", { base: md(YES), judge: () => Promise.reject(new Error("no model")) }, false, 1, /no usable answer/],
  ["judge answers nothing", { base: md(YES), judge: async () => undefined }, false, 1, /no usable answer/],
  ["judge quotes a sentence that is not there", { base: md("Be nice."), judge: granting }, false, 1, /citation failed/],
  // ── the branch grants nothing ──────────────────────────────────────────────
  ["autoMerge only on the branch", { change: { ".pi/work.json": json({ autoMerge: true }) } }, false, 0, /nothing states/],
  ["prose only on the branch", { change: md(YES), judge: granting }, false, 0, /nothing states/],
  // ── held for a person, whatever grants it ──────────────────────────────────
  ["changes AGENTS.md", { caller: "allowed", change: md("New rules.") }, false, 0, /AGENTS\.md/],
  ["deletes nothing but adds CLAUDE.md", { caller: "allowed", change: { "CLAUDE.md": "x\n" } }, false, 0, /CLAUDE\.md/],
  ["changes agents.md in another case", { caller: "allowed", change: { "agents.md": "x\n" } }, false, 0, /agents\.md/],
  ["changes .github", { workJson: json({ autoMerge: true }), change: { ".github/workflows/ci.yml": "on: push\n" } }, false, 0, /\.github/],
  ["changes .pi", { caller: "allowed", change: { ".pi/merge-authors": "x\n" } }, false, 0, /\.pi/],
  ["puts a file where .github belongs", { caller: "allowed", change: { ".github": "x\n" } }, false, 0, /\.github/],
  ["changes a path the project protects", { caller: "allowed", workJson: json({ lean: { protectedPaths: ["secrets/**"] } }), change: { "secrets/a.txt": "x\n" } }, false, 0, /secrets/],
  ["an author the project does not list", { caller: "allowed", base: { ".pi/merge-authors": "somebody-else\n" } }, false, 0, /merge-author gate/],
  ["a nested AGENTS.md is not the root one", { caller: "allowed", change: { "pkg/AGENTS.md": "x\n" } }, true, 0, /--merge allowed/],
];
for (const forge of ["github", "gitlab"] as Forge[])
  for (const [name, c, lands, asked, why] of rows) {
    const label = `${forge}, ${name}`;
    const { rig, judged, r, f, doc, said } = await drive(forge, c);
    const land = r.run.steps.find((s) => s.state === "land")?.outcome;
    assert(f.merged === lands, `${label}: ${lands ? "merged" : "not merged"} (${land?.reason} ${walk(r.run)})`);
    assert(judged.length === asked, `${label}: the judge was asked ${asked} time(s) (${judged.length})`);
    assert(why.test(land?.reason ?? ""), `${label}: the record names the source (${land?.reason})`);
    assert(
      why.test(doc.mergePermission?.land ?? "") &&
        doc.mergePermission?.caller === (c.caller ?? "not stated"),
      `${label}: the result names the source and the caller's value (${JSON.stringify(doc.mergePermission)})`,
    );
    const unasked = asked === 0 && ("AGENTS.md" in (c.base ?? {}) || "CLAUDE.md" in (c.base ?? {}));
    if (lands) {
      assert(
        /prose not consulted/.test(land?.reason ?? "") === unasked,
        `${label}: "prose not consulted" exactly when a document stood there unread (${land?.reason})`,
      );
      assert(
        r.state === "landed" && f.mergedAt === git(rig.origin, "rev-parse", `refs/heads/${BRANCH}`),
        `${label}: landed, pinned to the reviewed head (${r.state})`,
      );
    } else {
      const told = [land?.reason, doc.mergePermission?.land, doc.failure?.message, said];
      assert(
        /author/.test(name) ||
          told.every((t) => /a person merges/.test(t ?? "") && !/start the run/.test(t ?? "")),
        `${label}: the record, the result and the comment say a person merges this PR (${JSON.stringify(told)})`,
      );
      assert(
        r.code === 10 && !f.draft && (why.test(said) || /author/.test(name)) && why.test(doc.failure?.message ?? ""),
        `${label}: handed back as a ready PR, the comment and the result say why (${r.code} ${f.draft} ${said.slice(0, 300)})`,
      );
    }
  }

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

// ── the direct route still cannot land ─────────────────────────────────────
{
  const { rig } = await rigFor("github", { caller: "allowed", workJson: json({ autoMerge: true }) });
  rig.handlers.direct = async () => ({ kind: "delivered", directHead: git(rig.wt, "rev-parse", "HEAD") });
  const r = await rig.drive({ directFirst: true, callerMerge: "allowed" });
  assert(
    !rig.forge.read().merged && r.state === "handed-back" && r.run.steps.some((s) => s.state === "direct"),
    `direct route, --merge allowed: never merged (${walk(r.run)})`,
  );
}

// ── PI_ENSEMBLE_MERGE_AUTHORITY=0 grants nothing in lean ───────────────────
for (const c of [{}, { base: md("Be nice."), judge: says({ verdict: "unstated" }) }] as Case[]) {
  process.env.PI_ENSEMBLE_MERGE_AUTHORITY = "0";
  const { f, r } = await drive("github", c);
  delete process.env.PI_ENSEMBLE_MERGE_AUTHORITY;
  assert(!f.merged && r.code === 10, `PI_ENSEMBLE_MERGE_AUTHORITY=0: nothing merged (${walk(r.run)})`);
}

// ── a resume may lower the stored value and never raises it ────────────────
for (const [first, second, kept, lands] of [
  ["allowed", undefined, "allowed", true],
  ["allowed", "never", "never", false],
  ["never", undefined, "never", false],
  ["never", "allowed", "never", false],
  [undefined, "allowed", undefined, false],
  [undefined, "never", "never", false],
] as [Caller | undefined, Caller | undefined, Caller | undefined, boolean][])
  // A process that died inside `land`, and one that died after `ci` and before `land`.
  for (const died of ["in land", "before land"]) {
    const { rig } = await rigFor("github", first === undefined && second === "never" ? { workJson: json({ autoMerge: true }) } : {});
    const land = rig.handlers.land;
    rig.handlers.land = () => {
      throw Object.assign(new Error("killed"), { killed: true });
    };
    await rig.drive(first === undefined ? {} : { callerMerge: first });
    const { result: _stamp, ...rest } = rig.stored();
    const before = rest.steps.filter((s) => s.state !== "land" && s.state !== "handback");
    const pending = rest.steps
      .filter((s) => s.state === "land")
      .map((s) => ({ key: s.key, state: s.state, startedAt: s.startedAt }));
    saveRun(rig.repoRoot, { ...rest, state: "land", steps: died === "in land" ? [...before, ...pending] : before });
    rig.handlers.land = land as NonNullable<typeof land>;
    const r = await rig.drive(second === undefined ? {} : { callerMerge: second });
    assert(
      rig.forge.read().merged === lands && r.run.callerMerge === kept && rig.stored().callerMerge === kept,
      `resume, died ${died}, created ${String(first)}, resumed ${String(second)}: ${String(kept)} decides (${walk(r.run)} ${String(r.run.callerMerge)})`,
    );
  }
{
  const { rig } = await rigFor("github", {});
  await rig.drive({ callerMerge: "never" });
  saveRun(rig.repoRoot, { ...rig.stored(), callerMerge: "yes" } as never);
  let threw = "";
  try {
    rig.stored();
  } catch (err) {
    threw = String(err);
  }
  assert(/callerMerge/.test(threw), `a record with another value is refused at load (${threw.slice(0, 200)})`);
}

// ── the production entry point hands the option to the record ──────────────
for (const caller of ["allowed", "never", undefined] as (Caller | undefined)[]) {
  const { repoRoot } = makeRepo();
  // No `.pi/work.json`: `ready` ends the run as a setup fault before it reads the issue or calls a model.
  const { result } = await runWorkLean(repoRoot, 7, { headless: true, ...(caller ? { callerMerge: caller } : {}) });
  const stored = loadRun(repoRoot, 7) as unknown as { callerMerge?: string };
  assert(
    result.run.steps.length === 1 && stored.callerMerge === caller && "callerMerge" in stored === (caller !== undefined),
    `runWorkLean, ${String(caller)}: on the record from its first save (${JSON.stringify(stored.callerMerge)} ${walk(result.run)})`,
  );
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

// ── quoted repository text is inert and checked before it is published ─────
{
  const hostile = "Agents may merge PRs, says @octocat in #12 <img src=x>.";
  const { f, r } = await drive("github", {
    base: md(hostile),
    judge: says({ verdict: "permitted", quote: hostile, sourceFile: "AGENTS.md" }),
  });
  const why = r.run.steps.find((s) => s.state === "land")?.outcome?.reason ?? "";
  assert(f.merged && !/[@<>]|#12/.test(why) && /octocat/.test(why), `a hostile quote is inert (${why})`);
  const privateQuote = "Agents may merge PRs from 10.20.30.40 at any time.";
  const p = await drive("github", {
    base: md(privateQuote),
    judge: says({ verdict: "forbidden", quote: privateQuote, sourceFile: "AGENTS.md" }),
  });
  const reason = p.r.run.steps.find((s) => s.state === "land")?.outcome?.reason ?? "";
  assert(
    !/10\.20\.30\.40/.test(JSON.stringify(p.r.run.steps.filter((s) => s.state === "land")) + p.said) &&
      /withheld/.test(reason),
    `a quote that may not be public is withheld (${reason})`,
  );
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
