/** Run the real review-switch test against a copy whose preparation ignores the switch. */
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const REVIEW_SWITCH_MUTANT_CHILD_ENV = "PI_RUKAS_REVIEW_SWITCH_MUTANT_CHILD";

const EXTENSION = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOT = join(EXTENSION, "..");
const READER = `const skipped: DirectReviewSwitchedOff | undefined = switchRead.enabled
    ? undefined
    : (recorded ?? { name: switchRead.name, value: "0" });`;

export interface MutantRun {
  status: number | null;
  error?: string;
  output: string;
}

/** Copy the extension and docs, mutate only the reader, and execute the real test file. */
export function runReviewSwitchMutant(): MutantRun {
  const dir = mkdtempSync(join(tmpdir(), "lean-review-switch-mutant-"));
  try {
    const ext = join(dir, "extension");
    mkdirSync(ext, { recursive: true });
    for (const name of ["src", "smoke-tests"])
      cpSync(join(EXTENSION, name), join(ext, name), { recursive: true });
    for (const name of ["package.json", "tsconfig.json"])
      cpSync(join(EXTENSION, name), join(ext, name));
    cpSync(join(ROOT, "package.json"), join(dir, "package.json"));
    cpSync(join(ROOT, "docs"), join(dir, "docs"), { recursive: true });
    symlinkSync(realpathSync(join(EXTENSION, "node_modules")), join(ext, "node_modules"), "dir");

    const file = join(ext, "src", "lean-direct-proof-review-prepare.ts");
    const source = readFileSync(file, "utf8");
    if (!source.includes(READER))
      throw new Error("the review preparation no longer holds the mutation seam");
    writeFileSync(
      file,
      source.replace(READER, "const skipped: DirectReviewSwitchedOff | undefined = undefined;"),
      "utf8",
    );

    const child = spawnSync(
      process.execPath,
      [join(ext, "smoke-tests", "test-lean-direct-proof-review-switch.ts")],
      {
        cwd: ext,
        encoding: "utf8",
        timeout: 120_000,
        env: { ...process.env, [REVIEW_SWITCH_MUTANT_CHILD_ENV]: "1" },
      },
    );
    return {
      status: child.status,
      ...(child.error === undefined ? {} : { error: String(child.error.message) }),
      output: `${child.stdout ?? ""}\n${child.stderr ?? ""}`,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
