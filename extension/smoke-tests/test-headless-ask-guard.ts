#!/usr/bin/env bun
/** Offline regressions for the explore-child boundary used by headless `ask`. */

import { stripForgeCredentials } from "../src/child-forge-env.ts";
import { buildChildArgs } from "../src/spawn-support.ts";
import { excludeToolsFor } from "../src/role-tools.ts";
import { makeAssert } from "./headless-verb-harness.ts";

const { assert, state } = makeAssert();

const excluded = excludeToolsFor("explore", "1.4.0") ?? "";
assert(
  excluded === "write*,edit*,multiedit*",
  "the explore role structurally excludes write, edit and multiedit",
);

const args = buildChildArgs(
  "explore",
  "/tmp/prompt.md",
  "/tmp/transcript.json",
  { provider: undefined, model: undefined, source: "default" },
  false,
  ["--no-skills"],
);
const csv = args[args.indexOf("--exclude-tools") + 1] ?? "";
assert(
  args.includes("--exclude-tools") &&
    ["write", "edit", "multiedit"].every((name) => csv.includes(name)),
  "the spawned ask child argv carries the structural write exclusions",
);
assert(
  !csv.includes("bash") && !csv.includes("codemode"),
  "ask retains the other explore tools instead of adding a new tool policy",
);
assert(args.includes("--no-skills"), "the ask child receives its headless spawn flags");

const childEnv: Record<string, string | undefined> = {
  GH_TOKEN: "secret",
  GITHUB_TOKEN: "secret",
  GLAB_TOKEN: "secret",
  GH_CONFIG_DIR: "/operator/config",
  GLAB_CONFIG_DIR: "/operator/config",
};
stripForgeCredentials(childEnv, "explore", "/session/forge-config");
assert(
  childEnv.GH_TOKEN === undefined &&
    childEnv.GITHUB_TOKEN === undefined &&
    childEnv.GLAB_TOKEN === undefined &&
    childEnv.GH_CONFIG_DIR === "/session/forge-config" &&
    childEnv.GLAB_CONFIG_DIR === "/session/forge-config",
  "the explore child cannot inherit forge write credentials",
);

process.exit(state.exit);
