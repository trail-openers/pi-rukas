#!/usr/bin/env bun
/** Real-git fixtures for the run fact; child sessions are faked, scripts are real. */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { VerbContext } from "../src/headless/verb.ts";
import type { ChildSeams } from "../src/merge-check/child.ts";
import { realRun } from "../src/merge-check/run.ts";
import type { MergeCheckInput, MergedTree } from "../src/merge-check/types.ts";
import { assert, exit } from "./lib/assert-rig.ts";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "test-merge-check-run-"));
const repo = path.join(root, "repo");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const exists = async (p: string) =>
  fs.access(p).then(
    () => true,
    () => false,
  );
const good = `test ! -e helper || exit 1\nif grep -q '^new$' app.js; then\n  echo observed-new\n  exit 0\nfi\necho observed-old\nexit 1\n`;
const bad = "echo wrong\nexit 1\n";

function fake(
  initial: (cwd: string) => Promise<string>,
  correction?: (cwd: string) => Promise<string>,
) {
  const cwds: string[] = [];
  let asks = 0;
  const seams: ChildSeams = {
    spawn: async (spec) => {
      cwds.push(spec.cwd);
      const text = await initial(spec.cwd);
      return {
        role: "developer",
        ok: true,
        text,
        toolUses: [],
        ms: 1,
        exitCode: 0,
        transcriptPath: path.join(root, "session.json"),
      };
    },
    continueSession: async ({ cwd }) => {
      asks++;
      if (correction === undefined) throw new Error("unexpected correction");
      return { ok: true, text: await correction(cwd) };
    },
  };
  return { seams, cwds, asks: () => asks };
}

