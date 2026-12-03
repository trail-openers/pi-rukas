#!/usr/bin/env bun
/**
 * `work-lean --verify-full/-test/-roster, --test-dir, --test-glob` (#2676, #2800): what the verb parses and
 * refuses, which value wins per field, what `ready` refuses before the issue is read, and that a run
 * without the options is as before. The runs themselves are in `test-lean-caller-verify-run.ts`.
 */
import { execp } from "../src/exec.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import { inCallerVerify } from "../src/lean-caller-verify.ts";
import { callerCommandsOf } from "../src/lean-caller-verify-args.ts";
import { type ReadyDeps, phase1Handlers } from "../src/lean/command.ts";
import { loadWorkConfig } from "../src/lean/config.ts";
import { runLean } from "../src/lean/engine.ts";
import { type LeanRun, createRun, leanStateFile, loadRun } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const { assert, failures } = makeAssert();
const CLEAN = { PI_ENSEMBLE_LEAN_RUN: undefined, PI_ENSEMBLE_ROLE: undefined, PI_ENSEMBLE_SUBAGENT_MODE: undefined };
const ALL = {
  full: "make test && make lint",
  test: "pytest -q {file}",
  roster: "pytest --junitxml {report} {dir}",
  testDir: "tests",
  testGlob: "test_*.py",
};
type Caller = Partial<typeof ALL>;
const FLAG = { full: "--verify-full", test: "--verify-test", roster: "--verify-roster", testDir: "--test-dir", testGlob: "--test-glob" };
const argvOf = (c: Caller): string[] => Object.entries(c).flatMap(([k, v]) => [FLAG[k as keyof Caller], v]);

