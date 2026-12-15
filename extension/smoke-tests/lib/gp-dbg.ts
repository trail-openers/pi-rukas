/**
 * The ONE place this suite builds glab probe options and spawns the CLI, so the rows that judge
 * the config pin read the same object a call site spawns with — a row that assembled an env of its
 * own would certify its own handiwork and stay green while the flag arm handed `spawnSync`
 * something else.
 *
 * WHY ALL THREE LEVERS. `glab` reads and writes config wherever its resolver points: an absolute
 * `GLAB_CONFIG_DIR`, else an absolute `$XDG_CONFIG_HOME/glab-cli`, else the account home's
 * `.config/glab-cli`. The resolver takes the first arm that holds an absolute value, so a probe
 * with any one lever inherited can still be aimed at the operator's tree.
 *
 * WHY EVERY SPAWN GETS ITS OWN DIRECTORY. `glab` creates `config.yml`, `config.lock` and
 * `aliases.yml` only where they are missing, so a probe handed a directory another probe already
 * filled writes nothing — and that reads as isolation for a run that reached no config directory
 * at all.
 *
 * WHY `HOME`, `PWD` AND `cwd` AGREE. The CLI runs its first-run config setup only when the home it
 * resolved, `PWD` and the directory it started in agree; made to disagree it prints help and writes
 * nothing, so a probe that wrote nothing would pass for the wrong reason.
 *
 * WHY THE OPTIONS TRAVEL PER CALL. `spawnSync` with no `env` inherits the real `environ` rather
 * than what `process.env` says, so pinning `process.env` never reaches a probe.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { protectedPaths } from "../../src/spawn-operator-config.ts";
import { trackedTempDir } from "./git-test-env.ts";

/** The variables that decide which config directory `glab` reads and writes. */
export const CONFIG_LEVERS = ["GLAB_CONFIG_DIR", "XDG_CONFIG_HOME", "HOME"] as const;
const LEVER_NAMES = new Set<string>(CONFIG_LEVERS);

/** The value to hand a child for one of the config levers. A runner or CI job may legitimately
 *  export a global value (the forge-isolation runner exports `GLAB_CONFIG_DIR` for its whole run),
 *  and a global `GLAB_CONFIG_DIR` outranks every other arm of the CLI's resolver — so a probe that
 *  copied it into its own env would be aimed wherever that value points, no matter what the builder
 *  minted, and the suite would run unpinned while looking pinned. The levers are therefore never
 *  copied from the ambient env; each is set from the value this file chose, or left unset. */
function lever(env: Record<string, string>, name: string, value: string | undefined): void {
  if (value === undefined) delete env[name];
  else env[name] = value;
}

/** The subcommand the hermeticity rows probe — the one whose help the pinned sets already judge. */
const PROBE_SUB = "mr view";

/** A valid glab config carrying a marker: glab refuses anything but a top-level map, and 0664. */
const MARKER = "ensemble_3000_marker: KEEP-ME\n";

/** Root of this suite's throwaway glab config trees; removed on every exit path. A caller names the
 *  directory it wants inside it, so a row can tell where a probe was aimed without re-deriving it —
 *  and it is a module constant rather than a call to `trackedTempDir` at each site, because each
 *  call mints a new random directory and a row could then never name where the arm it judges wrote. */
export const probeRoot = trackedTempDir("glab-flags-probecfg-");

/** Options for ONE spawn as an UNPINNED probe: only `XDG_CONFIG_HOME` travels, set to `xdg`, with no
 *  `GLAB_CONFIG_DIR` and no `HOME`. This is the arm that has to write — the shape of a probe whose
 *  config dir was never pinned — and it is unpinned by construction rather than by deleting a lever
 *  from a pinned env, because the resolver takes the `GLAB_CONFIG_DIR` arm first: an env that still
 *  carries it is pinned however many other levers it lost, and a probe built that way writes
 *  nothing and would read as an isolated run. `XDG_CONFIG_HOME` is the one lever that can aim the
 *  resolver at an observable tree: with neither it absolute, the resolver falls back to the account
 *  home as the password entry gives it, a tree no variable this suite sets can move, and writing
 *  there is the leak this suite exists to prevent. */
export function unpinnedOptions(args: readonly string[], xdg: string): ProbeSpawn {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) env[name] = value;
  }
  lever(env, "HOME", undefined);
  lever(env, "GLAB_CONFIG_DIR", undefined);
  lever(env, "XDG_CONFIG_HOME", xdg);
  return { env, cwd: process.cwd(), configDir: join(xdg, "glab-cli"), args };
}

