/**
 * The ONE place this suite spawns `glab`, so the rows that judge the config pin read the same env a
 * call site handed `spawnSync`: a row that assembled an env of its own would certify its own
 * handiwork and stay green while the arm that matters was unpinned.
 *
 * WHY THE HOME IS THE UNIT PINNED. `glab` reads and writes wherever its resolver points — absolute
 * `GLAB_CONFIG_DIR`, else absolute `$XDG_CONFIG_HOME/glab-cli`, else the home — and it takes the
 * first arm holding an absolute value, so one inherited lever is enough to aim a probe at the
 * operator's tree. Its first-run setup needs `HOME`, `PWD` and the working directory to agree, and
 * it records that setup in a stamp held OUTSIDE the config directory, under the state home: pin the
 * config and leak the state, and a later probe appends its migration keys to whatever file it was
 * pointed at, looking like a leak it never committed. So every lever below is set, or deliberately
 * left unset (the unpinned shape), and none is ever inherited — a global `GLAB_CONFIG_DIR` outranks
 * every other arm, so one this file did not choose would aim a "pinned" probe at wherever it points.
 *
 * WHY EVERY SPAWN GETS ITS OWN DIRECTORY. `glab` creates its config files only where they are
 * missing, so a probe handed a directory another probe filled writes nothing — which reads as
 * isolation for a run that reached no config directory at all. Hence `created`: the positive write,
 * captured at the spawn, never re-measured after the fact.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import type { Dirent } from "node:fs";
import { isAbsolute, join } from "node:path";
import { protectedPaths } from "../../src/spawn-operator-config.ts";
import { trackedTempDir } from "./git-test-env.ts";

/** The variables that decide which config directory `glab` reads and writes. */
const CONFIG_LEVERS = ["GLAB_CONFIG_DIR", "XDG_CONFIG_HOME", "HOME"] as const;

/** A valid glab config carrying a marker: glab refuses anything but a top-level map, and 0664. */
const MARKER = "ensemble_3000_marker: KEEP-ME\n";

/** Root of this suite's throwaway glab trees, removed on every exit path. One constant rather than a
 *  `trackedTempDir` call per site: each call mints a new random directory, and a row could then never
 *  name where the probe it judges wrote. */
const probeRoot = trackedTempDir("glab-flags-probecfg-");

interface ProbeRun {
  readonly status: number | null;
  readonly error: string;
  readonly stdout: string;
  /** The env handed to `spawnSync` — what the pin row reads, never a reconstruction. */
  readonly env: Record<string, string>;
  readonly configDir: string;
  /** Files that appeared under `configDir` while this probe ran. */
  readonly created: readonly string[];
}

let resolved: string | null | undefined;
/** Absolute `glab`, or null when none is on PATH — resolved once, under a `PATH`-only env, because
 *  bun resolves a bare command against the child's `cwd` rather than its `env.PATH`: a probe whose
 *  `cwd` is redirected would `ENOENT` on a plainly installed binary, and `ENOENT` reads as "no glab". */
function glabPath(): string | null {
  if (resolved === undefined) {
    const found = spawnSync("sh", ["-c", "command -v glab"], {
      encoding: "utf8",
      timeout: 10_000,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    }).stdout.trim();
    resolved = found === "" ? null : found;
  }
  return resolved;
}

/** One `glab` probe, with the `env` and working directory its caller made and proved to exist: a
 *  `cwd` that does not is an `ENOENT`, and an `ENOENT` reads as "no glab", not as a harness fault. */
function runProbe(
  env: Record<string, string>,
  cwd: string,
  configDir: string,
  args: readonly string[],
): ProbeRun {
  const before = listTree(configDir);
  const res = spawnSync(glabPath() ?? "glab", [...args], {
    encoding: "utf8",
    timeout: 20_000,
    env,
    cwd,
  });
  return {
    status: res.status,
    error: String(res.error ?? ""),
    stdout: res.stdout ?? "",
    env,
    configDir,
    created: listTree(configDir).filter((p) => !before.includes(p)),
  };
}

/** What every pinned probe this module spawned wrote — kept here because the spawn is the only moment
 *  the answer exists: a row that re-measured would certify an absence the probes themselves provoked. */
const armWrites: ProbeRun[] = [];

/** The subcommand's own help, read by the one builder the hermeticity rows also judge — so the pin
 *  this spawn carries IS the pin those rows read, not a copy assembled beside it. `seq` keeps each
 *  subcommand's tree distinct, so no probe inherits files another already wrote. */