try {
  await fs.mkdir(repo);
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "user.name", "Test");
  await fs.writeFile(path.join(repo, "app.js"), "old\n");
  await fs.writeFile(path.join(repo, "README.md"), "read me\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  const base = git(repo, "rev-parse", "HEAD");
  await fs.writeFile(path.join(repo, "app.js"), "new\n");
  git(repo, "commit", "-qam", "head");
  const head = git(repo, "rev-parse", "HEAD");
  await fs.writeFile(path.join(root, "session.json"), "{}\n");
  const tree: MergedTree = {
    scratchRepo: repo,
    baseSha: base,
    headSha: head,
    mergedSha: head,
    changed: ["app.js"],
  };
  const input: MergeCheckInput = {
    repoRoot: repo,
    base: "base",
    head: "head",
    ticket: "The program must preserve the existing user workflow when saving.",
    evidenceDir: path.join(root, "evidence"),
  };
  const ctx = {
    repoRoot: repo,
    host: { sendUserMessage: () => undefined, emit: () => undefined },
  } as VerbContext;
  const writeScript =
    (script: string, extra = "") =>
    async (cwd: string) => {
      await fs.writeFile(path.join(cwd, "run.sh"), script);
      if (extra !== "") await fs.writeFile(path.join(cwd, "helper"), extra);
      return "RUN: run.sh | the real program";
    };
  const writeFiles = (script: string, files: Record<string, string>) => async (cwd: string) => {
    for (const [name, contents] of Object.entries(files)) {
      const target = path.join(cwd, name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, contents);
    }
    return writeScript(script)(cwd);
  };

  // After a fix the script of the first round runs again, and nobody writes another.
  const nobody: ChildSeams = {
    spawn: async () => {
      throw new Error("no session may start");
    },
  };
  for (const [run, state] of [
    [{ path: "deep/run.sh", text: good }, "ok"],
    [{ path: "deep/run.sh", text: bad }, "failed"],
    [{ path: "../run.sh", text: good }, "unavailable"],
    [{ path: ".git/run.sh", text: good }, "unavailable"],
  ] as const) {
    const prior = { from: base, sha: head, findings: [], run };
    const r = await realRun({ ...input, prior }, tree, ctx, nobody);
    assert(r.state === state, `repeated ${run.path}: ${r.state} (${r.why})`);
  }

  {
    const f = fake(writeScript(good, "not laid back"));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "ok" && r.detail?.onBase === "red", "merged green and base red passes");
    assert(f.asks() === 0, "a green merged run needs no correction");
    assert(
      (await fs.readFile(path.join(input.evidenceDir, "run-merged-1.out"), "utf8")).includes(
        "observed-new",
      ),
      "observed output is evidence",
    );
    assert(
      (await fs.readFile(path.join(input.evidenceDir, "run-script.sh"), "utf8")).includes("grep"),
      "the script is evidence",
    );
    assert(!(await exists(f.cwds[0] ?? "")), "the merged scratch tree is removed");
    assert(!(await exists(`${f.cwds[0]}-base`)), "the base scratch tree is removed");
  }

  {
    const f = fake(async (cwd) => {
      await fs.writeFile(path.join(cwd, "run.sh"), good);
      return `RUN: ${path.join(cwd, "run.sh")} | the real program`;
    });
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "ok", "an absolute path inside the scratch tree is read safely");
  }

  {
    const f = fake(writeScript(bad), writeScript(good));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "ok" && f.asks() === 1, "one correction can make the run pass");
    assert(
      await exists(path.join(input.evidenceDir, "run-merged-2.out")),
      "correction output saved",
    );
  }

  {
    const own = 'd=$(mktemp -d)\ngit -C "$d" init -q && git -C "$d" clean -fd && rm -rf "$d"\n';
    const f = fake(writeScript(own + good));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "ok", `a script may work on a repository of its own (${r.why})`);
  }

  {
    const f = fake(async () => "I ran it and it works.", writeScript(good));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(
      r.state === "ok" && f.asks() === 1,
      "an answer without a RUN line is asked for once more",
    );
  }

  {
    const f = fake(writeScript("git checkout -q HEAD~1 -- app.js\nexit 0\n"));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "unavailable", "a tracked file changed through git is still noticed");
  }

  {
    const f = fake(writeScript(bad), writeScript(bad));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "failed" && f.asks() === 1, "a still-red correction fails");
  }

  {
    const f = fake(writeScript(`export PATH="$PWD:$PATH"\n${good}`));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "ok", "PATH may name the project's built programs");
  }

  for (const [name, script] of [
    ["PATH plus chmod", `export PATH="$PWD:$PATH"\nchmod +x helper\n${good}`],
    [
      "PATH plus a heredoc executable",
      `export PATH="$PWD:$PATH"\ncat > helper <<'EOF'\n#!/bin/sh\nexit 0\nEOF\n`,
    ],
    [
      "PATH plus printf executable",
      `export PATH="$PWD:$PATH"\nprintf '#!/bin/sh\\nexit 0\\n' > helper\n`,
    ],
    ["PATH plus echo executable", `export PATH="$PWD:$PATH"\necho '#!/bin/sh' > helper\n`],
    ["PATH plus install", `export PATH="$PWD:$PATH"\ninstall -m 755 helper /tmp/helper\n`],
    ["tracked edit", "echo changed > app.js\nexit 0\n"],
  ] as const) {
    const f = fake(writeScript(script));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "unavailable", `${name} is refused`);
  }

  for (const [name, script, files] of [
    [
      "a whole mock path part",
      `test -f tools/mock/helper\n${good}`,
      { "tools/mock/helper": "real\n" },
    ],
    [
      "a mock word in a file name",
      `test -f my-mock-tool.sh\n${good}`,
      { "my-mock-tool.sh": "real\n" },
    ],
    [
      "a fake path written by the script",
      "cat > ./fake_tool.py <<'EOF'\nprint('ok')\nEOF\npython ./fake_tool.py\n",
      {},
    ],
    ["a bare mock path written through tee", "printf real | tee mock\n", {}],
  ] as const) {
    const f = fake(writeFiles(script, files));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "unavailable", `${name} is refused`);
  }

  for (const [name, script, files] of [
    ["mockingbird", `test -f ./mockingbird\n${good}`, { mockingbird: "real\n" }],
    ["a commented path", `# ./fake_tool.py\n${good}`, {}],
    ["a nonexistent fake path", `test ! -e ./fake_tool.py\n${good}`, {}],
  ] as const) {
    const f = fake(writeFiles(script, files));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "ok", `${name} is not a fake-path refusal`);
  }

  {
    const f = fake(async (cwd) => {
      await fs.writeFile(path.join(cwd, "app.js"), "child edit\n");
      return writeScript(good)(cwd);
    });
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "unavailable", "child tracked edits are refused");
  }

  {
    const push = [
      "set -e",
      'git init -q --bare "$TMPDIR/o.git"',
      'git push -q "$TMPDIR/o.git" HEAD:refs/heads/main',
      'if git ls-remote https://example.invalid/x.git 2>"$TMPDIR/e"; then exit 3; fi',
      `grep -q "'https' not allowed" "$TMPDIR/e"`,
    ].join("\n");
    const f = fake(writeScript(push));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(
      r.state === "ok",
      `a script's own bare repository is a remote, the network is not (${r.why})`,
    );
  }

  {
    const none = async () => "RUN: NONE | no real executable here";
    const f = fake(none, none);
    const r = await realRun(input, tree, ctx, f.seams);
    assert(
      r.state === "unavailable" && r.why.includes("no real executable here") && f.asks() === 1,
      "NONE is asked back once, and then stands as unavailable",
    );
    const g = fake(none, writeScript(good));
    const second = await realRun(input, tree, ctx, g.seams);
    assert(second.state === "ok" && g.asks() === 1, "a script given after NONE is run");
  }

  {
    const f = fake(writeScript("echo ok\nexit 0\n"));
    const r = await realRun(input, tree, ctx, f.seams);
    assert(r.state === "ok" && r.detail?.onBase === "green", "base green is recorded");
  }

  {
    const f = fake(writeScript(good));
    const r = await realRun(
      input,
      { ...tree, changed: ["README.md", "a/tests/x.rs", "b/y.test.ts"] },
      ctx,
      f.seams,
    );
    assert(r.state === "notNeeded" && f.cwds.length === 0, "documents and tests need no run");
  }
  for (const changed of [
    "requirements.txt",
    "agents/reviewer.md",
    "CMakeLists.txt",
    "src/load-test-data.ts",
  ]) {
    const f = fake(writeScript(good));
    const r = await realRun(input, { ...tree, changed: [changed] }, ctx, f.seams);
    assert(r.state === "ok" && f.cwds.length === 1, `${changed} is not a mere document`);
  }

  {
    const marker = path.join(root, "driver-ran-child-config");
    const f = fake(async (cwd) => {
      git(cwd, "config", "core.fsmonitor", `touch ${marker}; false`);
      git(cwd, "config", "filter.x.clean", `touch ${marker}; cat`);
      const at = git(cwd, "rev-parse", "--path-format=absolute", "--git-path", "info/attributes");
      await fs.writeFile(String(at).trim(), "* filter=x\n");
      await fs.writeFile(path.join(cwd, "app.js"), "new\n");
      return writeScript(good)(cwd);
    });
    await realRun(input, tree, ctx, f.seams);
    assert(!(await exists(marker)), "a program the child put in the git config is never run");
  }
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
process.exit(exit);