export interface ProbeSpawn {
  readonly env: Record<string, string>;
  readonly cwd: string;
  readonly configDir: string;
  readonly args: readonly string[];
}

/** Options for ONE spawn: the levers pinned to `target`, with `PWD` and `cwd` agreeing with the
 *  `HOME` handed the CLI. `target` is the directory the CLI is aimed at, and the caller's choice of
 *  it is the whole property under test — every shipped probe passes one minted inside this suite's
 *  temp root, and the leak arm passes the fake operator directory instead. */
export function probeSpawnOptions(args: readonly string[], target: string): ProbeSpawn {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) env[name] = value;
  }
  const home = join(target, "..", "..");
  lever(env, "HOME", home);
  lever(env, "PWD", home);
  lever(env, "XDG_CONFIG_HOME", join(home, ".config"));
  lever(env, "GLAB_CONFIG_DIR", target);
  return { env, cwd: home, configDir: target, args };
}

/** What one probe measured, from the run itself and never from what the caller meant to pin.
 *  `wroteConfig` is the positive write that keeps "wrote nothing" from reading as isolation;
 *  `outside` is what the run left in the home beyond the directory the pin named — for a probe
 *  whose home starts empty, exactly the writes the pin failed to contain. */
export interface ProbeRun {
  readonly status: number | null;
  readonly error: string;
  readonly stdout: string;
  readonly cwd: string;
  readonly created: readonly string[];
  /** What the run left in the home beyond the config directory of its own spawn — a probe whose home
   *  starts empty has exactly one here, its own config tree, so "no writes outside the pin" is a
   *  property of the home a probe was AIMED at: the rows pass the home holding the fake operator
   *  config, where any write is the leak. */
  readonly outside: readonly string[];
  readonly wroteConfig: boolean;
  readonly env: Record<string, string>;
  readonly configDir: string;
}

let resolved: string | null | undefined;
/** Absolute `glab`, or null when none is on PATH. Resolved once, under a `PATH`-only env, because
 *  bun resolves a bare command against the child's `cwd` rather than its `env.PATH`: a probe whose
 *  `cwd` is redirected for hermeticity would `ENOENT` on a binary that is plainly installed, and
 *  `ENOENT` is what reads as "no glab" — skipping every live arm on the host that has the CLI. */
function glabPath(): string | null {
  if (resolved === undefined) {
    const found = spawnSync("sh", ["-c", "command -v glab"], {
      encoding: "utf8",
      timeout: 10_000,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    })
      .stdout.trim();
    resolved = found === "" ? null : found;
  }
  return resolved ?? null;
}

/** Whether a `glab` is on PATH, judged by the suite's ONE presence probe — the live arm and the
 *  rows share it rather than each spawning their own. `HOME` and `XDG_CONFIG_HOME` travel because
 *  the CLI's availability check reads its config directory and refuses when it cannot create one. */
export function glabIsPresent(): boolean {
  const run = spawnProbe(probeSpawnOptions(["version"], join(probeRoot, "presence", "glab-cli")));
  return run.error === "" && run.status === 0;
}

/** One probe spawn. `aimedAt` is the home whose contents the run is judged on — the fake operator
 *  home for the leak arms, the probe's own home otherwise. The home is created here because a `cwd`
 *  that is not there is an `ENOENT`, and an `ENOENT` reads as "no glab" rather than as a fault. */
export function spawnProbe(options: ProbeSpawn, aimedAt = options.cwd): ProbeRun {
  const env = { ...options.env };
  // The watched set is the two directories the resolver can answer a probe out of. It is derived
  // from the env rather than from the target, and de-duplicated, because the fallback arm is the
  // same path as the pinned one whenever the target sits under `$XDG_CONFIG_HOME/glab-cli` — which
  // is exactly the shape of the leak arm, and a duplicated watch reports its writes twice.
  const watched = [...new Set([options.configDir, join(env.XDG_CONFIG_HOME ?? "", "glab-cli")])];
  const before = watched.flatMap(listTree);
  mkdirSync(options.cwd, { recursive: true });
  const res = spawnSync(glabPath() ?? "glab", [...options.args], {
    encoding: "utf8",
    timeout: 20_000,
    env,
    cwd: options.cwd,
  });
  const created = watched.flatMap(listTree).filter((p) => !before.includes(p));
  return {
    status: res.status,
    error: String(res.error ?? ""),
    stdout: res.stdout ?? "",
    cwd: options.cwd,
    created,
    outside: listTree(aimedAt).filter((p) => !p.startsWith(`${options.configDir}/`)),
    wroteConfig: created.some((p) => p.endsWith("config.yml")),
    env,
    configDir: options.configDir,
  };
}

