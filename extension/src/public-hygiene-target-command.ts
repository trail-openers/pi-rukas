/** Command-shaped repository names used by the public-hygiene target resolver. */

import type { RepoTarget, TargetName } from "./public-hygiene-visibility.ts";

/** A well-formed `owner/repo`, and nothing else — no path, no flag, no traversal. */
export function cleanSlug(raw: string): RepoTarget | undefined {
  const m = raw.trim().match(/^([^/\s]+)\/([^/\s]+)$/);
  if (!m || m[1] === undefined || m[2] === undefined) return undefined;
  const owner = m[1].replace(/\.git$/i, "");
  const repo = m[2].replace(/\.git$/i, "");
  if (owner === "" || repo === "" || owner === "." || repo === "..") return undefined;
  return { owner, repo };
}

/** The value of gh's `-R`/`--repo`, or undefined. */
export function repoFlag(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i] ?? "";
    if (w === "-R" || w === "--repo") return argv[i + 1];
    if (w.startsWith("--repo=")) return w.slice(7);
  }
  return undefined;
}

const API_VALUE_OPTIONS = new Set([
  "-X",
  "--method",
  "-H",
  "--header",
  "-q",
  "--jq",
  "-f",
  "-F",
  "--field",
  "--raw-field",
  "--input",
  "-i",
  "--hostname",
]);

/** The endpoint operand of `gh api …`, skipping options and their operands. */
export function apiEndpoint(argv: readonly string[]): string | undefined {
  const at = argv.indexOf("api");
  if (at < 0) return undefined;
  for (let i = at + 1; i < argv.length; i++) {
    const w = argv[i] ?? "";
    // Field and input operands are values too: `-f body=secret` and
    // `--input @body.json` must not become the endpoint. Glued and `=` forms
    // carry their value in the option word and need no follower.
    if (API_VALUE_OPTIONS.has(w)) {
      i += 1;
      continue;
    }
    if (w.startsWith("-")) continue;
    return w;
  }
  return undefined;
}

/** The host selected by gh api's `--hostname`, in either spelling. */
export function apiHostname(argv: readonly string[]): string | undefined {
  const at = argv.indexOf("api");
  if (at < 0) return undefined;
  for (let i = at + 1; i < argv.length; i++) {
    const w = argv[i] ?? "";
    if (w === "--hostname") return argv[i + 1];
    if (w.startsWith("--hostname=")) return w.slice("--hostname=".length);
  }
  return undefined;
}

interface EndpointParts {
  owner: string;
  repo: string;
  rest?: string;
  host?: string;
}

function endpointParts(endpoint: string): EndpointParts | undefined {
  const host = endpoint.match(/^https?:\/\/([^/\s]+)/i)?.[1];
  const bare = endpoint.replace(/^https?:\/\/[^/]+/i, "").replace(/^\/+/, "");
  const m = bare.match(/(?:^|\/)repos\/([^/?#\s]+)\/([^/?#\s]+)(?:\/([^?#\s]*))?(?:[?#].*)?$/);
  if (!m || m[1] === undefined || m[2] === undefined) return undefined;
  return {
    owner: m[1],
    repo: m[2],
    ...(m[3] === undefined ? {} : { rest: m[3] }),
    ...(host === undefined ? {} : { host }),
  };
}

/** A diagnostic target name for a remote URL the repository parser rejected. */
export function targetNameFromRemoteUrl(
  raw: string,
  source: "origin" | "remote",
): TargetName | undefined {
  const value = raw.trim();
  let host: string | undefined;
  let repositoryPath: string | undefined;
  const scp = value.match(/^(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9.-]+):(.+)$/);
  if (scp?.[1] !== undefined && scp[2] !== undefined && !value.includes("://")) {
    host = scp[1];
    repositoryPath = scp[2];
  } else {
    try {
      const url = new URL(value);
      host = url.hostname || undefined;
      repositoryPath = url.pathname;
    } catch {
      // The scp-style form above is the other remote spelling.
    }
  }
  if (host === undefined || repositoryPath === undefined) return undefined;
  const slug = repositoryPath.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  if (slug === "" || slug.split("/").some((part) => part === "")) return undefined;
  return { slug, host: host.toLowerCase(), source, hostSource: "explicit" };
}

/** The endpoint's full repository identity, including a malformed deep path. */
export function targetNameFromEndpoint(
  endpoint: string,
  hostname?: string,
): TargetName | undefined {
  const parts = endpointParts(endpoint);
  if (parts === undefined) return undefined;
  const host = parts.host ?? hostname;
  return {
    slug: `${parts.owner}/${parts.repo}${parts.rest === undefined || parts.rest === "" ? "" : `/${parts.rest}`}`,
    source: "endpoint",
    ...(host === undefined ? {} : { host, hostSource: "endpoint" as const }),
  };
}

/** The `repos/OWNER/REPO` segment of a gh api endpoint, when it has one. */
export function targetFromEndpoint(endpoint: string, hostname?: string): RepoTarget | undefined {
  const parts = endpointParts(endpoint);
  if (parts === undefined) return undefined;
  if (
    parts.rest &&
    !/^(?:(?:issues|pulls|pull|releases|comments|notes)(?:\/|$)|\d+\/(?:comments|reviews)(?:\/|$))/.test(
      parts.rest,
    )
  ) {
    return undefined;
  }
  const target = cleanSlug(`${parts.owner}/${parts.repo}`);
  if (!target) return undefined;
  const host = parts.host ?? hostname;
  return {
    ...target,
    source: "endpoint",
    ...(host === undefined ? {} : { host, hostSource: "endpoint" as const }),
  };
}
