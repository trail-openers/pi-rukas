/**
 * The hermeticity rows for `test-glab-flags.ts`: the pins that keep `glab` off the operator's
 * config are asserted on the env the flag arm ACTUALLY spawns with, and against the operator's
 * own `config.yml` — size, mtime and a digest — before and after those spawns ran.
 *
 * WHY THE ROWS READ THE CALL SITE'S OWN OPTIONS BUILDER. A row that judged an env assembled
 * somewhere else would certify its own copy: on the first cut of this fix the rows read
 * `glab-probe.ts`'s env while the flag arm passed its own, and deleting the pin from the call
 * site left every row green. So `spawnProbe` — the only spawner of `glab` in this suite — takes
 * its options from `probeSpawnOptions`, and these rows assert on that builder: the pin is
 * absolute and inside the throwaway root, and the mutant that drops a lever is applied to the
 * builder's own output (`drop`), never to a hand-written env.
 *
 * WHY THE UNPINNED ROW EXISTS. "Nothing was written" is worth nothing unless the CLI writes
 * SOMETHING when it is not pinned: a probe that reached no config directory at all — refused,
 * mis-pathed, answered by a shim — also writes nothing. So one row runs the same invocation with
 * `GLAB_CONFIG_DIR` deleted, into a tree the row owns, and requires the writes to land. That is
 * what gives the pinned rows their meaning.
 *
 * WHY THE OPERATOR'S OWN FILE IS MEASURED, AND ONLY STAT'D. The leak this closes is the
 * operator's `~/.config/glab-cli/config.yml`, so the row's target is that exact path, compared
 * with itself before and after the arm. It is stat'd for size and mtime and hashed when the row
 * runs — never read at import time, never printed, and never base64'd: the file holds a
 * plaintext token. A present file that becomes absent or unreadable FAILS the row; "cannot
 * measure" is never a pass. When the host has no glab config at all the row counts a skip and
 * prints the path it would have measured, so an unmeasured absence is not a pass either.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { protectedPaths } from "../../src/spawn-operator-config.ts";
import {
  CONFIG_LEVERS,
  type ConfigLever,
  probeRoot,
  type ProbeRun,
  spawnProbe,
} from "./glab-probe.ts";
import { helpProbe, helpProbeOptions } from "./glab-flags-spawn.ts";

/** The seams the rows report through, so a failing row feeds the same ledger as the flag rows. */
export interface RowContext {
  assert(cond: unknown, msg: string): void;
  skip(msg: string): void;
}

/** The subcommand the flag arm probes — the one whose help the pinned sets already judge. */
const PROBE_SUB = "mr view";

/** The operator's glab `config.yml`, resolved by the snapshot guard's own resolver against `env`
 *  — called at row time, never at import, so importing this module opens nothing under the
 *  operator's home. Absolute `GLAB_CONFIG_DIR`, else absolute `$XDG_CONFIG_HOME/glab-cli`, else
 *  the home; a non-absolute value is ignored, exactly as the guard ignores one. */
export function operatorConfigPath(
  env: Record<string, string | undefined> = process.env,
): string {
  return protectedPaths(env).find((p) => p.endsWith(`glab-cli${sep}config.yml`)) ?? "";
}

/** size:mtime:sha256 of one file, or the state that stands in for it. A failed read is
 *  `"unreadable"`, which compares equal to nothing: inability to measure is never a pass. */
function imageOf(target: string): string {
  if (!existsSync(target)) return "absent";
  try {
    const st = statSync(target);
    const digest = createHash("sha256").update(readFileSync(target)).digest("hex");
    return `${String(st.size)}:${String(st.mtimeMs)}:${digest}`;
  } catch {
    return "unreadable";
  }
}

/** The operator's config as the suite found it — with the image captured HERE, at the first thing
 *  the file reads, before any `glab` was spawned. `undefined` when this env resolves no glab config
 *  path. The path is resolved at call time and the image is read at call time, so the row that
 *  compares against it later cannot be answered from a value the probes already influenced:
 *  measured after the fact, the row would compare the file against itself and pass whatever the
 *  probes did to it. */
export function captureOperatorConfigBaseline(
  env: Record<string, string | undefined> = process.env,
): OperatorConfigBaseline | undefined {
  const target = operatorConfigPath(env);
  return target === "" ? undefined : { path: target, image: imageOf(target) };
}

/** The operator's config file and the bytes it held when the suite first looked. */
export interface OperatorConfigBaseline {
  readonly path: string;
  readonly image: string;
}

