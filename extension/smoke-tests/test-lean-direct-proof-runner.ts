/**
 * smoke-tests/test-lean-direct-proof-runner — a proof check whose command cannot start its test
 * runner is run once more with the project's own `verify.test`, and only then (#2751).
 *
 *  - (F1) `python -m pytest` on a python without pytest: the reviewer's command goes first, then the
 *    project's runner at the head and at the base; the record holds both commands;
 *  - (F2) exit 127 falls back the same way;
 *  - (F3) a module the CHECK could not import is not a launcher failure: no fallback;
 *  - (F4) no usable `verify.test`: the reviewer's command alone, unproven for a reason of its own;
 *  - (F5) a command that starts is never replaced, and one the fallback cannot start either says so;
 *  - (F6) the fix loop's brief and its rounds use the replaced command;
 *  - (F7) after a re-ask the replaced finding is still recorded as the first reply's own;
 *  - (F8) a runner that started, whatever the command's exit code says, is never replaced, and its
 *    reason is not "the runner could not start"; each launcher message that is one, is;
 *  - (F9) a check path the runner cannot be handed as a plain word is refused with that reason; the
 *    template is read word by word, as its argv form is, so the path always reaches the program;
 *  - (F10) a witness check falls back like a reviewer's: one command at the head, the base and in every
 *    round, and the witness brief shows the project's rendered runner;
 *  - (P1) the brief and the path re-ask show the project's rendered runner; without one, or with one
 *    the finding grammar cannot carry, the brief is the one it was.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runnerCouldNotStart } from "../src/lean-direct-proof-runner.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { put } from "./lib/lean-build-fixture.ts";
import {
  ADD,
  HAS_ADD,
  ISSUE,
  ON,
  children,
  isWitnessBrief,
} from "./lib/lean-direct-proof-fix-fixture.ts";
import {
  REGRESSION_CHECK,
  SUBTRACT_CHECK,
  direct,
  invariants,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { USAGE, seam, withSession } from "./lib/lean-direct-proof-reask-fixture.ts";
import { records } from "./lib/lean-direct-proof-record-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const tmp = mkdtempSync(path.join(tmpdir(), "lean-proof-runner-"));
const CHECK = "proof-checks/a.sh";
const BARE = `python -m pytest -q ${CHECK}`;
const finding = (command: string, severity = "LOW") =>
  `FINDING: ${severity} | ${CHECK} | ${command} | a changed`;
const withRunner = (test: string | undefined) => ({
  loadConfig: async () => ({ ...defaultConfig(), verify: test === undefined ? {} : { test } }),
});

/** A `python` early on PATH with this body; `calls` counts its runs. */
function stubPython(name: string, body: string) {
  const bin = path.join(tmp, name);
  const log = path.join(bin, "calls");
  put(bin, "python", `#!/bin/sh\necho x >> ${log}\n${body}\n`);
  chmodSync(path.join(bin, "python"), 0o755);
  return {
    env: { PATH: `${bin}:${process.env.PATH ?? ""}`, PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0" },
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0),
  };
}
const NO_PYTEST = 'echo "$0: No module named pytest" >&2; exit 1';

type Rec = ReturnType<typeof records>[number] & { commandUsed?: string; runnerFallback?: boolean };
const run = async (
  checks: Record<string, string>,
  reply: string,
  over: Parameters<typeof direct>[2],
  env: Record<string, string | undefined>,
) => {
  const r = await direct(
    reviewer(checks, `${reply}\nREVIEW: DONE`),
    undefined,
    over,
    undefined,
    undefined,
    env,
  );
  return { r, rec: records(r.repoRoot)[0] as Rec | undefined, reason: r.outcome?.reason ?? "" };
};
const CHECKS = { [CHECK]: REGRESSION_CHECK };

