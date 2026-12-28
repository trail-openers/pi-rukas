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
process.exit(exit);