/** Whether `glab` being absent from PATH is a failure rather than a skip.
 *  `PI_ENSEMBLE_GLAB_REQUIRED=1` says the host is expected to have it — the documented-knob shape
 *  `PI_ENSEMBLE_VIPUNE_REQUIRED` uses — so an image that installs glab reddens when glab is
 *  missing instead of shipping a suite that silently skipped the arms guarding this leak. */
const glabRequired = (): boolean => process.env.PI_ENSEMBLE_GLAB_REQUIRED === "1";

/** Judge the hermeticity rows. `glabPresent` is the test's single presence probe, so the rows never
 *  spawn a second `glab` to re-ask the same question. `armWrites` is what the live arm's own probes
 *  created, reported from the spawn — row 4 judges those, because the CLI creates its config files
 *  only where they are missing and a probe the rows spawn themselves into an already-filled
 *  directory would measure an absence the row provoked. */
export function runGlabHermeticityRows(
  ctx: RowContext,
  baseline: OperatorConfigBaseline | undefined,
  glabPresent: boolean,
  armWrites: readonly { readonly configDir: string; readonly created: readonly string[] }[] = [],
): void {
  const { assert, skip } = ctx;
  if (!glabPresent) {
    if (glabRequired()) {
      assert(
        false,
        "glab required: the presence probe did not exit 0 (PI_ENSEMBLE_GLAB_REQUIRED=1) — the hermeticity rows cannot be judged without it",
      );
    } else {
      skip(`hermeticity rows: glab not on PATH (${CONFIG_LEVERS.length} config levers untested)`);
    }
    return;
  }

  // Row 1 — the mutant that proves the pin is load-bearing, in the form the guard cannot see coming.
  // With `HOME` deleted (and XDG left where the builder put it, away from HOME), the CLI falls back
  // to the real user's home while `protectedPaths` keeps naming `$XDG_CONFIG_HOME/glab-cli`: two
  // different paths, so a guard that watched only its own resolution would certify a file the CLI
  // never opened and leave the file it wrote alone. This spawn must land in the directory this row
  // can observe. Without it, a probe that reached no config directory would satisfy every "wrote
  // nothing" below — and every "unchanged" — and the suite would certify an absence.
  const leak = spawnProbe(helpProbeOptions(PROBE_SUB, "leak", 0), ["GLAB_CONFIG_DIR"], true);
  assert(
    leak.error === "" && leak.status === 0 && leak.wroteConfig,
    `an unpinned glab probe reaches a config directory and WRITES there (status ${String(leak.status)}${
      leak.error ? ` ${leak.error}` : ""
    }) — judged ${leak.unpinnedDir}, wrote ${leak.created.map(short).join(", ") || "nothing"}`,
  );

  // Row 2 — the pinned probe: the flag arm's own options builder, called with nothing deleted, so
  // the probe reaches a config directory at all and reaches ONLY the throwaway its own env named.
  // This is the property the fix establishes, judged on the writes of a real spawn rather than on a
  // declaration of intent. The rows cannot re-read the flag arm's first probe: the CLI caches its
  // config resolution per process, so a second probe aimed at a directory the first one filled
  // creates nothing, and the rows would be measuring an absence they caused. What they do instead is
  // run a probe of their own through `helpProbeOptions`, the function `helpFlags` builds its spawn
  // from — one builder, both judges — which is what reddens a row when a lever is lost: on the first
  // cut of this fix the rows assembled an env of their own, and deleting the pin at the `helpFlags`
  // call site left every row green because nothing read what the arm handed the CLI.
  const pinned = spawnProbe(helpProbeOptions(PROBE_SUB, "pinned", 0));
  // Row 3 — that spawn's env as an asserted property rather than a habit: all three levers
  // present, absolute, and inside the throwaway root the suite minted. A relative or empty value
  // is ignored by the resolver — `protectedPaths`' resolvers are absolute-only for the same
  // reason — so a pin that is merely meant is a pin that is absent. Both rows read the same object,
  // the one `helpProbeOptions` returned, so what a failing row prints is what a probe was handed.
  const envOk = CONFIG_LEVERS.every((lever: ConfigLever) => {
    const value = pinned.env[lever] ?? "";
    return value !== "" && isAbsolute(value) && value.startsWith(`${probeRoot}${sep}`);
  });
  assert(
    envOk,
    `every lever that decides where glab keeps its config is pinned, by the options builder both the flag arm and these rows spawn with, to an absolute path inside ${probeRoot} (got ${CONFIG_LEVERS.map(
      (l) => `${l}=${pinned.env[l] ?? "<unset>"}`,
    ).join(" ")})`,
  );
  // The pinned directory is the run's own, so it is absent from `created` by design; the home it was
  // handed starts empty, so what `strays` lists is precisely what the probe wrote outside the pin.
  // A run that wrote no `config.yml` anywhere reached no config directory at all, and silence is not
  // the pass this row is for.
  const wroteOwnConfig = pinned.strays.some(
    (p) => p === `${pinned.configDir}${sep}config.yml`,
  );
  const outside = pinned.strays.filter((p) => !p.startsWith(`${pinned.configDir}${sep}`));
  const insideAll = wroteOwnConfig && outside.length === 0;
  const straysNote = outside.length ? "; strays: " + outside.map(short).join(", ") : "";
  assert(
    pinned.error === "" && pinned.status === 0 && insideAll,
    `a pinned glab probe writes inside the throwaway config dir its own env named, ${pinned.configDir}, and leaves the rest of the home it was handed bare (status ${String(pinned.status)}${
      pinned.error ? ` ${pinned.error}` : ""
    }) — wrote ${
      pinned.created
        .map((p) =>
          p.startsWith(`${pinned.configDir}${sep}`) ? `inside/${short(p)}` : `OUTSIDE ${p}`,
        )
        .join(", ") || "nothing"
    }${straysNote}`,
  );

  // Row 4 — the live arm's own probes, judged on the writes they actually performed. The arm is the
  // suite's only caller that reaches the operator's neighbourhood for real, and glab creates its
  // config files only where they are missing: a row that spawned a probe of its own here would find
  // those directories already filled and measure an absence it caused. So the arm reports what each
  // of its probes created, and every one of those paths must lie inside the config directory that
  // probe's own env named. This is the row that reddens the leak this issue reported.
  const strays = armWrites.flatMap((run) =>
    run.created
      .filter((p) => !p.startsWith(`${run.configDir}${sep}`))
      .map((p) => `${short(p)} (expected under ${run.configDir})`),
  );
  assert(
    strays.length === 0,
    `every file the live arm's own glab probes wrote lies inside the throwaway config dir that probe's env named${
      strays.length ? ` — ${strays.length} wrote elsewhere: ${strays.slice(0, 6).join("; ")}` : ""
    }`,
  );

  // Row 5 — the operator's own file, the one this issue is about. `baseline` is the path plus the
  // image captured before this suite spawned `glab` once; the row re-measures that SAME path now,
  // after every probe ran, and compares size, mtime and digest. A file that was there and is not
  // now, or cannot be read now, fails.
  //
  // The row is not merely a witness to what the pinned probes did — a pinned probe cannot touch this
  // file by construction, so a row that watched only the pinned spawns could never be the thing that
  // reddens a leak. It is held up by a measured counterparty instead: row 1's unpinned spawn, aimed
  // at the resolver's fallback directory, which is the same path shape this row watches. If nothing
  // unpinned wrote anywhere the suite watches, this row's premise is false and "unchanged" would be
  // silence read as a pass.
  if (baseline === undefined) {
    skip("operator glab config row: no glab config path resolves from this env");
    return;
  }
  assert(
    leak.wroteConfig,
    `an unpinned probe demonstrably wrote a glab config dir before the operator's own file is certified untouched — it wrote ${
      leak.created.map(short).join(", ") || "nothing"
    }`,
  );
  const after = imageOf(baseline.path);
  const same = baseline.image === after;
  const disappeared = baseline.image !== "absent" && after !== baseline.image;
  assert(
    baseline.image === "absent" ? after === "absent" : same,
    `the operator's glab config is byte-identical with unchanged size and mtime across the run (${baseline.path}: ${describe(baseline.image)} before, ${describe(after)} after)${
      disappeared ? " — it moved, was removed, or became unreadable" : ""
    }`,
  );
}

/** One path's name, for a row that must not print a tree it did not write. */
function short(path: string): string {
  return path.split(sep).slice(-2).join("/");
}

/** An image as a row can state it without printing bytes: the file holds a token. */
function describe(image: string): string {
  if (image === "absent" || image === "unreadable") return image;
  const [size, mtime] = image.split(":");
  return `size ${size}, mtime ${mtime}`;
}
