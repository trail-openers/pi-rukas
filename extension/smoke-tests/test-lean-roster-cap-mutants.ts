#!/usr/bin/env bun
/**
 * The cap row's zero-run assertions are mutation evidence, not just green rows. Each child runs the
 * same `gate` and the same `assertCapSkip` assertions against a COPY of `extension/src` with one
 * deliberate edit. The copies live outside the checkout and are removed afterwards.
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

const RUNNER = `
import { assertCapSkip, gate } from "./smoke-tests/lib/lean-direct-gate-harness.ts";
import { makeAssert } from "./smoke-tests/lib/lean-engine-fixtures.ts";
const { assert, failures } = makeAssert();
const red = { code: 1, out: "FAILED tests/x.py::a" };
const many = Array.from({ length: 200 }, (_, i) => \`tests/t\${String(i)}.py::test\`);
const r = await gate({
  "roster@head": { ...red, failing: many, passing: ["t::green"] },
  "full@head": red,
});
assertCapSkip(assert, r);
process.stdout.write("\\u0000REPLY\\u0000" + JSON.stringify({
  failures: failures(), asks: r.baseAsk.asks, checkouts: r.baseAsk.checkouts,
}));
`;

interface MutantReport {
  failures: number;
  asks: number;
  checkouts: number;
  stderr: string;
  error?: string;
}

const MUTANTS = {
  // Deleting the cap branch restores the whole-suite base fallback at 200 ids.
  fallback: {
    from: "  const skipBase = headGreen || capSkip;",
    to: "  const skipBase = headGreen;",
  },
  // The boundary guard: reaching the cap becomes exceeding it.
  exceeds: {
    from: "headFailed.length >= ROSTER_NAMES_CAP",
    to: "headFailed.length > ROSTER_NAMES_CAP",
  },
} as const;

function copyExtension(dir: string, name: keyof typeof MUTANTS): string {
  const ext = join(dir, `ext-${name}`);
  mkdirSync(ext, { recursive: true });
  cpSync(join(EXTENSION, "src"), join(ext, "src"), { recursive: true });
  mkdirSync(join(ext, "smoke-tests"), { recursive: true });
  cpSync(join(EXTENSION, "smoke-tests", "lib"), join(ext, "smoke-tests", "lib"), {
    recursive: true,
  });
  for (const file of ["package.json", "tsconfig.json"])
    cpSync(join(EXTENSION, file), join(ext, file));
  symlinkSync(realpathSync(join(EXTENSION, "node_modules")), join(ext, "node_modules"), "dir");
  const mutation = MUTANTS[name];
  const file = join(ext, "src", "lean", "verify-roster.ts");
  const source = readFileSync(file, "utf8");
  if (!source.includes(mutation.from))
    throw new Error(`mutant ${name}: verify-roster.ts no longer holds ${JSON.stringify(mutation.from)}`);
  writeFileSync(file, source.replace(mutation.from, mutation.to), "utf8");
  return ext;
}

function mutantEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env, ...gitTestEnv() } as NodeJS.ProcessEnv;
  for (const key of [
    "PI_ENSEMBLE_ROLE",
    "PI_ENSEMBLE_TRUST_MODE",
    "PI_ENSEMBLE_FORGE_READ_SOCKET",
    "PI_ENSEMBLE_CHILD_TMP",
    "PI_ENSEMBLE_REVIEW_LEDGER_FILE",
  ])
    delete env[key];
  return env;
}

function runMutant(dir: string, name: keyof typeof MUTANTS): MutantReport {
  const ext = copyExtension(dir, name);
  const runner = join(ext, "mutant-runner.ts");
  writeFileSync(runner, RUNNER, "utf8");
  const child = spawnSync(process.execPath, [runner], {
    cwd: ext,
    encoding: "utf8",
    timeout: 300_000,
    env: mutantEnv(),
  });
  const out = child.stdout ?? "";
  const at = out.lastIndexOf(REPLY);
  if (at < 0)
    return {
      failures: -1,
      asks: -1,
      checkouts: -1,
      stderr: child.stderr ?? "",
      error: (child.stderr ?? "").trim() || `child exited ${String(child.status ?? -1)}`,
    };
  try {
    return {
      ...(JSON.parse(out.slice(at + REPLY.length)) as Omit<MutantReport, "stderr" | "error">),
      stderr: child.stderr ?? "",
    };
  } catch (err) {
    return {
      failures: -1,
      asks: -1,
      checkouts: -1,
      stderr: child.stderr ?? "",
      error: `unreadable mutant reply: ${String(err)}`,
    };
  }
}

const dir = mkdtempSync(join(tmpdir(), "lean-roster-cap-mutants-"));
try {
  const reports = Object.fromEntries(
    (Object.keys(MUTANTS) as (keyof typeof MUTANTS)[]).map((name) => [name, runMutant(dir, name)]),
  ) as Record<keyof typeof MUTANTS, MutantReport>;
  for (const [name, report] of Object.entries(reports))
    console.log(`  · ${name}: failures=${String(report.failures)} asks=${String(report.asks)} checkouts=${String(report.checkouts)}${report.error === undefined ? "" : ` [${report.error.slice(0, 200)}]`}`);
  for (const name of Object.keys(MUTANTS) as (keyof typeof MUTANTS)[]) {
    const report = reports[name];
    assert(
      report.error === undefined &&
        report.failures === 1 &&
        report.asks > 0 &&
        report.checkouts > 0 &&
        report.stderr.includes("zero base invocations") &&
        report.stderr.includes("zero base checkouts"),
      `(mutant ${name}) the cap row's zero-invocation and zero-checkout assertions turn red (${JSON.stringify(report)})`,
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

process.exit(failures());