// ── the flags ──────────────────────────────────────────────────────────────────────────────────────
async function verb(argv: string[], kept?: object | null, env: Record<string, string | undefined> = {}) {
  const calls: Record<string, unknown>[] = [];
  const said: string[] = [];
  const ctx = { repoRoot: "/nonexistent", host: { sendUserMessage: (t: string) => void said.push(t) } } as never;
  let out: Awaited<ReturnType<typeof runWorkLeanVerb>> | undefined;
  await withEnv({ ...CLEAN, ...env } as never, async () => {
    out = await runWorkLeanVerb(argv, ctx, async (_root, _issue, opts) => {
      calls.push({ ...opts });
      const run = createRun({ issue: 7, version: "t", models: {}, baseSha: "", branch: "", callerVerify: (kept === undefined ? opts?.callerVerify : (kept ?? undefined)) as never });
      const done = { ...run, state: "handed-back" as const, result: { code: 10, reason: "done" } };
      return { summary: "done", result: { run: done, code: 10, state: "handed-back" as const } };
    });
  });
  const doc = out?.doc ?? {};
  return {
    code: out?.exitCode,
    doc: doc as Record<string, unknown>,
    error: doc.error as { code?: string; message?: string } | undefined,
    issue: ((doc.issues as unknown[] | undefined)?.[0] ?? {}) as Record<string, unknown>,
    calls,
    said: said.join("\n"),
  };
}
for (const given of [{}, ALL, { full: "make test" }, { test: ALL.test }, { testDir: "tests", testGlob: "test_*.py" }] as Caller[]) {
  const r = await verb(["7", ...argvOf(given)]);
  const want = Object.keys(given).length === 0 ? undefined : JSON.stringify(given);
  assert(
    r.code === 10 && JSON.stringify(r.calls[0]?.callerVerify) === want && "callerVerify" in (r.calls[0] ?? {}) === (want !== undefined),
    `${JSON.stringify(given)}: the run is told exactly that (${r.code} ${JSON.stringify(r.calls)} ${r.error?.message})`,
  );
}
for (const [argv, says] of [
  [["--verify-full", ""], /--verify-full must not be empty/],
  [["--verify-full", "  "], /--verify-full must not be empty/],
  [["--verify-full"], /needs a value/],
  [["--verify-test", "pytest"], /^--verify-test must contain the literal \{file\}/],
  [["--verify-test", "pytest x{file}"], /^--verify-test must use \{file\} as a whole word/],
  [["--verify-test", "pytest {file} | tee x"], /^--verify-test is run without a shell/],
  [["--verify-test", ""], /^--verify-test must/],
  [["--verify-roster", ""], /^--verify-roster must not be empty/],
  [["--verify-roster", "x {report} {report}"], /^--verify-roster must contain the literal \{report\} at most once/],
  [["--verify-roster", "x > {report}"], /^--verify-roster is run without a shell/],
  [["--test-dir", "tests"], /^--test-dir requires --test-glob/],
  [["--test-glob", "test_*.py"], /^--test-glob requires --test-dir/],
  [["--test-dir", "../x", "--test-glob", "test_*.py"], /^--test-dir must not contain/],
  [["--test-dir", "tests/", "--test-glob", "test_*.py"], /^--test-dir must not end in a slash/],
  [["--test-dir", "tests", "--test-glob", "*"], /^--test-glob must not be/],
  [["--verify-full", "a", "--verify-full", "b"], /--verify-full was given twice/],
  [["--test-dir", "t", "--test-dir", "t", "--test-glob", "*.js"], /--test-dir was given twice/],
  [["--verify-fast", "a"], /unknown argument/],
] as [string[], RegExp][]) {
  const r = await verb(["7", ...argv]);
  assert(
    r.code === 40 && r.error?.code === "bad-arguments" && r.calls.length === 0 && says.test(r.error?.message ?? ""),
    `${argv.join(" ")}: exit 40, nothing ran (${r.code} ${r.error?.message})`,
  );
}
for (const env of [{ PI_ENSEMBLE_LEAN_RUN: "1" }, { PI_ENSEMBLE_ROLE: "developer" }, { PI_ENSEMBLE_SUBAGENT_MODE: "1" }]) {
  const r = await verb(["7", "--verify-full", "true"], undefined, env);
  assert(
    r.code === 40 && r.calls.length === 0 && /refused inside a run/.test(r.error?.message ?? ""),
    `${JSON.stringify(env)}: a child of a run cannot give commands (${r.code} ${r.error?.message})`,
  );
  assert((await verb(["7"], undefined, env)).code === 10, `${JSON.stringify(env)}: without them nothing is refused`);
}
// ── the result, and a resume that gives other values ──────────────────────────────────────────────
{
  // The run seam answers with a finished record here: nothing ran, and the answer is not this start's.
  for (const [label, argv, kept, names] of [
    ["another value", ["--verify-full", "other"], { ...ALL }, Object.values(FLAG)],
    ["one value changed", argvOf({ ...ALL, full: "other" }), { ...ALL }, [FLAG.full]],
    ["some of them left out", argvOf({ full: ALL.full }), { ...ALL }, Object.values(FLAG).slice(1)],
    ["commands for a run created with none", ["--verify-full", "x"], null, [FLAG.full]],
  ] as [string, string[], object | null, string[]][]) {
    const r = await verb(["7", ...argv], kept);
    assert(
      r.code === 40 && r.error?.code === "refused" && /was created with other test commands/.test(r.error?.message ?? "") && JSON.stringify(r.doc.callerCommands) === JSON.stringify({ differ: names }),
      `${label}: exit 40, and the JSON names what differs (${r.code} ${JSON.stringify(r.doc)})`,
    );
  }
  const never = await verb(["7", "--verify-full", "x", "--merge", "never"], null);
  assert(
    never.code === 40 && !/run in progress/.test(never.error?.message ?? ""),
    `with --merge never it is not mistaken for a held lock (${never.error?.message})`,
  );
  const same = await verb(["7", ...argvOf(ALL)], { ...ALL });
  assert(same.code === 10 && !/other test commands/.test(same.said), `the same values: the run answers (${same.said})`);
  const none = await verb(["7"], { ...ALL });
  assert(none.code === 10 && !/other test commands/.test(none.said), `no values: the run answers (${none.said})`);
  const plain = await verb(["7"]);
  assert(!("callerCommands" in plain.issue) && !/command/.test(plain.said), "no option: no field, no sentence");
}

