/** Sentinel files and result objects for the operator-config key-record suite. */

import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withOperatorConfigGuard } from "../../src/spawn-operator-config.ts";
import type { DispatchResult } from "../../src/types.ts";
import { withEnv } from "./env-scope.ts";

export type Sentinel = {
  root: string;
  home: string;
  env: Record<string, string>;
  paths: {
    gitHome: string;
    git: string;
    ghConfig: string;
    ghHosts: string;
    glab: string;
  };
};

export const YAML_BEFORE = `host:
  gitlab.com:
    token: operator-token
    last_seen_version: one
`;
export const YAML_VALUE_ONLY = `host:
  gitlab.com:
    token: replacement-token
    last_seen_version: two
`;
export const YAML_CHANGED = `host:
  gitlab.com:
    token: operator-token
    last_seen_version: one
    added_key: added-value
`;

export function makeResult(ok = true): DispatchResult {
  return {
    role: "developer",
    ok,
    loopOutcome: ok ? "approved" : "infra-failure",
    text: "child result",
    toolUses: [],
    ms: 0,
    exitCode: ok ? 0 : 1,
  };
}

export function sentinel(tag: string): Sentinel {
  const root = mkdtempSync(path.join(tmpdir(), `opcfg-keyrecord-${tag}-`));
  const home = path.join(root, "home");
  const config = path.join(home, ".config");
  const git = path.join(config, "git");
  const gh = path.join(config, "gh");
  const glab = path.join(config, "glab-cli");
  for (const dir of [home, git, gh, glab]) mkdirSync(dir, { recursive: true });
  const paths = {
    gitHome: path.join(home, ".gitconfig"),
    git: path.join(git, "config"),
    ghConfig: path.join(gh, "config.yml"),
    ghHosts: path.join(gh, "hosts.yml"),
    glab: path.join(glab, "config.yml"),
  };
  writeFileSync(paths.gitHome, "[user]\n\tname = Operator\n");
  writeFileSync(paths.git, "[core]\n\teditor = vim\n");
  writeFileSync(paths.ghConfig, "github.com:\n  user: operator\n");
  writeFileSync(paths.ghHosts, "github.com:\n  oauth_token: operator-token\n");
  writeFileSync(paths.glab, YAML_BEFORE);
  return {
    root,
    home,
    env: {
      HOME: home,
      XDG_CONFIG_HOME: config,
      GH_CONFIG_DIR: gh,
      GLAB_CONFIG_DIR: glab,
      TMPDIR: root,
    },
    paths,
  };
}

export function cleanup(s: Sentinel): void {
  rmSync(s.root, { recursive: true, force: true });
}

export async function guarded(
  s: Sentinel,
  role: string,
  result: DispatchResult,
  mutate: () => void,
  throwError = false,
): Promise<{ result: DispatchResult; lines: string[]; warns: string[] }> {
  const warns: string[] = [];
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    const text = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
    if (text.includes("operator-config")) warns.push(text.trim());
    return write(chunk as string | Uint8Array);
  }) as typeof process.stderr.write;
  let returned: DispatchResult | undefined;
  try {
    await withEnv(s.env, async () => {
      returned = await withOperatorConfigGuard(role, async () => {
        mutate();
        if (throwError) throw new Error("expected child failure");
        return result;
      });
    });
  } catch (err) {
    if (!throwError || !(err instanceof Error) || err.message !== "expected child failure") throw err;
  } finally {
    process.stderr.write = write;
  }
  return { result: returned ?? result, lines: returned?.operatorConfig ?? [], warns };
}

export function write(s: Sentinel, target: string, text: string): void {
  writeFileSync(target, text);
}
