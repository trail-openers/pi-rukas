/** Code-index discovery and spawn-artifact confinement for headless `ask`. */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { codebaseMemoryProject } from "../reviewer-tree.ts";

const execFileP = promisify(execFile);

// The spawn path reads process.env while it assembles the child. Serialize ask
// turns in this process so one turn cannot restore another turn's environment.
let envQueue: Promise<void> = Promise.resolve();

export function defaultCacheDir(): string {
  const configured = process.env.CBM_CACHE_DIR?.trim();
  if (configured) return configured;
  const xdg = process.env.XDG_CACHE_HOME?.trim();
  return xdg
    ? path.join(xdg, "codebase-memory-mcp")
    : path.join(os.homedir(), ".cache", "codebase-memory-mcp");
}

async function hasCache(root: string, cacheDir: string): Promise<boolean> {
  const project = codebaseMemoryProject(root);
  for (const suffix of [".db", ".db.zst"]) {
    const stat = await fs.stat(path.join(cacheDir, `${project}${suffix}`)).catch(() => undefined);
    if (stat?.isFile()) return true;
  }
  return false;
}

async function mainCheckout(root: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileP(
      "git",
      ["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { timeout: 10_000, encoding: "utf8" },
    );
    const common = stdout.trim();
    if (!common || path.basename(common) !== ".git") return undefined;
    const main = path.dirname(common);
    return main === root ? undefined : main;
  } catch {
    return undefined;
  }
}

/** The indexed project for this checkout, or its main checkout in a worktree. */
export async function codeIndexProject(
  repoRoot: string,
  cacheDir: string = defaultCacheDir(),
): Promise<string | undefined> {
  const root = path.resolve(repoRoot);
  if (await hasCache(root, cacheDir)) return codebaseMemoryProject(root);
  const main = await mainCheckout(root);
  if (main && (await hasCache(main, cacheDir))) return codebaseMemoryProject(main);
  return undefined;
}

/**
 * Keep Pi, broker, transcript and temporary writes in one per-session directory.
 * The environment is restored before the temporary directory is removed, including
 * when the child spawn throws. An existing code-index cache remains readable;
 * without one, the cache path is redirected into the session as well.
 */
export async function withAskSpawnEnv<T>(
  sessionDir: string,
  body: () => Promise<T>,
  preserveCache = true,
): Promise<T> {
  const previous = envQueue;
  let release!: () => void;
  envQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await withAskSpawnEnvUnlocked(sessionDir, body, preserveCache);
  } finally {
    release();
  }
}

async function withAskSpawnEnvUnlocked<T>(
  sessionDir: string,
  body: () => Promise<T>,
  preserveCache = true,
): Promise<T> {
  const artifact = await fs.mkdtemp(path.join(sessionDir, ".ask-"));
  await fs.chmod(artifact, 0o700);
  const agentDir = path.join(artifact, "agent");
  const tmpDir = path.join(artifact, "tmp");
  const cacheDir = preserveCache
    ? process.env.CBM_CACHE_DIR?.trim() || defaultCacheDir()
    : path.join(artifact, "cache");
  for (const sub of [
    agentDir,
    tmpDir,
    path.join(artifact, "cache"),
    path.join(artifact, "xdg-config"),
    path.join(artifact, "xdg-state"),
    path.join(artifact, "xdg-cache"),
    path.join(artifact, "xdg-data"),
    path.join(artifact, "xdg-runtime"),
  ]) {
    await fs.mkdir(sub, { recursive: true });
  }
  const overrides: Record<string, string> = {
    XDG_CONFIG_HOME: path.join(artifact, "xdg-config"),
    XDG_STATE_HOME: path.join(artifact, "xdg-state"),
    XDG_CACHE_HOME: path.join(artifact, "xdg-cache"),
    XDG_DATA_HOME: path.join(artifact, "xdg-data"),
    XDG_RUNTIME_DIR: path.join(artifact, "xdg-runtime"),
    PI_AGENT_DIR: agentDir,
    PI_ENSEMBLE_RUNS_DIR: path.join(agentDir, "ensemble-runs"),
    PI_ENSEMBLE_HOST_SPAWN_DIR: path.join(artifact, "spawn-slots"),
    TMPDIR: tmpDir,
    TMP: tmpDir,
    TEMP: tmpDir,
    CBM_CACHE_DIR: cacheDir,
    VIPUNE_DATABASE_PATH: path.join(agentDir, "vipune.db"),
  };
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) saved[key] = process.env[key];
  Object.assign(process.env, overrides);
  try {
    return await body();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(artifact, { recursive: true, force: true }).catch(() => undefined);
  }
}
