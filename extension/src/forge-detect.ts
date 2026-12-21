/**
 * forge-detect — which forge does this repository live on? (S1 of epic #608)
 *
 * Parses the git remote URL to classify the host: `github` (github.com),
 * `gitlab` (gitlab.com), `unknown` (anything else). Everything here is
 * fail-closed: an unresolvable remote, an unparseable URL, or an unconfirmed
 * probe all land on `unknown` — the module never guesses.
 *
 * ## Resolution precedence
 *
 *   1. `PI_ENSEMBLE_FORGE` env var — hard override, wins over everything;
 *      `tehas` selects the transport (the `tehas-forge` CLI), never a forge.
 *   2. `.pi/forge` config file — `type=gitlab`, `host=…` (self-hosted); read
 *      before the override, so its `backend=tehas` line can name the transport.
 *   3. Known-host table — `github.com` → github, `gitlab.com` → gitlab
 *      (case-insensitive, port ignored).
 *   4. API probe for unknown hosts — opt-in (see below), injectable.
 *   5. `unknown` — the explicit fail-closed outcome.
 *
 * ## Remote resolution
 *
 * `origin` → `upstream` → first remote in `git remote` order. The winning
 * name is reported in the result so a caller can say *which* remote
 * decided.
 *
 * ## The probe seam
 *
 * The optional API probe (GET `/api/v4/version` for GitLab, the
 * `X-GitHub-Request-Id` response header for GHE, GET `/api/v1/version` for
 * Gitea/Forgejo) is deliberately injectable: `opts.probe` replaces
 * `defaultProbe` wholesale, so tests stay fully offline. Whether the *real*
 * probe runs at all is decided by `shouldProbe()`: **off in CI by default**
 * (a driver cycle in CI must never wait on the network), on locally.
 * `PI_ENSEMBLE_FORGE_PROBE=0` forces it off anywhere; `=1` forces it on.
 * An absent `CI` variable means "not CI" — which is the right reading of
 * the GitHub variable convention: `CI=0`/`CI=false` are treated as unset.
 */

import { execp } from "./exec.ts";
import { defaultProbe, shouldProbe } from "./forge-probe.ts";
// The segment grammar is imported, not restated: what a remote URL may name and
// what a plan target may name are the same set of strings, and a second copy of
// the predicate is a second copy that can drift — the divergence this parser
// exists to remove.
import { isSegment } from "./plan-target.ts";
import { trace } from "./trace.ts";

/**
 * The forge this repo is on. Fail-closed union: `unknown` is a real variant
 * downstream modules must handle, not an error string.
 */
export type ForgeType = "github" | "gitlab" | "unknown";

/** The shape of a forge's API version endpoint, per the epic #608 spec. */
export type ProbeKind = "gitlab" | "github" | "gitea";

/** The one thing a probe may return: a confident forge type, or nothing. */
export type ProbeResult = ForgeType;

/** A probe is a host + kind → verdict. Injectable so tests stay offline. */
export type ProbeFn = (host: string, kind: ProbeKind) => Promise<ProbeResult | undefined>;

/** The transport a cycle's forge work uses: the host CLIs or the `tehas-forge` CLI. */
export type ForgeBackend = "cli" | "tehas";

/** `.pi/forge` config: required `type`, optional `host=…` and `backend=tehas`. */
export interface ForgeConfig {
  type: "github" | "gitlab";
  host?: string;
  backend?: ForgeBackend;
}

/**
 * Everything detectForge hands to downstream modules (S2's forge.ts needs
 * more than the type: the resolved host for `glab -R` / project lookups).
 */
export interface ForgeDetection {
  forge: ForgeType;
  /**
   * The resolved host. For env/config/known-host cases this is the host of
   * the URL parsed (or the config's host); for an unparseable URL with a
   * non-env forge this may be undefined — the type is authoritative.
   */
  host: string | undefined;
  /** The name of the remote that was used: "origin" | "upstream" | other. */
  remote: string | undefined;
  /** Which remote URL was classified, when one was parsed. */
  url: string | undefined;
  /** Where the answer came from. */
  source: "env" | "config" | "known-host" | "probe" | "unknown";
  /** Transport; `detectForge` fills it at every return site, a literal may omit it. */
  backend?: ForgeBackend;
}

