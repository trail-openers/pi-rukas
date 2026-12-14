// One hermetic `glab` probe, run as its own process, and reported as JSON on stdout.
//
// It is a separate file rather than two blocks in the flags test because the CLI resolves
// its config directory ONCE per process and caches it (`os.UserHomeDir` and the config paths
// sit behind a `sync.OnceValue`). A test process that has already spawned a pinned probe
// therefore answers a later unpinned probe out of the earlier probe's directory: the run
// prints its help, writes nothing, and the leak row is left judging an absence rather than
// measuring the pin. A fresh process is the only env in which the two shapes are separately
// observable, so `import.meta.main` below makes this file its own driver as well as the
// module the flags test shares.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

/** The three variables that decide which config directory the CLI reads and writes. */
export const CONFIG_LEVERS = ["GLAB_CONFIG_DIR", "XDG_CONFIG_HOME", "HOME"] as const;

/** Absolute path to the `glab` binary, or `null` when it is not installed. Resolved once with
 *  the probe env's `PATH` so every spawn execs the SAME absolute path rather than the bare name:
 *  bun's `posix_spawn` resolves a bare command against the child's `cwd`, not its `env.PATH`, so
 *  a probe whose `cwd` was redirected for hermeticity would spuriously `ENOENT` on a binary that
 *  is plainly installed — and the live and hermeticity rows would skip, exactly the silence that
 *  hides whether the throwaway pin holds. `command -v` runs under the probe env so the host's
 *  own `GLAB_CONFIG_DIR`/`XDG_CONFIG_HOME`/`HOME` never steer the lookup. */
export function resolveGlab(): string | null {
  const found = spawnSync("sh", ["-c", "command -v glab"], {
    encoding: "utf8",
    timeout: 10_000,
  }).stdout.trim();
  return found === "" ? null : found;
}
export type ConfigLever = (typeof CONFIG_LEVERS)[number];

/** What the shipped probes pin — all three. The leak probe passes none, and that difference is
 *  the whole experiment, so it is one expression rather than a habit at each call site. */
export const GLAB_PROBE_PIN: readonly ConfigLever[] = CONFIG_LEVERS;

/** The files a first-run `glab` creates in a config directory it has never seen. Which of them
 *  arrives is the CLI's choice — `config.yml` and `config.lock` every time, `aliases.yml` only
 *  for a config it migrates — so the rows count what appeared under the directory they measure
 *  rather than dictating the list. */
const FIRST_RUN_FILES = ["config.yml", "config.lock", "aliases.yml"] as const;

/** The entries directly under a directory, sorted, or empty when it does not exist. A row reads
 *  this before and after a run and diffs the two, so "what the run created" is a property of the
 *  tree rather than of the three names above the CLI happens to use today. */
