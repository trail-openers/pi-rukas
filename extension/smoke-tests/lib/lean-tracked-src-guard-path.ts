/**
 * lib/lean-tracked-src-guard-path — the seam that proves a tracked source file is missing without
 * moving it (#2808).
 *
 * The guard-companion preflight case needs the real `statSync` of the real `src/child-guards.ts` to
 * fail for the real reason. The probe used to arrange that with `mv`: rename the tracked file aside,
 * make the call, rename it back. Both of that shape's symptoms were properties of touching a tracked
 * file rather than of doing it carelessly — a test running beside the probe in the loop's job pool read
 * ENOENT for the whole window, and a probe killed between the two moves left the working copy broken.
 * Refusing the stat is the same proof with no shared state and no window to be killed inside: the
 * companion is never renamed, written or deleted, and the call the module under test makes still fails
 * for the one reason the case is about.
 *
 * Two bun behaviours shape the seam, and neither is a style choice.
 *
 * 1. A module's `node:fs` bindings are captured when THAT MODULE is evaluated. So this file reaches the
 *    builtin only through `createRequire` — a static `import { statSync } from "node:fs"` here would
 *    leave the seam's own earlier binding standing where the patched one should be, and the case would
 *    read as a pass with the fault never installed.
 * 2. A patch must be the FIRST thing to reassign `fs.statSync`, and must not be reassigned again after
 *    the code under test has loaded. Hence a trampoline installed once that refuses nothing until the
 *    env names a path: the switch is the env, never a second write to `fs.statSync`.
 *
 * It is not a `node:fs` mock in the sense the case's own header rules out: there is no stand-in for the
 * real call. The real `statSync` runs for every path but the one the case names, the real message
 * reaches the real catch, and the answer for that one path is the ENOENT the OS would have returned.
 *
 * Because the refusal happens where the file still is, it can be witnessed: at the instant of the
 * refusal — exactly where the moving probe would have had the file gone — the watched tree is recorded
 * with three independent accounts, and `test-smoke-tests-never-move-tracked-src.ts` reads them back.
 *
 * The same rule shapes this file's IMPORTS and not just its calls: the one production module it reaches
 * is `src/git-env.ts`, for the git location-variable set, and that module imports nothing. The sanctioned
 * fixture env `lib/git-test-env.ts` is deliberately NOT imported here — it pulls `node:fs` and its whole
 * `src/` graph into the module tree this file evaluates, and a `node:fs` binding taken there before the
 * trampoline is installed is precisely the seam that hides nothing while reporting a pass. The witness env
 * is therefore built literally. See {@link witnessGitEnv}.
 */

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { GIT_LOCATION_VARS } from "../../src/git-env.ts";
import { SEAM_MARKER, blobOf } from "./lean-tracked-src-guard-paths.ts";

/** Every builtin the seam uses, reached through the CommonJS view so this file holds no static `node:fs`
 *  binding of its own — see the header. */
type FsBuiltin = {
  statSync: (path: string) => unknown;
  appendFileSync: (path: string, data: string) => void;
  existsSync: (path: string) => boolean;
  mkdtempSync: (prefix: string) => string;
  readFileSync: {
    (path: string): Uint8Array;
    (path: string, encoding: "utf8"): string;
  };
  readdirSync: (path: string) => string[];
  writeFileSync: (path: string, data: string) => void;
};

/** The CommonJS `node:fs` exports object — the assignable one, and the one bun's ESM binding points at.
 *  Returned as the object ITSELF, never a copy: the seam writes `statSync` back onto it, so a spread
 *  would patch a detached clone and the real call site would keep the original — the seam would then
 *  report a pass with the fault never installed. `createRequire`, not a static import and not a bare
 *  `require`: bun's ESM namespace for `node:fs` is read-only, so an assignment there throws, and a bare
 *  `require` is not defined in an ESM module. */
function fsBuiltin(): FsBuiltin {
  return createRequire(import.meta.url)("node:fs") as FsBuiltin;
}

/** `os.tmpdir()`, reached through the CommonJS view like the `node:fs` builtin above. */
function tmpdir(): string {
  const mod = createRequire(import.meta.url)("node:os") as { tmpdir?: unknown };
  if (typeof mod.tmpdir !== "function") throw new Error("node:os tmpdir unavailable");
  return (mod.tmpdir as () => string)();
}

