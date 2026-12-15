/**
 * The one place a `glab` probe is spawned for `test-glab-flags.ts`, and the one place its
 * environment is built — so the rows that judge the pin read the same object the flag arm spawns
 * with.
 *
 * WHY THE ENV IS BUILT HERE AND THREADED INTO EVERY SPAWN. `glab` reads and writes its config
 * wherever its resolver points: an absolute `GLAB_CONFIG_DIR`, else an absolute
 * `$XDG_CONFIG_HOME/glab-cli`, else `<home>/.config/glab-cli` — measured with glab 1.130.0
 * (`GLAB_CONFIG_DIR` wins and nothing appears under the home; `XDG_CONFIG_HOME` beats the home
 * too). On main the probes passed no `env`, so the resolver answered out of the operator's real
 * home and the suite wrote `config.yml`, `config.lock` and `aliases.yml` into it. All three
 * variables are pinned together because the resolver takes the FIRST arm that exists: leaving any
 * one inherited is enough to aim a probe at the operator's tree.
 *
 * WHY EVERY PROBE GETS ITS OWN SPAWN. `glab` resolves its config directory once and caches it for
 * the life of the process (measured: in one process an unpinned probe is answered out of the
 * pinned probe before it and writes nothing). Every probe therefore builds its own `env` and
 * `cwd` and passes them on its own `spawnSync` — one probe, one spawn, one directory — rather
 * than reusing an options object: reuse would let one spawn's cached resolution answer another's
 * and a row would judge a write that never happened. `spawnProbe` mints the directory inside the
 * call that spawns, so no arm can reuse one.
 *
 * WHY `HOME` / `PWD` / `cwd` AGREE. The CLI compares the home it resolved with `PWD` and the
 * directory it started in, and runs its first-run config setup only when they agree; made to
 * disagree it prints its output and writes nothing — a harness artefact a row would read as
 * isolation.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import * as os from "node:os";
import { join, sep } from "node:path";
import { trackedTempDir } from "./git-test-env.ts";

/** The three variables that decide which config directory `glab` reads and writes. */
export const CONFIG_LEVERS = ["GLAB_CONFIG_DIR", "XDG_CONFIG_HOME", "HOME"] as const;
export type ConfigLever = (typeof CONFIG_LEVERS)[number];

/** Root of this suite's throwaway glab config trees: one mkdtemp, removed on every exit path. The
 *  rows assert every pinned lever lands inside it, which is what makes "pinned" a checked property of
 *  the env rather than a name the builder happens to mention. */
export const probeRoot = trackedTempDir("glab-flags-probecfg-");

/** What one probe spawn is handed: the `env` and `cwd` that pin its config, and the directory it
 *  was aimed at. Both directories travel with the result so the rows assert against the values the
 *  spawn used, rather than rebuilding them from the root on the far side and possibly rebuilding
 *  the wrong one. */
export interface ProbeSpawn {
  readonly env: Record<string, string>;
  readonly cwd: string;
  /** The directory the pin points the CLI at — all three levers set. */
  readonly configDir: string;
  /** What `spawnSync` execs: the absolute binary when one was found, the bare name otherwise, so
   *  an absent glab still reports its absence the way the bare arm always did. */
  readonly command: string;
  /** The argv the CLI is handed. */
  readonly args: readonly string[];
}

/** Build the argv one `--help` probe is handed. `sub` is the subcommand; `--help` is appended
 *  here so the flag arm and the hermeticity rows can never probe different invocations of it. */
export function helpArgs(sub: string): string[] {
  return [...sub.split(" "), "--help"];
}

