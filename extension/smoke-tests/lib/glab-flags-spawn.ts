/**
 * The flag arm's spawn, run by ONE function that both `test-glab-flags.ts` and its hermeticity
 * rows call — the seam that makes the pin a checked property of the call site rather than of a
 * copy the rows assemble beside it.
 *
 * On the first cut of the fix the rows built their own env and judged that, while `helpFlags`
 * passed its own to `spawnSync`: deleting `GLAB_CONFIG_DIR` at the call site left every row green,
 * because nothing in the rows read what the call site handed the CLI. So the help probe runs here,
 * once: the flag arm reads the text out of this call and the rows measure the writes of the SAME
 * call. A probe that loses a lever — here or at a call site that stops going through it — reddens
 * a row, because the row's spawn is the arm's spawn.
 *
 * The probe env itself — the three config levers, the agreeing `HOME`/`PWD`/`cwd`, the fresh
 * directory per spawn — is `lib/glab-probe.ts`'s contract; this file owns the one invocation the
 * flag arm uses, so the two callers cannot probe different subcommands or different argv.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { helpArgs, probeSpawnOptions, type ProbeSpawn } from "./glab-probe.ts";

/** What one help probe ran, and what the run left behind. Only the flag arm's parse needs it; the
 *  hermeticity rows go through `helpProbeOptions` + `spawnProbe`, which report their own writes. */
export interface HelpProbe {
  readonly options: ProbeSpawn;
  readonly status: number | null;
  readonly error: string;
  readonly stdout: string;
  /** Every file the run created under its own pinned config dir or the resolver's fallback dir. */
  readonly created: readonly string[];
}

/** The options `helpProbe` spawns with, exposed so the hermeticity rows can run the SAME shape the
 *  flag arm runs — and run it with one lever deleted, the way a call site that lost its pin would.
 *  A row that built its own env would be judging its own handiwork, not the call site. */
export function helpProbeOptions(sub: string, tag: string, seq: number): ProbeSpawn {
  return probeSpawnOptions(helpArgs(sub), tag, seq);
}

/** Run `glab <sub> --help` in a config directory of its own, reporting both the text the flag arm
 *  parses and the writes the hermeticity rows measure. `seq` separates the probes so each gets a
 *  directory no other probe has filled; `lib/glab-probe.ts` states why that matters.
 *
 *  One call, one spawn: the flag arm and the rows both go through here, so what the rows measured
 *  is what the arm executed. */
export function helpProbe(sub: string, tag: string, seq: number): HelpProbe {
  const options = helpProbeOptions(sub, tag, seq);
  // The home must exist before the spawn: `spawnSync` reports ENOENT for a `cwd` that is not
  // there, and an ENOENT reads as "no glab" rather than as a harness fault.
  mkdirSync(options.cwd, { recursive: true });
  // Two directories are watched: the one the pin points the CLI at, and the one the resolver's
  // fallback arm answers a probe with no `GLAB_CONFIG_DIR` out of — the path shape the operator's
  // own `config.yml` sits at.
  const watched = [options.configDir, join(options.env.XDG_CONFIG_HOME ?? options.cwd, "glab-cli")];
  const before = listAll(watched);
  const res = spawnSync(options.command, [...options.args], {
    encoding: "utf8",
    timeout: 20_000,
    env: options.env,
    cwd: options.cwd,
  });
  return {
    options,
    status: res.status,
    error: String(res.error ?? ""),
    stdout: res.stdout ?? "",
    created: listAll(watched).filter((p) => !before.includes(p)),
  };
}

/** Entries under each directory, as absolute paths; a directory that is not there lists nothing. */
function listAll(dirs: readonly string[]): string[] {
  return dirs.flatMap((d) => {
    try {
      return readdirSync(d).map((n) => join(d, n));
    } catch {
      return [];
    }
  });
}
