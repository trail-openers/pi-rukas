#!/usr/bin/env bun
/** Offline coverage for the interactive build-identity line and report. */

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  formatBuildLine,
  formatBuildReport,
  getBuildInfo,
  readBuildInfo,
  registerBuildInfo,
} from "../src/build-info.ts";
import { looksLikePiCli } from "../src/pi-binary-resolve.ts";
import { _resetPiVersionProbe } from "../src/pi-version-probe.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
let exit = 0;

function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const info = { version: "1.2.3", commit: SHA, installRoot: "/opt/pi-rukas" };
assert(
  formatBuildLine(info) === "pi-rukas v1.2.3 · 0123456",
  "version line contains the version and short SHA",
);
const report = formatBuildReport(info, "1.4.0");
assert(report.split("\n")[0] === formatBuildLine(info), "report leads with the version line");
assert(report.includes(`commit: ${SHA}`), "report contains the full commit");
assert(report.includes("install root: /opt/pi-rukas"), "report contains the install root");
assert(report.includes("Pi version: 1.4.0"), "report contains the running Pi version");

const unknown = { ...info, commit: null };
assert(
  formatBuildLine(unknown) === "pi-rukas v1.2.3 · commit unknown",
  "version line says commit unknown when no commit is recorded",
);
const unknownReport = formatBuildReport(unknown, null);
assert(
  unknownReport.includes("commit unknown") &&
    unknownReport.includes("commit: unknown") &&
    !unknownReport.includes(SHA),
  "report does not guess an absent commit",
);
assert(unknownReport.includes("Pi version: unknown"), "report does not guess an absent Pi version");

