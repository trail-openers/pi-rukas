/**
 * plan-pre-git — forge preflight without a git subprocess.
 *
 * Source-issue context is read before the pipeline starts. The remote is read
 * from checkout metadata and supplied to the normal detector, so detection
 * itself cannot execute git.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { execp } from "./exec.ts";
import { parseRemoteUrl } from "./forge-detect.ts";
import type { ForgeRemote } from "./forge-remote.ts";
import type { Forge } from "./forge.ts";
import { gitCommonDirFromFilesystem } from "./git-filesystem.ts";
import { resolveCycleForge } from "./work-driver-forge-ctx.ts";
import type { VerifyExecFn } from "./work-driver-git.ts";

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
  const fallback = [...remotes].sort((a, b) => a.remote.localeCompare(b.remote))[0];
  return (
    remotes.find((remote) => remote.remote === "origin") ??
    remotes.find((remote) => remote.remote === "upstream") ??
    fallback ??
    null
  );
}

/** Keep forge CLIs from resolving the current repository through git. */
function preflightExec(remote: ForgeRemote): VerifyExecFn {
  const parsed = parseRemoteUrl(remote.url);
  const githubRepo = parsed ? `${parsed.host}/${parsed.path.join("/")}` : undefined;
  const tehasProject = parsed?.path.join("/");
  return (cmd, opts) => {
    // gh has no URL form for GH_REPO. If the remote cannot be parsed, do not
    // let the CLI fall back to its own git discovery.
    if (!githubRepo && /^gh(?:\s|$)/.test(cmd)) {
      return Promise.reject(new Error("the GitHub remote cannot be named without git discovery"));
    }
    let argv = opts?.argv;
    if (cmd === "tehas-forge") {
      // The CLI otherwise reads its configured project, which can be a
      // different repository from the checkout remote used for detection.
      if (!tehasProject || !argv) {
        return Promise.reject(new Error("the tehas remote cannot be named without git discovery"));
      }
      const jsonAt = argv.indexOf("--json");
      argv =
        jsonAt < 0
          ? [...argv, "--project", tehasProject]
          : [...argv.slice(0, jsonAt), "--project", tehasProject, ...argv.slice(jsonAt)];
    }
    return execp(cmd, {
      ...opts,
      argv,
      env: {
        ...process.env,
        ...opts?.env,
        ...(githubRepo ? { GH_REPO: githubRepo } : {}),
        GITLAB_REPO: remote.url,
      },
    });
  };
}

/** Resolve the same forge as the filing path, without a git subprocess. */
export async function planForgeForPreflight(repoRoot: string): Promise<Forge | undefined> {
  const remote = await remoteFromFilesystem(repoRoot);
  // Without a remote there is no repository slug or URL to give the forge
  // CLI. Refuse the preflight rather than letting it rediscover one with git.
  if (!remote) return undefined;
  return resolveCycleForge(repoRoot, {
    remote,
    execFn: preflightExec(remote),
    traceLabel: "plan-preflight",
  });
}
