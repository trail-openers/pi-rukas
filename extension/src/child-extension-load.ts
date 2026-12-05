/**
 * child-extension-load — how a child gets the pi-rukas extension compiled, picked by
 * `PI_ENSEMBLE_CHILD_EXTENSION_LOAD`: `source` (the default), `warm` or `aot`.
 *
 * Pi loads an extension from TypeScript through jiti, and jiti keeps its compile cache at
 * `<os.tmpdir()>/jiti` unless a `node_modules` sits beside Pi's loader. Each child's `TMPDIR`
 * is its own fresh per-spawn dir, so under `source` every child compiles the whole extension
 * into an empty cache before its first model call.
 *
 * `warm` puts a `jiti` link in the child's temp root pointing at the parent's cache dir, the
 * one the parent's own load filled, so the child reads compiled modules instead. jiti names an
 * entry by its source path and ends it with the source's hash, so an edited file misses and
 * recompiles, and a half-written entry fails that check rather than loading. The link grants
 * the child no write it lacked: the write fence already allows the OS temp dirs by realpath.
 * The target must be a directory this user owns that no group or other account can write,
 * because a cache another account can write is code that account chooses for us.
 *
 * `aot` swaps each `--extension` path into the sources for the bundle `bun run build:aot`
 * wrote to `extension/aot/` (the extension directory itself becomes `aot/index.js`), so the
 * child loads JavaScript and compiles nothing. The swap happens in `getPiInvocation`, which
 * every child invocation passes through.
 *
 * Either fast path falls back to `source` rather than failing the spawn: an unusable cache, a
 * missing bundle, or bundles older than any source file (a pull without a rebuild) all leave
 * the child loading TypeScript, with one trace line saying why.
 */

import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AOT_DIR, EXTENSION_DIR, SRC_DIR } from "./extension-dir.ts";
import { traceWarn } from "./trace.ts";

export const CHILD_EXTENSION_LOAD_ENV = "PI_ENSEMBLE_CHILD_EXTENSION_LOAD";
/** Written last by `build:aot`; the bundles are fresh when it is newer than every source file. */
export const AOT_STAMP = path.join(AOT_DIR, ".built");

function mode(env: NodeJS.ProcessEnv): string {
  return env[CHILD_EXTENSION_LOAD_ENV]?.toLowerCase() ?? "source";
}

/** Link the parent's jiti cache into `childTmp` when the operator chose `warm`. Never throws. */
export function linkWarmJitiCache(childTmp: string, env: NodeJS.ProcessEnv = process.env): void {
  if (mode(env) !== "warm") return;
  const target = path.join(os.tmpdir(), "jiti");
  try {
    mkdirSync(target, { recursive: true, mode: 0o700 });
    const targetStat = statSync(target);
    if (targetStat.uid !== process.getuid?.() || (targetStat.mode & 0o022) !== 0)
      throw new Error(`${target} is not a private directory owned by this user`);
    symlinkSync(target, path.join(childTmp, "jiti"), "dir");
  } catch (err) {
    traceWarn(
      `child-extension-load: warm cache not linked (${(err as Error).message}); child compiles from source`,
    );
  }
}

/** Under `aot`, the child's argv with each source `--extension` value replaced by its bundle. */
export function aotExtensionArgs(args: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  if (mode(env) !== "aot" || !args.includes("--extension")) return args;
  return args.map((arg, i) => (args[i - 1] === "--extension" ? (bundleFor(arg) ?? arg) : arg));
}

function realpath(p: string): string | undefined {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
}

function bundleFor(extensionPath: string): string | undefined {
  const real = realpath(extensionPath);
  const src = realpath(SRC_DIR);
  if (real === undefined || src === undefined) return undefined;
  let bundle: string;
  if (real === realpath(EXTENSION_DIR)) bundle = path.join(AOT_DIR, "index.js");
  else if (real.startsWith(src + path.sep) && real.endsWith(".ts"))
    bundle = path.join(AOT_DIR, `${path.basename(real, ".ts")}.js`);
  else return undefined;
  const stale = aotStaleReason();
  const reason = stale ?? (existsSync(bundle) ? undefined : `${bundle} is missing`);
  if (reason === undefined) return bundle;
  traceWarn(`child-extension-load: aot not used (${reason}); child compiles from source`);
  return undefined;
}

let staleMemo: { reason: string | undefined } | undefined;

/** Why the bundles cannot be trusted, or undefined when they are newer than every source. Read once per process. */
export function aotStaleReason(): string | undefined {
  staleMemo ??= { reason: computeStaleReason() };
  return staleMemo.reason;
}

function computeStaleReason(): string | undefined {
  let built: number;
  try {
    built = statSync(AOT_STAMP).mtimeMs;
  } catch {
    return "no build: run `bun run build:aot` in extension/";
  }
  try {
    for (const rel of readdirSync(SRC_DIR, { recursive: true, encoding: "utf8" })) {
      if (statSync(path.join(SRC_DIR, rel)).mtimeMs > built)
        return `src/${rel} is newer than the build: run \`bun run build:aot\``;
    }
  } catch (err) {
    return `sources unreadable (${(err as Error).message})`;
  }
  return undefined;
}

/** Test seam: forget the memoised freshness answer. */
export function _resetAotMemo(): void {
  staleMemo = undefined;
}
