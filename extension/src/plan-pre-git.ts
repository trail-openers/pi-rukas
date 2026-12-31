/**
 * plan-pre-git — forge preflight for plan input that must be checked before
 * any git command. The remote is read from checkout config files and passed
 * to the normal detector, so detection itself never executes git.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { ForgeRemote } from "./forge-remote.ts";
import type { Forge } from "./forge.ts";
import { gitCommonDirFromFilesystem } from "./git-filesystem.ts";
import { resolveCycleForge } from "./work-driver-forge-ctx.ts";

function remotesFromConfig(raw: string): ForgeRemote[] {
  const remotes: ForgeRemote[] = [];
  let current: string | undefined;
  for (const line of raw.split("\n")) {
    const section = /^\s*\[remote\s+"([^"]+)"\]\s*$/.exec(line);
    if (section?.[1]) {
      current = section[1];
      continue;
    }
    if (/^\s*\[/.test(line)) {
      current = undefined;
      continue;
    }
    if (current === undefined) continue;
    const match = /^\s*url\s*=\s*(.+?)\s*$/.exec(line);
    const url = match?.[1];
    if (url && !remotes.some((remote) => remote.remote === current)) {
      remotes.push({ remote: current, url });
    }
  }
  return remotes;
}

async function remoteFromFilesystem(repoRoot: string): Promise<ForgeRemote | null> {
  const commonDir = await gitCommonDirFromFilesystem(repoRoot);
  if (!commonDir) return null;
  const raw = await fs.readFile(path.join(commonDir, "config"), "utf8").catch(() => "");
  const remotes = remotesFromConfig(raw);
  return (
    remotes.find((remote) => remote.remote === "origin") ??
    remotes.find((remote) => remote.remote === "upstream") ??
    remotes[0] ??
    null
  );
}

/** Resolve the same forge as the filing path, without a git subprocess. */
export async function planForgeForPreflight(repoRoot: string): Promise<Forge | undefined> {
  const remote = await remoteFromFilesystem(repoRoot);
  return resolveCycleForge(repoRoot, { remote, traceLabel: "plan-preflight" });
}
