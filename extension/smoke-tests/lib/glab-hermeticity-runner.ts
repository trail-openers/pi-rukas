#!/usr/bin/env bun
// The hermeticity rows for `test-glab-flags.ts`, one `glab` probe per process, printing what
// the run touched as JSON on stdout.
//
// Each row needs its own process because the CLI resolves its config directory ONCE and caches
// it — `os.UserHomeDir` and the config paths sit behind a `sync.OnceValue` — so a process that
// has already run one probe answers the next probe out of the first probe's directory. Every
// row therefore runs in its own `bun` child, which is also the only arrangement in which
// "the pin held" and "the pin was absent" are separately observable. `glab-probe.ts` holds the
// probe; this file is the driver.
//
// Two rows, asserting different things, which is what makes them a pair rather than a tautology:
//
//   `leak` — no lever pinned. The config directory is `<home>/.config/glab-cli`, the path the
//   resolver's own third arm produces and the path shape the operator's real file sits at. The
//   row asserts the run CREATED `config.yml`, `config.lock` and `aliases.yml` there: the CLI
//   creates those files only where they are missing, so an exact list is the expectation, and a
//   row that found none of them describes a run that never reached a config directory.
//
//   `hermetic` — all three levers pinned, and the config directory is `<home>/glab-cli`, a path
//   NO arm of the resolver produces (every arm ends in `glab-cli` beneath a `.config` or an
//   `XDG_CONFIG_HOME`). Only the pin reaches it. The row watches the whole tree at two levels:
//   that directory, and the `<home>/.config/glab-cli` a probe that lost `GLAB_CONFIG_DIR` would
//   be answered out of. Nothing under either may move while the probe runs the invocation the
//   flag rows already use.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { trackedTempDir } from "./git-test-env.ts";
import { CONFIG_LEVERS, type GlabProbe } from "./glab-probe.ts";

const here = dirnameOf(import.meta.url);
const root = trackedTempDir("glab-flags-probes-");

/** `dirname(fileURLToPath(url))`, spelled once. */
function dirnameOf(url: URL): string {
  return join(fileURLToPath(url), "..");
}

export interface Hermeticity {
  readonly which: string;
  readonly root: string;
  readonly operatorConfigNote: string;
  readonly row: GlabProbe;
}

/** Run one probe as its own `bun` process.
 *
 *  The child is started in the throwaway root, not in the checkout: the CLI takes the directory
 *  it was started in as the repository it is being asked about, and a probe started inside a git
 *  checkout resolves that remote, prints `git: 'lab' is not a git command`, and exits 2 — a
 *  failure of the harness that a row would otherwise report as a broken binary. */
function run(pin: readonly string[], name: string, sub: readonly string[]): GlabProbe {
  const measure = join(root, name, ...sub);
  const res = spawnSync(process.execPath, [join(here, "glab-probe.ts"), pin.join(","), measure], {
    encoding: "utf8",
    timeout: 60_000,
    cwd: root,
  });
  if (res.error)
    return {
      env: {},
      target: measure,
      configDir: measure,
      status: null,
      error: String(res.error),
      changed: [],
      files: [],
      xdgDir: measure,
      xdgCreated: [],
    };
  try {
    return JSON.parse(res.stdout) as GlabProbe;
  } catch {
    return {
      env: {},
      target: measure,
      configDir: measure,
      status: res.status,
      error: `unparsable probe output (${String(res.status)}): ${res.stdout.slice(0, 200)} ${res.stderr.slice(0, 200)}`,
      changed: [],
      files: [],
      xdgDir: measure,
      xdgCreated: [],
    };
  }
}

const [which] = process.argv.slice(2);
const leak = which === "leak";
const row = run(
  leak ? [] : [...CONFIG_LEVERS],
  leak ? "unpinned" : "pinned",
  leak ? [".config", "glab-cli"] : ["glab-cli"],
);
console.log(JSON.stringify({ which, root, operatorConfigNote: operatorNote(), row }));

/** Where the pre-image a probe's config is built from came from, so a clean row states what it
 *  measured rather than leaving a reader to guess whether the host had anything to measure. */
function operatorNote(): string {
  const res = spawnSync(process.execPath, [join(here, "glab-probe.ts"), "note"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  return res.stdout.trim() === ""
    ? `no glab config path resolved (${String(res.status)})`
    : res.stdout.trim();
}
