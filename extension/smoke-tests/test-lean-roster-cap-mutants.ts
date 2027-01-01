#!/usr/bin/env bun
/**
 * The cap row must be able to fail: each mutant runs the same gate in a scratch copy of the source.
 * `drop` removes the cap-skip decision; `boundary` changes reaching the cap to exceeding it. Both
 * restore the whole-suite base leg at exactly 200 ids, so the row's zero-invocation and zero-checkout
 * assertions must both turn red. The clean copy is the control for those same assertions.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const EXTENSION = fileURLToPath(new URL("..", import.meta.url));
const REPLY = "\u0000REPLY\u0000";
const CAP_LINE = "  const capSkip = !headGreen && headFailed.length >= ROSTER_NAMES_CAP;";

type Reply = { asks: number; checkouts: number; runs: string };
type Mutant = "clean" | "drop" | "boundary";

/** Drive one copied gate and return only the observations the row's assertions read. */
function run(kind: Mutant): Reply {
  const dir = mkdtempSync(join(tmpdir(), "lean-roster-cap-mutant-"));
  try {
    const ext = join(dir, "extension");
    mkdirSync(ext, { recursive: true });
    cpSync(join(EXTENSION, "src"), join(ext, "src"), { recursive: true });
    cpSync(join(EXTENSION, "smoke-tests", "lib"), join(ext, "smoke-tests", "lib"), {
      recursive: true,
    });
    for (const file of ["package.json", "tsconfig.json"])
      cpSync(join(EXTENSION, file), join(ext, file));
    symlinkSync(realpathSync(join(EXTENSION, "node_modules")), join(ext, "node_modules"), "dir");
    if (kind !== "clean") {
      const file = join(ext, "src", "lean", "verify-roster.ts");
      const source = readFileSync(file, "utf8");
      if (!source.includes(CAP_LINE)) throw new Error(`mutant ${kind}: cap decision not found`);
      const replacement = kind === "drop" ? "  const capSkip = false;" : CAP_LINE.replace(">=", ">");
      writeFileSync(file, source.replace(CAP_LINE, replacement), "utf8");
    }
    const runner = join(ext, "mutant-runner.ts");
    writeFileSync(
      runner,
      `import { gate } from "./smoke-tests/lib/lean-direct-gate-harness.ts";\n` +
        `const many = Array.from({ length: 200 }, (_, i) => \`tests/t\${i}.py::test\`);\n` +
        `const r = await gate({\n` +
        `  "roster@head": { code: 1, out: "FAILED tests/x.py::a", failing: many, passing: ["t::green"] },\n` +
        `  "full@head": { code: 1, out: "FAILED tests/x.py::a" },\n` +
        `});\n` +
        `process.stdout.write("\\u0000REPLY\\u0000" + JSON.stringify({\n` +
        `  asks: r.baseAsk.asks, checkouts: r.baseAsk.checkouts, runs: r.runs,\n` +
        `}));\n`,
      "utf8",
    );
    const env = { ...process.env, ...gitTestEnv() } as NodeJS.ProcessEnv;
    for (const key of [
      "PI_ENSEMBLE_ROLE",
      "PI_ENSEMBLE_TRUST_MODE",
      "PI_ENSEMBLE_FORGE_READ_SOCKET",
      "PI_ENSEMBLE_CHILD_TMP",
      "PI_ENSEMBLE_REVIEW_LEDGER_FILE",
    ])
      delete env[key];
    const child = spawnSync(process.execPath, [runner], {
      cwd: ext,
      encoding: "utf8",
      timeout: 300_000,
      env,
    });
    const out = child.stdout ?? "";
    const at = out.lastIndexOf(REPLY);
    if (at < 0)
      throw new Error(
        `mutant ${kind} produced no reply: ${(child.stderr ?? "").trim().slice(0, 400) || `child exited ${String(child.status)}`}`,
      );
    return JSON.parse(out.slice(at + REPLY.length)) as Reply;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const clean = run("clean");
assert(
  clean.asks === 0 && clean.checkouts === 0,
  `(clean control) the cap row has zero base invocations and checkouts (${clean.asks}/${clean.checkouts})`,
);
for (const kind of ["drop", "boundary"] as const) {
  const mutant = run(kind);
  assert(
    mutant.asks !== 0 && mutant.checkouts !== 0,
    `(mutant ${kind}) zero-invocation and zero-checkout assertions both fail (${mutant.asks}/${mutant.checkouts}; ${mutant.runs})`,
  );
  console.log(`  · ${kind}: base invocations ${String(mutant.asks)}, checkouts ${String(mutant.checkouts)}`);
}

process.exit(failures());
