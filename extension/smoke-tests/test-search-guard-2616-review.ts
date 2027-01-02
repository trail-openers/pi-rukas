#!/usr/bin/env bun
/** Regression cases for the search-guard review findings (#2616). */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { firstSearchOutside, searchRootsFrom } from "../src/search-guard.ts";
import { withEnv } from "./lib/env-scope.ts";

const parent = path.join(import.meta.dirname, "tmp", "issue-2616-review");
mkdirSync(parent, { recursive: true });
const base = mkdtempSync(path.join(parent, "case-"));
const home = path.join(base, "home");
const work = path.join(base, "work");
const scratch = path.join(base, "scratch");
const childTmp = path.join(base, "child-tmp");
for (const dir of [
  home,
  work,
  scratch,
  childTmp,
  path.join(work, "1"),
  path.join(work, "2"),
  path.join(work, "3"),
]) {
  mkdirSync(dir, { recursive: true });
}
const env = {
  HOME: home,
  PI_ENSEMBLE_WRITE_ROOT: work,
  PI_ENSEMBLE_WRITE_SCRATCH: scratch,
  PI_ENSEMBLE_CHILD_TMP: childTmp,
  PI_ENSEMBLE_STATE_DIR: path.join(base, "state"),
};
const roots = searchRootsFrom(env, work);
const refused = (command: string, customEnv = env, customRoots = roots) =>
  firstSearchOutside(command, customRoots, customEnv);

try {
  await withEnv(env, async () => {
    const ancestorEnv = {
      ...env,
      PI_ENSEMBLE_WRITE_ROOT: base,
      PI_ENSEMBLE_WRITE_SCRATCH: base,
      PI_ENSEMBLE_CHILD_TMP: base,
    };
    const ancestorRoots = searchRootsFrom(ancestorEnv, base);
    assert.ok(
      refused(`grep -r x ${home}`, ancestorEnv, ancestorRoots),
      "exact home wins over an ancestor allowed root",
    );

    for (const command of [
      `grep --rec x ${home}`,
      `ls --rec ${home}`,
      `du --time ${home}`,
      `sudo -D ${home} grep -r x`,
      `sudo --chdir ${home} grep -r x`,
      `sudo -C ${home} grep -r x`,
      `find ${work} -exec grep -r x ';' ${home} ;`,
      `find ${work} -exec grep -r x + ${home} \\;`,
      `find -files0-from ${path.join(base, "paths")}`,
      `bash -c '$CMD'`,
      `eval '$CMD'`,
      `env -S'grep -r x /'`,
      `echo / | xargs grep -r x`,
      `echo / | xargs grep -r x ${work}`,
      `find ${work} | echo / | xargs grep -r x`,
      `printf '/home\\n' | xargs grep -r x`,
      `CMD=grep; $CMD -r x /`,
      `env --unset FOO grep -r x /`,
      `sudo --user root grep -r x ${home}`,
      `sudo env -S 'grep -r x ${home}'`,
      `command env -S 'grep -r x ${home}'`,
      `find ${work} -name x; ! grep -r x ${home}`,
    ]) {
      assert.ok(refused(command), `must refuse: ${command}`);
    }

    assert.ok(refused(`grep -r x ${work}/{1..3}/../../home`), "brace ranges retain their suffix");
    symlinkSync(home, path.join(work, "escape"));
    assert.ok(refused(`find -L ${work} -name x`), "find -L cannot traverse out through a link");
    assert.ok(refused(`grep -R x ${work}`), "grep -R cannot traverse out through a link");
    assert.ok(
      refused(`grep -r x ${work}/escape/../home`),
      "symlink-aware .. resolution cannot be laundered",
    );
    assert.ok(
      refused(`cd ${work}/escape/.. && grep -r x`),
      "cd tracks symlink-aware .. resolution",
    );
    mkdirSync(path.join(scratch, "real"), { recursive: true });
    symlinkSync(home, path.join(scratch, "real", "escape"));
    symlinkSync(path.join(scratch, "real"), path.join(work, "link"));
    assert.ok(
      refused(`find -L ${work}/link -name x`),
      "links into another allowed tree are scanned too",
    );
    assert.ok(
      refused(`echo escape/../home | xargs grep -r x`),
      "xargs input keeps symlink-aware .. resolution",
    );

    const runtimeEnv = { ...env, HOME: work };
    assert.ok(refused(`HOME=/; grep -r x $HOME`, runtimeEnv), "runtime HOME changes fail closed");
    assert.ok(refused(`CDPATH=/; cd home && grep -r x`), "runtime CDPATH changes fail closed");
  });
} finally {
  rmSync(base, { recursive: true, force: true });
}

console.log("✓ search guard review regressions passed");