// (F1) the launcher line: the project's runner proves the regression at the head and the base.
{
  const py = stubPython("f1", NO_PYTEST);
  const { r, rec, reason } = await run(CHECKS, finding(BARE), withRunner("sh {file}"), py.env);
  invariants(assert, "F1", r);
  assert(
    r.outcome?.kind === "done" && /proven=1 provenRegression=1/.test(reason),
    `(F1) a check whose runner could not start is judged with the project's runner (${reason})`,
  );
  assert(/ runnerFallback=1\b/.test(reason), `(F1) the reason counts the fallbacks (${reason})`);
  assert(py.calls() === 1, `(F1) the reviewer's own command goes first, once (${py.calls()})`);
  assert(
    rec?.command === BARE && rec.commandUsed === `sh ${CHECK}` && rec.runnerFallback === true,
    `(F1) the record holds both commands (${JSON.stringify(rec)})`,
  );
  assert(
    rec?.headRuns.length === 4 &&
      /No module named pytest/.test(rec.headRuns[0]?.tail ?? "") &&
      rec.baseRun?.exit === 0,
    "(F1) the record keeps the failed start, three head runs and a base run by the same command",
  );
}

// (F2) exit 127; the check path is quoted for the shell.
{
  const spaced = "proof-checks/a b.sh";
  const { r, rec, reason } = await run(
    { [spaced]: REGRESSION_CHECK },
    `FINDING: LOW | ${spaced} | no-such-runner-2751 '${spaced}' | a changed`,
    withRunner("sh {file}"),
    { PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0" },
  );
  invariants(assert, "F2", r);
  assert(
    /provenRegression=1/.test(reason) && rec?.commandUsed === `sh '${spaced}'`,
    `(F2) exit 127 falls back, the path quoted (${reason}; ${rec?.commandUsed})`,
  );
}

// (F3) an import error raised inside the check: pytest started, so nothing is replaced.
for (const [tag, body] of [
  ["traceback", `echo "E   ModuleNotFoundError: No module named 'pytest'"; exit 1`],
  ["inner launcher", 'echo "1 failed"; echo "$0: No module named pytest" >&2; exit 1'],
  ["another module", 'echo "$0: No module named tox" >&2; exit 1'],
] as const) {
  const py = stubPython(`f3-${tag.replace(" ", "-")}`, body);
  const { rec, reason } = await run(CHECKS, finding(BARE), withRunner("sh {file}"), py.env);
  assert(
    /proven=0/.test(reason) && rec?.runnerFallback === false && rec.commandUsed === BARE,
    `(F3 ${tag}) an error inside the check is no launcher failure (${reason}; ${JSON.stringify(rec)})`,
  );
}

// (F4) no verify.test, or one the config rules refuse: the reviewer's command alone.
for (const test of [undefined, "sh {file} | cat", "sh"]) {
  const py = stubPython(`f4-${String(test).length}`, NO_PYTEST);
  const { rec, reason } = await run(CHECKS, finding(BARE), withRunner(test), py.env);
  assert(
    /proven=0/.test(reason) && py.calls() === 1 && rec?.runnerFallback === false,
    `(F4 ${test}) without a usable runner nothing is replaced (${reason})`,
  );
  assert(
    /the runner could not start/.test(rec?.why ?? "") &&
      !/without an assertion failure/.test(rec?.why ?? ""),
    `(F4 ${test}) the reason says the runner could not start (${rec?.why})`,
  );
}

// (F5) a command that starts keeps its place; a fallback that cannot start either says so.
{
  const own = await run(CHECKS, finding(`sh ${CHECK}`), withRunner("false {file}"), {
    PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0",
  });
  assert(
    /provenRegression=1/.test(own.reason) &&
      own.rec?.runnerFallback === false &&
      own.rec.headRuns.length === 3 &&
      !/runnerFallback=/.test(own.reason),
    `(F5) a command that starts is never replaced (${own.reason})`,
  );
  const py = stubPython("f5", NO_PYTEST);
  const both = await run(CHECKS, finding(BARE), withRunner("no-such-runner-2751 {file}"), py.env);
  assert(
    /proven=0/.test(both.reason) && /the runner could not start/.test(both.rec?.why ?? ""),
    `(F5) neither runner starts: unproven, and it says why (${both.rec?.why})`,
  );
}

// (F6) the fixer is briefed with the replaced command, and the round re-runs it.
{
  const py = stubPython("f6", NO_PYTEST);
  const r = await direct(
    children(reviewer({ [CHECK]: SUBTRACT_CHECK }, `${finding(BARE, "HIGH")}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "feature.ts", ADD);
        return "fixed add";
      },
    ]),
    undefined,
    { fetchIssueBody: async () => ISSUE, ...withRunner("sh {file}") },
    undefined,
    undefined,
    { ...ON, PATH: py.env.PATH },
  );
  const reason = r.outcome?.reason ?? "";
  const rec = records(r.repoRoot)[0];
  assert(
    /rounds=1 accepted=1 fixed=1/.test(reason) && py.calls() === 1,
    `(F6) the round is judged by the replaced command (${reason || r.threw?.message})`,
  );
  assert(
    (r.briefs.find((b) => b.cwd === r.wt)?.prompt ?? "").includes(`command: \`sh ${CHECK}\``) &&
      rec?.fixRounds.some((f) => f.round === 1 && f.state === "green") === true,
    `(F6) the fixer's brief and the round's record use it (${JSON.stringify(rec?.fixRounds)})`,
  );
}

// (F10) the witness child states a bare `python -m pytest`.
{
  const W = "proof-witness/w.sh";
  const py = stubPython("f10", NO_PYTEST);
  const fixed = (wt: string) => {
    put(wt, "feature.ts", ADD);
    return "fixed add";
  };
  const asked = async (test: string | undefined, command: string) =>
    direct(
      children(
        reviewer({ [CHECK]: SUBTRACT_CHECK }, `${finding(`sh ${CHECK}`, "HIGH")}\nREVIEW: DONE`),
        [fixed],
        [],
        [
          (wt) => {
            put(wt, W, HAS_ADD);
            return `FINDING: HIGH | ${W} | ${command} | add() is there\nREVIEW: DONE`;
          },
        ],
      ),
      undefined,
      { fetchIssueBody: async () => ISSUE, ...withRunner(test) },
      undefined,
      undefined,
      { ...ON, PATH: py.env.PATH },
    );
  const r = await asked("sh {file}", `python -m pytest -q ${W}`);
  const rec = records(r.repoRoot).find((x) => x.check === W) as Rec | undefined;
  const brief = r.briefs.find(isWitnessBrief)?.prompt ?? "";
  assert(
    /rounds=1 accepted=1 fixed=1/.test(r.outcome?.reason ?? "") && py.calls() === 1,
    `(F10) the witness is judged by the project's runner everywhere (${py.calls()}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
  assert(
    rec?.runnerFallback === true &&
      rec.command === `python -m pytest -q ${W}` &&
      rec.commandUsed === `sh ${W}` &&
      rec.headRuns.length === 4 &&
      rec.baseRun?.exit === 1 &&
      rec.fixRounds.some((f) => f.round === 1 && f.state === "green"),
    `(F10) the record holds both commands and the runs (${JSON.stringify(rec)})`,
  );
  const bare = (await asked(undefined, `sh ${W}`)).briefs.find(isWitnessBrief)?.prompt ?? "";
  assert(
    /runs one test file with `sh [^`]+`/.test(brief) &&
      /exactly the command you ran/.test(brief) &&
      !/exactly the command you ran/.test(bare),
    `(F10) the witness brief shows the rendered runner, and only with one (${brief.slice(0, 80)})`,
  );
}

// (F7) a re-asked review: the first reply's finding, replaced, is still the first reply's.
{
  const py = stubPython("f7", NO_PYTEST);
  const s = seam({ ok: true, text: `${finding(BARE)}\nREVIEW: DONE`, usage: USAGE, ms: 9 });
  const r = await direct(
    reviewer(CHECKS, finding(BARE), withSession),
    undefined,
    { continueSession: s.fn, ...withRunner("sh {file}") },
    undefined,
    undefined,
    py.env,
  );
  const rec = records(r.repoRoot)[0] as Rec | undefined;
  assert(
    s.asks.length === 1 && rec?.runnerFallback === true && rec.reask === false,
    `(F7) the replaced command does not make the finding the re-ask's (${JSON.stringify(rec)})`,
  );
}

// (F8) the runner started: the exit code alone, or a later command's message, proves no launcher failure.
{
  const red = 'echo "AssertionError: x is wrong"; exit 1\n';
  const inner = 'echo "AssertionError: x is wrong"\nnosuchtool_zz\n';
  const silent = "nosuchtool_zz\n";
  for (const [tag, body, command] of [
    ["cleanup", red, `sh ${CHECK}; nosuchcleanup_zz`],
    ["inner tool", inner, `sh ${CHECK}`],
    ["silent inner tool", silent, `sh ${CHECK}`],
    ["silenced check", red, `sh ${CHECK} >/dev/null; nosuchcleanup_zz`],
    ["bare 127", "exit 127\n", `sh ${CHECK}`],
    ["bare 126", "exit 126\n", `sh ${CHECK}`],
  ] as const) {
    const { rec } = await run({ [CHECK]: body }, finding(command), withRunner("sh {file}"), {
      PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0",
    });
    assert(
      rec?.runnerFallback === false &&
        rec.headRuns.length === 1 &&
        /could not run the command/.test(rec.why) &&
        !/the runner could not start/.test(rec.why),
      `(F8 ${tag}) the check started, so nothing is replaced (${rec?.commandUsed}: ${rec?.why})`,
    );
  }
  const PY = `python -m pytest -q ${CHECK}`;
  const line = "/usr/bin/python3: No module named pytest";
  const rows: [boolean, string, number | null, string][] = [
    [true, PY, 1, line],
    [true, `env PATH=/x:/usr/bin ${PY}`, 1, `\n${line}\n`],
    [true, `pytest ${CHECK}`, 127, "sh: 1: pytest: not found"],
    [true, `pytest ${CHECK}`, 127, "/bin/sh: line 1: pytest: command not found"],
    [true, `env pytest ${CHECK}`, 127, "env: 'pytest': No such file or directory"],
    [true, `./run ${CHECK}`, 126, "/bin/sh: 1: ./run: Permission denied"],
    [false, PY, 2, line],
    [false, PY, 0, line],
    [false, PY, null, line],
    [false, PY, 1, "ImportError: No module named pytest"],
    [
      false,
      `${PY} >/dev/null 2>&1; python -m coverage report`,
      1,
      line.replace("pytest", "coverage"),
    ],
    [false, `python -m pytest -m coverage ${CHECK}`, 1, line.replace("pytest", "coverage")],
    [false, `pytest ${CHECK}`, 1, "sh: 1: pytest: not found"],
    [false, `pytest ${CHECK}`, 127, "AssertionError: x\nsh: 1: pytest: not found"],
    [false, `pytest ${CHECK}`, 127, "sh: 1: tool: not found"],
    [false, `sh ${CHECK}`, 127, `${CHECK}: 3: sh: not found`],
    [false, `pytest ${CHECK}`, 127, ""],
  ];
  for (const [want, command, exit, output] of rows)
    assert(
      runnerCouldNotStart(command, exit, output) === want,
      `(F8) ${want ? "a" : "no"} launcher failure: exit ${exit} of ${command}: ${JSON.stringify(output)}`,
    );
}

// (F8) exit 126: a program that is there and cannot be executed falls back.
{
  const { r, rec } = await run(CHECKS, finding(`/etc/passwd ${CHECK}`), withRunner("sh {file}"), {
    PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0",
  });
  assert(
    rec?.headRuns[0]?.exit === 126 && rec.runnerFallback === true && rec.verdict === "regression",
    `(F8) exit 126 falls back (${r.outcome?.reason})`,
  );
}

// (F9) the path the project's runner is handed.
for (const [file, quoted] of [
  ["proof-checks/a'b.sh", `"proof-checks/a'b.sh"`],
  ["-proof.sh", "-proof.sh"],
] as const) {
  const { rec } = await run(
    { [file]: REGRESSION_CHECK },
    `FINDING: LOW | ${file} | no-such-runner-2751 ${quoted} | a changed`,
    withRunner("sh {file}"),
    { PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0" },
  );
  assert(
    rec?.runnerFallback === false &&
      /the runner could not start; not run with the project's runner: its path/.test(rec.why),
    `(F9 ${file}) the fallback is refused, and says why (${rec?.why})`,
  );
}
{
  // Red unless it is handed a file: as a shell string, `#` would drop the path.
  const bin = path.join(tmp, "f9");
  put(
    bin,
    "needs-file",
    '#!/bin/sh\n[ $# -eq 2 ] || { echo "AssertionError: no file"; exit 1; }\n',
  );
  chmodSync(path.join(bin, "needs-file"), 0o755);
  const { rec } = await run(
    CHECKS,
    finding(`no-such-runner-2751 ${CHECK}`),
    withRunner("needs-file # {file}"),
    { PATH: `${bin}:${process.env.PATH ?? ""}`, PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0" },
  );
  assert(
    rec?.runnerFallback === true && rec.verdict === "unproven" && rec.headRuns[1]?.exit === 0,
    `(F9) the template's words reach the program as they are (${rec?.commandUsed}: ${rec?.why})`,
  );
}

// (P1) what the reviewer is shown.
{
  const off = { PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0" };
  const brief = async (test: string | undefined) =>
    ((await run({}, "", withRunner(test), off)).r.briefs[0]?.prompt ?? "").replace(
      /[0-9a-f]{40}/g,
      "SHA",
    );
  const RUNNER = "env PATH=/opt/x/bin:/usr/bin python -m pytest {file}";
  const shown = await brief(RUNNER);
  const example =
    "| env PATH=/opt/x/bin:/usr/bin python -m pytest tests/test_proof_empty_input.py |";
  assert(
    shown.includes(example) &&
      !shown.includes("| python -m pytest -q") &&
      /exactly the command you ran/.test(shown),
    "(P1) the brief's example is the project's rendered runner, and asks for the command as run",
  );
  const bare = await brief(undefined);
  assert(
    bare.includes("| python -m pytest -q tests/test_proof_empty_input.py |") &&
      !/exactly the command you ran/.test(bare) &&
      bare === (await brief("python -m pytest {file} | tail")),
    "(P1) without a usable runner the brief is the one it was",
  );
  const s = seam({ ok: true, text: "REVIEW: DONE", usage: USAGE, ms: 9 });
  const tracked = 'FINDING: HIGH | a.ts | grep -q "a = 1" a.ts | a is no longer 1';
  for (const test of [RUNNER, undefined])
    await direct(
      reviewer({}, `${tracked}\nREVIEW: DONE`, withSession),
      undefined,
      { continueSession: s.fn, ...withRunner(test) },
      undefined,
      undefined,
      off,
    );
  assert(
    s.asks[0]?.prompt.includes(RUNNER.replace("{file}", "<new check path>")) === true &&
      /exactly the command you ran/.test(s.asks[0]?.prompt ?? "") &&
      !/exactly the command you ran/.test(s.asks[1]?.prompt ?? "exactly the command you ran"),
    `(P1) the path re-ask shows it too, and only with one (${s.asks[0]?.prompt})`,
  );
}

rmSync(tmp, { recursive: true, force: true });
cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-runner");