export function helpOutput(sub: string, seq: number): string | undefined {
  const run = pinnedRun([...sub.split(" "), "--help"], join(probeRoot, `help-${String(seq)}`));
  return run.status === 0 && run.error === "" ? run.stdout : undefined;
}

/** Whether a `glab` is on PATH — the suite's ONE presence probe, which the rows reuse rather than
 *  spawning a second `glab` to re-ask it. */
export function glabIsPresent(): boolean {
  return pinnedRun(["version"], join(probeRoot, "presence")).status === 0;
}

/** A probe pinned to its own throwaway tree under `probeRoot`: config, home, state and cache all
 *  inside `target`, the caller's whole responsibility — every shipped probe names a directory here,
 *  and a probe whose home is someone else's tree can write it. */
function pinnedRun(args: readonly string[], target: string): ProbeRun {
  const home = join(target, "home");
  mkdirSync(home, { recursive: true });
  const run = runProbe(homeEnv(home, target), home, target, args);
  armWrites.push(run);
  return run;
}

/** The probe with the pin MISSING — the shape that leaked: every home lever at `opHome`, a fake
 *  operator home the row owns, with `GLAB_CONFIG_DIR` unset so the resolver falls through to the home
 *  as it does for a real user. The leak has to be made this way rather than by a probe with NO lever
 *  set: that one resolves to the account home, exits 2 when it cannot create `/.config`, and writes
 *  nothing — and "wrote nothing" is what every row below would misread as isolation. */
function leakRun(args: readonly string[], opHome: string): ProbeRun {
  mkdirSync(opHome, { recursive: true });
  return runProbe(homeEnv(opHome, undefined), opHome, join(opHome, ".config", "glab-cli"), args);
}

/** The probe's env: the ambient env copied (the CLI execs a real binary and needs `PATH`), then every
 *  config lever set from `home` — or deleted, when `configDir` is absent, which is the unpinned shape. */
function homeEnv(home: string, configDir: string | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  const set = (name: string, value: string | undefined): void => {
    if (value !== undefined) env[name] = value;
  };
  for (const [name, value] of Object.entries(process.env)) {
    set(name, value);
  }
  set("HOME", home);
  set("PWD", home);
  set("XDG_CONFIG_HOME", join(home, ".config"));
  set("XDG_STATE_HOME", join(home, ".local", "state"));
  set("XDG_CACHE_HOME", join(home, ".cache"));
  set("GLAB_CONFIG_DIR", configDir);
  for (const lever of CONFIG_LEVERS) {
    if (env[lever] === undefined) delete env[lever];
  }
  return env;
}

/** Every file under `dir`, absolute; empty when it is not there. */
function listTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    let entries: Dirent[];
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

/** size:mtime:sha256 of one file, or `"absent"` — which equals nothing, so a file that cannot be read
 *  is never mistaken for the one the row recorded. */
function imageOf(target: string): string {
  try {
    const st = statSync(target);
    return `${String(st.size)}:${String(st.mtimeMs)}:${createHash("sha256")
      .update(readFileSync(target))
      .digest("hex")}`;
  } catch {
    return "absent";
  }
}

/** An image as a row states it without printing bytes: the operator's file holds a GitLab token. */
function describe(image: string): string {
  const [size, mtime] = image.split(":");
  return image === "absent" ? image : `size ${size}, mtime ${mtime}`;
}

/** The operator's config path: the one the snapshot guard watches. Resolved at row time, so importing
 *  this module opens nothing under the operator's home. */
function operatorConfigPath(): string | undefined {
  return protectedPaths(process.env).find((p) => p.endsWith("glab-cli/config.yml"));
}

/**
 * Judge the hermeticity: the leak demonstrated in a fake operator home, the same probe pinned inert
 * there, and the operator's real config byte-identical at the end. `armWrites` supplies the writes the
 * live arm's probes made, captured at the spawn — a re-measurement here would certify an absence the
 * probes themselves provoked. Nothing below stats the operator's real file until the last pair.
 */
