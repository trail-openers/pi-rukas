/**
 * lib/lean-pytest-gate — the direct gate over two commits of a pytest project, with a real repository and
 * the real executor, for the suites that ask what it makes of pytest's names.
 *
 * The stand-in is as strict as pytest where the gate depends on it: an operand must be a path that exists
 * (a report's own `tests.test_a::test_x` is none, exit 4), the report names a test by its file's dotted path
 * from the rootdir, its classes and its parameters, a module that cannot be imported is reported by its
 * name alone, all of a package whose `conftest.py` raises by the package's name, and either stops the run
 * (exit 2) unless it is told to go on, a test may skip itself, and a `__pycache__` stays behind. `real` takes the host's pytest.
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
class Skipped(Exception): pass
def skip(why): raise Skipped(why)
sys.modules["pytest"] = types.SimpleNamespace(mark=types.SimpleNamespace(parametrize=parametrize), skip=skip)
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
    setup = [d / n for d in reversed(f.relative_to(cwd).parents) for n in ("conftest.py", "__init__.py")]
    for part in [cwd / s for s in setup if (cwd / s).exists()] + [f]:
        try: exec(part.read_text(), scope if part == f else {})
        except Exception:
            if part.name == "conftest.py": label = ".".join(part.parent.relative_to(root).parts)
            error = f'<testcase classname="" name="{label}"><error/></testcase>'
            if error not in errors: errors.append(error)
            break
    else: collect(scope, label)
if errors and "--continue-on-collection-errors" not in sys.argv: end(errors, 2)
cases, bad = errors, 1 if errors else 0
for label, name, test, args in tests:
    try: test(*args); inner = ""
    except AssertionError: inner, bad = "<failure/>", 1
    except (Skipped, unittest.SkipTest): inner = "<skipped/>"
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

/** `setup` prepares the clone before the gate and answers the PATH to run it with.
 * The gate over `base` and, on the run's branch, `head`; `ran` is one line per runner start. */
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
  try {
    const PATH = (await opts.setup?.(dir, wt, bin)) ?? opts.PATH;
    return await withEnv(
      { PATH: PATH ?? (opts.real === true ? process.env.PATH : `${bin}:${process.env.PATH ?? ""}`), GH_TOKEN: "secret", ...opts.env },
      async () => {
        const v = await directVerifyOutcome(
          {
            repoRoot: dir,
            issue: 7,
            run: { branch, baseSha, deadlineMs: undefined, notConfigured: opts.prepared !== true },
            now: Date.now,
            reserveMs: 0,
          },
          {
            exec: ((cmd: string, o: object) => execp(cmd, o)) as never,
            loadConfig: (root, sha) => loadWorkConfig(execp, root, sha),
            fetchIssueBody: async () => opts.body ?? "",
          },
        );
        const { stdout } = await execp("git", {
          argv: ["status", "--porcelain"],
          cwd: wt,
          env: gitTestEnv(),
        });
        const ran = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
        return { v, ran, dirt: stdout, said: `${v.verdict}: ${v.reason}` };
      },
    );
  } finally {
    cleanup();
  }
}
