/** Host resolution for repository flags and API endpoints. */
import { parseRemoteUrl } from "./forge-detect.ts";
import type { RepoTarget } from "./public-hygiene-visibility.ts";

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
 * `-R owner/repo` and a `repos/OWNER/REPO` endpoint name a repository without
 * naming a host, so the only host the process actually knows is the one this
 * clone publishes to — `origin`, asked through the same `remoteUrl` seam every
 * other read here uses so an offline fixture still answers it. When the clone has
 * no parseable remote the host stays undefined, which the visibility module reads
 * as "do not claim to know" and checks. A `-R` at another forge while `origin` is
 * github.com is the one shape this could get wrong; the resolver records that the
 * host came from the clone's origin instead of silently presenting it as a host
 * named by the command.
 */
export async function withHost(
  t: RepoTarget,
  cwd: string,
  remote: (name: string, dir: string) => Promise<string>,
  source: "repository-flag" | "api-endpoint",
): Promise<RepoTarget> {
  if (t.host !== undefined) return { ...t, resolvedFrom: source, hostSource: "endpoint" };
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
