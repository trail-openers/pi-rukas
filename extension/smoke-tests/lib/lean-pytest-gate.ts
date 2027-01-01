/**
 * lib/lean-pytest-gate — the direct gate over two commits of a pytest project, with a real repository and
 * the real executor, for the suites that ask what it makes of pytest's names.
 *
 * The stand-in is as strict as pytest where the gate depends on it: an operand must be a path that exists
 * (a report's own `tests.test_a::test_x` is none, exit 4), the report names a test by its file's dotted path
 * from the rootdir, its classes and its parameters, a module that cannot be imported is reported by its
 * name alone and stops the run (exit 2), and a `__pycache__` stays behind. `real` takes the host's pytest.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import { directVerifyOutcome } from "../../src/lean-direct-verify.ts";
import { loadWorkConfig } from "../../src/lean/config.ts";
import { specifyWorktreePath } from "../../src/lean/specify-tree.ts";
import { withEnv } from "./env-scope.ts";
import { gitTestEnv } from "./git-test-env.ts";
import { tempGitRepo, worktreeCommit } from "./lean-spec-intake-fixtures.ts";

export const bin = mkdtempSync(path.join(tmpdir(), "pytest-gate-"));
const log = path.join(bin, "log");
writeFileSync(
  path.join(bin, "pytest"),
  `#!/usr/bin/env python3
import os, pathlib, sys, types, unittest
from xml.sax.saxutils import quoteattr
def flag(name): return next((a.split("=", 1)[1] for a in sys.argv if a.startswith(name + "=")), None)
report, cwd = flag("--junitxml"), pathlib.Path.cwd()
root = cwd / (flag("--rootdir") or ".")
open(${JSON.stringify(log)}, "a").write(" ".join([os.environ.get("GH_TOKEN", "-")] + sys.argv[1:]) + "\\n")
def end(cases, code):
    if report: open(report, "w").write("<testsuites>" + "".join(cases) + "</testsuites>")
    sys.exit(code)
def parametrize(_, values):
    def mark(f): f.values = values; return f
    return mark
sys.modules["pytest"] = types.SimpleNamespace(mark=types.SimpleNamespace(parametrize=parametrize))
ini = cwd / "pytest.ini"
if (cwd / "conftest.py").exists() or (ini.exists() and "pythonpath" in ini.read_text()): sys.path.insert(0, str(cwd))
files = []
for a in [a for a in sys.argv[1:] if not a.startswith("-")]:
    p = cwd / a
    if not p.exists():
        print("ERROR: file or directory not found: " + a, file=sys.stderr); end([], 4)
    files += [f for f in ([p] if p.is_file() else sorted({*p.rglob("test_*.py"), *p.rglob("*_test.py")})) if f not in files]
tests, errors = [], []
def collect(scope, label):
    for k, v in list(scope.items()):
        if k.startswith("Test"): collect(vars(v), label + "." + k)
        elif k.startswith("test_"):
            args = [()] if "self" not in v.__code__.co_varnames[:1] else [(None,)]
            for value in getattr(v, "values", [None]):
                tests.append((label, k if value is None else f"{k}[{value}]", v, args[0] if value is None else args[0] + (value,)))
for f in files:
    (f.parent / "__pycache__").mkdir(exist_ok=True)
    (f.parent / "__pycache__" / "x.pyc").write_text("x")
    label, scope = ".".join(f.relative_to(root).with_suffix("").parts), {}
    try: exec(f.read_text(), scope)
    except Exception: errors.append(f'<testcase classname="" name="{label}"><error/></testcase>')
    else: collect(scope, label)
if errors: end(errors, 2)
cases, bad = [], 0
for label, name, test, args in tests:
    try: test(*args); inner = ""
    except unittest.SkipTest: continue
    except AssertionError: inner, bad = "<failure/>", 1
    cases.append(f"<testcase classname={quoteattr(label)} name={quoteattr(name)}>{inner}</testcase>")
end(cases, bad)
`,
);
chmodSync(path.join(bin, "pytest"), 0o755);
/** A PATH with git and no pytest. */
export const bare = path.join(bin, "bare");
mkdirSync(bare);
symlinkSync(Bun.which("git") ?? "", path.join(bare, "git"));
export const cleanupPytest = (): void => rmSync(bin, { recursive: true, force: true });

/** The gate over `base` and, on the run's branch, `head`; `ran` is one line per runner start. */
export async function gate(
  base: Record<string, string>,
  head: Record<string, string>,
  opts: {
    prepared?: boolean;
    env?: Record<string, string>;
    PATH?: string;
    real?: boolean;
    body?: string;
    setup?: (dir: string, wt: string, bin: string) => Promise<string>;
    /** Run the same gate again with tree-local Python imports removed at the executor boundary. */
    noFixControl?: boolean;
  } = {},
) {
  const { dir, cleanup } = tempGitRepo("pytest-gate");
  const baseSha = worktreeCommit(dir, { README: "x\n", ...base });
  const wt = specifyWorktreePath(dir, 7);
  const branch = "lean/issue-7";
  await execp("git", {
    argv: ["worktree", "add", "-q", "-b", branch, wt, baseSha],
    cwd: dir,
    env: gitTestEnv(),
  });
  worktreeCommit(wt, { note: "the change\n", ...head });
  rmSync(log, { force: true });
  const ownPythonPath = opts.env?.PYTHONPATH ?? process.env.PYTHONPATH;
  try {
    const PATH = (await opts.setup?.(dir, wt, bin)) ?? opts.PATH;
    return await withEnv(
      {
        PATH:
          PATH ?? (opts.real === true ? process.env.PATH : `${bin}:${process.env.PATH ?? ""}`),
        GH_TOKEN: "secret",
        ...opts.env,
      },
      async () => {
        const verify = (disableImports: boolean) => {
          const exec = ((cmd: string, o: object) => {
            if (!disableImports) return execp(cmd, o);
            const options = o as { env?: Record<string, string | undefined> };
            if (options.env?.PYTHONPATH === undefined) return execp(cmd, o);
            const env = { ...options.env };
            if (ownPythonPath === undefined) Reflect.deleteProperty(env, "PYTHONPATH");
            else env.PYTHONPATH = ownPythonPath;
            return execp(cmd, { ...options, env });
          }) as never;
          return directVerifyOutcome(
            {
              repoRoot: dir,
              issue: 7,
              run: { branch, baseSha, deadlineMs: undefined, notConfigured: opts.prepared !== true },
              now: Date.now,
              reserveMs: 0,
            },
            {
              exec,
              loadConfig: (root, sha) => loadWorkConfig(execp, root, sha),
              fetchIssueBody: async () => opts.body ?? "",
            },
          );
        };
        const v = await verify(false);
        const ran = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
        const withoutFix = opts.noFixControl === true ? await verify(true) : undefined;
        const { stdout } = await execp("git", {
          argv: ["status", "--porcelain"],
          cwd: wt,
          env: gitTestEnv(),
        });
        return { v, withoutFix, ran, dirt: stdout, said: `${v.verdict}: ${v.reason}` };
      },
    );
  } finally {
    cleanup();
  }
}
