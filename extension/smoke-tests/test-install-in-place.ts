#!/usr/bin/env bun
/**
 * `install.sh --in-place` on a tree that has no `.git`, executed for real.
 *
 * The tree is a `git archive` of this checkout, the shape a source tarball and
 * a Docker build context share. The installer runs in it with a throwaway HOME
 * and PI_AGENT_DIR, and with every external command that could reach the network
 * or the host replaced by a stub that logs its argv: a row reads the log to say
 * what was run, and the prompts on disk to say what was installed.
 *
 * The image's install step is run the same way, taken verbatim from the
 * Dockerfile, because an exit status discarded there publishes an image without
 * role prompts and only running the step shows whether a failure gets out.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";
import { makeAssert, put, readFileSync, runGit } from "./lib/install-channel-fixture.ts";

const REPO = path.resolve(import.meta.dirname, "..", "..");
const PROMPT = "dist/prompts/standard/developer.md";
const { assert, failed } = makeAssert();

const root = trackedTempDir("install-in-place-");
const tarball = path.join(root, "tree.tar");
runGit(REPO, ["archive", "-o", tarball, "HEAD"]);

const bin = path.join(root, "bin");
// `docker info` fails, as it does in an image build: a CLI with no daemon.
const stubs: Record<string, string> = { docker: "exit 1", git: "exit 1", pi: "echo 99.0.0" };
for (const name of ["bun", "npm", "curl", "wget", "oo", "gh", "codebase-memory-mcp"]) {
  stubs[name] = "exit 0";
}
for (const [name, body] of Object.entries(stubs)) {
  put(bin, name, `#!/bin/sh\necho "${name} $*" >> "$STUB_LOG"\n${body}\n`);
  chmodSync(path.join(bin, name), 0o755);
}
// The same stubs without `git`, for the default channel's own refusal.
const binRealGit = path.join(root, "bin-real-git");
mkdirSync(binRealGit);
for (const name of Object.keys(stubs).filter((n) => n !== "git")) {
  copyFileSync(path.join(bin, name), path.join(binRealGit, name));
}

let seq = 0;
/** Run `script` in a fresh archive tree with its own HOME; `prepare` edits the tree first. */
function run(script: string, opts: { bin?: string; prepare?: (tree: string) => void } = {}) {
  const base = path.join(root, `run-${++seq}`);
  const tree = path.join(base, "tree");
  const home = path.join(base, "home");
  const log = path.join(base, "stub.log");
  mkdirSync(tree, { recursive: true });
  mkdirSync(home);
  put(base, "stub.log", "");
  const untar = spawnSync("tar", ["-xf", tarball, "-C", tree], { encoding: "utf8" });
  if (untar.status !== 0) throw new Error(`tar failed: ${untar.stderr}`);
  // The installer under test is the working tree's, so an uncommitted edit counts.
  for (const f of readdirSync(REPO).filter((n) => /^(install.*|build)\.sh$/.test(n))) {
    copyFileSync(path.join(REPO, f), path.join(tree, f));
  }
  opts.prepare?.(tree);
  const r = spawnSync("sh", ["-c", script], {
    cwd: tree,
    encoding: "utf8",
    env: {
      ...gitTestEnv(),
      HOME: home,
      PI_AGENT_DIR: path.join(home, ".pi", "agent"),
      PI_ENSEMBLE_DIR: tree,
      GIT_CEILING_DIRECTORIES: base,
      STUB_LOG: log,
      PATH: `${opts.bin ?? bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    },
  });
  return {
    status: r.status,
    out: `${r.stdout}${r.stderr}`,
    calls: readFileSync(log, "utf8"),
    prompt: existsSync(path.join(tree, PROMPT)),
    touchedHome: readdirSync(home).length > 0,
    registered: existsSync(path.join(home, ".pi/agent/extensions/pi-rukas")),
    mcp: existsSync(path.join(home, ".pi/agent/mcp.json")),
  };
}

{
  const r = run("./install.sh --in-place");
  assert(r.status === 0, `--in-place installs a tree without .git (exit ${r.status})`);
  if (r.status !== 0) console.error(r.out.slice(-1500));
  assert(r.prompt, `--in-place writes ${PROMPT}`);
  assert(r.registered && r.mcp, "--in-place registers the extension and the MCP server");
  assert(!/^git /m.test(r.calls), "--in-place runs no git command at all");
  assert(!/^(curl|wget) |^docker (pull|build)/m.test(r.calls), "--in-place downloads nothing");
}

{
  const r = run("./install.sh", { bin: binRealGit });
  assert(
    r.status === 1 && /release refused: not a git repository/.test(r.out),
    "the default channel still refuses the same tree",
  );
  assert(r.out.includes("--in-place"), "that refusal names --in-place");
  assert(!r.prompt && !r.touchedHome, "the refusal leaves the tree and HOME unwritten");
}

for (const flags of ["--edge --in-place", "--in-place --edge"]) {
  const r = run(`./install.sh ${flags}`);
  assert(
    r.status === 1 && /--edge and --in-place/.test(r.out),
    `${flags} is refused as a contradiction`,
  );
  assert(
    !r.prompt && !r.touchedHome && r.calls === "",
    `${flags} is refused before anything runs or is written`,
  );
}

{
  const r = run("./install.sh --help");
  assert(r.status === 0 && /^ +--in-place /m.test(r.out), "--help documents --in-place");
}

{
  const dockerfile = readFileSync(path.join(REPO, ".devcontainer", "Dockerfile"), "utf8");
  const steps = dockerfile
    .replace(/\\\n/g, " ")
    .split("\n")
    .filter((l) => /^RUN .*\.\/install\.sh/.test(l))
    .map((l) => l.slice("RUN ".length));
  assert(steps.length === 1, `the Dockerfile has one install step (found ${steps.length})`);
  const step = steps[0] ?? "false";

  const good = run(step);
  assert(good.status === 0 && good.prompt, "the image's install step writes the role prompts");

  const noPrompts = run(step, {
    prepare: (tree) => put(tree, "build.sh", "#!/bin/sh\nexit 0\n"),
  });
  assert(
    noPrompts.status !== 0,
    "the image build fails when the installer succeeds without writing the prompts",
  );

  const refused = run(step, {
    // The prompt is written first, so only the installer's exit status can fail the step.
    prepare: (tree) => {
      const body = `mkdir -p ${path.dirname(PROMPT)}\necho x > ${PROMPT}\nexit 1`;
      put(tree, "install.sh", `#!/bin/sh\n${body}\n`);
    },
  });
  assert(refused.status !== 0 && refused.prompt, "the image build fails when the installer fails");
}

process.exit(failed() === 0 ? 0 : 1);