/** How many entries of the watched tree one witness carries — enough to show nothing left. */
const ENTRY_BOUND = 8;
/** The entries a witness always names, whichever way the listing falls: the case's own subject and two
 *  neighbours. An alphabetical head of `extension/src` never reaches the companion by itself. */
const NAMED_ENTRIES = ["child-guards.ts", "spawn.ts", "index.ts"];
/** Byte bound on one witness field: a refusal is one line, and the canary reads it whole. */
const FIELD_BOUND = 2_048;
/** The env the witness `git status` runs with: the caller's environ with git's repository-location
 *  variables removed, and the two config doors pointed at nothing. Same four levers as
 *  `lib/git-test-env.ts`, built literally here rather than imported: a static import of that module
 *  would drag `src/` and its own `node:fs` bindings into the graph the seam module evaluates, and a
 *  `node:fs` binding taken before {@link installUnstatablePath} writes the trampoline is exactly the
 *  seam that hides nothing while reporting a pass. A `GIT_DIR` inherited from a git hook would otherwise
 *  make the witness read some other repository: clean output from the wrong tree is what every row of the
 *  canary is trying to rule out, and git exits 0 doing it. */
function witnessGitEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  for (const name of GIT_LOCATION_VARS) delete env[name];
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  return env;
}

/** How long the witness may wait on `git status` before it is recorded as a timeout rather than as a
 *  clean tree — a hung git must not read as "nothing moved". Spawns that end this way report
 *  {@link GIT_TIMEOUT_STATUS}, which no clean tree can produce. */
const GIT_WITNESS_TIMEOUT_MS = 20_000;
/** What a witnessed `git status` records when it was killed for taking too long. */
const GIT_TIMEOUT_STATUS = -2;

/** The env the trampoline reads: the path to hide, and where to record the refusal. */
export const PATH_GUARD_TARGET_ENV = "PI_ENSEMBLE_TRACKED_SRC_GUARD_PATH_TARGET";
export const PATH_GUARD_LOG_ENV = "PI_ENSEMBLE_TRACKED_SRC_GUARD_PATH_LOG";
export const PATH_GUARD_REPO_ENV = "PI_ENSEMBLE_TRACKED_SRC_GUARD_PATH_REPO";
export const PATH_GUARD_WATCHED_ENV = "PI_ENSEMBLE_TRACKED_SRC_GUARD_PATH_WATCHED";

/** What the watched tree held at the instant of a refusal: git's words, our digests, and a listing.
 *  The three disagree in different ways with a move, which is what makes the row hard to satisfy by
 *  quietly putting a file back. */
export type PathWitness = {
  watched: string;
  present: boolean;
  /** `name:blob` for the head of the listing plus the named entries — a move out shows as a missing name. */
  entries: string;
  porcelain: string;
  porcelainStatus: number;
};

/** One line of the trampoline's log: the path it refused, and the tree at that instant. */
export type PathGuardRecord = {
  refusedPath: string;
  midRunJson?: string;
};

/** A log line is a refusal only when it names the path the seam refused; anything else is not a record. */
function asRecord(value: unknown): PathGuardRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as { refusedPath?: unknown; midRunJson?: unknown };
  if (typeof candidate.refusedPath !== "string") return null;
  return {
    refusedPath: candidate.refusedPath,
    ...(typeof candidate.midRunJson === "string" ? { midRunJson: candidate.midRunJson } : {}),
  };
}

/** What {@link installUnstatablePath} set up, and how to take it back down. */
export type UnstatableHandle = {
  /** The path this seam hides — the one the case is about. */
  target: string;
  /** Every refusal the seam recorded, oldest first. Empty means the case never reached for the path,
   *  which is a different verdict from "reached for it and was refused" and must not collapse into it. */
  refusals: () => PathGuardRecord[];
  /** The witness taken at the first refusal, or `null` when there was none. */
  witness: () => PathWitness | null;
  /** Whether the `statSync` the builtin answers with right now is the one this seam installed — the
   *  marker read back through {@link fsBuiltin}, not through anything the seam holds. A seam that never
   *  landed (a `node:fs` binding taken before it, a runtime that handed out a copy) hides nothing and
   *  would otherwise report a pass. */
  markerInstalled: () => boolean;
  /** Stops hiding the path. The trampoline itself stays installed: writing a fresh `fs.statSync` back
   *  would be a second mutation, which is what detaches an already-bound caller. */
  dispose: () => void;
  /** Arms the seam again after a {@link dispose}, on a fresh log. The kill arm of the canary uses this to
   *  provoke a witness and then re-hide the path for the call it means to interrupt. */
  rearm: () => void;
};

