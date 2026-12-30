/**
 * build-info — which pi-rukas build is running, and whether its checkout has
 * uncommitted changes to files that affect the shipped build.
 *
 * The commit is, in order: the marker the image build bakes into
 * `<installRoot>/.pi/pi-rukas-commit`; else the HEAD of the install root when
 * it is itself a git checkout (a dev tree); else null. It is only ever a full
 * 40-hex SHA, so a host can run `git merge-base --is-ancestor` on it safely;
 * the release version is reported separately, never in its place.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { EXTENSION_DIR } from "./extension-dir.ts";
import { GIT_LOCATION_VARS } from "./git-env.ts";

/** The pi-rukas checkout this module runs from: the parent of the extension directory. */
export const INSTALL_ROOT = path.resolve(EXTENSION_DIR, "..");

export interface BuildInfo {
  commit: string | null;
  dirty: boolean | null;
  version: string;
}

/**
 * Read the version baked into extension/package.json. `0.0.0` when the file
 * is missing or unreadable.
 */
export function readBuildVersion(pkgJsonPath?: string): string {
  const p = pkgJsonPath ?? path.join(INSTALL_ROOT, "extension", "package.json");
  try {
    const pkg = JSON.parse(readFileSync(p, "utf8")) as { version?: string };
    return typeof pkg.version === "string" && pkg.version.length > 0 ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const SHA = /^[0-9a-f]{40}$/;

/**
 * Git environment variables removed from the checkout probe's child env.
 * Each one redirects a git command at some OTHER repository, and each is
 * honoured ahead of `-C <root>`:
 *
 *   - `GIT_DIR` / `GIT_WORK_TREE` / `GIT_COMMON_DIR` — object database and
 *     work tree (`GIT_DIR` alone makes a non-checkout answer with some other
 *     repository's HEAD, #1275's failed-save shape);
 *   - `GIT_INDEX_FILE` — which index a status/revision read consults;
 *   - `GIT_NAMESPACE` — rewrites every ref name before lookup;
 *   - `GIT_OBJECT_DIRECTORY` / `GIT_ALTERNATE_OBJECT_DIRECTORIES` — where
 *     objects are read from, so a foreign ODB answers `rev-parse HEAD`;
 *   - `GIT_CEILING_DIRECTORIES` — changes where git decides the repository
 *     ENDS, which is what `--show-toplevel` reports;
 *   - `GIT_CONFIG_GLOBAL` / `GIT_CONFIG_SYSTEM` — can set `core.worktree` /
 *     `extensions.*` and change what the probe resolves at all.
 *
 * They are inherited into a pi-rukas process by any harness that itself ran
 * inside a git hook or a `git -C` wrapper, so scrubbing them is what makes
 * the probe answer for `root` alone.
 */
export const GIT_ENV_SCRUB = [
  ...GIT_LOCATION_VARS,
  "GIT_CEILING_DIRECTORIES",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
];

/**
 * Read the commit baked into `<root>/.pi/pi-rukas-commit` by the image build.
 * `null` when the file is missing, empty or not a 40-hex SHA — never a
 * fabricated or partial string.
 */
export function readBakedCommit(root: string): string | null {
  try {
    const raw = readFileSync(path.join(root, ".pi", "pi-rukas-commit"), "utf8")
      .trim()
      .toLowerCase();
    return SHA.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * HEAD of `root` when `root` is the top of its own git checkout. A root that
 * merely sits inside some other repository reports `null`, not that
 * repository's HEAD.
 */
export function readCheckoutCommit(root: string, timeoutMs = 5_000): string | null {
  try {
    // The git environment can point every one of these probes at another
    // repository (GIT_DIR/GIT_WORK_TREE are honoured ahead of `-C` for the
    // object database and the work tree). They are removed from the child env
    // so the probe answers for `root` alone — an inherited GIT_DIR otherwise
    // makes a non-checkout report some other repository's HEAD.
    const env = { ...process.env } as NodeJS.ProcessEnv;
    for (const name of GIT_ENV_SCRUB) delete env[name];
    const out = execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: timeoutMs,
      env,
    });
    const [top, head] = out.trim().split("\n");
    if (!top || !head) return null;
    // macOS publishes $TMPDIR (and /tmp) through symlinks: `--show-toplevel`
    // canonicalises ("/private/var/…") where the caller passed "/var/…", so
    // both sides are realpath'd before comparing — a plain string compare
    // misreads a checkout as "merely inside some other repository". Each side
    // is realpath'd ONCE, and a side whose realpath throws falls back to
    // `resolve` for that side only; when both throw, the uncanonicalised
    // strings are all that is left to compare.
    const realpathOr = (p: string): string | null => {
      try {
        return fs.realpathSync(p);
      } catch {
        return null;
      }
    };
    const want = realpathOr(root) ?? path.resolve(root);
    const got = realpathOr(top) ?? path.resolve(top);
    if (want !== got) return null;
    return SHA.test(head) ? head : null;
  } catch {
    return null;
  }
}

/** The commit this build was made from, or `null` when nothing records it. */
export function readBuildCommit(root: string = INSTALL_ROOT): string | null {
  return readBakedCommit(root) ?? readCheckoutCommit(root);
}

const DIRTY_PATHS = [
  "extension/",
  "modules/",
  "manifests/",
  "agents-base/",
  "agents.json",
  "pi-prompts/",
  "build.sh",
] as const;

const cache = new Map<string, BuildInfo>();

function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env } as NodeJS.ProcessEnv;
  for (const name of GIT_ENV_SCRUB) delete env[name];
  return env;
}

/** An empty checkout has no HEAD, but is still a checkout for the dirty probe. */
function isCheckout(root: string, timeoutMs = 5_000): boolean {
  try {
    const out = execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: timeoutMs,
      env: gitEnv(),
    });
    const top = out.trim();
    if (!top) return false;
    const real = (p: string): string => {
      try {
        return fs.realpathSync(p);
      } catch {
        return path.resolve(p);
      }
    };
    return real(root) === real(top);
  } catch {
    return false;
  }
}

/** True only for tracked changes in files that affect the shipped build. */
function readDirty(root: string, timeoutMs = 5_000): boolean | null {
  try {
    const out = execFileSync(
      "git",
      ["-C", root, "status", "--porcelain=v1", "--untracked-files=no", "--", ...DIRTY_PATHS],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: timeoutMs,
        env: gitEnv(),
      },
    );
    return out.trim().length > 0;
  } catch {
    return null;
  }
}

/**
 * Read the build once for an install root. A missing git executable, a bad
 * checkout and an unreadable package file all degrade to unknown values rather
 * than escaping into activation or a dispatch.
 */
export function readBuildInfo(root: string = INSTALL_ROOT): BuildInfo {
  let key: string;
  try {
    key = path.resolve(root);
  } catch {
    return { commit: null, dirty: null, version: "0.0.0" };
  }
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  let info: BuildInfo;
  try {
    const deadline = Date.now() + 5_000;
    const remaining = (): number => Math.max(1, deadline - Date.now());
    const checkoutCommit = readCheckoutCommit(key, remaining());
    const checkout =
      checkoutCommit !== null || (Date.now() < deadline && isCheckout(key, remaining()));
    info = {
      commit: readBakedCommit(key) ?? checkoutCommit,
      dirty: checkout && Date.now() < deadline ? readDirty(key, remaining()) : null,
      version: readBuildVersion(path.join(key, "extension", "package.json")),
    };
  } catch {
    info = { commit: null, dirty: null, version: "0.0.0" };
  }
  cache.set(key, info);
  return info;
}
