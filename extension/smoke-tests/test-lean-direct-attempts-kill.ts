#!/usr/bin/env bun
/** A kill during independent attempts preserves the captured bytes and buys no later child. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { withEnv } from "./lib/env-scope.ts";
import {
  FRESH_ISSUE,
  FRESH_SRC_REL,
  runFreshCase,
} from "./lib/lean-direct-fresh.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const controller = new AbortController();
const c = await withEnv({ PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" }, () =>
  runFreshCase({
    lean: { direct: "attempts" },
    files: {
      "roster.sh": "#!/bin/sh\nprintf '<testsuite></testsuite>' > \"$1\"\n",
      "tests/base.test.sh": "#!/bin/sh\nexit 0\n",
    },
    child: (spec) => {
      const n = Number(/-attempt-(\d+)$/.exec(spec.cwd ?? "")?.[1] ?? "0");
      return {
        writes: {
          [FRESH_SRC_REL]: `export const retry = () => ${String(n)};\n`,
          [`tests/a${String(n)}.test.sh`]: "#!/bin/sh\nexit 0\n",
        },
      };
    },
    signal: controller.signal,
    onDispatch: (dispatch) => {
      if (dispatch === 1) controller.abort();
    },
  }),
);
try {
  assert(c.prompts.length === 1, `a kill during attempts buys no later child (${String(c.prompts.length)})`);
  assert(c.head === c.baseSha, "a killed attempts visit does not fold a pick");
  const parent = path.join(c.repoRoot, ".worktrees");
  const attempt = /-attempt-(\d+)$/.exec(c.cwds[0] ?? "")?.[1] ?? "1";
  const backups = existsSync(parent)
    ? readdirSync(parent).filter(
        (name) =>
          name.startsWith(`lean-${String(FRESH_ISSUE)}-attempt-${attempt}-snapshot-`) &&
          !name.endsWith(".json"),
      )
    : [];
  assert(backups.length === 1, `the interrupted attempt has a durable snapshot (${backups.join(", ")})`);
  if (backups.length === 1) {
    const bytes = readFileSync(path.join(parent, backups[0] as string, FRESH_SRC_REL), "utf8");
    assert(
      bytes === `export const retry = () => ${attempt};\n`,
      "the preserved snapshot contains the child's bytes",
    );
  }
} finally {
  c.dispose();
}

// A kill during scratch provisioning stops the remaining git steps and buys no child.
{
  const controller = new AbortController();
  const later: string[][] = [];
  let killed = false;
  const c = await withEnv({ PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" }, () =>
    runFreshCase({
      lean: { direct: "attempts" },
      files: {
        "roster.sh": "#!/bin/sh\nprintf '<testsuite></testsuite>' > \"$1\"\n",
        "tests/base.test.sh": "#!/bin/sh\nexit 0\n",
      },
      signal: controller.signal,
      onExec: (cmd, o) => {
        const argv = o?.argv as string[] | undefined;
        if (cmd !== "git" || argv === undefined) return;
        if (!killed && argv.includes("clone")) {
          killed = true;
          controller.abort();
        } else if (killed) {
          later.push(argv);
        }
      },
    }),
  );
  try {
    assert(killed, "the fixture reached scratch provisioning");
    assert(c.prompts.length === 0, "a kill during provisioning dispatches no attempt");
    assert(
      !later.some((argv) => argv.includes("checkout") || argv.includes("worktree")),
      "a killed scratch opening does not continue its later git mutations",
    );
  } finally {
    c.dispose();
  }
}

console.log(failures() === 0 ? "✓ test-lean-direct-attempts-kill" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