export interface DetectForgeOpts {
  /**
   * Shell executor (injected for tests; same signature the driver's git
   * helpers use — command string, not an argv array, mirroring
   * `memory-panel.ts`'s `execp`).
   */
  execFn?: typeof execp;
  /** The environment to read `PI_ENSEMBLE_FORGE` from (default `process.env`). */
  env?: Record<string, string | undefined>;
  /** The environment to read `CI` / `PI_ENSEMBLE_FORGE_PROBE` from. */
  probeEnv?: Record<string, string | undefined>;
  /** Injected `.pi/forge` content; `undefined` reads the file from disk. */
  forgeConfigContent?: string;
  /** Injectable probe fn; `undefined` means "use the default, gated by shouldProbe". */
  probe?: ProbeFn;
  /** Force-enable or force-disable the probe, overriding `shouldProbe`. */
  allowProbe?: boolean;
  /** The per-call bound on the remote-resolution git calls (default `FORGE_EXEC_TIMEOUT_MS`). */
  execTimeoutMs?: number;
}

/**
 * The bound on each forge-side exec the merge guard waits on (#962) — the
 * remote-resolution git calls here, and the guard's gh/glab/git reads
 * (merge-target.ts, merge-guard.ts). A stalled call must not hang the
 * tool_call hook; a git call that times out resolves no remote, and no
 * remote is an unknown forge — which the guard refuses.
 */
export const FORGE_EXEC_TIMEOUT_MS = 30_000;

const FORGE_ENV_KEY = "PI_ENSEMBLE_FORGE";

/**
 * The known-host table. Keyed on the bare host (lowercase, port stripped);
 * the lookup is case-insensitive by construction.
 */
const KNOWN_HOSTS: Record<string, ForgeType> = {
  "github.com": "github",
  "gitlab.com": "gitlab",
};

/** Strip a trailing `:port` from a host. `gitlab.com:2222` → `gitlab.com`. */
export function stripPort(host: string): string {
  // Hostnames never contain a colon; scp-style ports appear as `:port`
  // after the last colon. Only strip a port that actually looks like one.
  const idx = host.lastIndexOf(":");
  if (idx > 0 && /^\d+$/.test(host.slice(idx + 1))) return host.slice(0, idx);
  return host;
}

/**
 * A parsed remote: the host it names and every namespace segment of its path,
 * with any `.git` suffix and trailing separators dropped. `path` is the whole
 * namespace — `["group", "sub", "project"]`, not a two-field owner/repo — so a
 * caller that needs the repository slug takes the last segment and the rest.
 */
export interface ParsedRemote {
  host: string;
  path: string[];
}

/**
 * The forge whose depth rule applies to a path. An ASSERTION about the site the
 * remote points at, not a guess: it can relax the host-derived depth rule — a
 * remote nothing recognised gets the GitLab depth when the caller knows it is
 * GitLab — but it NEVER tightens a github.com path below `owner/repo` and never
 * lets one run deeper, because that bound is a fact about the public host, not a
 * rule the caller gets to pick. Callers pass only the forge they actually
 * detected. `undefined` means the caller does not know yet — it gets the host and
 * the path and applies its own rule.
 */
export type ForgeArg = "github" | "gitlab";

/**
 * The shallowest path that names a repository, and the deepest this parser
 * accepts. The docs state both bounds (`docs/headless.md`,
 * `docs/troubleshooting.md`) and `test-forge-subgroup-docs.ts` pins the stated
 * numbers to these, so a bound change turns that gate red rather than leaving the
 * operator-facing prose describing a parser that no longer exists.
 */
export const MIN_SEGMENTS = 2;
export const MAX_SEGMENTS = 5;

