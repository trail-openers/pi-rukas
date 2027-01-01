#!/usr/bin/env bun
/**
 * Python started in a run's tree imports the project from that tree, though an editable install names the main
 * checkout (`lean-import-env.ts`): in the direct gate over real commits, in a child's shell and in every child
 * of a whole run.
 *
 * Each stand-in row has a virtual environment of its own and writes what an editable install leaves
 * there, a path file or an import finder. The src and flat rows also install for real with pip, pytest and
 * setuptools in one isolated environment, so the required editable-install coverage cannot silently vanish.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnDeveloperContinuationChild } from "../src/developer-session-continuation.ts";
import { directDeps } from "../src/lean-direct-handler.ts";
import { spawnSpecialist } from "../src/spawn.ts";
import { importEnv } from "../src/lean-import-env.ts";
import { withEnv } from "./lib/env-scope.ts";
import { e2eAgentEndLine } from "./lib/lean-direct-e2e-seats.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupPytest, gate } from "./lib/lean-pytest-gate.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";
import { DRAFT } from "./lib/lean-unprepared-text.ts";

const { assert, failures } = makeAssert();
const root = realpathSync(mkdtempSync(path.join(tmpdir(), "worktree-imports-")));
const run = (cmd: string, ...args: string[]): string => {
  const r = spawnSync(cmd, args, { encoding: "utf8", cwd: root });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const HOST = "import json, sys; print(json.dumps([p for p in sys.path if p.endswith('-packages')]))";
const packages = JSON.parse(run("python3", "-c", HOST)) as string[];
const tools = path.join(root, "tools");
run("python3", "-m", "venv", tools);
const toolsPython = path.join(tools, "bin/python3");
run(toolsPython, "-m", "pip", "install", "-q", "pytest", "setuptools");

/** A virtual environment that sees the host's packages, and `add` after them. */
let made = 0;
function venv(add: Record<string, string>): string {
  const dir = path.join(root, `venv${String(++made)}`);
  run("python3", "-m", "venv", "--without-pip", dir);
  const site = run(path.join(dir, "bin/python3"), "-c", "import sysconfig; print(sysconfig.get_path('purelib'))");
  for (const [name, text] of Object.entries({ "host.pth": `${packages.join("\n")}\n`, ...add }))
    writeFileSync(path.join(site, name), text);
  return path.join(dir, "bin");
}

/** The finder of an editable install that maps names to files: python asks it last. */
const finder = (from: string): string => `import sys
from importlib.machinery import PathFinder
class Finder:
    @classmethod
    def find_spec(cls, name, path=None, target=None):
        return PathFinder.find_spec(name, [${JSON.stringify(from)}]) if name == "proj" else None
sys.meta_path.append(Finder)
`;

const project = (dirs: string): string =>
  `[build-system]\nrequires = ["setuptools"]\nbuild-backend = "setuptools.build_meta"\n[project]\nname = "proj"\nversion = "1"\n${dirs}`;
const TESTS = { ".gitignore": "__pycache__\n*.egg-info\nbuild\n", "pytest.ini": "", "tests/test_p.py": "import proj\ndef test_n():\n    assert proj.n == 1\ndef test_ok():\n    pass\n" };
const src = { ...TESTS, "src/proj/__init__.py": "n = 1\n", "pyproject.toml": project('[tool.setuptools.packages.find]\nwhere = ["src"]\n') };
const flat = { ...TESTS, "proj/__init__.py": "n = 1\n", "pyproject.toml": project('[tool.setuptools]\npackages = ["proj"]\n') };
/** A second package at the root keeps setuptools from writing a plain path. */
const mixed = { ...src, "extra/__init__.py": "", "pyproject.toml": project('[tool.setuptools]\npackages = ["proj", "extra"]\npackage-dir = {"" = "src", "extra" = "extra"}\n') };
const rows: [string, Record<string, string>, "path" | "finder", string[]][] = [
  ["src layout, by path", src, "path", []],
  ["src layout, by finder", mixed, "finder", []],
  ["flat layout, by finder", flat, "finder", []],
  ["flat layout, by path", flat, "path", ["--config-settings", "editable_mode=compat"]],
];

/** What a child's own shell imports: a stand-in `pi`, started as the direct seat is. The resolver keeps the
 * first one it found, so this one hands over to the whole run's. */
