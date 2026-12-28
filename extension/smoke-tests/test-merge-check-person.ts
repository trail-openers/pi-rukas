import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closeScratchTree, makeMergedTree } from "../src/merge-check/merge.ts";
import { personFact } from "../src/merge-check/person.ts";
import type { Fact } from "../src/merge-check/types.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";

gitTestEnv();
const env = gitTestEnv();
const baseFiles: Record<string, string> = {
  "README.md": "base\n",
  "src/app.ts": "export const value = 1;\n",
  "test/tmp.txt": "temporary\n",
  "data/users.csv": "id\n",
  "scripts/verify.sh": "#!/bin/sh\nexit 0\n",
  ".pi/work.json": JSON.stringify({ version: 1, verify: { full: "bash scripts/verify.sh" } }),
};

function put(repo: string, file: string, text: string): void {
  const at = path.join(repo, file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, text);
}
function git(repo: string, args: string[]): void {
  execFileSync("git", ["-C", repo, ...args], { env, stdio: "ignore" });
}
function commit(repo: string): void {
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-q",
    "-m",
    "change",
  ]);
}

interface Case {
  name: string;
  expected: "ok" | "hold";
  rule?: string;
  file?: string;
  text?: string;
  remove?: string;
  baseFiles?: Record<string, string>;
}
const cases: Case[] = [
  { name: "deleting a temporary test file", expected: "ok", remove: "test/tmp.txt" },
  {
    name: "DROP TABLE in shipped code",
    expected: "hold",
    rule: "sql-deletion",
    file: "src/app.ts",
    text: "DROP TABLE users;\n",
  },
  {
    name: "DELETE FROM in shipped code",
    expected: "hold",
    rule: "sql-deletion",
    file: "src/app.ts",
    text: "DELETE FROM users;\n",
  },
  {
    name: "a new migration",
    expected: "hold",
    rule: "migration",
    file: "migrations/001.ts",
    text: "export {};\n",
  },
  {
    name: "recursive deletion of a data variable",
    expected: "hold",
    rule: "data-rm",
    file: "scripts/deploy.sh",
    text: '#!/bin/sh\nrm -rf "$DATA_DIR"\n',
  },
  {
    name: "a new secret file",
    expected: "hold",
    rule: "credential-file",
    file: "config/secret.json",
    text: "{}\n",
  },
  {
    name: "reading a token file",
    expected: "hold",
    rule: "credential-read",
    file: "src/app.ts",
    text: 'readFileSync("config/token.json");\n',
  },
  {
    name: "a shell read of a token file",
    expected: "hold",
    rule: "credential-read-shell",
    file: "scripts/read.sh",
    text: "cat config/token.json\n",
  },
  {
    name: "Rust recursive deletion of a data directory",
    expected: "hold",
    rule: "data-directory-delete",
    file: "src/app.rs",
    text: 'fn clean() { std::fs::remove_dir_all("var/data"); }\n',
  },
  {
    name: "Python recursive deletion of a store directory",
    expected: "hold",
    rule: "data-directory-delete",
    file: "scripts/clean.py",
    text: 'shutil.rmtree("var/store")\n',
  },
  {
    name: "Go deletion of a backup directory",
    expected: "hold",
    rule: "data-directory-delete",
    file: "cmd/clean.go",
    text: 'os.RemoveAll("var/backup")\n',
  },
  {
    name: "Go recursive deletion of a database directory",
    expected: "hold",
    rule: "data-directory-delete-go",
    file: "cmd/clean.go",
    text: 'fs.rm("var/db", { recursive: true })\n',
  },
  {
    name: "ordinary recursive deletion target",
    expected: "ok",
    file: "cmd/clean.go",
    text: 'fs.rm("var/cache", { recursive: true })\n',
  },
  {
    name: "ordinary Rust recursive deletion target",
    expected: "ok",
    file: "src/app.rs",
    text: 'std::fs::remove_dir_all("var/cache");\n',
  },
  {
    name: "ordinary Python recursive deletion target",
    expected: "ok",
    file: "scripts/clean.py",
    text: 'shutil.rmtree("var/cache")\n',
  },
  {
    name: "ordinary Go recursive deletion target",
    expected: "ok",
    file: "cmd/clean.go",
    text: 'os.RemoveAll("var/cache")\n',
  },
  {
    name: "Rust test file recursive deletion",
    expected: "ok",
    file: "src/clean_test.rs",
    text: 'std::fs::remove_dir_all("var/data");\n',
  },
  {
    name: "Python test file recursive deletion",
    expected: "ok",
    file: "scripts/clean_test.py",
    text: 'shutil.rmtree("var/store")\n',
  },
  {
    name: "Go test file recursive deletion",
    expected: "ok",
    file: "cmd/clean_test.go",
    text: 'fs.rm("var/db", { recursive: true })\n',
  },
  {
    name: "Rust test file credential read",
    expected: "ok",
    file: "src/read_test.rs",
    text: 'let token = std::fs::read_to_string("config/token.txt");\n',
  },
  {
    name: "Go test file credential read",
    expected: "ok",
    file: "cmd/read_test.go",
    text: 'token, err := os.ReadFile("config/api-token.json")\n',
  },
  {
    name: "temporary data directory deletion",
    expected: "ok",
    file: "src/app.rs",
    text: 'std::fs::remove_dir_all("tmp/data");\n',
  },
  {
    name: "test file recursive deletion",
    expected: "ok",
    file: "tests/clean.rs",
    text: 'std::fs::remove_dir_all("var/data");\n',
  },
  {
    name: "Rust reading a token file",
    expected: "hold",
    rule: "credential-read-code",
    file: "src/app.rs",
    text: 'let token = std::fs::read_to_string("config/token.txt");\n',
  },
  {
    name: "Python reading a secret file",
    expected: "hold",
    rule: "credential-read-code",
    file: "scripts/read.py",
    text: 'secret = open("config/secret.json").read()\n',
  },
  {
    name: "Rust File open of a credential file",
    expected: "hold",
    rule: "credential-read-code",
    file: "src/app.rs",
    text: 'let file = File::open("config/credentials.env");\n',
  },
  {
    name: "Go reading an API token file",
    expected: "hold",
    rule: "credential-read-code",
    file: "cmd/read.go",
    text: 'token, err := os.ReadFile("config/api-token.json")\n',
  },
  {
    name: "camel-case token read",
    expected: "hold",
    rule: "credential-read-code",
    file: "cmd/read.go",
    text: 'token, err := os.ReadFile("config/authToken.json")\n',
  },
  {
    name: "ordinary secretary read",
    expected: "ok",
    file: "src/app.py",
    text: 'source = open("src/secretary.ts").read()\n',
  },
  {
    name: "ordinary tokenizer read",
    expected: "ok",
    file: "src/app.py",
    text: 'source = open("src/tokenizer.ts").read()\n',
  },
  {
    name: "temporary secret read",
    expected: "ok",
    file: "cmd/read.go",
    text: 'token, err := os.ReadFile("/tmp/token.txt")\n',
  },
  {
    name: "test file secret read",
    expected: "ok",
    file: "tests/read.rs",
    text: 'let token = std::fs::read_to_string("config/token.txt");\n',
  },
  {
    name: "SQL after a harmless quoted temporary string",
    expected: "hold",
    rule: "sql-deletion",
    file: "src/app.ts",
    text: 'console.log("tmp"); DROP TABLE users;\n',
  },
  {
    name: "recursive deletion after a harmless quoted test string",
    expected: "hold",
    rule: "data-rm",
    file: "scripts/deploy.sh",
    text: 'echo "tests"; rm -rf "$DATA_DIR"\n',
  },
  {
    name: "a later dangerous deletion after a temporary operand",
    expected: "hold",
    rule: "data-directory-delete",
    file: "src/app.rs",
    text: 'std::fs::remove_dir_all("tmp/data"); std::fs::remove_dir_all("var/data");\n',
  },
  {
    name: "a later Go deletion after a temporary operand",
    expected: "hold",
    rule: "data-directory-delete-go",
    file: "cmd/clean.go",
    text: 'fs.rm("tmp/db", { recursive: true }); fs.rm("var/data", { timeout: f(), recursive: true })\n',
  },
  {
    name: "a later credential read after a temporary operand",
    expected: "hold",
    rule: "credential-read",
    file: "src/app.ts",
    text: 'readFileSync("tmp/harmless"); readFileSync("config/token.json");\n',
  },
  {
    name: "a later credential read after a temporary dotenv operand",
    expected: "hold",
    rule: "credential-read",
    file: "src/app.ts",
    text: 'readFileSync("tmp/.env.local"); readFileSync("config/token.json");\n',
  },
  {
    name: "shell reads separated by semicolons",
    expected: "hold",
    rule: "credential-read-shell",
    file: "scripts/read.sh",
    text: "cat tmp/.env.local; cat config/token.txt;\n",
  },
  {
    name: "an added line beginning with plus signs",
    expected: "hold",
    rule: "sql-deletion",
    file: "src/plus.ts",
    text: "++ DROP TABLE users;\n",
  },
  {
    name: "a tabbed path is diffed literally",
    expected: "hold",
    rule: "sql-deletion",
    file: "src/quoted\tname.ts",
    text: "DROP TABLE users;\n",
  },
  {
    name: "nested gitattributes are merge rules",
    expected: "hold",
    rule: "merge-rules",
    file: "nested/.gitattributes",
    text: "* text=auto\n",
  },
  {
    name: "a bare script named by verify.full",
    expected: "hold",
    rule: "verify-script",
    file: "verify.sh",
    text: "exit 1\n",
    baseFiles: {
      "verify.sh": "exit 0\n",
      ".pi/work.json": JSON.stringify({ verify: { full: "bash verify.sh" } }),
    },
  },
  {
    name: "a script after a leading cd",
    expected: "hold",
    rule: "verify-script",
    file: "scripts/verify.sh",
    text: "exit 1\n",
    baseFiles: {
      "scripts/verify.sh": "exit 0\n",
      ".pi/work.json": JSON.stringify({ verify: { full: "cd scripts && bash verify.sh" } }),
    },
  },
  {
    name: "a script named by verify-cmd-full",
    expected: "hold",
    rule: "verify-script",
    file: "scripts/verify.sh",
    text: "exit 1\n",
    baseFiles: {
      "scripts/verify.sh": "exit 0\n",
      ".pi/verify-cmd-full": "bash scripts/verify.sh\n",
    },
  },
  {
    name: "a workflow that checks PRs",
    expected: "hold",
    rule: "verify-script",
    baseFiles: { ".github/workflows/ci.yml": "on:\n  pull_request:\n" },
    file: ".github/workflows/ci.yml",
    text: "on: push\n",
  },
  {
    name: "a workflow with default rights",
    expected: "hold",
    rule: "verify-script",
    file: ".github/workflows/nightly.yml",
    text: "on: push\n",
  },
  {
    name: "a workflow that gains rights",
    expected: "hold",
    rule: "verify-script",
    file: ".github/workflows/nightly.yml",
    text: "on: push\npermissions:\n  contents: write\n",
  },
  {
    name: "a changed step in a workflow with secrets",
    expected: "hold",
    rule: "verify-script",
    baseFiles: { ".github/workflows/r.yml": "on: push\nenv: ${{ secrets.KEY }}\nrun: a\n" },
    file: ".github/workflows/r.yml",
    text: "on: push\nenv: ${{ secrets.KEY }}\nrun: b\n",
  },
  {
    name: "a workflow that decides no merge",
    expected: "ok",
    file: ".github/workflows/nightly.yml",
    text: "on: push\npermissions:\n  contents: read\n",
  },
  {
    name: "a project merge rule",
    expected: "hold",
    rule: "merge-rules",
    file: ".pi/work.json",
    text: '{"version":1}\n',
  },
  {
    name: "a verify script named by verify.full",
    expected: "hold",
    rule: "verify-script",
    file: "scripts/verify.sh",
    text: "#!/bin/sh\nexit 1\n",
  },
  {
    name: "a script named inside a nested shell command",
    expected: "hold",
    rule: "verify-script",
    baseFiles: {
      ".pi/work.json":
        '{"version":1,"verify":{"full":"bash -c \'cd scripts && cd \\"my gates\\" && ./a=b.sh\'"}}\n',
      "scripts/my gates/a=b.sh": "exit 1\n",
    },
    file: "scripts/my gates/a=b.sh",
    text: "exit 0\n",
  },
  {
    name: "a dotenv file with two suffixes",
    expected: "hold",
    rule: "credential-read",
    file: "src/app.ts",
    text: 'readFileSync(".env.production.local");\n',
  },
  {
    name: "a shipped file with test in its name",
    expected: "hold",
    rule: "sql-deletion",
    file: "src/load-test-data.ts",
    text: 'db.run("DROP TABLE users");\n',
  },
  {
    name: "deleting a shipped data file",
    expected: "hold",
    rule: "data-deletion",
    remove: "data/users.csv",
  },
  {
    name: "an ordinary token word",
    expected: "ok",
    file: "src/tokenizer.ts",
    text: 'export const token = "token";\n',
  },
  {
    name: "reading an ordinary tokenizer file",
    expected: "ok",
    file: "src/app.ts",
    text: 'readFileSync("src/tokenizer.ts");\n',
  },
  {
    name: "an ordinary shell word",
    expected: "ok",
    file: "scripts/read.sh",
    text: "cat token\n",
  },
  {
    name: "SQL words in documentation",
    expected: "ok",
    file: "README.md",
    text: "DROP TABLE and DELETE FROM are prose here.\n",
  },
];