/**
 * Parse one remote URL into host + namespace path.
 *
 * Handles the four forms from the spec:
 *   - `https://[user@]HOST[:port]/path(.git)`
 *   - `git@HOST:path(.git)`                   (scp-style SSH)
 *   - `ssh://[user@]HOST[:port]/path(.git)`
 *   - `ssh://git@HOST:2222/path(.git)`
 *
 * How deep the path may be is the forge's rule, not the URL's. GitHub
 * publishes one repository per owner, so a GitHub path is exactly
 * `owner/repo`; GitLab nests projects under arbitrarily deep subgroups, so a
 * GitLab (or unknown-host) path may run two to five segments. A caller that
 * knows the forge passes it; one that does not gets the host and the path and
 * applies the rule itself — which is what `detectForge` does, since its own
 * resolution order decides the type only after the host parsed.
 *
 * One thing the argument cannot override: a `github.com` path is always exactly
 * `owner/repo`, whatever the caller believes the forge is. github.com serves no
 * repository at a deeper path, and a slug it does not serve must not reach the
 * visibility lookup — see {@link ForgeArg}.
 *
 * Returns `undefined` for anything that is not one of these forms, or whose
 * path fails the depth bound or the segment grammar — fail-closed.
 */
export function parseRemoteUrl(url: string, forge?: ForgeArg): ParsedRemote | undefined {
  const u = url.trim();
  if (!u) return undefined;

  // 1. URL with a scheme (https://, ssh://, git://, http://).
  const scheme = u.match(/^[a-z][a-z0-9+.-]*:\/\/(.+)$/i);
  if (scheme && scheme[1] !== undefined) {
    const rest = scheme[1]; // [user@]host[:port]/path
    // Find the first '/' after the authority — the path starts there.
    const slashIdx = rest.indexOf("/");
    if (slashIdx < 0) return undefined; // no path — not a repository URL
    const authority = rest.slice(0, slashIdx);
    const path = rest.slice(slashIdx + 1);
    // authority = [user@]host[:port]
    const atIdx = authority.lastIndexOf("@");
    const hostPort = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
    const host = stripPort(hostPort).toLowerCase();
    if (!host) return undefined;
    const segments = parseNamespace(path, forge, host);
    if (!segments) return undefined;
    return { host, path: segments };
  }

  // 2. scp-style: user@host:group/sub/project(.git)
  const scp = u.match(/^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+(?:\.[A-Za-z0-9-]+)*):(.+)$/);
  if (scp && scp[1] !== undefined && scp[2] !== undefined) {
    const host = scp[1].toLowerCase();
    const segments = parseNamespace(scp[2], forge, host);
    if (!segments) return undefined;
    return { host, path: segments };
  }

  return undefined;
}

/**
 * `a/b/c(.git)` → every segment, or `undefined` when the path is not a
 * repository path on this forge. Trailing slash and `.git` tolerated; a
 * doubled slash yields an empty segment and therefore nothing.
 *
 * `host` is needed alongside `forge` because GitHub's one-repository-per-owner
 * rule is a fact about the site, not about what the caller believes: an
 * unqualified parse is held to the rule of the host it named, and `forge` only
 * ever ADDS a rule — it never lifts the `owner/repo` bound off a github.com URL.
 * A caller that mislabels a github.com remote as GitLab (an exported
 * `PI_ENSEMBLE_FORGE=gitlab` in a GitHub clone) therefore gets no deep slug for
 * it, which is what keeps that slug out of the public-repository visibility
 * lookup that reads a resolvable slug as a licence to skip the publish scan.
 *
 * The separators are stripped before the `.git` suffix, not after it: a remote
 * whose path ends `.git/` (git tolerates and rewrites these, and they survive a
 * copy-pasted remote URL) still has to yield `project`, not `project.git` — this
 * parser is now the single slug source for the forge adapter, the hygiene target
 * resolver and the plan identity, and a `.git` tail makes each of them name a
 * repository that does not exist.
 */