// ── precedence, per field, at the base commit ──────────────────────────────────────────────────────
const work = (verify?: object): Record<string, string> => ({
  ".pi/work.json": JSON.stringify({ version: 1, ...(verify === undefined ? {} : { verify }) }),
});
const DETECTABLE = { "pyproject.toml": "[tool.pytest]\n" };
for (const [label, files, caller, want, ignored, env] of [
  ["nothing committed", {}, ALL, ALL, undefined, {}],
  ["all committed", work({ ...ALL, full: "make ci", test: "pytest {file}" }), { ...ALL, full: "true" }, { ...ALL, full: "make ci", test: "pytest {file}" }, Object.values(FLAG), {}],
  ["a committed full alone, the caller's the same text", work({ full: "make ci" }), { full: "make ci" }, { full: "make ci" }, [FLAG.full], {}],
  ["a committed full alone", work({ full: "make ci" }), { full: "true", test: ALL.test }, { full: "make ci", test: ALL.test }, [FLAG.full], {}],
  ["a verify-cmd alone", { ".pi/verify-cmd": "# c\nmake ci\n" }, ALL, { ...ALL, full: "make ci" }, [FLAG.full], {}],
  ["work.json without full, and a verify-cmd", { ...work({ test: "pytest {file}" }), ".pi/verify-cmd": "make ci\n" }, { full: "true" }, { test: "pytest {file}" }, [FLAG.full], {}],
  ["an empty verify-cmd", { ".pi/verify-cmd": "# none\n" }, { full: "x" }, { full: "x" }, undefined, {}],
  // The gate already derives a report from a committed pytest: another command would replace it.
  ["a committed pytest, a caller's roster", work({ test: "python -m pytest {file}" }), { roster: "sh none {report}" }, { test: "python -m pytest {file}" }, [FLAG.roster], {}],
  ["a committed runner with no report of its own", work({ test: "go test {file}" }), { roster: "sh r {report}" }, { test: "go test {file}", roster: "sh r {report}" }, undefined, {}],
  ["committed testDirs", work({ testDirs: ["a", "b"], testGlob: "*.t.js" }), { testDir: "c", testGlob: "*.js" }, { testDirs: ["a", "b"], testGlob: "*.t.js" }, [FLAG.testDir, FLAG.testGlob], {}],
  ["committed fast stays", work({ fast: "make fast" }), { full: "make full" }, { fast: "make fast", full: "make full" }, undefined, {}],
  ["detection is below the caller", DETECTABLE, { full: "make x", testDir: "t", testGlob: "t_*.py" }, { full: "make x", test: "pytest -q {file}", testDir: "t", testGlob: "t_*.py" }, undefined, { PI_ENSEMBLE_LEAN_DETECT_VERIFY: "1" }],
] as [string, Record<string, string>, Caller, object, string[] | undefined, Record<string, string>][]) {
  const { dir, cleanup } = tempGitRepo("caller-verify");
  const base = worktreeCommit(dir, { README: "x\n", ...files });
  await withEnv(env, async () => {
    const before = JSON.stringify(await loadWorkConfig(execp, dir, base));
    const named = (await callerCommandsOf(dir, { baseSha: base, callerVerify: caller })).callerCommands;
    const used = Object.keys(caller).map((k) => FLAG[k as keyof Caller]).filter((f) => !ignored?.includes(f));
    assert(
      JSON.stringify(named) === JSON.stringify({ used, ignored: ignored ?? [] }),
      `${label}: used and ignored are read at the base (${JSON.stringify(named)})`,
    );
    const sorted = (o: object) => JSON.stringify(Object.entries(o).sort());
    const got = await inCallerVerify({ repoRoot: dir, baseSha: base, caller }, () => loadWorkConfig(execp, dir, base));
    assert(sorted(got.verify) === sorted(want), `${label}: the config a step reads (${JSON.stringify(got.verify)})`);
    assert(JSON.stringify(await loadWorkConfig(execp, dir, base)) === before, `${label}: outside the run nothing changed`);
  });
  cleanup();
}