/** Build the options for ONE `glab` spawn: all three levers pinned to a directory minted for this
 *  call, and a `cwd` that agrees with the `HOME` it hands the CLI. `tag` names the arm and `seq`
 *  separates the spawns sharing a tag, so every probe owns a directory no other probe has seen.
 *
 *  There is no argument that builds an UNPINNED spawn: an arm that needs to ask "what if a lever
 *  were dropped?" deletes it from this object's `env` on the way to `spawnSync`, which is what
 *  `spawnProbe`'s `drop` does — so the mutant and the shipped shape come from one builder.
 *
 *  The CLI creates its config files only where they are missing, which is why the directory is
 *  fresh per spawn: a probe handed a tree another probe filled writes nothing and reads as an
 *  isolated run.
 *
 *  The rest is a copy of the ambient env. `spawnSync` with no `env` inherits the real `environ`
 *  rather than whatever `process.env` says, so the pin has to travel per call. */
export function probeSpawnOptions(
  args: readonly string[],
  tag: string,
  seq = 0,
): ProbeSpawn {
  const home = join(probeRoot, `${tag}-${String(seq)}`, "home");
  const configDir = join(home, "glab-cli");
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !(CONFIG_LEVERS as readonly string[]).includes(name)) {
      env[name] = value;
    }
  }
  env.HOME = home;
  env.PWD = home;
  env.XDG_CONFIG_HOME = join(home, ".config");
  env.GLAB_CONFIG_DIR = configDir;
  return { env, cwd: home, configDir, command: glabBin(), args };
}

/** Absolute `glab`, or `null` when none is on PATH. Resolved once, and under an env carrying only
 *  the caller's `PATH`: bun resolves a bare command against the child's `cwd` rather than its
 *  `env.PATH`, so a probe whose `cwd` is redirected for hermeticity would `ENOENT` on a binary that
 *  is plainly installed — and `ENOENT` is what main's arm read as "no glab", skipping every live arm
 *  on a host that has the CLI and leaving the whole leak unexercised. Every spawn that execs glab
 *  goes through `probeSpawnOptions`, which calls this, so the binary is resolved by absolute path
 *  before the first probe needs it. */
let resolved: string | null | undefined;
function glabBin(): string {
  if (resolved === undefined) {
    const found = spawnSync("sh", ["-c", "command -v glab"], {
      encoding: "utf8",
      timeout: 10_000,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    }).stdout.trim();
    resolved = found === "" ? null : found;
  }
  return resolved ?? "glab";
}

/** Whether a `glab` is on PATH, judged by the ONE probe this module spawns — the live arm and the
 *  hermeticity rows share it rather than each spawning its own. */
export function glabIsPresent(): boolean {
  const probe = probeSpawnOptions(["version"], "presence");
  mkdirSync(probe.cwd, { recursive: true });
  const res = spawnSync(probe.command, [...probe.args], {
    encoding: "utf8",
    timeout: 20_000,
    env: probe.env,
    cwd: probe.cwd,
  });
  return res.error === undefined && res.status === 0;
}

/** What one probe measured, from the run itself — never from what the caller meant to pin. */
export interface ProbeRun {
  readonly status: number | null;
  readonly error: string;
  /** Every new file the run left in either place its config can live: the `$XDG_CONFIG_HOME/glab-cli`
   *  directory the resolver's fallback arm answers out of, and the home the CLI works out for itself
   *  when `HOME` did not travel. Watched beside the pinned directory so a row never reads "nothing
   *  appeared where I wanted it" as isolation while the CLI fills a home it should not have reached.
   *  A pinned run is judged on `strays`, not on this — the fallback is its own directory, so its
   *  writes are expected here. */
  readonly created: readonly string[];
  readonly env: Record<string, string>;
  readonly configDir: string;
  /** The directory the resolver's fallback arm answers a probe with no `GLAB_CONFIG_DIR` out of —
   *  `$XDG_CONFIG_HOME/glab-cli` under the HOME this spawn handed the CLI, i.e. the path shape the
   *  operator's own `config.yml` sits at. */
  readonly unpinnedDir: string;
  /** Every file under the `cwd` the run was handed, outside the directory the pin named. For a
   *  PINNED probe, whose home starts empty, that is exactly the tree it wrote outside its own config
   *  directory, and it must be empty. For an unpinned run `created` is what the row judges, since
   *  that home may already hold whatever its resolver found. */
  readonly strays: readonly string[];
  /** Whether the run left a `config.yml` anywhere it was watched for one: `false` is the state every
   *  "wrote nothing" below must never be allowed to read as a pass. */
  readonly wroteConfig: boolean;
}