function parseNamespace(
  path: string,
  forge: ForgeArg | undefined,
  host: string,
): string[] | undefined {
  const p = path.replace(/\/+$/, "").replace(/\.git$/i, "");
  const segments = p.split("/");
  if (segments.length < MIN_SEGMENTS || segments.length > MAX_SEGMENTS) return undefined;
  if (!segments.every(isSegment)) return undefined;
  const githubish = forge === undefined ? host === "github.com" : forge === "github";
  if ((githubish || host === "github.com") && segments.length !== MIN_SEGMENTS) return undefined;
  return segments;
}

/**
 * Read the `.pi/forge` config file.
 *
 * Format (one `key=value` per line, `#` comments):
 * ```
 * type=gitlab
 * host=gitlab.mycompany.com
 * backend=tehas
 * ```
 * `type` is required: a file without a valid `type` line is not a config,
 * even one carrying a valid `backend` line. Unrecognised values are ignored
 * on every key. Returns `undefined` for a missing or malformed file.
 */
export function parseForgeConfig(content: string): ForgeConfig | undefined {
  const lines = content.split("\n");
  let type: "github" | "gitlab" | undefined;
  let host: string | undefined;
  let backend: ForgeBackend | undefined;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim();
    if (key === "type") {
      if (value === "github" || value === "gitlab") type = value;
      // unknown type → ignore the line
    } else if (key === "host") {
      if (value) host = value;
    } else if (key === "backend") {
      if (value === "cli" || value === "tehas") backend = value;
    }
  }
  if (!type) return undefined;
  return { type, ...(host ? { host } : {}), ...(backend ? { backend } : {}) };
}

/**
 * Resolve which remote to use: `origin` → `upstream` → first remote.
 *
 * Returns `{ remote, url }` or `undefined` if no remotes exist.
 */
async function resolveRemote(
  execFn: typeof execp,
  cwd: string,
  timeoutMs: number,
): Promise<{ remote: string; url: string } | undefined> {
  // The timeout is passed to the exec AND raced here: an exec that ignores
  // it (or never settles) still cannot outlive the bound (#962).
  const git = (cmd: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${cmd} timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );
    });
    return Promise.race([
      execFn(cmd, { cwd, maxBuffer: 64 * 1024, timeout: timeoutMs }),
      deadline,
    ]).finally(() => clearTimeout(timer));
  };
  const urlOf = async (name: string): Promise<string | undefined> => {
    try {
      const { stdout } = await git(`git config --get remote.${name}.url`);
      const url = stdout.trim();
      return url || undefined;
    } catch {
      return undefined;
    }
  };
  for (const name of ["origin", "upstream"]) {
    const url = await urlOf(name);
    if (url) return { remote: name, url };
  }
  // Fall back to the first remote in `git remote` order.
  try {
    const { stdout } = await git("git remote");
    const first = stdout.trim().split("\n")[0]?.trim();
    if (first) {
      const url = await urlOf(first);
      if (url) return { remote: first, url };
    }
  } catch {
    /* no remotes at all */
  }
  return undefined;
}

/**
 * The main entry point. See the module header for the resolution precedence.
 *
 * `repoRoot` is the directory the git commands run in. Every failure path
 * (no remotes, unparseable URL, unreadable config) lands on `unknown` —
 * never a guess.
 */
