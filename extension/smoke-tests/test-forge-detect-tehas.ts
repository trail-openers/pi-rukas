#!/usr/bin/env bun
/**
 * The tehas backend arm of forge-detect: `PI_ENSEMBLE_FORGE=tehas` and the
 * `.pi/forge` `backend=` line select a transport, never a forge. The forge
 * still comes from the remote, a remote nothing names fails closed to
 * `unknown`/`unknown` (which `createForge` refuses before its backend arm),
 * and the `backend` field is populated at every return site. `type` in
 * `.pi/forge` stays REQUIRED — a file whose only key is `backend=tehas` is
 * not a config. Forge/host classification itself is judged by
 * `test-forge-detect.ts`; this file judges only the transport selection.
 *
 * Harness pattern: pinned literals, no framework; fully offline (git output
 * injected via `opts.execFn`, config content via `opts.forgeConfigContent`).
 */

import { type ProbeFn, detectForge, parseForgeConfig } from "../src/forge-detect.ts";
import { forgeEnvIsOff } from "../src/forge-off.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}
function eq<T>(actual: T, expected: T, msg: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  assert(a === e, `${msg} — got ${a}${a === e ? "" : `, expected ${e}`}`);
}

/**
 * Answers `git config --get remote.<name>.url` and `git remote` from a map.
 * `git config --get` exits 1 on an absent key — promisify(exec) rejects —
 * so the stub throws too (empty stdout would mean "remote with an empty
 * URL", which detectForge treats differently).
 */
function gitStub(remotes: Record<string, string>) {
  const execFn = async (cmd: string): Promise<{ stdout: string; stderr?: string }> => {
    const m = cmd.match(/^git config --get remote\.([a-zA-Z0-9_-]+)\.url$/);
    if (m) {
      const name = m[1];
      if (remotes[name] !== undefined) return { stdout: `${remotes[name]}\n` };
      throw new Error(`git config: key not found: remote.${name}.url`);
    }
    if (cmd === "git remote") {
      return {
        stdout: Object.keys(remotes)
          .map((r) => `${r}\n`)
          .join(""),
      };
    }
    throw new Error(`unexpected git command in stub: ${cmd}`);
  };
  return { execFn: execFn as never, forgeConfigContent: "" };
}

const noEnv = { PI_ENSEMBLE_FORGE: undefined };
const noProbe = { probe: (async (): Promise<undefined> => undefined) as ProbeFn };

// ======================================================================
// parseForgeConfig — the backend key
// ======================================================================

console.log("--- parseForgeConfig: the backend key ---");

eq(
  parseForgeConfig("type=gitlab\nbackend=tehas"),
  { type: "gitlab", backend: "tehas" },
  "backend=tehas beside a valid type",
);
eq(
  parseForgeConfig("type=github\nhost=gh.example.com\nbackend=tehas"),
  { type: "github", host: "gh.example.com", backend: "tehas" },
  "type + host + backend",
);
eq(
  parseForgeConfig("backend=tehas"),
  undefined,
  "backend=tehas with no valid type → undefined (type stays REQUIRED)",
);
eq(
  parseForgeConfig("type=github\nbackend=whatever"),
  { type: "github" },
  "unknown backend value ignored",
);

// ======================================================================
// PI_ENSEMBLE_FORGE=tehas — a transport, not a forge
// ======================================================================

console.log("\n--- detectForge: PI_ENSEMBLE_FORGE=tehas ---");

{
  const r = await detectForge("/fake", {
    ...gitStub({ origin: "git@github.com:owner/repo.git" }),
    env: { PI_ENSEMBLE_FORGE: " TEHAS " }, // the accept-list folds trim+case
    ...noProbe,
  });
  eq(r.forge, "github", "env=tehas derives the forge from the remote");
  eq(r.source, "env", "env=tehas: source is env");
  eq(r.backend, "tehas", "env=tehas: backend is tehas");
  eq(r.host, "github.com", "env=tehas: host is the remote's host");
  eq(r.remote, "origin", "env=tehas: the winning remote is named");
}

{
  const r = await detectForge("/fake", {
    ...gitStub({ origin: "https://gitlab.com/o/r" }),
    env: { PI_ENSEMBLE_FORGE: "tehas" },
    ...noProbe,
  });
  eq(r.forge, "gitlab", "env=tehas on gitlab.com → gitlab");
  eq(r.backend, "tehas", "env=tehas gitlab: backend is tehas");
}

