#!/usr/bin/env bun
/**
 * Python in a driver tree imports that tree, not the checkout named by an editable install.
 * The real-install rows use plain Python assertions so the test needs no network or pytest.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import type { ProofRunRecord } from "../src/lean-direct-proof-record.ts";
import { proveFinding } from "../src/lean-direct-proof-review-checks.ts";
import { importEnv, importTreeFor } from "../src/lean-import-env.ts";
import { projectCommandEnv } from "../src/lean-project-env.ts";
import { leanChildOpts } from "../src/lean/child-opts.ts";
import { runTestFile } from "../src/lean/specify-proof.ts";
import { runTier } from "../src/lean/verify-steps.ts";
import { buildSpawnChildEnv } from "../src/spawn-child-env.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const root = mkdtempSync(path.join(tmpdir(), "lean-worktree-imports-"));
const childTmp = mkdtempSync(path.join(tmpdir(), "lean-worktree-imports-child-"));
const put = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const run = (cmd: string, args: string[], cwd = root): string => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const join = (...parts: string[]): string => parts.join(path.delimiter);
const original = path.join(root, "original");
const base = path.join(root, "base");
const srcHead = path.join(root, "src-head");
const manifestless = path.join(root, "manifestless");
const flatHead = path.join(root, "flat-head");
const nonPython = path.join(root, "non-python");
const venv = path.join(root, "venv");
const python = path.join(venv, "bin", "python3");
const setup = (tree: string, layout: "src" | "flat", value: number): void => {
  const packageDir = layout === "src" ? path.join(tree, "src", "proj") : path.join(tree, "proj");
  put(path.join(packageDir, "__init__.py"), `n = ${String(value)}\n`);
  put(
    path.join(tree, "setup.py"),
    layout === "src"
      ? 'from setuptools import setup\nsetup(name="proj", version="1", package_dir={"": "src"}, packages=["proj"])\n'
      : 'from setuptools import setup\nsetup(name="proj", version="1", packages=["proj"])\n',
  );
  put(path.join(tree, "tests", "__init__.py"), "");
  put(
    path.join(tree, "tests", "check.py"),
    `import proj\nassert proj.n == 1, "tests/check.py: " + proj.__file__\n`,
  );
};

try {
  setup(original, "src", 1);
  setup(base, "src", 2);
  setup(srcHead, "src", 3);
  setup(manifestless, "src", 3);
  setup(flatHead, "flat", 3);
  rmSync(path.join(base, "setup.py"));
  rmSync(path.join(base, "tests", "__init__.py"));
  rmSync(path.join(manifestless, "setup.py"));
  rmSync(path.join(manifestless, "tests", "__init__.py"));
  put(path.join(nonPython, "package.json"), "{}\n");
  put(path.join(nonPython, "src", "a.ts"), "export {};\n");

  // Install the ORIGINAL checkout editable. The worktrees deliberately have different bytes.
  run("python3", ["-m", "venv", "--system-site-packages", venv]);
  run(python, ["-m", "ensurepip", "--upgrade"]);
  run(python, [
    "-m",
    "pip",
    "install",
    "-q",
    "--no-index",
    "--no-deps",
    "--no-build-isolation",
    "-e",
    original,
  ]);

  const withCallerPath = async <T>(body: () => Promise<T>): Promise<T> => {
    const had = Object.hasOwn(process.env, "PYTHONPATH");
    const previous = process.env.PYTHONPATH;
    process.env.PYTHONPATH = "caller-lib";
    try {
      return await body();
    } finally {
      if (had && previous !== undefined) process.env.PYTHONPATH = previous;
      else Reflect.deleteProperty(process.env, "PYTHONPATH");
    }
  };

  const withoutTreeImports = async (tree: string): Promise<boolean> =>
    execp(python, {
      argv: ["tests/check.py"],
      cwd: tree,
      env: projectCommandEnv(process.env),
    }).then(
      () => true,
      () => false,
    );

  await withCallerPath(async () => {
    const env = projectCommandEnv(process.env, srcHead);
    assert(
      env.PYTHONPATH === join(path.join(srcHead, "src"), srcHead, "caller-lib"),
      `src tree entries lead and the caller path stays behind (${String(env.PYTHONPATH)})`,
    );
    assert(
      projectCommandEnv(process.env, base).PYTHONPATH ===
        join(path.join(base, "src"), base, "caller-lib"),
      "the base tree gets its own entries",
    );
    assert(
      projectCommandEnv(process.env, nonPython).PYTHONPATH === "caller-lib",
      "a project without Python keeps the caller environment",
    );
    assert(
      projectCommandEnv({ PYTHONPATH: "" }, srcHead).PYTHONPATH ===
        join(path.join(srcHead, "src"), srcHead, ""),
      "an explicitly empty caller entry is preserved",
    );

    const proofRuns: ProofRunRecord[] = [];
    put(
      path.join(srcHead, "proof.sh"),
      `printf 'PYTHONPATH=%s\\n' "$PYTHONPATH"\necho AssertionError\nexit 1\n`,
    );
    await proveFinding(
      srcHead,
      { severity: "HIGH", check: "proof.sh", command: "sh proof.sh", claim: "red" },
      { runs: proofRuns },
    );
    assert(
      proofRuns.length > 0 &&
        proofRuns.every((run) =>
          run.tail.includes(join(path.join(srcHead, "src"), srcHead, "caller-lib")),
        ),
      "a Python proof check gets the tree roots ahead of the caller path",
    );

    put(
      path.join(nonPython, "proof.sh"),
      `printf 'PYTHONPATH=%s\\n' "$PYTHONPATH"\necho AssertionError\nexit 1\n`,
    );
    const nonPythonRuns: ProofRunRecord[] = [];
    await proveFinding(
      nonPython,
      { severity: "HIGH", check: "proof.sh", command: "sh proof.sh", claim: "red" },
      { runs: nonPythonRuns },
    );
    assert(
      nonPythonRuns.length > 0 && nonPythonRuns.every((run) => !run.tail.includes("caller-lib")),
      "a non-Python proof check does not inherit the caller path",
    );

    // A breaking worktree change must be red through the driver's per-file runner.
    const srcProof = await runTestFile(execp, {
      wt: srcHead,
      template: `${python} {file}`,
      file: "tests/check.py",
    });
    assert(
      srcProof.kind === "red",
      `src editable install: the breaking change is red (${srcProof.kind})`,
    );
    assert(
      await withoutTreeImports(srcHead),
      "the src control is green without the tree prefix, so the regression fails on unfixed code",
    );
    const manifestlessProof = await runTestFile(execp, {
      wt: manifestless,
      template: `${python} {file}`,
      file: "tests/check.py",
    });
    assert(
      manifestlessProof.kind === "red",
      `a src package without a packaging manifest is red (${manifestlessProof.kind})`,
    );
    assert(
      await withoutTreeImports(manifestless),
      "the manifest-less control is green without the tree prefix",
    );
    const tier = await runTier("full", `${python} tests/check.py`, srcHead, execp);
    assert(
      tier.kind === "fail",
      `the full driver tier also sees the breaking change (${tier.kind})`,
    );
    const customProof = await runTestFile(execp, {
      wt: srcHead,
      template: `${python} {file}`,
      file: "tests/check.py",
      limits: { env: { ...process.env, PYTHONPATH: "custom-lib" } },
    });
    assert(customProof.kind === "red", "an explicit runner environment gets the tree imports too");
    const prefixed = importEnv(srcHead, { PYTHONPATH: "caller-lib" });
    assert(
      importEnv(srcHead, { PYTHONPATH: prefixed.PYTHONPATH }).PYTHONPATH === undefined,
      "applying the tree prefix twice does not duplicate entries",
    );

    // python -m has the same requirement for a src layout.
    const moduleRun = await execp(python, {
      argv: ["-m", "tests.check"],
      cwd: srcHead,
      env: projectCommandEnv(process.env, srcHead),
    }).then(
      () => ({ code: 0 }),
      (err: { code?: unknown }) => ({ code: err.code }),
    );
    assert(
      typeof moduleRun.code === "number" && moduleRun.code !== 0,
      "src editable install: python -m also sees the breaking change",
    );

    // A flat layout started as a script, without python -m, must behave likewise.
    const flatProof = await runTestFile(execp, {
      wt: flatHead,
      template: `${python} {file}`,
      file: "tests/check.py",
    });
    assert(
      flatProof.kind === "red",
      `flat editable install: the breaking change is red (${flatProof.kind})`,
    );
    assert(
      await withoutTreeImports(flatHead),
      "the flat control is green without the tree prefix, so the regression fails on unfixed code",
    );

    // The base run imports the base tree, not the original editable checkout.
    put(
      path.join(base, "tests", "check.py"),
      `import proj\nassert proj.n == 2, "tests/check.py: " + proj.__file__\n`,
    );
    const baseProof = await runTestFile(execp, {
      wt: base,
      template: `${python} {file}`,
      file: "tests/check.py",
    });
    assert(
      baseProof.kind === "green",
      `base editable install without a manifest: the base tree is green (${baseProof.kind})`,
    );

    const plan = {
      forge: { socketPath: undefined, configDir: undefined, secret: undefined },
      ready: Promise.resolve(),
    } as never;
    const fence = { root: srcHead, repo: srcHead, scratch: root };
    const child = buildSpawnChildEnv(
      { role: "developer" },
      plan,
      { importsFromCwd: true, writeFence: fence },
      childTmp,
      srcHead,
    );
    const childRun = spawnSync(python, ["-c", "import proj; print(proj.__file__)"], {
      cwd: srcHead,
      env: { ...child, PATH: `${path.dirname(python)}:${child.PATH ?? ""}` },
      encoding: "utf8",
    });
    assert(
      childRun.status === 0 &&
        childRun.stdout.trim() === path.join(srcHead, "src", "proj", "__init__.py"),
      `a child imports from its own tree (${childRun.stdout.trim()} ${childRun.stderr.trim()})`,
    );
    const nonPythonChild = buildSpawnChildEnv(
      { role: "developer" },
      plan,
      {
        importsFromCwd: true,
        writeFence: { root: nonPython, repo: nonPython, scratch: root },
      },
      childTmp,
      nonPython,
    );
    assert(
      nonPythonChild.PYTHONPATH === "caller-lib",
      "a child in a project without Python keeps the caller path",
    );
    assert(
      leanChildOpts(false).importsFromCwd === true,
      "lean children opt into tree-local imports",
    );
    assert(
      importTreeFor({ workCycleTrust: false }, srcHead) === srcHead,
      "an interactive work-cycle child also uses its tree",
    );
    assert(
      importTreeFor({ importsFromCwd: false, workCycleTrust: true }, srcHead) === undefined,
      "an explicit child opt-out is respected",
    );
    assert(
      importTreeFor({ importsFromCwd: true, writeFence: fence }, path.join(srcHead, "nested")) ===
        srcHead,
      "a nested child uses the run's worktree",
    );
    assert(
      importTreeFor({ importsFromCwd: true, writeFence: fence }, flatHead) === flatHead,
      "a child outside the fence uses its own reviewed tree",
    );
    assert(importTreeFor({}, srcHead) === undefined, "unrelated dispatches keep their environment");
  });
} finally {
  rmSync(root, { recursive: true, force: true });
  rmSync(childTmp, { recursive: true, force: true });
}

if (failures() > 0) {
  console.log("FAIL test-lean-worktree-imports");
  process.exit(1);
}
console.log("PASS test-lean-worktree-imports");