// ── ready ──────────────────────────────────────────────────────────────────────────────────────────
async function ready(files: Record<string, string>, caller: Caller | undefined, seed: Partial<LeanRun> = {}, deps: Partial<ReadyDeps> = {}, dirty?: (dir: string) => Promise<void>) {
  const { dir, cleanup } = tempGitRepo("caller-ready");
  const base = worktreeCommit(dir, { README: "x\n", ...files });
  let fetches = 0;
  try {
    const handlers = phase1Handlers(dir, 7, {}, {
      fetchBody: async () => {
        fetches++;
        return '```pi-spec v1\n{"problem":"p","criteria":[{"id":"AC1","text":"a","verify":"test"}],"size":"S"}\n```';
      },
      ...deps,
    });
    handlers.direct = async () => ({ kind: "fell-through", reason: "out of scope" });
    handlers.specify = async () => ({ kind: "budget", limit: "turns", value: 1, used: 1, reason: "out of scope" });
    handlers.handback = async () => ({ kind: "done" });
    await dirty?.(dir);
    const run = (await runLean({ repoRoot: dir, issue: 7, handlers, seed: { version: "t", baseSha: base, directFirst: true, ...seed, ...(caller === undefined ? {} : { callerVerify: caller }) } as never })).run;
    const step = run.steps[0]?.outcome as Record<string, unknown> | undefined;
    const why = `${String((step?.failedRules as string[] | undefined)?.[0])} ${String(step?.message ?? "")}`;
    return { step, why, fetches, stored: loadRun(dir, 7)?.callerVerify, run };
  } finally {
    cleanup();
  }
}
const TESTS = { "tests/test_a.py": "\n" };
const OK: Caller = { full: "sh -c true", test: "sh pytest {file}", roster: "sh r {report}", testDir: "tests", testGlob: "test_*.py" };
{
  const r = await ready(TESTS, OK);
  assert(r.step?.kind === "ok" && r.step.notConfigured === undefined, `no project file: prepared by the caller (${JSON.stringify(r.step)})`);
  assert(JSON.stringify(r.stored) === JSON.stringify(OK), `the values are on the record (${JSON.stringify(r.stored)})`);
  const both = await ready(TESTS, OK, { unprepared: "draft" });
  assert(both.step?.kind === "ok" && both.step.notConfigured === undefined, "with --unprepared draft too, the commands decide");
  const plain = await ready({}, undefined);
  assert(
    !("callerVerify" in plain.run) && plain.step?.kind === "setup" && !/caller|--verify/.test(plain.why),
    `no option: today's refusal, no key on the record (${plain.why})`,
  );
}
const MISSING = "no-such-runner-x1";
for (const [label, files, caller, seed, says] of [
  ["invalid work.json", { ...TESTS, ".pi/work.json": "{nope" }, OK, {}, /unusable.*not valid JSON/],
  ["a full tier alone", {}, { full: "sh x" }, {}, /^--verify-test is unset.*the caller gave --verify-full/],
  ["a full tier alone, with --unprepared draft", {}, { full: "sh x" }, { unprepared: "draft" }, /^--verify-test is unset.*this one states some/],
  ["a runner with no report", TESTS, { test: "sh x {file}" }, {}, /^--verify-roster is unset and --verify-test is not pytest.*the caller gave --verify-test/],
  ["no test location", TESTS, { full: OK.full, test: OK.test, roster: OK.roster }, {}, /^--test-dir and --test-glob are missing/],
  ["no test location for a pytest", TESTS, { test: "sh pytest {file}" }, {}, /^--test-dir and --test-glob are missing/],
  ["no full tier on the frozen route", TESTS, { test: OK.test, roster: OK.roster, testDir: "tests", testGlob: "test_*.py" }, { directFirst: false }, /^--verify-full is missing/],
  ["a roster that leaves its tree", TESTS, { ...OK, roster: "sh r --junitxml /tmp/x" }, {}, /^--verify-roster writes its report to/],
  ["a test command that is not there", TESTS, { ...OK, test: `${MISSING} {file}` }, {}, /^--verify-test cannot start: no program `no-such-runner-x1`/],
  ["a roster command that is not there", TESTS, { ...OK, roster: `/no/such/x {report}` }, {}, /^--verify-roster cannot start/],
  ["a full command that is not there", TESTS, { ...OK, full: `${MISSING} -v && true` }, {}, /^--verify-full cannot start/],
  ["a folder that holds no test", TESTS, { ...OK, testDir: "test" }, {}, /^--test-dir and --test-glob match no file at the run's base: test\/test_\*\.py/],
] as [string, Record<string, string>, Caller, Partial<LeanRun>, RegExp][]) {
  const r = await ready(files, caller, seed);
  assert(r.step?.kind === "setup" && says.test(r.why) && r.fetches === 0, `${label}: setup, the issue unread (${String(r.step?.kind)} ${r.why})`);
}
for (const [label, caller, says] of [
  // Started without a shell: what the shell would do with the word is not what happens.
  ["an assignment", { test: "FOO=1 pytest {file}" }, /^--verify-test cannot start: it runs without a shell, so `FOO=1` would be the program; write env FOO=1 …/],
  ["an assignment of a path", { roster: "FOO=/x/y r {report}" }, /^--verify-roster cannot start: it runs without a shell, so `FOO=\/x\/y`/],
  ["a shell built-in", { test: "eval {file}" }, /^--verify-test cannot start: no program `eval` was found/],
  ["a folder", { roster: "/ {report}" }, /^--verify-roster cannot start: no program `\/` was found/],
] as [string, Caller, RegExp][]) {
  const r = await ready(TESTS, { ...OK, ...caller });
  assert(r.step?.kind === "setup" && says.test(r.why) && r.fetches === 0, `${label}: setup (${String(r.step?.kind)} ${r.why})`);
}
{
  // Every setup refusal of such a run speaks of options, never of the keys of a file the project has not.
  for (const caller of [{ full: "sh x" }, { test: "sh x {file}" }, { test: OK.test, roster: OK.roster }] as Caller[]) {
    const r = await ready({}, caller);
    assert(r.step?.kind === "setup" && !/verify\.\w/.test(r.why), `${JSON.stringify(caller)}: options, not keys (${r.why})`);
  }
  const { full: _f, ...noFull } = OK;
  const direct = await ready(TESTS, noFull);
  assert(direct.step?.kind === "ok", `no full tier with the direct step on: that route needs none (${direct.why})`);
  const stated = await ready({ ...TESTS, ...work({ test: OK.test, roster: OK.roster }), ".pi/verify-cmd": "make ci\n" }, { testDir: "tests", testGlob: "test_*.py" }, { directFirst: false });
  assert(stated.step?.kind === "ok", `a committed verify-cmd: an option that would be ignored is not asked for (${stated.why})`);
  const ignored = await ready({ ...TESTS, ...work({ test: OK.test, roster: OK.roster }) }, { test: "sh y {file}" }, { directFirst: false });
  assert(ignored.step?.kind === "ok", `every option ignored: ready asks what it asks without them (${ignored.why})`);
}
{
  // A file on PATH that may not be executed is no program.
  const bin = mkdtempSync(path.join(tmpdir(), "caller-path-"));
  writeFileSync(path.join(bin, "cv-tool"), "#!/bin/sh\n", { mode: 0o644 });
  await withEnv({ PATH: `${bin}:${process.env.PATH ?? ""}` }, async () => {
    const caller = { ...OK, test: "cv-tool {file}" };
    const r = await ready(TESTS, caller);
    assert(r.step?.kind === "setup" && /^--verify-test cannot start: no program `cv-tool`/.test(r.why), `not executable: refused (${r.why})`);
    chmodSync(path.join(bin, "cv-tool"), 0o755);
    const ok = await ready(TESTS, caller);
    assert(ok.step?.kind === "ok", `executable: accepted (${ok.why})`);
  });
  rmSync(bin, { recursive: true, force: true });
}
for (const test of ["env FOO=1 sh {file}", "./later/made {file}"]) {
  const r = await ready(TESTS, { ...OK, test });
  assert(r.step?.kind === "ok", `--verify-test "${test}" passes ready (${r.why})`);
}
for (const full of ["eval true", "cd . && true", "FOO=1 sh x", "(true)", "./later/made x", "true"]) {
  const r = await ready(TESTS, { ...OK, full });
  assert(r.step?.kind === "ok", `--verify-full "${full}" is not refused by its first word (${r.why})`);
}
{
  const r = await ready({ ...TESTS, ...work({ ...ALL, full: "make x" }) }, { full: MISSING });
  assert(r.step?.kind === "ok", `an ignored value is not looked at (${r.why})`);
  const here = await ready({ ...TESTS, ...work({ ...OK, full: `${MISSING} -v` }) }, undefined);
  assert(here.step?.kind === "ok", `a committed command is not looked at, as today (${here.why})`);
  const { full: _full, ...rest } = OK;
  const mixed = await ready({ ...TESTS, ...work({ ...rest, test: `${MISSING} {file}` }) }, { full: "sh x" });
  assert(mixed.step?.kind === "ok", `nor in a run that gives another one (${mixed.why})`);
  const dir = await ready({ ...TESTS, ...work({ ...rest, testDir: "none" }) }, { full: "sh x", testDir: "tests", testGlob: "test_*.py" });
  assert(dir.step?.kind === "ok", `a committed location that matches nothing is not looked at either (${dir.why})`);
}
{
  // The repository ships this run's record: what it holds is the project's word, not a caller's.
  const r = await ready(TESTS, OK, {}, {}, async (dir) => {
    const file = leanStateFile(dir, 7);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{}");
    await execp("git", { argv: ["add", "-f", file], cwd: dir });
    writeFileSync(file, "");
    await execp("rm", { argv: [file], cwd: dir });
  });
  assert(
    r.step?.kind === "error" && /the repository ships this run record/.test(r.why) && r.fetches === 0,
    `a tracked record cannot supply commands (${JSON.stringify(r.step)})`,
  );
}
// ── a record with other bytes is refused at load ───────────────────────────────────────────────────
for (const bad of ["x", [], {}, { full: "" }, { test: "pytest" }, { testDir: "t" }, { fast: "x" }, { full: 1 }, { full: "x", ignored: ["--verify-full"] }, { full: "x", ignored: "--verify-full" }]) {
  const { dir, cleanup } = tempGitRepo("caller-record");
  const file = leanStateFile(dir, 7);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...createRun({ issue: 7, version: "t", models: {}, baseSha: "", branch: "" }), callerVerify: bad }));
  let threw = "";
  try {
    loadRun(dir, 7);
  } catch (err) {
    threw = String(err);
  }
  assert(/callerVerify/.test(threw), `a forged ${JSON.stringify(bad)} is refused at load (${threw})`);
  cleanup();
}

process.exit(failures());