export function runGlabHermeticityRows(ctx: RowContext, glabPresent: boolean): void {
  const { assert, skip } = ctx;
  if (!glabPresent) {
    skip("hermeticity rows: glab not on PATH (config levers untested)");
    return;
  }
  const args = ["mr", "view", "--help"];
  // Row 5's premise, captured here — BEFORE this suite spawns its first probe — because measured
  // after the fact the row would compare the operator's file against itself.
  const baselinePath = operatorConfigPath();
  const baseline = baselinePath === undefined ? undefined : imageOf(baselinePath);

  // A fake operator home holding the marker the leak rewrites, minted per run: against a directory a
  // previous run had filled, the leak's rewrite would appear in no diff. It is a whole home — config
  // and state — because the CLI records that it migrated a config under the state home.
  const opHome = join(trackedTempDir("glab-flags-fake-op-"), "home");
  const opConfig = join(opHome, ".config", "glab-cli", "config.yml");
  mkdirSync(join(opConfig, ".."), { recursive: true });
  writeFileSync(opConfig, MARKER, { mode: 0o600 });
  const before = imageOf(opConfig);
  // Row 1 — the leak, measured: an unpinned probe has to grow the marker file and leave `config.lock`
  // beside it, or every "untouched" below is a file nobody wrote.
  const leak = leakRun(args, opHome);
  const grew = imageOf(opConfig);
  assert(
    leak.status === 0 &&
      leak.error === "" &&
      leak.stdout.length > 0 &&
      grew !== before &&
      leak.created.includes(join(opHome, ".config", "glab-cli", "config.lock")),
    `an unpinned glab probe writes the operator-shaped config home (was "${describe(before)}", became "${describe(grew)}", created ${String(leak.created.length)} files) — what the pin has to prevent`,
  );

  // Row 2 — the same probe pinned, judged against the bytes the leak left rather than the marker as
  // first written: the file changed legitimately between the reads, and "untouched by this probe"
  // means unchanged from the moment the probe started.
  const pinned = pinnedRun(args, join(probeRoot, "pinned"));
  assert(
    pinned.status === 0 &&
      pinned.error === "" &&
      pinned.stdout === leak.stdout &&
      imageOf(opConfig) === grew &&
      pinned.created.length === 3 &&
      pinned.created.every((p) => p.startsWith(`${pinned.configDir}/`)),
    `a pinned glab probe leaves the operator-shaped home untouched (it stayed ${describe(grew)}) and wrote only inside ${pinned.configDir}: ${pinned.created
      .map((p) => p.slice(pinned.configDir.length + 1))
      .sort()
      .join(", ")}`,
  );

  // Row 3 — the pin as a property of the env every probe is spawned with, read from `pinned.env`, the
  // object the spawn was handed and never a reconstruction of what the builder was meant to set: the
  // resolver ignores an empty or relative value and falls through to the next arm, so a pin that is
  // merely meant is a pin that is absent.
  const pinOk = CONFIG_LEVERS.every((lever) => {
    const value = pinned.env[lever] ?? "";
    return isAbsolute(value) && value.startsWith(`${probeRoot}/`);
  });
  assert(
    pinOk,
    `every lever that decides where glab keeps its config is pinned absolute inside ${probeRoot} by the builder both the flag arm and these rows spawn with (got ${CONFIG_LEVERS.map(
      (l) => `${l}=${pinned.env[l] ?? "<unset>"}`,
    ).join(" ")})`,
  );

  // Row 4 — the live arm's own probes, judged on the writes they actually performed: the arm is the
  // caller whose pin this fix is about, and the only one that reaches a config tree for real.
  const strays = armWrites.flatMap((run) =>
    run.created.filter((p) => !p.startsWith(`${run.configDir}/`)),
  );
  assert(
    strays.length === 0,
    `every file the live arm's own glab probes wrote lies inside the throwaway config dir that probe's env named${
      strays.length
        ? ` — ${String(strays.length)} wrote elsewhere: ${strays.slice(0, 6).join("; ")}`
        : ""
    }`,
  );

  // Row 5 — the operator's real file: the SAME path the snapshot guard watches, re-measured now, a
  // file that moved or became unreadable failing. Its premise is the leak's measured write in row 1:
  // with nothing in this run demonstrably having written a glab config, "unchanged" would be an
  // unwatched file read as an untouched one — the residual this row cannot close on its own.
  if (baselinePath === undefined || baseline === undefined) {
    skip("operator glab config row: no glab config path resolves from this env");
    return;
  }
  assert(
    grew !== before,
    `the operator-shaped config demonstrably changed before the real one is certified untouched (${baselinePath})`,
  );
  const after = imageOf(baselinePath);
  assert(
    baseline === "absent" ? after === "absent" : after === baseline,
    `the operator's glab config is byte-identical with unchanged size and mtime across the run (${baselinePath}: ${describe(baseline)} before, ${describe(after)} after)`,
  );
}