const fixture = mkdtempSync(path.join(tmpdir(), "pi-build-info-"));
const launcher = path.join(fixture, ".bun", "bin", "pi");
mkdirSync(path.dirname(launcher), { recursive: true });
writeFileSync(
  launcher,
  'import { createRequire } from "node:module";\ncreateRequire(import.meta.url)("./cli-runtime.js");\n',
);
assert(looksLikePiCli(launcher), "recognizes the Bun launcher used by the running Pi probe");
const oldPin = process.env.PI_ENSEMBLE_PI_BIN;
const oldSubagent = process.env.PI_ENSEMBLE_SUBAGENT_MODE;
const oldSandbox = process.env.PI_ENSEMBLE_SANDBOX_MODE;
try {
  const root = path.join(fixture, "checkout");
  mkdirSync(path.join(root, "extension"), { recursive: true });
  mkdirSync(path.join(root, ".pi"), { recursive: true });
  writeFileSync(path.join(root, "extension", "package.json"), '{"version":"2.0.0"}');
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "extension/package.json"], { cwd: root });
  execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture"],
    { cwd: root },
  );
  const checkoutSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  writeFileSync(path.join(root, ".pi", "pi-rukas-commit"), `${OTHER_SHA}\n`);
  const baked = readBuildInfo(root);
  assert(baked.version === "2.0.0", "build info reads the install package version");
  assert(baked.commit === OTHER_SHA, "baked commit marker takes precedence over checkout HEAD");
  assert(checkoutSha !== OTHER_SHA, "fixture distinguishes marker from checkout HEAD");

  const noCommitRoot = path.join(fixture, "no-commit");
  mkdirSync(path.join(noCommitRoot, "extension"), { recursive: true });
  writeFileSync(path.join(noCommitRoot, "extension", "package.json"), '{"version":"2.0.0"}');
  assert(readBuildInfo(noCommitRoot).commit === null, "unrecorded checkout has no commit");

  const fakePi = path.join(fixture, "fake-pi");
  writeFileSync(fakePi, "#!/bin/sh\nprintf 'pi 9.8.7\\n'\n");
  chmodSync(fakePi, 0o755);
  process.env.PI_ENSEMBLE_PI_BIN = fakePi;
  Reflect.deleteProperty(process.env, "PI_ENSEMBLE_SUBAGENT_MODE");
  _resetPiVersionProbe();

  type Notice = { msg: string; kind?: string };
  type Context = { ui: { notify: (msg: string, kind?: string) => void } };
  type Handler = (args: string, ctx: Context) => Promise<void>;
  type EventHandler = (event: unknown, ctx: Context) => void | Promise<void>;
  const makePi = () => {
    const commands = new Map<string, { handler: Handler }>();
    const events = new Map<string, EventHandler[]>();
    const notifies: Notice[] = [];
    const pi = {
      registerCommand: (name: string, definition: { handler: Handler }) => {
        commands.set(name, definition);
      },
      on: (event: string, handler: EventHandler) => {
        events.set(event, [...(events.get(event) ?? []), handler]);
      },
    };
    const ctx: Context = {
      ui: { notify: (msg, kind) => notifies.push({ msg, kind }) },
    };
    return { pi: pi as unknown as ExtensionAPI, commands, events, notifies, ctx };
  };

  const parent = makePi();
  registerBuildInfo(parent.pi);
  assert(parent.commands.has("pi-rukas-version"), "/pi-rukas-version is registered");
  const sessionStart = parent.events.get("session_start")?.[0];
  const sessionShutdown = parent.events.get("session_shutdown")?.[0];
  assert(sessionStart !== undefined, "parent session_start handler is registered");
  assert(sessionShutdown !== undefined, "parent session_shutdown handler is registered");
  await sessionStart?.({ reason: "startup" }, parent.ctx);
  await sessionStart?.({ reason: "startup" }, parent.ctx);
  assert(
    parent.notifies.filter((notice) => notice.msg.startsWith("pi-rukas v")).length === 1,
    "startup version line is shown once per session",
  );

  for (const reason of ["new", "resume", "fork"]) {
    await sessionShutdown?.({ reason }, parent.ctx);
    await sessionStart?.({ reason }, parent.ctx);
    await sessionStart?.({ reason }, parent.ctx);
  }
  assert(
    parent.notifies.filter((notice) => notice.msg.startsWith("pi-rukas v")).length === 4,
    "startup version line is shown once per replacement session",
  );
  assert(
    parent.notifies[0]?.msg === formatBuildLine(getBuildInfo()),
    "startup uses the shared build version formatter",
  );

  for (const mode of ["host", "sandbox"]) {
    if (mode === "sandbox") process.env.PI_ENSEMBLE_SANDBOX_MODE = "1";
    else Reflect.deleteProperty(process.env, "PI_ENSEMBLE_SANDBOX_MODE");
    await parent.commands.get("pi-rukas-version")?.handler("", parent.ctx);
    const commandReport = parent.notifies.at(-1)?.msg ?? "";
    assert(commandReport.includes("Pi version: 9.8.7"), `/pi-rukas-version works in ${mode} mode`);
    assert(
      commandReport.includes(getBuildInfo().installRoot),
      `${mode} report names the install root`,
    );
    assert(
      commandReport.includes(getBuildInfo().commit ?? "unknown"),
      `${mode} report uses the recorded commit`,
    );
  }

  process.env.PI_ENSEMBLE_SUBAGENT_MODE = "1";
  const subagent = makePi();
  registerBuildInfo(subagent.pi);
  assert(
    subagent.commands.size === 0 && subagent.events.size === 0,
    "subagents register no build-info UI",
  );
} finally {
  const restoreEnv = (name: string, value: string | undefined): void => {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  };
  restoreEnv("PI_ENSEMBLE_PI_BIN", oldPin);
  restoreEnv("PI_ENSEMBLE_SUBAGENT_MODE", oldSubagent);
  restoreEnv("PI_ENSEMBLE_SANDBOX_MODE", oldSandbox);
  _resetPiVersionProbe();
  rmSync(fixture, { recursive: true, force: true });
}

process.exit(exit);
