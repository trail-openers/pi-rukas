/** Host resolution for repository flags and API endpoints. */
import { unwrap } from "./bash-destructive-write.ts";
import { parseRemoteUrl } from "./forge-detect.ts";
import { commandPrefixLength } from "./public-hygiene-prefix.ts";
import type { RepoTarget } from "./public-hygiene-visibility.ts";

/** A well-formed `[HOST/]OWNER/REPO` or nested forge namespace, with no traversal. */
export function cleanSlug(raw: string): RepoTarget | undefined {
  const parts = raw.trim().split("/");
  if (
    parts.length < 2 ||
    parts.some((part) => part === "" || part === "." || part === ".." || /\s/.test(part))
  )
    return undefined;
  let host: string | undefined;
  const first = parts[0] ?? "";
  if (parts.length >= 3 && (first.includes(".") || first.includes(":") || first === "localhost")) {
    host = parts.shift();
  }
  const owner = parts
    .slice(0, -1)
    .join("/")
    .replace(/\.git$/i, "");
  const repo = (parts[parts.length - 1] ?? "").replace(/\.git$/i, "");
  if (owner === "" || repo === "") return undefined;
  return {
    owner,
    repo,
    ...(host === undefined ? {} : { host, hostSource: "repository-flag" as const }),
  };
}

/** Assignments in the command's own environment, before `unwrap` discards them. */
export function commandEnvironment(argv: readonly string[]): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const word of argv) {
    const assignment = word.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (assignment?.[1] !== undefined && assignment[2] !== undefined) {
      environment[assignment[1]] = assignment[2];
      continue;
    }
    const base = word.replace(/^.*\//, "");
    if (word.startsWith("-") || base === "env" || base === "sudo" || base === "command") continue;
    break;
  }
  return environment;
}

export function commandForge(argv: readonly string[]): "gh" | "glab" | undefined {
  const words = unwrap(argv).argv;
  const program = words[commandPrefixLength(words)]?.replace(/^.*\//, "");
  return program === "gh" || program === "glab" ? program : undefined;
}

/** API resources that can follow a repository slug in a `repos/` endpoint. */
const API_REPO_RESOURCE = new Set(["issues", "pulls", "releases", "comments", "notes", "pull"]);

/**
 * Parse the repository named by a `gh api repos/...` endpoint without truncating
 * a deep path into a different, valid repository slug.
 */
export function targetFromEndpoint(endpoint: string): RepoTarget | undefined {
  const url = endpoint.match(/^https?:\/\/([^/]+)/i);
  const bare = endpoint.replace(/^https?:\/\/[^/]+/i, "").replace(/^\/+/, "");
  const match = bare.match(/(?:^|\/)repos\/([^?#\s]+)/);
  const segments = match?.[1]?.split("/").filter(Boolean) ?? [];
  const resourceAt = segments.findIndex(
    (segment, index) => index >= 2 && API_REPO_RESOURCE.has(segment),
  );
  if (resourceAt < 0 && segments.length !== 2) return undefined;
  const repoSegments = resourceAt < 0 ? segments : segments.slice(0, resourceAt);
  if (
    repoSegments.length < 2 ||
    repoSegments.some((segment) => segment === "." || segment === "..")
  )
    return undefined;
  const repo = (repoSegments[repoSegments.length - 1] ?? "").replace(/\.git$/i, "");
  const owner = repoSegments.slice(0, -1).join("/");
  if (owner === "" || repo === "") return undefined;
  return {
    owner,
    repo,
    ...(url?.[1] === undefined ? {} : { host: url[1], hostSource: "endpoint" as const }),
    resolvedFrom: "api-endpoint",
  };
}

/**
 * The host a flag-named target lives on.
 *
 * A flag or endpoint can name a host directly, or the CLI environment can supply
 * one. Without either, `origin` is only a disclosed hint: a flag may name a
 * different forge from this clone. The visibility module therefore treats an
 * origin-inferred host as unknown rather than letting its answer waive the text
 * check. A failed remote read leaves the host undefined, which is also unknown.
 */
export async function withHost(
  t: RepoTarget,
  cwd: string,
  remote: (name: string, dir: string) => Promise<string>,
  source: "repository-flag" | "api-endpoint",
  program: "gh" | "glab",
  environment: Record<string, string | undefined> = {},
): Promise<RepoTarget> {
  if (t.host !== undefined)
    return { ...t, resolvedFrom: source, hostSource: t.hostSource ?? "endpoint" };
  const environmentHost =
    program === "gh"
      ? (environment.GH_HOST ?? process.env.GH_HOST)
      : (environment.GLAB_HOST ?? process.env.GLAB_HOST);
  if (environmentHost !== undefined && environmentHost.trim() !== "")
    return {
      ...t,
      host: environmentHost.trim(),
      resolvedFrom: source,
      hostSource: "environment",
    };
  try {
    const parsed = parseRemoteUrl((await remote("origin", cwd)).trim());
    return parsed === undefined
      ? { ...t, resolvedFrom: source }
      : {
          ...t,
          host: parsed.host,
          resolvedFrom: source,
          hostSource: "clone-origin",
        };
  } catch {
    return { ...t, resolvedFrom: source };
  }
}
