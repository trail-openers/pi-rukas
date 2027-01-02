#!/usr/bin/env bun
/** Acceptance tests for the child bash search guard (#2616). */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import childGuards from "../src/child-guards.ts";
import { isSecretLikeWord } from "../src/bash-search.ts";
import { NOT_JUDGED_LOG_TOKEN } from "../src/write-fence-deletion-tokens.ts";
import {
  SEARCH_LOG_TOKEN,
  firstSearchOutside,
  registerSearchGuard,
  searchRootsFrom,
} from "../src/search-guard.ts";
import { withEnv } from "./lib/env-scope.ts";
import { dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

const parent = path.join(import.meta.dirname, "tmp", "issue-2616");
mkdirSync(parent, { recursive: true });
const base = mkdtempSync(path.join(parent, "case-"));
const home = path.join(base, "home");
const worktree = path.join(home, "worktree");
const scratch = path.join(home, "scratch");
const childTmp = path.join(home, "child-tmp");
const state = path.join(base, "state");
const outside = path.join(base, "outside");
for (const dir of [
  home,
  worktree,
  scratch,
  childTmp,
  state,
  outside,
  path.join(base, "agent", "review-state"),
  path.join(base, "agent", "ensemble-runs"),
  path.join(home, ".cache", "codebase-memory-mcp"),
]) {
  mkdirSync(dir, { recursive: true });
}
await Bun.write(path.join(outside, "input.txt"), "ordinary text\n");
await Bun.write(path.join(worktree, "input.txt"), "ordinary text\n");

const env = {
  HOME: home,
  TMPDIR: path.join(base, "tmp"),
  PI_ENSEMBLE_WRITE_ROOT: worktree,
  PI_ENSEMBLE_WRITE_SCRATCH: scratch,
  PI_ENSEMBLE_WRITE_REPO: base,
  PI_ENSEMBLE_CHILD_TMP: childTmp,
  PI_ENSEMBLE_RUNS_DIR: undefined,
  PI_AGENT_DIR: undefined,
  PI_CODING_AGENT_DIR: undefined,
  PI_ENSEMBLE_DIR: undefined,
  PI_ENSEMBLE_STATE_DIR: state,
  VIPUNE_DB_PATH: undefined,
  VIPUNE_DATABASE_PATH: undefined,
};
const roots = searchRootsFrom(env, worktree);
const refused = (command: string) => firstSearchOutside(command, roots, env);
const allowed = (command: string) => assert.equal(refused(command), undefined, command);

try {
  for (const word of ["MY_API_KEY", "github_token", "clientSecret", "PASSWORD", "${AWS_SECRET_ACCESS_KEY:-}"]) {
    assert.ok(isSecretLikeWord(word), `secret suffix: ${word}`);
  }
  for (const word of ["TOKEN_COUNT", "tokenizer", "keyboard"]) {
    assert.equal(isSecretLikeWord(word), false, `not a secret suffix: ${word}`);
  }

  await withEnv(env, async () => {
    for (const command of [
      `grep -r x ${home}`,
      `grep -R x ${home}`,
      `grep --recursive x ${home}`,
      `grep -r x $HOME`,
      `grep -r x ${home}/*`,
      `grep -r x {${home},${worktree}}`,
      `grep -r x {${worktree}/a,${home}}`,
      `grep -r x ~`,
      `grep -r x \${HOME}`,
      `grep -rI x ${home}`,
      `grep -r --exclude-dir node_modules x ${home}`,
      `grep -r --color x ${home}`,
      `grep -r --file=patterns ${home}`,
      `rg --regexp=x ${home}`,
      `rg -g '*.ts' x ${home}`,
      `rg --hidden x ${home}`,
      `tree --prune ${home}`,
      `rg x ${home}`,
      `ag x ${home}`,
      `ack x ${home}`,
      `sift x ${home}`,
      `find ${home} -name x`,
      `find -O2 ${home}`,
      `tree ${home}`,
      `du -sh ${home}`,
      `ls -R ${home}`,
      `ls -R -B ${home}`,
      `rg x /`,
      `find ${base} -name x`,
      `du -sh ${state}`,
    ]) {
      assert.ok(refused(command), `refused: ${command}`);
    }

    for (const command of [
      `grep -r x ${worktree}`,
      `grep -r x ${worktree}/*`,
      `grep -r x {${worktree}/a,${worktree}/b}`,
      `grep -r x ${worktree}/{a,b}`,
      `grep -r x '{${home},${worktree}}'`,
      `grep -r x '~'`,
      `grep -r x "~"`,
      `find ${scratch} -name x`,
      `find -O2 ${worktree}`,
      `du -sh ${childTmp}`,
      `cd ${worktree} && grep -r x`,
      `pushd ${worktree} && rg x`,
      `(cd ${worktree} && find . -name x)`,
      `env -C ${worktree} grep -r x`,
      `env -C${worktree} grep -r x`,
      `cd ${worktree} && xargs grep -r x`,
      `cd ${worktree} && find -maxdepth 1 -name x`,
      `cd ${worktree} && ls -R`,
      `cd ${worktree} && du`,
      `cd ${worktree} && tree`,
      `watch 'grep -r x ${worktree}'`,
      `watch -q echo grep -r x ${home}`,
      `watch -q env -C ${worktree} grep -r x`,
      `cd ${home} && cd ${worktree} && echo $(grep -r x)`,
      `find ${worktree} -exec grep -l API_TOKEN {} +`,
      `find ${worktree} -exec grep -r API_TOKEN {} +`,
      `find ${worktree} -exec xargs grep -r x`,
      `find ${worktree} -exec watch 'grep -r x ${worktree}' ;`,
      `find ${worktree} -exec bash -c 'grep -r x ${worktree}' ;`,
      `find ${worktree} -exec eval 'grep -r x ${worktree}' ;`,
      `find ${worktree} -exec env -C ${home} grep -r x {} ;`,
      `find ${worktree} -print0 | xargs -0 grep -l API_TOKEN {}`,
      `cd ${home} && find ${worktree} | cat | xargs grep -r x`,
      `grep -r ordinary ${outside}`,
      `grep -rn 'export' ${outside}/*.ts`,
      `grep API_TOKEN ${worktree}/input.txt`,
      `bash -c 'grep x ${outside}/input.txt' API_TOKEN`,
      `echo API_TOKEN | xargs grep -r x ${worktree}`,
    ]) {
      allowed(command);
    }
    symlinkSync(home, path.join(worktree, "escape"));
    assert.ok(refused(`grep -r x ${worktree}/*`), "a glob match may not escape through a symlink");
    assert.ok(refused(`grep -R x ${worktree}/*`), "recursive glob matches are resolved too");
    const homeAlias = path.join(base, "home-alias");
    symlinkSync(home, homeAlias);
    const aliasEnv = {
      ...env,
      HOME: homeAlias,
      PI_ENSEMBLE_WRITE_ROOT: outside,
      PI_ENSEMBLE_WRITE_SCRATCH: outside,
      PI_ENSEMBLE_CHILD_TMP: outside,
    };
    const aliasRoots = searchRootsFrom(aliasEnv, outside);
    assert.ok(firstSearchOutside(`grep -r x ${home}`, aliasRoots, aliasEnv));
    assert.ok(refused(`cd ${home} && grep -r x`));
    assert.ok(refused(`cd ~ && grep -r x`));
    assert.ok(refused(`cd / && grep -r x`));
    assert.ok(refused(`pushd ${home} && grep -r x`));
    allowed(`find -maxdepth 1 -name x`);
    assert.ok(refused(`cd ${home} && find -maxdepth 1 -name x`));
    assert.ok(refused(`cd / && ls -R`));
    assert.ok(refused(`cd ${home} && du`));
    assert.ok(refused(`cd / && tree`));
    assert.ok(refused(`(cd ${home} && find . -name x)`));
    assert.ok(refused(`env -C ${home} grep -r x`));
    assert.ok(refused(`env -C${home} grep -r x`));
    assert.ok(refused(`cd ${home} && xargs grep -r x`));

    for (const command of [
      `grep API_TOKEN ${outside}/input.txt`,
      `grep -r client_secret ${outside}`,
      `rg -n github_token ${outside}`,
      `grep -r clientSecret ${outside}`,
      `grep -r \${AWS_SECRET_ACCESS_KEY:-} ${outside}`,
      `env API_TOKEN=1 bash -c 'grep x ${outside}/input.txt'`,
      `env API_TOKEN=1 bash -c 'grep -r x ${outside}'`,
      `grep -r api-key ${outside}`,
      `grep API_TOKEN ${outside}/*.ts`,
      `echo API_TOKEN | xargs grep -r x ${outside}`,
      `echo API_TOKEN | cat | xargs grep -r x ${outside}`,
      `find ${outside} -name PASSWORD`,
    ]) {
      assert.ok(refused(command), `secret search refused: ${command}`);
    }

    for (const command of [
      `true && rg x ${home}`,
      `sudo grep -r x ${home}`,
      `timeout 5 rg x ${home}`,
      `watch -q grep -r x ${home}`,
      `watch -q env -C ${home} grep -r x`,
      `watch 'grep -r x ${home}'`,
      `strace -f grep -r x ${home}`,
      `nice -n 5 grep -r x ${home}`,
      `bash -c 'grep -r x ${home}'`,
      `bash -c "$CMD"`,
      `eval "grep -r x ${home}"`,
      `eval "$CMD"`,
      `env -S 'grep -r x ${home}'`,
      `env -S "$CMD"`,
      `echo $(grep -r x ${home})`,
      `(grep -r x ${home})`,
      `find ${home} -exec grep -l x {} +`,
      `find ${worktree} -exec grep -r x ; -exec grep -r y ${home} ;`,
      `find ${worktree} -exec sudo grep -r x ${home} ;`,
      `find ${worktree} -exec bash -c 'grep -r x ${home}' ;`,
      `find ${worktree} -exec bash -c "$CMD" ;`,
      `find ${worktree} -exec eval 'grep -r x ${home}' ;`,
      `find ${worktree} -exec env -C ${home} grep -r x ;`,
      `find ${worktree} -exec env -S 'grep -r x ${home}' ;`,
      `find ${home} -print0 | xargs -0 grep -l x`,
      `cd ${home} && echo $(grep -r x)`,
      `(cd ${home} && echo $(grep -r x))`,
      `find ${worktree} -print0 | xargs -0 grep -l x`,
      `echo $(echo $(echo $(echo $(echo $(grep -r x ${home})))))`,
      `grep -r x '${home}`,
    ]) {
      const hit = refused(command);
      if (command === `find ${worktree} -print0 | xargs -0 grep -l x`) allowed(command);
      else {
        assert.ok(hit, `compound search refused: ${command}`);
        if (command === `grep -r x '${home}`) assert.equal(hit?.token, NOT_JUDGED_LOG_TOKEN);
      }
    }

    // A list of files from the job's own tree feeds an everyday search.
    for (const command of [
      "git ls-files | xargs grep -l foo",
      "git ls-files src | xargs grep -n foo",
      "git ls-files | grep -v test | xargs grep -l foo",
      "git ls-files '*.ts' | sort | head -n 5 | xargs rg foo",
      "git diff --name-only main | xargs grep foo",
      "git ls-files | xargs grep -l foo src",
      "ls | xargs grep foo",
      "ls *.ts | xargs grep foo",
      "grep -rl foo src | xargs grep -l bar",
      "grep -l foo src/*.ts | xargs grep bar",
      "rg -l foo | xargs grep bar",
    ]) {
      allowed(`cd ${worktree} && ${command}`);
      if (command.includes("src")) continue;
      const walk = command.replace(/xargs (grep|rg)/, "xargs grep -r");
      assert.ok(refused(`cd ${home} && ${walk}`), `home: ${walk}`);
    }
    for (const command of [
      "bun test 2>&1 | grep -v ok | tail -5",
      "grep -c foo src/a.ts",
      "grep -hn foo src/a.ts",
      "grep -rn --invert-match foo src",
      "rg -v foo src/a.ts",
      "rg -c foo",
      "rg -uu foo src",
      "rg --sort path foo src",
    ]) {
      allowed(`cd ${worktree} && ${command}`);
    }
    for (const command of [
      `rg -c foo ${home}`,
      `grep -rv foo ${home}`,
      `rg --sort path foo ${home}`,
    ]) {
      assert.ok(refused(command), `must refuse: ${command}`);
    }
    for (const command of [
      `ls ${home} | xargs grep -r foo`,
      "ls .. | xargs grep -r foo",
      "git ls-files ../.. | xargs grep -r foo",
      `cat list | xargs grep -r foo`,
      `grep foo | xargs grep -r bar`,
      `grep -l foo src/*/../../.. | xargs grep -r bar`,
      `git config x | xargs grep -r foo`,
      `head -n 1 ${home}/list | xargs grep -r foo`,
      // These print file contents or cut a line, so they can name any path.
      `grep -h foo src/list | xargs grep -r bar`,
      `rg foo src/list | xargs grep -r bar`,
      `git diff | xargs grep -r bar`,
      `ls -l | xargs grep -r bar`,
      `sort src/list | xargs grep -r bar`,
      `sort -n 5 | xargs grep -r bar`,
      `head 5 | xargs grep -r bar`,
      `grep -rhel src | xargs grep -r bar`,
      `grep -rh -e -l src | xargs grep -r bar`,
      `grep -rh -- -l src | xargs grep -r bar`,
      `echo src${home} | grep $OPTION | xargs grep -r bar`,
      `echo src${home} | grep -o /.* | xargs grep -r bar`,
      `echo ${worktree} | head -c 5 | xargs grep -r bar`,
      `echo ${home} | rg -l home | xargs grep -r bar`,
      `echo ${home} | grep home - | xargs grep -r bar`,
      `echo ${home} | grep -v x | sort -u | head -5 | xargs grep -r bar`,
      `git ls-files --format=${home} | xargs grep -r bar`,
      `git diff --name-only --line-prefix=/ | xargs grep -r bar`,
      `git -C ${home} ls-files | xargs grep -r bar`,
    ]) {
      assert.ok(refused(`cd ${worktree} && ${command}`), `must refuse: ${command}`);
    }

    const handlers: Array<(event: unknown, ctx: unknown) => unknown> = [];
    const pi = {
      on: (_name: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.push(handler),
    } as unknown as ExtensionAPI;
    registerSearchGuard(pi, { env, cwd: worktree });
    assert.equal(handlers.length, 1);
    const result = (await handlers[0]?.({ toolName: "bash", input: { command: `du -sh ${state}` } }, {})) as
      | { block?: boolean; reason?: string }
      | undefined;
    assert.equal(result?.block, true);
    assert.match(result?.reason ?? "", /recursive search/);
    assert.match(result?.reason ?? "", /Allowed roots:/);
    assert.match(result?.reason ?? "", /\[ -n "\$\{VAR:-\}" \]/);
    assert.ok(!result?.reason.includes(state), "the refusal never echoes the refused target");
    assert.equal(await handlers[0]?.({ toolName: "read", input: { command: `du -sh ${state}` } }, {}), undefined);
    const secretResult = (await handlers[0]?.({ toolName: "bash", input: { command: `grep API_TOKEN ${outside}/input.txt` } }, {})) as
      | { block?: boolean; reason?: string }
      | undefined;
    assert.equal(secretResult?.block, true);
    assert.match(secretResult?.reason ?? "", /secret-like variable/);
    assert.ok(!secretResult?.reason.includes("API_TOKEN"));
    assert.ok(!secretResult?.reason.includes(outside));
    const logs = readdirSync(scratch).filter((name) => name.startsWith("write-fence-"));
    assert.ok(logs.length > 0);
    const record = JSON.parse(readFileSync(path.join(scratch, logs[0] ?? ""), "utf8").trim().split("\n")[0] ?? "{}") as {
      path: string;
    };
    assert.equal(record.path, SEARCH_LOG_TOKEN);

    const unscratchedTmp = path.join(base, "unscratched");
    mkdirSync(unscratchedTmp, { recursive: true });
    const unscratchedEnv = {
      ...env,
      PI_ENSEMBLE_WRITE_SCRATCH: undefined,
      PI_ENSEMBLE_CHILD_TMP: unscratchedTmp,
    };
    await withEnv(unscratchedEnv, async () => {
      const unscratchedPi = makeFakePi();
      registerSearchGuard(unscratchedPi as unknown as ExtensionAPI, {
        env: unscratchedEnv,
        cwd: worktree,
      });
      const result = (await dispatch(unscratchedPi, "bash", `du -sh ${state}`)) as
        | { block?: boolean }
        | undefined;
      assert.equal(result?.block, true);
      assert.ok(readdirSync(unscratchedTmp).every((name) => !name.startsWith("write-fence-")));
    });

    for (const [name, overrides, command] of [
      ["runs", { PI_ENSEMBLE_RUNS_DIR: state }, `find ${state} -name x`],
      ["agent", { PI_AGENT_DIR: path.join(base, "agent") }, `find ${path.join(base, "agent", "review-state")} -name x`],
      ["agent runs", { PI_AGENT_DIR: path.join(base, "agent") }, `find ${path.join(base, "agent", "ensemble-runs")} -name x`],
      ["coding agent", { PI_CODING_AGENT_DIR: path.join(base, "agent") }, `du -sh ${path.join(base, "agent", "review-state")}`],
      ["coding agent runs", { PI_CODING_AGENT_DIR: path.join(base, "agent") }, `du -sh ${path.join(base, "agent", "ensemble-runs")}`],
      ["ensemble", { PI_ENSEMBLE_DIR: state }, `tree ${state}`],
      ["memory", { VIPUNE_DB_PATH: path.join(state, "memories.db") }, `grep -r x ${state}`],
      ["code index", {}, `find ${path.join(home, ".cache", "codebase-memory-mcp")} -name x`],
    ] as const) {
      const customEnv = { ...env, ...overrides };
      const customRoots = searchRootsFrom(customEnv, worktree);
      assert.ok(firstSearchOutside(command, customRoots, customEnv), `state tree refused: ${name}`);
    }

    for (const mode of [undefined, "1"]) {
      await withEnv({ ...env, PI_ENSEMBLE_SUBAGENT_MODE: mode, PI_ENSEMBLE_SEARCH_GUARD: "0", PI_ENSEMBLE_WRITE_FENCE: "0" }, async () => {
        const fake = makeFakePi();
        childGuards(fake as unknown as ExtensionAPI);
        assert.equal((await dispatch(fake, "bash", `grep -r x ${home}`)) !== undefined, true);
        assert.equal(await dispatch(fake, "bash", `grep -r x ${worktree}`), undefined);
      });
    }

    const companion = await Bun.file(path.join(import.meta.dirname, "..", "src", "child-guards.ts")).text();
    const registration = companion.indexOf("registerSearchGuard(failClosedPi(pi))");
    assert.ok(registration > 0 && registration < companion.indexOf('if (process.env.PI_ENSEMBLE_SUBAGENT_MODE === "1")'));
    const predicate = await Bun.file(path.join(import.meta.dirname, "..", "src", "bash-search.ts")).text();
    assert.ok(!predicate.includes("@earendil-works") && !predicate.includes("./trace.ts"));

    const docs = await Bun.file(path.join(import.meta.dirname, "..", "..", "docs", "troubleshooting.md")).text();
    const heading = "### A child's recursive search was refused (#2616)";
    assert.ok(docs.includes(heading));
    const entry = docs.slice(docs.indexOf(heading)).split("\n### ")[0] ?? "";
    assert.match(entry, /\*\*Symptom:\*\*/);
    assert.match(entry, /\*\*Cause:\*\*/);
    assert.match(entry, /\*\*Fix:\*\*/);
    assert.ok(entry.includes('[ -n "${VAR:-}" ]'));
  });
} finally {
  rmSync(base, { recursive: true, force: true });
}

console.log("✓ search guard acceptance tests passed");
