/** Build identity for the interactive parent session. */

import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { INSTALL_ROOT, readBuildCommit, readBuildVersion } from "./headless/build.ts";
import { probePiVersion } from "./pi-version-probe.ts";

export interface BuildInfo {
  version: string;
  commit: string | null;
  installRoot: string;
}

/** Read the install's identity through the headless build resolver. */
export function readBuildInfo(installRoot: string = INSTALL_ROOT): BuildInfo {
  return {
    version: readBuildVersion(path.join(installRoot, "extension", "package.json")),
    commit: readBuildCommit(installRoot),
    installRoot,
  };
}

let cachedBuildInfo: BuildInfo | undefined;

/** Keep all interactive views on the identity captured for this process. */
export function getBuildInfo(): BuildInfo {
  if (!cachedBuildInfo) cachedBuildInfo = readBuildInfo();
  return cachedBuildInfo;
}

/** The one-line identity shared by startup and /ensemble-debug. */
export function formatBuildLine(build: Pick<BuildInfo, "version" | "commit">): string {
  const commit = build.commit ? build.commit.slice(0, 7) : "commit unknown";
  return `pi-rukas v${build.version} · ${commit}`;
}

/** A pasteable report for bug reports. */
export function formatBuildReport(build: BuildInfo, piVersion: string | null): string {
  return [
    formatBuildLine(build),
    `commit: ${build.commit || "unknown"}`,
    `install root: ${build.installRoot}`,
    `Pi version: ${piVersion ?? "unknown"}`,
  ].join("\n");
}

/** Register parent-only startup and version-report UI. */
export function registerBuildInfo(pi: ExtensionAPI): void {
  if (process.env.PI_ENSEMBLE_SUBAGENT_MODE === "1") return;

  let startupShown = false;
  pi.registerCommand("pi-rukas-version", {
    description: "Show pi-rukas build identity and the running Pi version",
    handler: async (_args, ctx) => {
      const piVersion = (await probePiVersion()).version;
      ctx.ui.notify(formatBuildReport(getBuildInfo(), piVersion), "info");
    },
  });
  pi.on("session_start", (_event, ctx) => {
    if (startupShown) return;
    startupShown = true;
    ctx.ui.notify(formatBuildLine(getBuildInfo()), "info");
  });
  pi.on("session_shutdown", (event) => {
    if (event.reason === "new" || event.reason === "resume" || event.reason === "fork") {
      startupShown = false;
    }
  });
}
