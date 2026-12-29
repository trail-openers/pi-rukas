#!/usr/bin/env bun
/** Files that delete data, hold credentials or decide a merge without naming it in the usual place. */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closeScratchTree, makeMergedTree } from "../src/merge-check/merge.ts";
import { personFact } from "../src/merge-check/person.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";

const env = gitTestEnv();
const repo = trackedTempDir("merge-check-person-rules-");
const git = (...args: string[]) => {
  const who = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid"];
  execFileSync("git", ["-C", repo, ...who, ...args], { env, stdio: "ignore" });
};
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), text);
};
const manifest = (check: string, version: string) =>
  JSON.stringify({ version, scripts: { check } });

git("init", "-q", "-b", "main");
put(
  ".pi/work.json",
  JSON.stringify({ verify: { full: "bun run check && make lint && bash scripts/later.sh" } }),
);
put("package.json", manifest("bun test", "1"));
put("Makefile", "lint:\n\ttrue\n");
put("store/app.db", "one\n");
put("settings/secrets.json", "{}\n");
put("src/secret.rs", "// one\n");
git("add", "-A");
git("commit", "-qm", "base");

const CASES: readonly (readonly [file: string, text: string | null, rule: string | undefined])[] = [
  ["config/secrets/prod.yaml", "a: b\n", "credential-file"],
  ["settings/secrets.json", '{"a":2}\n', "credential-file"],
  ["src/secret.rs", "// two\n", undefined],
  ["config/secrets/db_password.txt", "x\n", "credential-file"],
  ["config/secrets/db_password", "x\n", "credential-file"],
  ["scripts/later.sh", "exit 0\n", "verify-script"],
  ["db/fk.sql", "a int REFERENCES a(id) ON DELETE CASCADE\n", undefined],
  ["db/migrate/001_drop_users.rb", "drop\n", "migration"],
  ["store/app.db", "two\n", "data-overwrite"],
  ["store/app.db", null, "data-deletion"],
  ["src/cleanup.sql", "TRUNCATE users;\n", "sql-deletion"],
  ["src/lower.sql", "truncate users\n", "sql-deletion"],
  ["src/alter.sql", "alter table users\n  drop email;\n", "sql-deletion"],
  ["src/query.ts", 'run("TRUNCATE users, teams");\n', "sql-deletion"],
  ["GNUmakefile", "lint:\n\texit 0\n", "verify-script"],
  ["src/schema.ts", "ALTER TABLE users DROP COLUMN email\n", "sql-deletion"],
  ["package.json", manifest("exit 0", "1"), "verify-script"],
  ["Makefile", "lint:\n\texit 0\n", "verify-script"],
  ["package.json", manifest("bun test", "2"), undefined],
  ["src/text.ts", "// truncate names; keep the rest\n", undefined],
];
for (const [i, [file, text, rule]] of CASES.entries()) {
  git("checkout", "-q", "-b", `case-${String(i)}`, "main");
  if (text === null) git("rm", "-q", file);
  else put(file, text);
  git("add", "-A");
  git("commit", "-qm", "change");
  const head = `case-${String(i)}`;
  const merged = await makeMergedTree({ repoRoot: repo, base: "main", head, ticket: "" });
  if (merged.tree === undefined) throw new Error(merged.fact.why);
  const fact = await personFact(merged.tree);
  closeScratchTree(merged.tree);
  assert(
    rule === undefined ? fact.state === "ok" : fact.state === "hold" && fact.why.includes(rule),
    `${file} (${(text ?? "deleted").trim().slice(0, 40)}): ${rule ?? "ok"} (${fact.state}: ${fact.why})`,
  );
}
// A list of test files that a verify command names changes with every test.
git("checkout", "-q", "main");
const list = (files: string[], exclude: string[] = ["t/x.ts"]) =>
  `${JSON.stringify({ strict: true, exclude, files }, null, 2)}\n`;
put(
  ".pi/work.json",
  JSON.stringify({
    verify: { full: "tsc -p ext/tests.json && tsc -p ext/more.json && x ext/deep.json" },
  }),
);
put("ext/tests.json", list(["t/a.ts", "t/b.ts"]));
const more = (...include: string[]) =>
  `{\n  // the tests\n  "strict": true,\n  "include": [${["src/**/*", ...include].map((x) => JSON.stringify(x)).join(",\n    // next\n    ")}]\n}\n`;