// A backend never invents a forge: an un-named host under tehas fails closed
// to unknown/source unknown — createForge's unknown throw fires first, so
// nothing ever spawns against an unnamed forge.
{
  const r = await detectForge("/fake", {
    ...gitStub({ origin: "git@selfhosted.example.com:o/r.git" }),
    env: { PI_ENSEMBLE_FORGE: "tehas" },
    ...noProbe,
  });
  eq(r.forge, "unknown", "env=tehas on an un-named host → unknown (fail closed)");
  eq(r.source, "unknown", "env=tehas un-named: source is unknown");
  eq(r.backend, "tehas", "env=tehas un-named: the chosen backend is still reported");
  eq(r.host, "selfhosted.example.com", "env=tehas un-named: the remote's host is still reported");
}

{
  const r = await detectForge("/fake", {
    ...gitStub({}),
    env: { PI_ENSEMBLE_FORGE: "tehas" },
    ...noProbe,
  });
  eq(r.forge, "unknown", "env=tehas with no remotes → unknown");
  eq(r.source, "unknown", "env=tehas no remotes: source is unknown");
}

// ======================================================================
// .pi/forge backend=tehas — the transport beside any forge answer
// ======================================================================

console.log("\n--- detectForge: .pi/forge backend=tehas ---");

{
  const r = await detectForge("/fake", {
    ...gitStub({ origin: "git@github.com:o/r.git" }),
    env: noEnv,
    forgeConfigContent: "type=github\nbackend=tehas",
    ...noProbe,
  });
  eq(r.forge, "github", "known-host github.com beside backend=tehas");
  eq(r.source, "known-host", "the type still comes from the known-host table");
  eq(r.backend, "tehas", ".pi/forge backend=tehas selects the transport");
}

{
  const r = await detectForge("/fake", {
    ...gitStub({ origin: "git@gitlab.mycompany.com:o/r.git" }),
    env: noEnv,
    forgeConfigContent: "type=gitlab\nhost=gitlab.mycompany.com\nbackend=tehas",
    ...noProbe,
  });
  eq(r.forge, "gitlab", "self-hosted config beside backend=tehas");
  eq(r.source, "config", "source is config");
  eq(r.backend, "tehas", "config backend=tehas");
}

{
  const r = await detectForge("/fake", {
    ...gitStub({ origin: "git@github.com:o/r.git" }),
    env: noEnv,
    ...noProbe,
  });
  eq(r.backend, "cli", "no backend selection anywhere → cli");
}

// Transport is orthogonal to the forge override: env=github still names
// github, but the repo's backend line still selects the transport.
{
  const r = await detectForge("/fake", {
    ...gitStub({ origin: "git@github.com:o/r.git" }),
    env: { PI_ENSEMBLE_FORGE: "github" },
    forgeConfigContent: "type=gitlab\nbackend=tehas",
    ...noProbe,
  });
  eq(r.forge, "github", "env=github still overrides the config's type");
  eq(r.source, "env", "source is env");
  eq(r.backend, "tehas", "the backend line is read even under a forge override");
}

{
  const r = await detectForge("/fake", {
    ...gitStub({ origin: "git@github.com:o/r.git" }),
    env: { PI_ENSEMBLE_FORGE: "gitlab" },
    ...noProbe,
  });
  eq(r.backend, "cli", "env=gitlab with no backend line → cli");
}

// `none` is unchanged: detectForge never consumes it — its ONE reader is
// the exact-compare predicate in forge-off.ts, which stays un-widened.
{
  const r = await detectForge("/fake", {
    ...gitStub({ origin: "git@github.com:o/r.git" }),
    env: { PI_ENSEMBLE_FORGE: "none" },
    ...noProbe,
  });
  eq(
    r.forge,
    "github",
    "detectForge does not consume none (falls through like any unrecognized value)",
  );
  eq(r.source, "known-host", "env=none: resolution continued");
}
eq(
  forgeEnvIsOff({ PI_ENSEMBLE_FORGE: "none" }),
  true,
  "none is the exact-match off (forge-off.ts)",
);
eq(
  forgeEnvIsOff({ PI_ENSEMBLE_FORGE: " NONE " }),
  false,
  "off stays exact-match: trim/case are not off",
);

console.log(`\nexit ${exit}`);
process.exit(exit);
