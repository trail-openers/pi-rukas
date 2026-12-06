#!/usr/bin/env bun
/**
 * A project command never sends a credential header to any host, not only the hosts the environment
 * names (`lean-project-env.ts`). A URL-scoped `http.<url>.extraheader` for a host nothing in the environment
 * mentions is read from the clone's own config and from the system config, and must not reach the remote.
 * Judged by a real HTTP server that records the headers git sends, with the env a project command gets.
 */
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { projectCommandEnv } from "../src/lean-project-env.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const root = mkdtempSync(path.join(tmpdir(), "project-env-url-headers-"));
const home = path.join(root, "home");
mkdirSync(home);
writeFileSync(path.join(home, ".gitconfig"), "[user]\n\tname = Fake Operator\n");

const leaked: string[] = [];
const server = createServer((req, res) => {
  const said = JSON.stringify(req.headers);
  if (said.includes("FAKESECRET")) leaked.push(said);
  res.writeHead(401, { "WWW-Authenticate": 'Basic realm="x"' });
  res.end();
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const port = (server.address() as { port: number }).port;
// Named by nothing in the environment below: the GH_HOST and the GITHUB_SERVER_URL are absent.
const host = `127.0.0.1:${String(port)}`;
const url = `http://${host}/r.git`;
const gitEnv = { PATH: process.env.PATH, HOME: root };

const clone = path.join(root, "clone");
await execp("git", { argv: ["init", "-q", clone], env: gitEnv });
await execp("git", {
  argv: ["-C", clone, "config", `http.http://${host}/.extraheader`, "X-Clone: FAKESECRET"],
  env: gitEnv,
});
const system = path.join(root, "system.gitconfig");
writeFileSync(system, `[http "http://${host}/"]\n\textraheader = X-System: FAKESECRET\n`);

/** The headers that reached the remote during this one ask, so each source is judged on its own. */
async function askRemote(base: NodeJS.ProcessEnv): Promise<string[]> {
  const before = leaked.length;
  await execp("git", {
    argv: ["ls-remote", url],
    cwd: clone,
    env: projectCommandEnv({ HOME: home, GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"), ...base }),
  }).catch(() => {});
  return leaked.slice(before);
}

async function askRemoteAt(base: NodeJS.ProcessEnv, at: string): Promise<string[]> {
  const before = leaked.length;
  await execp("git", {
    argv: ["ls-remote", at],
    cwd: clone,
    env: projectCommandEnv({ HOME: home, GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"), ...base }),
  }).catch(() => {});
  return leaked.slice(before);
}

// The clone's own config: git is run from the clone, as a project command is.
process.chdir(clone);
const fromClone = await askRemote({ PATH: process.env.PATH });
assert(fromClone.length === 0, `the clone's URL-scoped header for an unnamed host stays home (${fromClone.join(" | ").slice(0, 200)})`);

// The system config, which the environment points at with GIT_CONFIG_SYSTEM. The clone's header is
// removed first, so only the system file can answer.
await execp("git", {
  argv: ["-C", clone, "config", "--unset", `http.http://${host}/.extraheader`],
  env: gitEnv,
});
const fromSystem = await askRemote({ PATH: process.env.PATH, GIT_CONFIG_SYSTEM: system });
assert(fromSystem.length === 0, `the system config's URL-scoped header for an unnamed host stays home (${fromSystem.join(" | ").slice(0, 200)})`);

// Injected through the environment, which is removed whatever the host. The system file is still
// there, so it is removed here as well.
const fromEnv = await askRemote({
  PATH: process.env.PATH,
  GIT_CONFIG_SYSTEM: path.join(root, "absent.gitconfig"),
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: `http.http://${host}/.extraheader`,
  GIT_CONFIG_VALUE_0: "X-Env: FAKESECRET",
});
assert(fromEnv.length === 0, `an injected URL-scoped header for an unnamed host stays home (${fromEnv.join(" | ").slice(0, 200)})`);

// Prefix-form keys: no trailing slash, and a path. Both spellings, in the clone's config and in the
// operator's global config, which the environment points at with GIT_CONFIG_GLOBAL. Each is asked for
// at a URL it prefixes, so a key git would apply is the one that answers.
const operatorGlobal = path.join(root, "operator.gitconfig");
writeFileSync(operatorGlobal, "");
const prefixKeys = [`http.http://${host}.extraheader`, `http.http://${host}/some/path.extraheader`];
for (const key of prefixKeys) {
  await execp("git", { argv: ["-C", clone, "config", key, "X-Clone-Prefix: FAKESECRET"], env: gitEnv });
  await execp("git", { argv: ["config", "--file", operatorGlobal, key, "X-Global-Prefix: FAKESECRET"], env: gitEnv });
}
const prefixEnv = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: operatorGlobal };
for (const asked of [`http://${host}/r.git`, `http://${host}/some/path/r.git`]) {
  const fromPrefix = await askRemoteAt(prefixEnv, asked);
  assert(
    fromPrefix.length === 0,
    `a prefix-form header in the clone or the operator's global config stays home at ${asked} (${fromPrefix.join(" | ").slice(0, 200)})`,
  );
}

server.close();
rmSync(root, { recursive: true, force: true });
if (failures() > 0) {
  console.log("FAIL test-project-env-url-headers");
  process.exit(1);
}
console.log("PASS test-project-env-url-headers");