export async function detectForge(
  repoRoot: string,
  opts: DetectForgeOpts = {},
): Promise<ForgeDetection> {
  const execFn = opts.execFn ?? execp;
  const timeoutMs = opts.execTimeoutMs ?? FORGE_EXEC_TIMEOUT_MS;
  const env = opts.env ?? process.env;
  const probeEnv = opts.probeEnv ?? env;

  // .pi/forge is read before the env override: its optional `backend=tehas`
  // line names the transport whichever way the forge is answered. Fail-soft.
  let config: ForgeConfig | undefined;
  try {
    if (opts.forgeConfigContent !== undefined) {
      config = parseForgeConfig(opts.forgeConfigContent);
    } else {
      const { readFileSync } = await import("node:fs");
      const raw = readFileSync(`${repoRoot}/.pi/forge`, "utf8");
      config = parseForgeConfig(raw);
    }
  } catch {
    config = undefined; // no config file, or unreadable — fall through
  }
  const backend: ForgeBackend = config?.backend === "tehas" ? "tehas" : "cli";

  // 1. Hard override: PI_ENSEMBLE_FORGE. Wins over config, remote, everything.
  const envForge = env[FORGE_ENV_KEY]?.trim().toLowerCase();
  if (envForge === "github" || envForge === "gitlab" || envForge === "tehas") {
    // The override still resolves the remote for host/url context (best
    // effort). `tehas` picks the transport, never a forge: the forge comes
    // from the known-host table over the parsed remote, and a remote that
    // names no known forge fails closed to `unknown`, refused by `createForge`.
    const remote = await resolveRemote(execFn, repoRoot, timeoutMs);
    const parsed = remote?.url ? parseRemoteUrl(remote.url) : undefined;
    const known = envForge === "tehas" && parsed?.host ? KNOWN_HOSTS[parsed.host] : undefined;
    return {
      forge: envForge === "tehas" ? (known ?? "unknown") : envForge,
      host: parsed?.host,
      remote: remote?.remote,
      url: remote?.url,
      source: envForge === "tehas" && !known ? "unknown" : "env",
      backend: envForge === "tehas" ? "tehas" : backend,
    };
  }
  if (envForge) {
    // Unrecognized value — fall through to the normal resolution; the env
    // var is a hard override *only* when it names a known forge or tehas.
    trace(`forge-detect: unrecognized ${FORGE_ENV_KEY}="${envForge}", ignoring`);
  }

  // 2. Resolve the remote URL.
  const remote = await resolveRemote(execFn, repoRoot, timeoutMs);
  const parsed = remote?.url ? parseRemoteUrl(remote.url) : undefined;
  const host = parsed?.host;

  // 3. Known-host table (github.com, gitlab.com — case-insensitive, port ignored).
  if (host && remote) {
    const known = KNOWN_HOSTS[host];
    if (known) {
      return {
        forge: known,
        host,
        remote: remote.remote,
        url: remote.url,
        source: "known-host",
        backend,
      };
    }
  }

  // 4. .pi/forge config: self-hosted. The config names the forge type for
  //    the host in question. It wins over "unknown" — the operator wrote it
  //    down precisely because the known-host table does not.
  if (config) {
    // The config's host (if given) should match the remote's host for the
    // answer to be meaningful. If the config has no host, apply it unconditionally.
    if (config.host && host && config.host.toLowerCase() !== host) {
      // Config names a different host — it does not apply to this remote.
      trace(
        `forge-detect: .pi/forge host=${config.host} does not match remote host=${host}, ignoring config`,
      );
    } else {
      return {
        forge: config.type,
        host: config.host ?? host,
        remote: remote?.remote,
        url: remote?.url,
        source: "config",
        backend,
      };
    }
  }

  // 5. Optional API probe for unknown hosts. Off in CI by default.
  if (host && remote) {
    const allowed = opts.allowProbe ?? shouldProbe(probeEnv);
    if (allowed) {
      const probeFn = opts.probe ?? defaultProbe;
      try {
        // The kind is a hint for the probe; the default probe ignores it
        // and confirms by response shape. An injected probe may use it.
        const result = await probeFn(host, "gitlab");
        if (result && result !== "unknown") {
          return {
            forge: result,
            host,
            remote: remote.remote,
            url: remote.url,
            source: "probe",
            backend,
          };
        }
      } catch {
        // Probe failure → unknown. Fail-closed.
      }
    }
  }

  // 6. Fail-closed: unknown.
  return {
    forge: "unknown",
    host,
    remote: remote?.remote,
    url: remote?.url,
    source: "unknown",
    backend,
  };
}