function listTree(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/** The keys a first-run glab stamps into a config it has never seen, and the only entries the
 *  pre-image must NOT carry. A config that already names them is one the CLI considers checked
 *  recently, and it leaves such a file alone — so copying the operator's `config.yml` verbatim
 *  would hand the leak probe a pre-image that suppressed the very write the row is meant to
 *  observe. The bytes are the operator's minus these keys, which keeps the shape of a real
 *  config without its memory of having been written. */
const STAMP_KEYS = [
  "last_update_check_timestamp",
  "last_seen_version",
  "glamour_style_auto_migrated",
];

/** Absolute `HOME`, else the password entry. Bun snapshots `HOME` inside `os.homedir()` at
 *  process start, so the env value is read first — the same order the snapshot guard uses. */
function homeDir(): string {
  const home = process.env.HOME;
  return home !== undefined && isAbsolute(home) ? home : homedir();
}

/** The operator's config file, resolved exactly as the snapshot guard resolves it — absolute
 *  `GLAB_CONFIG_DIR`, else absolute `$XDG_CONFIG_HOME/glab-cli`, else `<home>/.config/glab-cli`.
 *  Re-stating the guard's three arms here is deliberate: importing the guard would pull in a
 *  module whose rest of the surface this probe has no use for, and the guard resolves from an
 *  env argument while a probe's whole point is that its own config path is never the operator's.
 *  Read-only, and never printed. */
const operatorConfigFile = (() => {
  const glab = process.env.GLAB_CONFIG_DIR;
  if (glab !== undefined && glab !== "" && isAbsolute(glab)) return join(glab, "config.yml");
  const xdg = process.env.XDG_CONFIG_HOME;
  const configHome =
    xdg !== undefined && xdg !== "" && isAbsolute(xdg) ? xdg : join(homeDir(), ".config");
  return join(configHome, "glab-cli", "config.yml");
})();

/** The operator's `config.yml`, reduced to a pre-image a first run will rewrite. Returns
 *  `undefined` when there is no operator config to take a shape from, and `null` when one
 *  exists but cannot be read — reported differently, because "the host has nothing" and "the
 *  host has something this row could not look at" are not the same finding. */
function preImageFrom(source: string): string | null | undefined {
  if (!existsSync(source)) return undefined;
  let raw: string;
  try {
    raw = readFileSync(source, "utf8");
  } catch {
    return null;
  }
  const kept = raw
    .split("\n")
    .filter((line) => !STAMP_KEYS.some((k) => new RegExp(`^\\s*${k}\\s*:`).test(line)))
    .join("\n");
  return kept === "" ? "editor: nano\n" : kept;
}

/** How the measured pre-image is described in a row, so a reader can tell a measured host from
 *  an empty one. Never prints bytes: a real `config.yml` holds a plaintext token. */
export const operatorConfigNote = (() => {
  const preImage = preImageFrom(operatorConfigFile);
  return preImage === null
    ? `unreadable ${operatorConfigFile}`
    : preImage === undefined
      ? `a planted pre-image, ${operatorConfigFile} is absent`
      : `the operator's own config minus its first-run stamps, from ${operatorConfigFile}`;
})();

/** Snapshot of one file's bytes, mtime, mode and existence — the four ways "untouched" can
 *  fail. A read failure is `"unreadable"`, which never compares equal to another state: being
 *  unable to measure is not a pass. */
function fileImage(target: string): string {
  if (!existsSync(target)) return "absent";
  try {
    const st = statSync(target);
    return `${String(st.mtimeMs)}:${st.mode.toString(8)}:${readFileSync(target).toString("base64")}`;
  } catch {
    return "unreadable";
  }
}

/** The env for one probe. `pin` names the levers to set; everything else is DELETED from a copy
 *  of the ambient env, so a pin the caller did not ask for cannot survive from the environment
 *  the suite was started in. That is the whole experiment: the CLI takes the FIRST of
 *  `GLAB_CONFIG_DIR` → `$XDG_CONFIG_HOME/glab-cli` → `<home>/.config/glab-cli`, so one inherited
 *  lever is enough to send a probe into the operator's directory, and a probe whose write lands
 *  outside the tree the row measures is judged against files nothing was aimed at.
 *
 *  Every spawn is handed its env explicitly rather than inheriting: a child spawned with no
 *  `env` inherits the real `environ`, and on bun a `process.env` assignment is never written
 *  back to it, so deleting or setting the ambient value would not reach these children.
 *
 *  `HOME` is always set — even for a probe that pins nothing — and `PWD` always agrees with it.
 *  Neither is a pin and both are there so a refused binary cannot masquerade as an isolated
 *  one: with no `HOME` the CLI resolves the home to `/`, cannot create a config there, and
 *  writes nothing; and when `HOME`, `PWD` and the process's own position disagree the CLI skips
 *  its first-run setup, prints its output, and writes nothing. Either way a probe's tree is
 *  quiet, "nothing was written" reads as isolation, and the rows would be measuring the
 *  harness rather than the CLI. */
export function probeEnv(pin: readonly ConfigLever[], measure: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if ((CONFIG_LEVERS as readonly string[]).includes(name)) continue;
    env[name] = value;
  }
  const [home, cwd] =
    pin.length === 0 ? leakPositions(measure) : [dirname(measure), dirname(measure)];
  env.HOME = home;
  env.PWD = cwd;
  // `XDG_CONFIG_HOME` is pinned to `measure` itself, never to the home. At the home it would make
  // `<home>/glab-cli` — the pinned probe's own directory — reachable through the resolver's SECOND
  // arm, and a probe that had lost its `GLAB_CONFIG_DIR` would still be answered out of the tree
  // its row measures: the row would report a healthy pin for a probe that had none. Pointed at
  // `measure`, only the first arm reaches that directory, and only through the pin.
  if (pin.includes("XDG_CONFIG_HOME")) env.XDG_CONFIG_HOME = measure;
  if (pin.includes("GLAB_CONFIG_DIR")) env.GLAB_CONFIG_DIR = measure;
  return env;
}

