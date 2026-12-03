// Runs the arming half's OWN naming function and prints the path, or null when the
// half refuses to name one. Substring checks on two hand-written spellings can pass
// while the two halves disagree about where a job's log goes — they compare words,
// and the halves compare paths. Calling the function is the only way to see the name
// the child is actually handed.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { ISOLATION } from "./forge-isolation-harness.ts";

export function forgeLogPath(idx: number, logDir?: string): string | null {
  const dir = logDir ?? mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "forge-name-"));
  const r = spawnSync(
    "bash",
    ["-c", '. "$1"; forge_job_log_path "$2"', "forge-name", ISOLATION, String(idx)],
    { encoding: "utf8", env: { ...process.env, TMPDIR: dir } },
  );
  const out = (r.stdout ?? "").trim();
  return r.status === 0 && out !== "" ? out : null;
}