/** Run one probe from options a CALL SITE built, optionally with levers deleted from its env.
 *
 *  The rows use this rather than a probe env they assembled themselves: rebuilding the options
 *  inside the rows would certify what the rows built and stay green while the flag arm passed
 *  something else — which is exactly what happened on the first cut of this fix, where deleting the
 *  pin at the `helpFlags` call site left every row green. The rows therefore take their options
 *  from the function the call site calls, and the leak mutant is the SAME options with
 *  `GLAB_CONFIG_DIR` deleted — what a call site that lost its pin produces.
 *
 *  Two watchers, because they answer different questions. `watched` is everywhere the CLI's config
 *  can land that the row did NOT name — the `$XDG_CONFIG_HOME/glab-cli` fallback and the home the CLI
 *  resolves for itself — and `created` is what appeared there: a positive write, which is what an
 *  UNPINNED row asserts, because a row that only reported "nothing appeared" would be satisfied by a
 *  probe that reached no config directory at all. `strays` answers the other question, for a PINNED
 *  run: the home it is handed starts empty, so the files in it at the end must be exactly the ones the
 *  pin named, and any file outside the pinned directory is a write the pin failed to contain.
 *
 *  None of them is planted: the CLI creates config files only where they are missing, so what appears
 *  in one is a write by this run, and an entry the harness put there would be a write the row
 *  provoked. The home is made here because a `cwd` that is not there is an ENOENT, and an ENOENT reads
 *  as "no glab" rather than as a harness fault. */
export function spawnProbe(
  options: ProbeSpawn,
  drop: readonly ConfigLever[] = [],
  redirectHome = false,
): ProbeRun {
  const env = { ...options.env };
  for (const lever of drop) delete env[lever];
  // The leak shape the guard's resolver is blind to: with `HOME` deleted, glab falls back to the
  // real user's home, while `protectedPaths` — which takes an absolute `HOME` first and only then
  // `$XDG_CONFIG_HOME` — keeps naming `$XDG_CONFIG_HOME/glab-cli`. The two names differ whenever XDG
  // is not under HOME, so a guard that watched only its own resolution would certify a file the CLI
  // never opened and leave the one it wrote alone. The row that needs the observation asks for it;
  // nothing else can produce it, because every shipped probe pins all three levers.
  if (redirectHome) delete env.HOME;
  // What the CLI lands on with no `HOME` is `$XDG_CONFIG_HOME/glab-cli`, which is why the fallback is
  // named from the env after the levers went, not from the options the builder returned.
  const watched = [
    join(env.XDG_CONFIG_HOME ?? options.cwd, "glab-cli"),
    // The home the CLI resolves for itself when `HOME` did not travel: its real home, which with no
    // `HOME` at all is the OS account's, not the throwaway this suite minted.
    join(process.env.HOME ?? os.homedir(), ".config", "glab-cli"),
  ];
  mkdirSync(options.cwd, { recursive: true });
  const before = watched.flatMap(listTree);
  const res = spawnSync(options.command, [...options.args], {
    encoding: "utf8",
    timeout: 20_000,
    env,
    cwd: options.cwd,
  });
  const created = watched.flatMap(listTree).filter((p) => !before.includes(p));
  // Everything the run left in the home it was handed. For a pinned probe that home starts empty, so
  // this IS its write set — including the pinned directory, which is inside the home: excluding it
  // would leave a correct run with an empty list and a row reading "wrote nothing" from success.
  const strays = listTree(options.cwd);  return {
    status: res.status,
    error: String(res.error ?? ""),
    created,
    env,
    configDir: options.configDir,
    unpinnedDir: watched[1] as string,
    strays,
    wroteConfig: created.some((p) => p.endsWith("config.yml")),
  };
}

/** Every file anywhere under `dir`, as absolute paths; empty when it does not exist. */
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