/** Every file under `dir`, absolute; empty when it is not there. */
function listTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(dir);
  return out;
}

// ── The hermeticity rows ────────────────────────────────────────────────────

/** The seams the rows report through, so a failing row feeds the same ledger as the flag rows. */
export interface RowContext {
  assert(cond: unknown, msg: string): void;
  skip(msg: string): void;
}

/** The operator's glab `config.yml` as the snapshot guard resolves it from `env` — absolute
 *  `GLAB_CONFIG_DIR`, else absolute `$XDG_CONFIG_HOME/glab-cli`, else the home. Called at row time
 *  so importing this module opens nothing under the operator's home. */
export function operatorConfigPath(
  env: Record<string, string | undefined> = process.env,
): string {
  return protectedPaths(env).find((p) => p.endsWith("glab-cli/config.yml")) ?? "";
}

function existsFile(target: string): boolean {
  try {
    statSync(target);
    return true;
  } catch {
    return false;
  }
}

/** size:mtime:sha256 of one file, or the state that stands in for it. A failed read is
 *  `"unreadable"`, which equals nothing: inability to measure is never a pass. */
function imageOf(target: string): string {
  if (!existsFile(target)) return "absent";
  try {
    const st = statSync(target);
    return `${String(st.size)}:${String(st.mtimeMs)}:${createHash("sha256")
      .update(readFileSync(target))
      .digest("hex")}`;
  } catch {
    return "unreadable";
  }
}

/** The operator's config as the suite found it — path and image, both read here, before this suite
 *  spawned `glab` once. Measured after the fact it would compare the file against itself and pass
 *  whatever the probes did to it. */
export function captureOperatorConfigBaseline(
  env: Record<string, string | undefined> = process.env,
): OperatorBaseline | undefined {
  const target = operatorConfigPath(env);
  return target === "" ? undefined : { path: target, image: imageOf(target) };
}

export interface OperatorBaseline {
  readonly path: string;
  readonly image: string;
}

/** Judge the hermeticity rows. `glabPresent` is the test's single presence probe, so the rows never
 *  spawn a second `glab` to re-ask it. `armWrites` is what the live arm's own probes created,
 *  reported from the spawn: the CLI creates config files only where they are missing, so a row that
 *  re-ran one into a filled directory would certify an absence it provoked. */
