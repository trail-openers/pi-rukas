#!/usr/bin/env bun
/**
 * Python in a worktree imports that worktree, not the checkout an editable install names.
 *
 * The editable installs are real `.pth` installations in virtual environments. Each project is run as a
 * script (not `python -m`), with a breaking change in the worktree: without the tree's import path the test
 * reads the original checkout and stays green.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnDeveloperContinuationChild } from "../src/developer-session-continuation.ts";
import { importEnv } from "../src/lean-import-env.ts";
import { leanChildOpts } from "../src/lean/child-opts.ts";
import { projectCommandEnv } from "../src/lean-project-env.ts";
import { buildChildEnv } from "../src/spawn-child-env.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert, tempDir } from "./lib/lean-engine-fixtures.ts";
import { cleanupPytest, gate } from "./lib/lean-pytest-gate.ts";
import { cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";
import { DRAFT } from "./lib/lean-unprepared-text.ts";

const { assert, failures } = makeAssert();
const { dir: root, cleanup } = tempDir();

function put(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function project(tree: string, layout: "src" | "flat", n: number): string {
  const source = layout === "src" ? path.join(tree, "src") : tree;
  put(path.join(tree, layout === "src" ? "pyproject.toml" : "setup.py"), "");
  put(path.join(source, "proj", "__init__.py"), `n = ${String(n)}\n`);
  put(
    path.join(tree, "tests", "test_p.py"),
    "import proj\nprint(proj.__file__)\nassert proj.n == 1\n",
  );
  return source;
}

function editable(source: string, name: string): string {
  const venv = path.join(root, name);
  const made = spawnSync("python3", ["-m", "venv", "--without-pip", venv], {
    encoding: "utf8",
  });
  if (made.status !== 0) throw new Error(made.stderr);
  const python = path.join(venv, "bin", "python3");
  const site = spawnSync(
    python,
    ["-c", "import sysconfig; print(sysconfig.get_path('purelib'))"],
    { encoding: "utf8" },
  );
  if (site.status !== 0) throw new Error(site.stderr);
  put(path.join(site.stdout.trim(), "editable.pth"), `${source}\n`);
  return python;
}

try {
  for (const layout of ["src", "flat"] as const) {
    const original = path.join(root, `${layout}-original`);
    const worktree = path.join(root, `${layout}-worktree`);
    const originalSource = project(original, layout, 1);
    project(worktree, layout, 2);
    const python = editable(originalSource, `${layout}-venv`);
    const env = projectCommandEnv({ ...process.env, PYTHONPATH: "caller" }, worktree);
    const expected = [layout === "src" ? path.join(worktree, "src") : undefined, worktree, "caller"]
      .filter((entry): entry is string => entry !== undefined)
      .join(path.delimiter);
    assert(env.PYTHONPATH === expected, `${layout}: the worktree import path comes first`);
    const stale = spawnSync(python, ["tests/test_p.py"], {
      cwd: worktree,
      env: { ...env, PYTHONPATH: "caller" },
      encoding: "utf8",
    });
    assert(stale.status === 0, `${layout}: without the tree path the editable install stays green`);
    const ran = spawnSync(python, ["tests/test_p.py"], {
      cwd: worktree,
      env,
      encoding: "utf8",
    });
    assert(ran.status !== 0, `${layout}: the breaking worktree change is red`);
    assert(
      ran.stdout.includes(path.join(worktree, layout === "src" ? "src" : "", "proj", "__init__.py")),
      `${layout}: the test imported the worktree package (${ran.stdout}${ran.stderr})`,
    );
  }

  const gated = await gate(
    {
      "pytest.ini": "",
      "pyproject.toml": "",
      "src/proj/__init__.py": "n = 1\n",
      "tests/test_p.py": "import proj\ndef test_n():\n    assert proj.n == 1\n",
    },
    { "src/proj/__init__.py": "n = 2\n" },
    {
      setup: async (dir, _wt, standIn) => {
        const python = editable(path.join(dir, "src"), "gate-venv");
        return `${path.dirname(python)}:${standIn}:${process.env.PATH ?? ""}`;
      },
    },
  );
  assert(gated.v.verdict === "red", `the driver gate sees the editable src-layout regression (${gated.said})`);
  const flatGated = await gate(
    {
      "pytest.ini": "",
      "setup.py": "",
      "proj/__init__.py": "n = 1\n",
      "tests/test_p.py": "import proj\ndef test_n():\n    assert proj.n == 1\n",
    },
    { "proj/__init__.py": "n = 2\n" },
    {
      setup: async (dir, _wt, standIn) => {
        const python = editable(dir, "flat-gate-venv");
        return `${path.dirname(python)}:${standIn}:${process.env.PATH ?? ""}`;
      },
    },
  );
  assert(
    flatGated.v.verdict === "red",
    `the driver gate sees the flat-layout regression without python -m (${flatGated.said})`,
  );

  const childTree = path.join(root, "child");
  project(childTree, "src", 1);
  const plan = {
    subagentGuardEnabled: false,
    trustChild: false,
    forge: { keepsLogin: false },
    ready: Promise.resolve(),
    stopForgeBroker: () => {},
  };
  await withEnv({ PYTHONPATH: "caller" }, async () => {
    const child = buildChildEnv(
      "developer",
      plan,
      undefined,
      undefined,
      undefined,
      childTree,
    );
    assert(
      child.PYTHONPATH === `${path.join(childTree, "src")}:${childTree}:caller`,
      "a child gets the same worktree import path",
    );
    assert(leanChildOpts(false).importsFromCwd === true, "lean children opt into tree imports");
  });

  const rig = await unpreparedRig({
    files: { "setup.py": "", "src/p/__init__.py": "" },
  });
  await rig.verb(DRAFT, { PYTHONPATH: "lib" });
  const imports = rig.imports();
  assert(
    imports.length >= 2 &&
      imports.every((line) => {
        const [at] = line.split(" ");
        return line === `${at} ${path.join(at, "src")}:${at}:lib`;
      }),
    `every child of a run imports from its own tree (${imports.join(" | ")})`,
  );

  const resumed = path.join(root, "resumed");
  put(path.join(resumed, "setup.py"), "");
  put(path.join(resumed, "session.jsonl"), "");
  let resumedPath: string | undefined;
  const spawn = ((_command: string, _argv: string[], options: { env: Record<string, string> }) => {
    resumedPath = options.env.PYTHONPATH;
    throw new Error("not started");
  }) as never;
  await withEnv({ PYTHONPATH: "lib", PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" }, () =>
    spawnDeveloperContinuationChild(
      {
        transcriptPath: path.join(resumed, "session.jsonl"),
        role: "developer",
        cwd: resumed,
        writeFence: { root: resumed, repo: resumed, scratch: resumed },
        boundMs: 5000,
        prompt: "x",
      },
      { spawn },
    ),
  );
  assert(
    resumedPath === `${resumed}:lib`,
    `a resumed child imports from its own directory (${String(resumedPath)})`,
  );

  const valued = path.join(root, "valued");
  put(path.join(valued, "setup.py"), "");
  assert(
    importEnv(valued, { PYTHONPATH: ".:/x::lib" }).PYTHONPATH ===
      `${valued}:.:/x::lib`,
    "the caller's relative and empty PYTHONPATH entries stay behind the tree",
  );
  const packagedSrc = path.join(root, "packaged-src");
  put(path.join(packagedSrc, "src", "__init__.py"), "");
  put(path.join(packagedSrc, "setup.cfg"), "");
  assert(
    importEnv(packagedSrc, {}).PYTHONPATH === `${path.join(packagedSrc, "src")}:${packagedSrc}`,
    "a src directory is included even when it is itself a package",
  );

  const markerOnly = path.join(root, "marker-only");
  put(path.join(markerOnly, "pytest.ini"), "");
  put(path.join(markerOnly, "tests", "test_p.py"), "");
  assert(importEnv(markerOnly, {}).PYTHONPATH === markerOnly, "pytest's root files identify a Python project");

  const plain = path.join(root, "plain");
  put(path.join(plain, "package.json"), "{}\n");
  put(path.join(plain, "src", "index.js"), "");
  const plainEnv = projectCommandEnv({ ...process.env, PYTHONPATH: "caller" }, plain);
  assert(plainEnv.PYTHONPATH === "caller", "a project without Python keeps its caller PYTHONPATH");
} finally {
  cleanupUnprepared();
  cleanupPytest();
  cleanup();
}
process.exit(failures());