/** The watched tree as three accounts: a listing with blob digests, and git's own words. */
function witnessTree(dir: string, repo: string): PathWitness {
  const fs = fsBuiltin();
  const names = new Set<string>();
  try {
    for (const name of fs.readdirSync(dir).sort().slice(0, ENTRY_BOUND)) names.add(name);
  } catch (err) {
    names.add(`unreadable(${(err as NodeJS.ErrnoException).code ?? String(err)})`);
  }
  for (const name of NAMED_ENTRIES) names.add(name);
  // Each entry is digested on its own, so one unreadable name is reported as itself rather than
  // taking the whole witness down with it.
  const entries = [...names].sort().map((name) => {
    try {
      return `${name}:${blobOf(fs.readFileSync(join(dir, name)))}`;
    } catch (err) {
      return `${name}:unreadable(${(err as NodeJS.ErrnoException).code ?? String(err)})`;
    }
  });
  const git = spawnSync("git", ["status", "--porcelain", "--", dir], {
    cwd: repo,
    encoding: "utf8",
    timeout: GIT_WITNESS_TIMEOUT_MS,
    killSignal: "SIGKILL",
    env: witnessGitEnv(),
  });
  return {
    watched: relative(repo, dir),
    present: fs.existsSync(dir),
    // `name:blob` for every name above, digested one at a time so a single unreadable file reports itself
    // instead of hiding the state of the rest.
    entries: entries.join(",").slice(0, FIELD_BOUND),
    porcelain: (git.stdout ?? "").replace(/\s+/g, " ").trim().slice(0, FIELD_BOUND),
    // A spawnSync whose own timeout fired reports itself through `killed` (the node types omit it from
    // this shape) rather than through a status: recorded as its own status so the canary cannot read a
    // hung git as the empty output of a clean tree.
    porcelainStatus:
      (git as { killed?: boolean }).killed === true ? GIT_TIMEOUT_STATUS : (git.status ?? -1),
  };
}

/** The ENOENT the real `statSync` would have returned, so the caller's own message stays honest. */
function enoent(path: string): NodeJS.ErrnoException {
  const err = new Error(
    `ENOENT: no such file or directory, stat '${path}'`,
  ) as NodeJS.ErrnoException;
  err.code = "ENOENT";
  err.path = path;
  err.syscall = "stat";
  err.errno = -2;
  return err;
}

/** Reads one log line; `null` when it is not a refusal record. */
function readRecord(line: string): PathGuardRecord | null {
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return null;
  }
}

/** The log lines a run wrote, oldest first; empty when the log cannot be read. */
function logLines(log: string): string[] {
  let text = "";
  try {
    text = fsBuiltin().readFileSync(log, "utf8");
  } catch {
    return [];
  }
  return text.split("\n").filter((line) => line !== "");
}

/** A witness is a witness only when every field was recorded: a partial record is `null`, never a
 *  default, because the clean values (empty porcelain, status 0) are exactly what the canary's rows
 *  pass on — a truncated record must fail them rather than satisfy them. */
function decodeWitness(midRunJson: string | undefined): PathWitness | null {
  if (midRunJson === undefined) return null;
  try {
    const parsed = JSON.parse(midRunJson) as Record<string, unknown>;
    if (
      typeof parsed.watched !== "string" ||
      typeof parsed.present !== "boolean" ||
      typeof parsed.entries !== "string" ||
      typeof parsed.porcelain !== "string" ||
      typeof parsed.porcelainStatus !== "number"
    ) {
      return null;
    }
    return {
      watched: parsed.watched,
      present: parsed.present,
      entries: parsed.entries,
      porcelain: parsed.porcelain,
      porcelainStatus: parsed.porcelainStatus,
    };
  } catch {
    return null;
  }
}