export function runGlabHermeticityRows(
  ctx: RowContext,
  baseline: OperatorBaseline | undefined,
  glabPresent: boolean,
  armWrites: readonly { readonly configDir: string; readonly created: readonly string[] }[],
): void {
  const { assert, skip } = ctx;
  if (!glabPresent) {
    skip(`hermeticity rows: glab not on PATH (${CONFIG_LEVERS.length} config levers untested)`);
    return;
  }
  const args = [...PROBE_SUB.split(" "), "--help"];

  // A fake operator home the row owns, holding the marker file the leak rewrites. Nothing here
  // reads, writes or stats the real `~/.config/glab-cli`.
  const opHome = join(trackedTempDir("glab-flags-fake-op-"), "home");
  const opConfig = join(opHome, ".config", "glab-cli", "config.yml");
  mkdirSync(join(opConfig, ".."), { recursive: true });
  writeFileSync(opConfig, MARKER, { mode: 0o600 });

  // Row 1 — the leak, both ways. Unpinned (no `GLAB_CONFIG_DIR`, no `HOME`, `XDG_CONFIG_HOME` at the
  // fake home), the very same binary, argv and output grow the marker file past the bytes the row
  // wrote it with and drop `config.lock` beside it. Pinned, it leaves that file byte-identical and
  // puts all three of its config files in the throwaway and nowhere else. The home the leak is
  // watched for in is a fake the row owns, never the real `~/.config/glab-cli`.
  //
  // The unpinned arm writes into `$XDG_CONFIG_HOME/glab-cli` and is judged there, rather than
  // reaching for the password-home arm: that arm is one no variable can move, so driving a probe
  // down it would point the suite at the operator's own `config.yml` — the file whose bytes this
  // suite must never touch. `config.yml` is deliberately NOT pinned absent: glab refuses to run at
  // all when the directory it resolves has no config file and it cannot create one, so the file the
  // row writes is what lets the leak arm reach the point of writing.
  const opDir = join(opHome, ".config", "glab-cli");
  const before = imageOf(opConfig);
  const unpinned = spawnProbe(unpinnedOptions(args, join(opHome, ".config")));
  const grew = imageOf(opConfig);
  assert(
    unpinned.error === "" &&
      unpinned.status === 0 &&
      unpinned.stdout.length > 0 &&
      grew !== before &&
      unpinned.created.includes(opConfig) &&
      unpinned.created.some((p) => p.endsWith("config.lock")),
    `an unpinned glab probe writes the operator-shaped config home (was "${describe(before)}", became "${describe(grew)}") — what the pin has to prevent`,
  );
  const pinned = spawnProbe(probeSpawnOptions(args, join(probeRoot, "pinned", "glab-cli")), opHome);
  console.log("DBG unpinned", JSON.stringify({status: unpinned.status, error: unpinned.error, outlen: unpinned.stdout.length, created: unpinned.created, envHOME: unpinned.env.HOME, envXDG: unpinned.env.XDG_CONFIG_HOME, envGLAB: unpinned.env.GLAB_CONFIG_DIR, cwd: unpinned.cwd}));
  console.log("DBG pinned", JSON.stringify({status: pinned.status, error: pinned.error, outlen: pinned.stdout.length, created: pinned.created, outside: pinned.outside, cwd: pinned.cwd, envHOME: pinned.env.HOME, envPWD: pinned.env.PWD, envXDG: pinned.env.XDG_CONFIG_HOME, envGLAB: pinned.env.GLAB_CONFIG_DIR, configDir: pinned.configDir, probeRoot}));
  console.log("DBG before/after", before, imageOf(opConfig));
  assert(
    pinned.error === "" &&
      pinned.status === 0 &&
      pinned.stdout === unpinned.stdout &&
      imageOf(opConfig) === before &&
      pinned.outside.length === 0 &&
      pinned.created.length === 3 &&
      pinned.created.every((p) => p.startsWith(`${pinned.configDir}/`)),
    `a pinned glab probe leaves the fake operator config byte-identical (${describe(before)}) and writes only inside ${pinned.configDir}${
      pinned.outside.length ? ` — strays: ${pinned.outside.join(", ")}` : ""
    }`,
  );

  // Row 2 — the pin as a property of the options every spawn is handed, not a habit of the builder.
  // The resolver ignores an empty or relative value and falls through to the next arm, so a pin that
  // is merely meant is a pin that is absent.
  const pinOk = CONFIG_LEVERS.every((lever) => {
    const value = pinned.env[lever] ?? "";
    return value !== "" && isAbsolute(value) && value.startsWith(`${probeRoot}/`);
  });
  assert(
    pinOk,
    `every lever that decides where glab keeps its config is pinned absolute inside ${probeRoot} by the builder both the flag arm and these rows spawn with (got ${CONFIG_LEVERS.map(
      (l) => `${l}=${pinned.env[l] ?? "<unset>"}`,
    ).join(" ")})`,
  );

  // Row 3 — the live arm's own probes, judged on the writes they actually performed. The arm is the
  // caller whose pin this fix is about, and the only one that reaches a config tree for real.
  const strays = armWrites.flatMap((run) =>
    run.created.filter((p) => !p.startsWith(`${run.configDir}/`)),
  );
  assert(
    strays.length === 0,
    `every file the live arm's own glab probes wrote lies inside the throwaway config dir that probe's env named${
      strays.length ? ` — ${strays.length} wrote elsewhere: ${strays.slice(0, 6).join("; ")}` : ""
    }`,
  );

  // Row 4 — the operator's real file, the one this defect is about: the SAME path the guard watches,
  // re-measured now, with a file that moved, vanished or became unreadable failing. Its premise is
  // held up by row 1's measured write rather than by its own silence — with nothing in this run
  // demonstrably having written a glab config, "unchanged" would be an unwatched file read as an
  // untouched one, the residual this row cannot close alone.
  if (baseline === undefined) {
    skip("operator glab config row: no glab config path resolves from this env");
    return;
  }
  assert(
    grew !== before,
    `the fake operator config demonstrably changed before the real one is certified untouched (${baseline.path})`,
  );
  const after = imageOf(baseline.path);
  assert(
    baseline.image === "absent" ? after === "absent" : after === baseline.image,
    `the operator's glab config is byte-identical with unchanged size and mtime across the run (${baseline.path}: ${describe(baseline.image)} before, ${describe(after)} after)`,
  );
}

/** An image as a row can state it without printing bytes: the real file holds a GitLab token. */
function describe(image: string): string {
  if (image === "absent" || image === "unreadable") return image;
  const [size, mtime] = image.split(":");
  return `size ${size}, mtime ${mtime}`;
}
