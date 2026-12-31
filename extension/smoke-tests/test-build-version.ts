#!/usr/bin/env bun
/** Offline coverage for the interactive build identity and its report. */

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  buildVersionLine,
  buildVersionReport,
  formatBuildVersionLine,
  formatBuildVersionReport,
  registerBuildVersion,
} from "../src/build-version.ts";
import { _resetPiVersionProbe } from "../src/pi-version-probe.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

assert(
  formatBuildVersionLine("3.2.0", SHA) === "pi-rukas v3.2.0 · 0123456",
  "version line includes the version and short SHA",
);
assert(
  formatBuildVersionLine("3.2.0", null) === "pi-rukas v3.2.0 · commit unknown",
  "version line says commit unknown when no commit is recorded",
);

const report = formatBuildVersionReport({
  version: "3.2.0",
  commit: SHA,
  installRoot: "/opt/pi-rukas",
  piVersion: "1.4.0",
});
assert(report.startsWith(formatBuildVersionLine("3.2.0", SHA)), "report leads with the startup line");
for (const needle of ["version: 3.2.0", `commit: ${SHA}`, "install root: /opt/pi-rukas", "pi version: 1.4.0"]) {
  assert(report.includes(needle), `report contains ${needle}`);
}
const unknownReport = formatBuildVersionReport({
  version: "3.2.0",
  commit: null,
  installRoot: "/opt/pi-rukas",
  piVersion: null,
});
assert(unknownReport.includes("commit: commit unknown"), "report does not invent a missing commit");
assert(unknownReport.includes("pi version: unknown"), "report does not invent a missing Pi version");

const root = mkdtempSync(path.join(tmpdir(), "pi-rukas-build-version-"));
const oldPiBin = process.env.PI_ENSEMBLE_PI_BIN;
try {
  mkdirSync(path.join(root, "extension"), { recursive: true });
  writeFileSync(path.join(root, "extension", "package.json"), '{"version":"9.8.7"}\n');
  execFileSync("git", ["init", "--quiet"], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["add", "extension/package.json"], { cwd: root, stdio: "ignore" });
  execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", "fixture"],
    { cwd: root, stdio: "ignore" },
  );
  const checkoutSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();

  mkdirSync(path.join(root, ".pi"), { recursive: true });
  writeFileSync(path.join(root, ".pi", "pi-rukas-commit"), `${SHA}\n`);
  assert(
    buildVersionLine(root) === "pi-rukas v9.8.7 · 0123456",
    "the baked marker takes precedence over checkout HEAD",
  );
  rmSync(path.join(root, ".pi", "pi-rukas-commit"));
  assert(
    buildVersionLine(root) === `pi-rukas v9.8.7 · ${checkoutSha.slice(0, 7)}`,
    "the install checkout HEAD is the fallback",
  );
  rmSync(path.join(root, ".git"), { recursive: true, force: true });
  assert(
    buildVersionLine(root) === "pi-rukas v9.8.7 · commit unknown",
    "an unrecorded checkout commit is reported as unknown",
  );

  const fakePi = path.join(root, "fake-pi");
  writeFileSync(fakePi, "#!/bin/sh\nprintf 'pi 9.9.9\\n'\n");
  chmodSync(fakePi, 0o755);
  process.env.PI_ENSEMBLE_PI_BIN = fakePi;
  _resetPiVersionProbe();
  const resolvedReport = await buildVersionReport(root);
  assert(resolvedReport.includes("pi version: 9.9.9"), "report includes the running Pi version");
  assert(resolvedReport.includes("commit: commit unknown"), "resolved report preserves an unknown commit");

  const handlers = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
  const sessionHandlers: Array<(event: unknown, ctx: unknown) => void> = [];
  const pi = {
    registerCommand: (name: string, definition: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
      handlers.set(name, definition.handler);
    },
    on: (event: string, handler: (event: unknown, ctx: unknown) => void) => {
      if (event === "session_start") sessionHandlers.push(handler);
    },
  } as unknown as ExtensionAPI;
  registerBuildVersion(pi);
  const notifications: string[] = [];
  const ctx = { ui: { notify: (message: string) => notifications.push(message) } };
  assert(handlers.has("pi-rukas-version"), "/pi-rukas-version is registered");
  assert(sessionHandlers.length === 1, "the startup hook is registered");
  sessionHandlers[0]?.({}, ctx);
  sessionHandlers[0]?.({}, ctx);
  assert(notifications.length === 1, "startup notification is shown once per session");
  assert(notifications[0]?.startsWith("pi-rukas v"), "startup notification has the version-line shape");
  await handlers.get("pi-rukas-version")?.("", ctx);
  assert(
    notifications.at(-1)?.includes("install root:") &&
      notifications.at(-1)?.includes("pi version: 9.9.9"),
    "the command prints the pasteable build report",
  );
} finally {
  if (oldPiBin === undefined) delete process.env.PI_ENSEMBLE_PI_BIN;
  else process.env.PI_ENSEMBLE_PI_BIN = oldPiBin;
  _resetPiVersionProbe();
  rmSync(root, { recursive: true, force: true });
}

