import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { protectedPaths } from "../../src/spawn-operator-config.ts";
import { CONFIG_LEVERS } from "./glab-probe.ts";

/** The two seams the rows judge through, handed in by the test so a failing row feeds the same
 *  red/green ledger as every assertion in `test-glab-flags.ts` rather than a second counter. */
export interface HermeticityChecks {
  assert(cond: unknown, msg: string): void;
  skip(msg: string): void;
}

/** Snapshot of one file's bytes, its mtime, its mode and its existence — the four ways
 *  "untouched" can fail. A read failure is `"unreadable"`, which never compares equal to
 *  any other state: being unable to measure is not a pass. */
function fileImage(target: string): string {
  if (!existsSync(target)) return "absent";
  try {
    const st = statSync(target);
    return `${String(st.mtimeMs)}:${st.mode.toString(8)}:${readFileSync(target).toString("base64")}`;
  } catch {
    return "unreadable";
  }
}

/** The keys a first-run glab stamps into a config it has never seen, and the only entries the
 *  pre-image must NOT carry. A config that already names them is a config the CLI considers
 *  checked-in recently, and it leaves such a file alone — so copying the operator's
 *  `config.yml` verbatim would have the leak probe write nothing and report a leak that its
 *  own pre-image had suppressed. The bytes are the operator's minus these keys, which keeps
 *  the shape of a real config without its memory of having been written. */
const STAMP_KEYS = [
  "last_update_check_timestamp",
  "last_seen_version",
  "glamour_style_auto_migrated",
];

/** The operator's `config.yml`, reduced to a pre-image a first run will rewrite: every line
 *  whose key the CLI stamps on first contact is dropped. Returns `undefined` when there is no
 *  operator config to take a shape from, and `null` when one exists but cannot be read — the
 *  two are reported differently, because "the host has nothing" and "the host has something
 *  this row could not look at" are not the same finding. */