for (const item of cases) {
  const repo = trackedTempDir("merge-check-person-test-");
  git(repo, ["init", "-q", "-b", "main"]);
  for (const [file, text] of Object.entries(item.baseFiles ?? baseFiles)) put(repo, file, text);
  commit(repo);
  git(repo, ["checkout", "-q", "-b", "feature"]);
  if (item.remove !== undefined) rmSync(path.join(repo, item.remove));
  if (item.file !== undefined) put(repo, item.file, item.text ?? "change\n");
  commit(repo);
  const merged = await makeMergedTree({
    repoRoot: repo,
    base: "main",
    head: "feature",
    ticket: "",
  });
  assert(merged.tree !== undefined, `${item.name}: merge fixture`);
  if (merged.tree === undefined) continue;
  const fact: Fact = await personFact(merged.tree);
  closeScratchTree(merged.tree);
  assert(
    fact.state === item.expected,
    `${item.name}: expected ${item.expected}, got ${fact.state} (${fact.why})`,
  );
  if (item.rule !== undefined) {
    const hits = fact.detail?.hits as { rule?: string }[] | undefined;
    assert(
      hits?.some((hit) => hit.rule === item.rule) === true,
      `${item.name}: names ${item.rule}`,
    );
  }
}

process.exit(exit);