{
  const fixture = mkdtempSync(path.join(tmpdir(), "pi-rukas-running-pi-"));
  const oldArgv1 = process.argv[1];
  const oldPath = process.env.PATH;
  const oldPiBin = process.env.PI_ENSEMBLE_PI_BIN;
  try {
    const realPi = path.join(
      fixture,
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "dist",
      "bundle",
      "cli.js",
    );
    mkdirSync(path.dirname(realPi), { recursive: true });
    writeFileSync(realPi, 'console.log("pi 9.9.9");\n');
    const piLink = path.join(fixture, "bin", "pi");
    mkdirSync(path.dirname(piLink), { recursive: true });
    symlinkSync(realPi, piLink);
    const fakeBin = path.join(fixture, "path-bin");
    mkdirSync(fakeBin);
    const fakePi = path.join(fakeBin, "pi");
    writeFileSync(fakePi, "#!/bin/sh\nprintf 'pi 0.0.1\\n'\n", { mode: 0o755 });
    process.argv[1] = piLink;
    process.env.PATH = `${fakeBin}:${oldPath ?? ""}`;
    delete process.env.PI_ENSEMBLE_PI_BIN;
    _resetPiVersionProbe();
    const resolvedReport = await buildVersionReport();
    assert(
      resolvedReport.includes("pi version: 9.9.9"),
      "the report uses the running Pi through a symlinked launcher, not PATH",
    );
  } finally {
    if (oldArgv1 === undefined) delete process.argv[1];
    else process.argv[1] = oldArgv1;
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    if (oldPiBin === undefined) delete process.env.PI_ENSEMBLE_PI_BIN;
    else process.env.PI_ENSEMBLE_PI_BIN = oldPiBin;
    _resetPiVersionProbe();
    rmSync(fixture, { recursive: true, force: true });
  }
}

{
  const previous = process.env.PI_ENSEMBLE_SUBAGENT_MODE;
  const commands: string[] = [];
  const sessionHandlers: unknown[] = [];
  const subagentPi = {
    registerCommand: (name: string) => commands.push(name),
    on: (event: string, handler: unknown) => {
      if (event === "session_start") sessionHandlers.push(handler);
    },
  } as unknown as ExtensionAPI;
  process.env.PI_ENSEMBLE_SUBAGENT_MODE = "1";
  try {
    registerBuildVersion(subagentPi);
    assert(!commands.includes("pi-rukas-version"), "subagents do not register the version command");
    assert(sessionHandlers.length === 0, "subagents do not register the startup notice");
  } finally {
    if (previous === undefined) delete process.env.PI_ENSEMBLE_SUBAGENT_MODE;
    else process.env.PI_ENSEMBLE_SUBAGENT_MODE = previous;
  }
}

console.log(`\nexit ${exit}`);
process.exit(exit);