function preImageFrom(source: string | undefined): string | null | undefined {
  if (source === undefined || !existsSync(source)) return undefined;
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

/** The operator's config file, resolved the way the snapshot guard resolves it —
 *  absolute `GLAB_CONFIG_DIR`, else absolute `$XDG_CONFIG_HOME/glab-cli`, else
 *  `<home>/.config/glab-cli` — from the env this process actually holds. Used read-only:
 *  as the bytes the probe pre-image is built from, and as the path a failing row names. */
const operatorConfigFile = protectedPaths().find((p) => p.endsWith("glab-cli/config.yml"));

const operatorPreImage = preImageFrom(operatorConfigFile);

/** How the measured pre-image is described in a row: whether it carries the operator's own
 *  content or a planted stand-in, so a reader can tell a measured host from an empty one. */
const operatorConfigNote =
  operatorConfigFile === undefined
    ? "no glab config path resolved from this env"
    : operatorPreImage === null
      ? `unreadable ${operatorConfigFile}`
      : operatorPreImage === undefined
        ? `a planted pre-image, ${operatorConfigFile} is absent`
        : `the operator's own config minus its first-run stamps, from ${operatorConfigFile}`;

/** The operator's config as the suite found it — bytes, mtime, mode — taken BEFORE any probe
 *  spawned, so the final row measures against a real pre-image rather than against whatever the
 *  probes left behind. Called at the top of the test, before the first `glab` runs. */
export function captureOperatorConfigBaseline(): string | undefined {
  return operatorConfigFile === undefined ? undefined : fileImage(operatorConfigFile);
}

interface Hermeticity {
  readonly which: string;
  readonly root: string;
  readonly operatorConfigNote: string;
  readonly row: {
    readonly env: Record<string, string>;
    readonly target: string;
    readonly configDir: string;
    readonly status: number | null;
    readonly error: string;
    readonly changed: readonly string[];
    readonly files: readonly string[];
    readonly xdgDir: string;
    readonly xdgCreated: readonly string[];
  };
}

/** Run one hermeticity row as its own process and parse what it observed. A row that cannot be
 *  run, or whose answer cannot be read, FAILS rather than skips: these rows are what make the
 *  pin a checked property, and an unrun one is the silence that never counts as a pass. */
function hermeticity(which: "leak" | "hermetic", here: string): Hermeticity {
  const describe = (detail: string): Hermeticity => ({
    which,
    root: "<unrun>",
    operatorConfigNote: detail,
    row: {
      env: {},
      target: `<${which} row>`,
      configDir: `<${which} row>`,
      status: null,
      error: detail,
      changed: [],
      files: [],
      xdgDir: `<${which} row>`,
      xdgCreated: [],
    },
  });
  const res = spawnSync(
    process.execPath,
    [join(here, "lib", "glab-hermeticity-runner.ts"), which],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (res.error) return describe(`could not run the ${which} probe: ${String(res.error)}`);
  try {
    return JSON.parse(res.stdout) as Hermeticity;
  } catch {
    return describe(
      `the ${which} probe printed no parsable result (${String(res.status)}): ${res.stdout.slice(0, 160)} ${res.stderr.slice(0, 160)}`,
    );
  }
}

/** Judge the two hermeticity rows: an unisolated probe WRITES its config dir (proving the pin is
 *  load-bearing), and an isolated one writes ONLY inside the throwaway it was pinned to, leaving
 *  the operator's own config byte-for-byte untouched. `baseline` is `captureOperatorConfigBaseline`
 *  taken before the suite ran any `glab`. */
export function runGlabHermeticityRows(
  ctx: HermeticityChecks,
  here: string,
  baseline: string | undefined,
  glabPresent: boolean,
): void {
  const { assert, skip } = ctx;
  if (!glabPresent) {
    skip(
      `hermeticity rows: glab not on PATH (${CONFIG_LEVERS.length} config levers go unpinned by the leak row)`,
    );
    return;
  }
  // Row 1 — the CLI, on its own, writes into its config directory. The probe is handed an env
  // with NONE of the three levers set: the shape this suite shipped before the throwaway pin,
  // and the shape that reached the operator's real `config.yml`. `glab` creates `config.yml`,
  // `config.lock` and `aliases.yml` the first time it meets an empty config directory, so the
  // expectation is that a write happened inside the tree the row measures.
  //
  // This row is what gives row 2's quiet its meaning. It is the only evidence on the host that
  // an unisolated `glab` writes at all, and without it a probe that reached no config directory
  // — refused, mis-pathed, or aimed at a tree the resolver cannot produce — would satisfy
  // "nothing was written" and the suite would certify an absence.
  const leak = hermeticity("leak", here);
  assert(
    leak.row.error === "" && leak.row.status === 0,
    `leak probe: \`glab mr view --help\` ran with none of ${CONFIG_LEVERS.join(", ")} pinned (status ${String(leak.row.status)}${leak.row.error ? ` ${leak.row.error}` : ""})`,
  );
  assert(
    leak.row.changed.length > 0 && leak.row.changed.every((p) => p.startsWith(leak.row.configDir)),
    `an unisolated glab probe WRITES into the config dir it resolves — judged ${leak.row.target}, ${leak.operatorConfigNote}; the operator's ${operatorConfigFile ?? "glab config"} sits at that same path shape, and the throwaway pin is what keeps it out of reach (probe wrote ${leak.row.changed.map((p) => p.split("/").slice(-2).join("/")).join(", ") || "nothing"})`,
  );

  // Row 2 — the shipped probes. Same binary, same subcommand, same measurement; the difference
  // from row 1 is that all three levers are pinned, and its config directory is
  // `<home>/glab-cli` — a path NO arm of the resolver produces, because every arm ends in
  // `glab-cli` beneath a `.config` or an `XDG_CONFIG_HOME`. The pin is the only thing that
  // reaches it, which is also why "wrote nothing here" cannot be the assertion: a probe aimed at
  // an unreachable tree would write nothing there whether or not the pin held. What the row
  // asserts is WHERE the run wrote — it writes its config files, and every one of them is inside
  // the pinned directory. A probe that lost `GLAB_CONFIG_DIR` would be answered out of
  // `$XDG_CONFIG_HOME/glab-cli`, outside it, and fail here.
  const hermetic = hermeticity("hermetic", here);
  const pinnedDir = join(hermetic.root, "pinned", "glab-cli");
  assert(
    hermetic.row.error === "" && hermetic.row.status === 0,
    `hermetic probe: \`glab mr view --help\` ran with the throwaway config dir pinned (status ${String(hermetic.row.status)}${hermetic.row.error ? ` ${hermetic.row.error}` : ""})`,
  );
  assert(
    hermetic.row.changed.length > 0 && hermetic.row.changed.every((p) => p.startsWith(pinnedDir)),
    `every file a pinned glab probe writes lies inside its throwaway config dir ${pinnedDir} — wrote ${hermetic.row.changed.map((p) => (p.startsWith(pinnedDir) ? `inside/${p.slice(pinnedDir.length + 1)}` : `OUTSIDE ${p}`)).join(", ") || "nothing"}`,
  );
  // The third leg: the resolver's XDG arm. It is aimed at a directory this row also emptied, so
  // anything appearing there is a run that found its config through the XDG variable rather
  // than through its pin — the failure an env-var check alone cannot see, because a dropped pin
  // and an inherited value both leave the CLI resolving out of the home.
  assert(
    hermetic.row.xdgCreated.length === 0,
    `a pinned glab probe writes nothing under the XDG-resolved config dir either — judged ${hermetic.row.xdgDir}, created ${hermetic.row.xdgCreated.join(", ") || "nothing"}`,
  );

  // And the pins are asserted on the env the child was actually handed, not on the ambient one:
  // a relative or empty value is ignored by the resolver and falls back to the operator's home,
  // so "we meant to pin it" is worth nothing unless the value the CLI read is absolute and
  // inside the throwaway root, and names the very directory the row measured.
  const pinnedOk =
    CONFIG_LEVERS.every((lever) => {
      const value = hermetic.row.env[lever] ?? "";
      return value !== "" && isAbsolute(value) && value.startsWith(hermetic.root);
    }) && hermetic.row.env.GLAB_CONFIG_DIR === join(hermetic.root, "pinned", "glab-cli");
  assert(
    pinnedOk,
    `every glab probe's env pins all three config levers to absolute paths inside the throwaway root ${hermetic.root} (got ${CONFIG_LEVERS.map((l) => `${l}=${hermetic.row.env[l] ?? "<unset>"}`).join(" ")})`,
  );

  // The leak this closes is the operator's own file, so the guard's baseline is compared against
  // the real path the suite started with — bytes and mtime — with the suite's ambient env
  // stripped of all three levers, so a probe that inherited one from the runner could not hide
  // behind the pin.
  const after = protectedPaths().find((p) => p.endsWith("glab-cli/config.yml"));
  assert(
    baseline !== undefined && (after === undefined || fileImage(after) === baseline),
    `the operator's glab config is byte-identical and mtime-unchanged after the whole suite (${after ?? operatorConfigFile ?? "no glab config path resolved"})`,
  );
}

/** Whether `glab` is on PATH is decided by the caller — it shares the test's one presence probe
 *  rather than spawning a second `glab` to re-ask the same question. */