const pi = path.join(root, "pi-stub");
const shown = path.join(root, "shown");
writeFileSync(
  pi,
  `#!/bin/sh\n[ "$1" = "--version" ] && { echo 0.0.0; exit 0; }\n[ "$PI_ENSEMBLE_PI_BIN" = "$0" ] || exec "$PI_ENSEMBLE_PI_BIN" "$@"\nIFS= read -r KICKOFF\npython3 -c 'import proj; print(proj.__file__)' > ${shown} 2>&1\nprintf '%s\\n' '${e2eAgentEndLine("done")}'\nwhile IFS= read -r LINE; do :; done\n`,
);
chmodSync(pi, 0o755);
async function childImports(repoRoot: string, cwd: string, PATH: string): Promise<string> {
  const ctx = { repoRoot, issue: 7, run: { counters: {}, steps: [] }, steps: [] } as never;
  const env = { PATH, PI_ENSEMBLE_PI_BIN: pi, PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1", PI_ENSEMBLE_QUIET_STATUS: "1" };
  await withEnv(env, () => directDeps(true, repoRoot, ctx).dispatch({ role: "developer", prompt: "x", cwd } as never, {} as never));
  return readFileSync(shown, "utf8").trim();
}

const realRows = ["src layout, by finder", "flat layout, by finder"];
const realSeen = new Set<string>();
for (const kind of ["stand-in", "pip"])
  for (const [label, files, mode, args] of rows) {
    if (kind === "pip" && !realRows.includes(label)) continue;
    const code = files === flat ? "proj/__init__.py" : "src/proj/__init__.py";
    for (const [change, text, verdict] of [
      ["a breaking change", "n = 2\n", "red"],
      ["a harmless one", "n = 1  # one\n", "green"],
    ] as const) {
      let seen = "";
      let inTree = "";
      let unaided = "";
      let how = "";
      const r = await gate(files, { [code]: text }, {
        env: { PYTHONPATH: "caller-lib" },
        noFixControl: kind === "pip" && change === "a breaking change",
        setup: async (dir, wt, standIn) => {
          const from = path.join(dir, path.dirname(path.dirname(code)));
          const left = mode === "path" ? { "e.pth": `${from}\n` } : { "e.pth": "import e_finder\n", "e_finder.py": finder(from) };
          const bin = kind === "pip" ? path.join(tools, "bin") : venv(left);
          const python = path.join(bin, "python3");
          if (kind === "pip") {
            run(python, "-m", "pip", "install", "-q", "--no-index", "--no-deps", "--no-build-isolation", ...args, "-e", dir);
            how = run("sh", "-c", `ls ${path.dirname(bin)}/lib*/python*/site-packages | grep -c finder || true`);
            writeFileSync(path.join(bin, "pytest"), `#!${python}\nimport sys, pytest\nsys.exit(pytest.main())\n`);
            chmodSync(path.join(bin, "pytest"), 0o755);
          }
          const PATH = `${bin}:${kind === "pip" ? "" : `${standIn}:`}${process.env.PATH ?? ""}`;
          unaided = run("sh", "-c", `cd ${wt}/tests && ${python} -c 'import proj; print(proj.__file__)'`);
          assert(unaided === path.join(dir, code), `${kind}, ${label}: the install itself names the main checkout (${unaided})`);
          seen = await childImports(dir, wt, PATH);
          inTree = path.join(wt, code);
          return PATH;
        },
      });
      if (kind === "pip") {
        realSeen.add(label);
        assert((how !== "0") === (mode === "finder"), `${kind}, ${label}: setuptools installed it so (${how})`);
      }
      assert(r.v.verdict === verdict, `${kind}, ${label}, ${change}: ${verdict} (${r.said})`);
      if (kind === "pip" && change === "a breaking change")
        assert(
          r.withoutFix?.verdict === "green",
          `${kind}, ${label}: without tree imports the breaking change is green (${r.withoutFix?.verdict ?? "missing"})`,
        );
      assert(seen === inTree, `${kind}, ${label}, ${change}: a child's shell imports from its tree (${seen})`);
    }
  }
assert(realRows.every((label) => realSeen.has(label)), `real editable-install rows ran: ${[...realSeen].join(", ")}`);

// ── the value itself ───────────────────────────────────────────────────────────────────────────────
{
  const tree = (name: string, files: string[]): string => {
    for (const f of files) {
      mkdirSync(path.dirname(path.join(root, name, f)), { recursive: true });
      writeFileSync(path.join(root, name, f), "");
    }
    return path.join(root, name);
  };
  for (const [label, files, own, want] of [
    ["no python", ["package.json", "src/a.ts"], ".", undefined],
    ["a manifest", ["setup.py"], undefined, "T"],
    ["a top-level package", ["p/__init__.py"], "", "T"],
    ["src beside a manifest", ["pyproject.toml", "src/p/__init__.py"], undefined, "T/src:T"],
    ["a src that is a package", ["src/__init__.py", "src/types.py"], undefined, "T/src:T"],
    ["a file named src", ["setup.cfg", "src"], undefined, "T"],
    ["the caller's relative and empty entries", ["setup.py"], ".:/x::lib", "T:.:/x::lib"],
  ] as [string, string[], string | undefined, string | undefined][]) {
    const dir = tree(label.replaceAll(/\W/g, "-"), files);
    const got = importEnv(dir, own === undefined ? {} : { PYTHONPATH: own }).PYTHONPATH;
    assert(got === want?.replaceAll("T", dir), `${label}: ${String(want)} (${String(got)})`);
  }
  assert(importEnv(path.join(root, "gone")).PYTHONPATH === undefined, "a tree that is not there: nothing");
}

// ── a driver-cycle child gets the same default even when a wrapper drops the explicit flag ───────
{
  const cwd = path.join(root, "cycle-child");
  mkdirSync(path.join(cwd, "src", "proj"), { recursive: true });
  writeFileSync(path.join(cwd, "setup.py"), "");
  writeFileSync(path.join(cwd, "src", "proj", "__init__.py"), "n = 1\n");
  rmSync(shown, { force: true });
  const env = {
    PATH: process.env.PATH ?? "",
    PI_ENSEMBLE_PI_BIN: pi,
    PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
    PI_ENSEMBLE_QUIET_STATUS: "1",
  };
  await withEnv(env, () =>
    spawnSpecialist(
      { role: "developer", prompt: "x", cwd },
      { workCycleTrust: true, sessionRepoRoot: root, processGroup: true },
    ),
  );
  assert(
    readFileSync(shown, "utf8").trim() === path.join(cwd, "src", "proj", "__init__.py"),
    "a driver-cycle child imports from its own tree without a separately forwarded flag",
  );
}

// ── every child of a whole run ─────────────────────────────────────────────────────────────────────
for (const [label, files, own, want] of [
  ["a python project", { "setup.py": "", "src/p/__init__.py": "" }, "lib", (at: string) => `${at} ${at}/src:${at}:lib`],
  ["a project without python", {}, "lib", (at: string) => `${at} lib`],
  ["a project without python or a value", {}, undefined, (at: string) => `${at} unset`],
] as [string, Record<string, string>, string | undefined, (at: string) => string][]) {
  const rig = await unpreparedRig({ files });
  const r = await rig.verb(DRAFT, { PYTHONPATH: own });
  const got = rig.imports();
  assert(
    got.length >= 2 && got.every((l) => l === want(l.split(" ")[0] ?? "")),
    `${label}: each child imports from its own directory (${r.walk} ${got.join(" | ")})`,
  );
}

// ── the fixer's second turn, which resumes a session outside the ordinary spawn ────────────────────
{
  const cwd = path.join(root, "resumed");
  mkdirSync(cwd);
  for (const file of ["setup.py", "session.jsonl"]) writeFileSync(path.join(cwd, file), "");
  let seen: string | undefined;
  const spawn = ((_cmd: string, _argv: string[], o: { env: Record<string, string> }) => {
    seen = o.env.PYTHONPATH;
    throw new Error("not started");
  }) as never;
  await withEnv({ PYTHONPATH: "lib", PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" }, () =>
    spawnDeveloperContinuationChild(
      { transcriptPath: path.join(cwd, "session.jsonl"), role: "developer", cwd, writeFence: { root: cwd, repo: cwd, scratch: cwd }, boundMs: 5000, prompt: "x" },
      { spawn },
    ),
  );
  assert(seen === `${cwd}:lib`, `a resumed child imports from its own directory (${String(seen)})`);
}

rmSync(root, { recursive: true, force: true });
cleanupUnprepared();
cleanupRoots();
cleanupPytest();
process.exit(failures());