/** Where the leak probe puts `HOME` and what it runs as — `[home, cwd]`.
 *
 *  `HOME` is the probe's own directory and the process runs from its root. Both choices are
 *  about where the CLI's positions land, because the CLI compares the home it resolved, `PWD`,
 *  and the directory it was started in, and runs its first-run config setup only when those
 *  agree: made to disagree it prints its help, writes nothing, and a row would report a run that
 *  never got anywhere as an isolated one.
 *
 *  The config then resolves through the third arm to `<home>/.config/glab-cli`, which is the
 *  shape the row plants and measures — and the path shape the operator's real file sits at, so
 *  the row is a stand-in for the file it must never touch rather than a tree of its own. */
function leakPositions(measure: string): [string, string] {
  const home = dirname(dirname(measure));
  return [home, home];
}

/** The directory a probe's process runs in: the home its env names, so `HOME`, `PWD` and the
 *  real cwd agree and the CLI performs its first-run setup. See `probeEnv` and `leakPositions`. */
export function probeCwd(pin: readonly ConfigLever[], measure: string): string {
  return pin.length === 0 ? leakPositions(measure)[1] : dirname(measure);
}

/** Give one probe a config directory of its own, emptied, and return the `config.yml` path the
 *  run is judged against.
 *
 *  Emptied because the CLI creates its config files only where they are missing: a probe that
 *  found an entry left by the probe before it would create nothing and read as "untouched" no
 *  matter what its env said — the reason both rows must see a tree nobody has written to. The
 *  tree is the probe's own, under the throwaway root, so the operator's file is never the target
 *  of a run and never needs restoring.
 *
 *  It holds one `config.yml` carrying `PRE_IMAGE` — non-empty on purpose. Given an empty config
 *  the CLI decides it is looking at a file it has already seen and creates none of
 *  `config.yml`/`config.lock`/`aliases.yml`, which would leave the leak row asserting a creation
 *  that the harness itself had suppressed. With the entry present, a first run rewrites its bytes
 *  and creates the other two, and both rows have something to measure. */
export function resetConfigDir(measure: string, plant = true): string {
  rmSync(measure, { recursive: true, force: true });
  mkdirSync(measure, { recursive: true });
  const target = join(measure, "config.yml");
  // A probe that is being asked to WRITE (the leak row) starts from a planted config: given an
  // empty or absent `config.yml` the CLI decides it is looking at a file it has already seen and
  // creates none of `config.yml`/`config.lock`/`aliases.yml`, which is the harness suppressing
  // the very write the row measures. Any key the CLI does not stamp itself will do — the point
  // is that the file is not empty.
  //
  // A probe that is being asked to write NOTHING (the hermetic row) starts from an empty
  // directory instead: a config planted by the row and then rewritten by the CLI would report a
  // write the row provoked, and "untouched" has to mean untouched as found.
  if (!plant) return target;
  // A regular file the CLI can write: it refuses to run against a config it cannot write, and a
  // refused binary writes nothing, which reads as a clean run. `open`+`write` rather than
  // `writeFileSync`'s `mode` option, which a file that already exists ignores.
  const fd = openSync(target, "w", 0o600);
  try {
    writeSync(fd, PRE_IMAGE);
  } finally {
    closeSync(fd);
  }
  // Backdated before it is read: a write of the same text in the same instant would otherwise
  // be indistinguishable from no write at all. A backdated file cannot still hold the
  // version-check stamp, so any write moves the mtime.
  const stamp = new Date(Date.now() - 60_000);
  utimesSync(target, stamp, stamp);
  return target;
}

/** The entry a probe's config starts with. Any key the CLI does not stamp itself will do — the
 *  point is that the file is not empty, since an empty `config.yml` reads to the CLI as a config
 *  already seen, and it leaves such a file and its directory alone. */
const PRE_IMAGE = "editor: nano\n";

