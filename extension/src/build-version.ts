/**
 * Build identity for interactive sessions.
 *
 * The headless build resolver remains the single source of version and commit
 * truth. This module only formats that answer for notifications and commands.
 */

import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { INSTALL_ROOT, readBuildCommit, readBuildVersion } from "./headless/build.ts";
import { probePiVersion } from "./pi-version-probe.ts";

export interface BuildVersionReportData {
  version: string;
  commit: string | null;
  installRoot: string;
  piVersion: string | null;
}

/** The one-line identity shared by startup and `/ensemble-debug`. */
export function formatBuildVersionLine(version: string, commit: string | null): string {
  return `pi-rukas v${version} · ${commit ? commit.slice(0, 7) : "commit unknown"}`;
}

/** A pasteable report; missing values stay explicitly unknown. */
export function formatBuildVersionReport(data: BuildVersionReportData): string {
  return [
    formatBuildVersionLine(data.version, data.commit),
    `version: ${data.version}`,
    `commit: ${data.commit ? data.commit : "commit unknown"}`,
    `install root: ${data.installRoot}`,
    `pi version: ${data.piVersion ?? "unknown"}`,
  ].join("\n");
}

function readVersion(root: string): string {
  return readBuildVersion(path.join(root, "extension", "package.json"));
}

/** Resolve and format the current build, optionally from a test install root. */
export function buildVersionLine(root: string = INSTALL_ROOT): string {
  return formatBuildVersionLine(readVersion(root), readBuildCommit(root));
}

/** Resolve the current build and the Pi binary running this extension. */
export async function buildVersionReport(root: string = INSTALL_ROOT): Promise<string> {
  const probe = await probePiVersion();
  return formatBuildVersionReport({
    version: readVersion(root),
    commit: readBuildCommit(root),
    installRoot: root,
    piVersion: probe.version,
  });
}

/**
 * Register the parent-only version surfaces. `index.ts` calls the command
 * registration after its subagent-mode early return, so neither this command
 * nor the startup notice is installed in a subagent.
 */
export function registerBuildVersion(pi: ExtensionAPI): void {
  if (process.env.PI_ENSEMBLE_SUBAGENT_MODE === "1") return;
  let startupShown = false;

  pi.registerCommand("pi-rukas-version", {
    description: "Show the pi-rukas build and running Pi version",
    handler: async (_args, ctx) => {
      ctx.ui.notify(await buildVersionReport(), "info");
    },
  });

  pi.on("session_start", (_event, ctx) => {
    if (startupShown) return;
    startupShown = true;
    ctx.ui.notify(buildVersionLine(), "info");
  });
}