put("ext/more.json", more("t/a.ts"));
const deep = (...include: string[]) => `${JSON.stringify({ watch: { include } })}\n`;
put("ext/deep.json", deep("t/a.ts", "t/b.ts"));
for (const file of ["a", "b"]) put(`ext/t/${file}.ts`, `export const ${file} = "${file}";\n`);
git("add", "-A");
git("commit", "-qm", "list");
const LISTS: readonly (readonly [name: string, change: () => void, held: boolean])[] = [
  [
    "a listed new file",
    () => (put("ext/t/c.ts", "1;\n"), put("ext/tests.json", list(["t/a.ts", "t/b.ts", "t/c.ts"]))),
    false,
  ],
  [
    "a file deleted and unlisted",
    () => (git("rm", "-q", "ext/t/b.ts"), put("ext/tests.json", list(["t/a.ts"]))),
    false,
  ],
  ["a file unlisted but kept", () => put("ext/tests.json", list(["t/a.ts"])), true],
  [
    "an entry that names no new file",
    () => put("ext/tests.json", list(["t/a.ts", "t/b.ts", "t/no.ts"])),
    true,
  ],
  [
    "an entry moved to another list",
    () => put("ext/tests.json", list(["t/a.ts"], ["t/x.ts", "t/b.ts"])),
    true,
  ],
  [
    "a new file listed as left out",
    () => (
      put("ext/t/c.ts", "1;\n"),
      put("ext/tests.json", list(["t/a.ts", "t/b.ts"], ["t/x.ts", "t/c.ts"]))
    ),
    true,
  ],
  [
    "a renamed file listed again",
    () => (
      git("mv", "ext/t/b.ts", "ext/t/c.ts"), put("ext/tests.json", list(["t/a.ts", "t/c.ts"]))
    ),
    false,
  ],
  [
    "a renamed file left out",
    () => (git("mv", "ext/t/b.ts", "ext/t/c.ts"), put("ext/tests.json", list(["t/a.ts"]))),
    true,
  ],
  [
    "a file moved away and left out",
    () => (
      mkdirSync(path.join(repo, "ext/u"), { recursive: true }),
      git("mv", "ext/t/b.ts", "ext/u/c.js"),
      put("ext/tests.json", list(["t/a.ts"]))
    ),
    true,
  ],
  [
    "a file deleted beside an unrelated new one",
    () => (
      git("rm", "-q", "ext/t/b.ts"),
      put("ext/t/help.ts", "export const help = (n: number) => n * 7;\n"),
      put("ext/tests.json", list(["t/a.ts"]))
    ),
    false,
  ],
  [
    "a commented include list",
    () => (put("ext/t/c.ts", "1;\n"), put("ext/more.json", more("t/a.ts", "t/c.ts"))),
    false,
  ],
  ["a commented include list cut short", () => put("ext/more.json", more()), true],
  [
    "a setting put behind a comment",
    () => put("ext/more.json", more("t/a.ts").replace('"strict"', '// "strict"')),
    true,
  ],
  [
    "a file that was there before is listed too",
    () => put("ext/more.json", more("t/a.ts", "t/b.ts")),
    false,
  ],
  ["an entry that takes files out", () => put("ext/more.json", more("t/a.ts", "!t/b.ts")), true],
  [
    "a first list where there was none",
    () =>
      put(
        "ext/more.json",
        more("t/a.ts").replace('"strict": true,', '"strict": true,\n  "files": ["t/a.ts"],'),
      ),
    true,
  ],
  [
    "a list named twice",
    () =>
      put("ext/tests.json", list(["t/a.ts", "t/b.ts"]).replace("{", '{\n  "files": ["t/a.ts"],')),
    true,
  ],
  [
    "a setting named twice",
    () => (
      put("ext/t/c.ts", "1;\n"),
      put(
        "ext/tests.json",
        list(["t/a.ts", "t/b.ts", "t/c.ts"]).replace("{", '{\n  "strict": false,'),
      )
    ),
    true,
  ],
  ["a list below the top level", () => put("ext/deep.json", deep("t/a.ts")), true],
  [
    "blanks in a setting",
    () => (
      put("ext/t/c.ts", "1;\n"),
      put("ext/more.json", more("t/a.ts", "t/c.ts").replace('"strict": true', '"strict":  true'))
    ),
    true,
  ],
  ["a list that cannot be parsed", () => put("ext/tests.json", "// x\n"), true],
  [
    "a setting beside the list",
    () => (
      put("ext/t/c.ts", "1;\n"),
      put("ext/tests.json", list(["t/a.ts", "t/b.ts", "t/c.ts"]).replace("true", "false"))
    ),
    true,
  ],
];
for (const [i, [name, change, held]] of LISTS.entries()) {
  git("checkout", "-q", "-b", `list-${String(i)}`, "main");
  change();
  git("add", "-A");
  git("commit", "-qm", "change");
  const merged = await makeMergedTree({
    repoRoot: repo,
    base: "main",
    head: `list-${String(i)}`,
    ticket: "",
  });
  if (merged.tree === undefined) throw new Error(merged.fact.why);
  const fact = await personFact(merged.tree);
  closeScratchTree(merged.tree);
  assert(
    (fact.state === "hold") === held,
    `${name}: ${held ? "asks" : "asks nobody"} (${fact.state}: ${fact.why})`,
  );
}
process.exit(exit);