export interface GlabProbe {
  readonly env: Record<string, string>;
  readonly target: string;
  /** The config directory the run was aimed at — the tree both rows judge writes against. It
   *  travels with the result rather than being rebuilt from the root at the far side, because
   *  the two rows put it at deliberately different path shapes and a row that reconstructed it
   *  could reconstruct the wrong one and still read green. */
  readonly configDir: string;
  readonly status: number | null;
  readonly error: string;
  readonly changed: readonly string[];
  /** The files the run left in the directory it was given — reported as well as the diff,
   *  because a row that asserts "the CLI created what it always creates" reads the tree, not a
   *  before/after pair. */
  readonly files: readonly string[];
  /** The config directory the resolver's SECOND arm would produce — `$XDG_CONFIG_HOME/glab-cli`,
   *  which for a pinned probe is deliberately NOT the measured directory. A probe that lost its
   *  `XDG_CONFIG_HOME` pin is answered there, so watching only `configDir` would report a
   *  healthy pin for a probe that had none. */
  readonly xdgDir: string;
  /** Files created under `xdgDir` by this run. */
  readonly xdgCreated: readonly string[];
}

/** Run one `glab` probe and report every file under `measure` that the run created or changed.
 *  Never destructive: the caller plants a pre-image there, so the operator's own tree is only
 *  ever read. */
export function probeGlab(
  args: string[],
  pin: readonly ConfigLever[],
  measure: string,
  glabBin = "glab",
): GlabProbe {
  const env = probeEnv(pin, measure);
  const cwd = probeCwd(pin, measure);
  // The home the probe runs in is created before the spawn: `spawnSync` reports ENOENT for a
  // `cwd` that does not exist, and `resetConfigDir` below creates only the config leaf, not its
  // parent. Without this the very first probe into a fresh throwaway root would read as "binary
  // missing" and skip the rows that guard the leak.
  mkdirSync(cwd, { recursive: true });
  // Emptied, and left empty: the CLI creates its config files only where they are missing, so a
  // probe that found one planted for it would create nothing and be judged against files it was
  // handed rather than files it made. `config.yml` is snapshotted anyway — see `fileImage` — so
  // a rewrite is caught as well as a creation.
  const target = resetConfigDir(measure, pin.length === 0);
  // The second arm's directory is cleared and watched too. It sits at `<home>/glab-cli` — a
  // sibling of the measured `<home>/.config/glab-cli`, and empty unless the run was resolved
  // through XDG rather than through its pin.
  const xdgDir =
    env.XDG_CONFIG_HOME === undefined
      ? join(dirname(measure), "glab-cli")
      : join(env.XDG_CONFIG_HOME, "glab-cli");
  rmSync(xdgDir, { recursive: true, force: true });
  const beforeXdg = listTree(xdgDir);
  const beforeImage = fileImage(target);
  const beforeFiles = FIRST_RUN_FILES.map((f) => existsSync(join(measure, f)));
  const res = spawnSync(glabBin, args, { encoding: "utf8", timeout: 20_000, env, cwd });
  const changed: string[] = [];
  if (fileImage(target) !== beforeImage) changed.push(target);
  // A rewrite that left the snapshot identical is still a write the row must see, so the mtime
  // alone is checked too — an unchanged tree compares equal on all four of `fileImage`'s parts.
  FIRST_RUN_FILES.forEach((f, i) => {
    if (beforeFiles[i] === false && existsSync(join(measure, f))) changed.push(join(measure, f));
  });
  const files = listTree(measure);
  const xdgCreated = listTree(xdgDir).filter((f) => !beforeXdg.includes(f));
  return {
    env,
    target,
    configDir: measure,
    status: res.status,
    error: String(res.error ?? ""),
    changed,
    files,
    xdgDir,
    xdgCreated,
  };
}

// The driver's child: one probe per process, so neither shape inherits the other's cached
// config path. `--help` is the subcommand the flag rows already probe, so this measures the
// same invocation the suite ships.
if (import.meta.main) {
  const [pinArg, measure] = process.argv.slice(2);
  if (pinArg === "note") {
    // Where the operator's config lives and whether it was readable — a path and a state, never
    // a byte: the file holds a plaintext token.
    console.log(operatorConfigNote);
    process.exit(0);
  }
  if (measure === undefined) {
    console.error("usage: glab-probe.ts <pin,comma,separated> <measure-dir>");
    process.exit(2);
  }
  const pin = pinArg
    .split(",")
    .filter((p): p is ConfigLever => (CONFIG_LEVERS as readonly string[]).includes(p));
  console.log(
    JSON.stringify(probeGlab(["mr", "view", "--help"], pin, measure, resolveGlab() ?? "glab")),
  );
}