/** Marks the one `statSync` this seam installed, so a second call beside it reuses it instead of
 *  mutating again — the second mutation is what detaches an already-bound caller. The symbol is a
 *  registered one rather than a module-private `Symbol` because the canary asks the same question from
 *  another interpreter, and the name it registers is owned by the names module. */
const TRAMPOLINE = Symbol.for(SEAM_MARKER);

/**
 * Hide one path from `statSync` in this process, and witness the tree at the refusal.
 *
 * `target` is the companion; `witnessDir` defaults to its directory and `repo` to this repo's root. An
 * already-set {@link PATH_GUARD_LOG_ENV} is honoured, which is how the canary reads the refusals back
 * after a probe it spawned exits; with none the log goes to a private temp dir.
 *
 * Call it before importing the module under test: the patch is only seen by a `statSync` the module has
 * not already bound.
 */
export function installUnstatablePath(opts: {
  target: string;
  witnessDir?: string;
  repo?: string;
  env?: NodeJS.ProcessEnv;
}): UnstatableHandle {
  const env = opts.env ?? (process.env as NodeJS.ProcessEnv);
  const fs = fsBuiltin();
  const repo = resolve(opts.repo ?? resolve(import.meta.dirname, "..", "..", ".."));
  const target = resolve(opts.target);
  const witnessDir = resolve(opts.witnessDir ?? dirname(target));
  const savedTarget = env[PATH_GUARD_TARGET_ENV];
  const savedLog = env[PATH_GUARD_LOG_ENV];
  const log = savedLog ?? join(fs.mkdtempSync(join(tmpdir(), "lean-unstatable-")), "path.jsonl");
  fs.writeFileSync(log, "");

  const original = fs.statSync;
  const installed =
    typeof original === "function" && Object.prototype.hasOwnProperty.call(original, TRAMPOLINE);
  if (!installed) {
    // One installation, refusing nothing until the env names a path. `original.call(fs, …)` keeps the
    // builtin's own receiver, which is the only way a trampolined stat still answers for every path.
    const trampoline = function statSync(path: string): unknown {
      const hidden = env[PATH_GUARD_TARGET_ENV];
      if (hidden !== undefined && String(path) === hidden) {
        try {
          fs.appendFileSync(
            log,
            `${JSON.stringify({
              refusedPath: hidden,
              midRunJson: JSON.stringify(
                witnessTree(
                  resolve(env[PATH_GUARD_WATCHED_ENV] ?? dirname(hidden)),
                  resolve(env[PATH_GUARD_REPO_ENV] ?? repo),
                ),
              ),
            })}\n`,
          );
        } catch {
          /* a canary whose log cannot be written fails on a null witness, not here */
        }
        throw enoent(String(path));
      }
      return original.call(fs, path);
    };
    Object.defineProperty(trampoline, TRAMPOLINE, { value: true });
    fs.statSync = trampoline;
  }

  env[PATH_GUARD_TARGET_ENV] = target;
  env[PATH_GUARD_LOG_ENV] = log;
  env[PATH_GUARD_WATCHED_ENV] = witnessDir;
  env[PATH_GUARD_REPO_ENV] = repo;

  return {
    target,
    refusals: () => logLines(log).flatMap((line) => readRecord(line) ?? []),
    witness: () => decodeWitness(readRecord(logLines(log)[0] ?? "")?.midRunJson),
    markerInstalled: () => Object.prototype.hasOwnProperty.call(fsBuiltin().statSync, TRAMPOLINE),
    dispose: () => {
      if (savedTarget === undefined) delete env[PATH_GUARD_TARGET_ENV];
      else env[PATH_GUARD_TARGET_ENV] = savedTarget;
      if (savedLog === undefined) delete env[PATH_GUARD_LOG_ENV];
      else env[PATH_GUARD_LOG_ENV] = savedLog;
      delete env[PATH_GUARD_WATCHED_ENV];
      delete env[PATH_GUARD_REPO_ENV];
    },
    rearm: () => {
      fs.writeFileSync(log, "");
      env[PATH_GUARD_TARGET_ENV] = target;
      env[PATH_GUARD_LOG_ENV] = log;
      env[PATH_GUARD_WATCHED_ENV] = witnessDir;
      env[PATH_GUARD_REPO_ENV] = repo;
    },
  };
}
