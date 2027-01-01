#!/usr/bin/env bun
/**
 * claude-auth-guard (#2061) — a child must not sign the operator's Claude Code
 * session in or out. The pure predicate is tested separately from the Pi hook;
 * the loaded-child cases exercise both child entry points in every mode.
 */

import { readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import childGuards from "../src/child-guards.ts";
import { claudeAuthVerdictOf, isClaudeAuthChange } from "../src/bash-claude-auth.ts";
import { CLAUDE_AUTH_REASON, registerClaudeAuthGuard } from "../src/claude-auth-guard.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { registerSubagentGuard } from "../src/permission-subagent-guard.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";
import { dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

const REFUSED: Array<[string, string]> = [
  ["login", "claude auth login"],
  ["logout", "claude auth logout"],
  ["quoted words", `claude "auth" "logout"`],
  ["env", "env -i claude auth logout"],
  ["env assignment", "FOO=1 claude auth login"],
  ["sudo", "sudo -u root claude auth logout"],
  ["sudo long option", "sudo --user root claude auth logout"],
  ["sudo long option with value", "sudo --close-from 3 claude auth logout"],
  ["timeout", "timeout -s KILL 5 claude auth login"],
  ["timeout long option", "timeout --signal KILL 5 claude auth login"],
  ["env long option", "env --unset HOME claude auth logout"],
  ["env argv0 with value", "env -a foo claude auth logout"],
  ["nice long option", "nice --adjustment 10 claude auth login"],
  ["stdbuf long option", "stdbuf --output L claude auth logout"],
  ["watch long option", "watch --interval 5 'claude auth login'"],
  ["xargs long option", "xargs --max-args 1 claude auth logout"],
  ["busybox wrapper", "busybox claude auth logout"],
  ["strace wrapper", "strace -f claude auth logout"],
  ["bash -c", `bash -c "claude auth logout"`],
  ["sh -lc", `sh -lc 'claude auth login'`],
  ["dynamic bash body", `CMD='claude auth logout'; bash -c "$CMD"`],
  ["substitution in nested body", `bash -c "claude auth $(echo logout)"`],
  ["eval", `eval 'claude auth logout'`],
  ["eval option terminator", `eval -- "claude auth logout"`],
  ["dynamic eval body", `CMD='claude auth logout'; eval "$CMD"`],
  ["dynamic env split", `CMD='claude auth logout'; env -S "$CMD"`],
  ["command substitution as command", "$(echo 'claude auth logout')"],
  ["dynamic bare substitution", "$(echo date)"],
  ["shell heredoc", "bash <<'EOF'\nclaude auth logout\nEOF"],
  ["attached bash body", "bash -c'claude auth logout'"],
  ["dynamic attached bash body", `CMD='claude auth logout'; bash -c"$CMD"`],
  ["env split shell heredoc", "env -S bash <<'EOF'\nclaude auth logout\nEOF"],
  ["shell here-string", "bash <<< 'claude auth login'"],
  ["piped shell", "echo 'claude auth logout' | bash"],
  ["printf piped shell", "printf 'claude auth login' | sh"],
  ["time option", "time -p claude auth logout"],
  ["exec name", "exec -a foo claude auth login"],
  ["command substitution", "echo $(claude auth logout)"],
  ["heredoc substitution", "cat <<EOF\n$(claude auth logout)\nEOF"],
  ["substitution in verb", "claude auth $(echo logout)"],
  ["backtick substitution in verb", "claude auth `echo logout`"],
  ["substitution before auth", "claude $(echo auth) logout"],
  ["substitution as command", "$(echo claude) auth logout"],
  ["backticks", "echo `claude auth login`"],
  ["substitution in quoted body", 'echo "$(claude auth logout)"'],
  ["&& chain", "true && claude auth logout"],
  ["; chain", "echo hi; claude auth login"],
  ["subshell", "(claude auth logout)"],
  ["brace group", "{ claude auth login; }"],
  ["path-qualified binary", "/usr/local/bin/claude auth logout"],
  ["env -S", "env -S 'claude auth logout'"],
  ["env split attached", `env -S"claude auth login"`],
  ["sudo long option with env split", `sudo --user root env -S 'claude auth logout'`],
  ["command wrapper", "command claude auth logout"],
  ["nohup wrapper", "nohup claude auth login"],
  ["xargs wrapper", "xargs claude auth logout"],
  ["xargs plain replacement", "printf 'x\\n' | xargs -I q claude auth logout"],
  ["nice wrapper", "nice -n 10 claude auth login"],
  ["stdbuf wrapper", "stdbuf -oL claude auth logout"],
  ["setsid wrapper", "setsid -w claude auth login"],
  ["doas wrapper", "doas -u root claude auth logout"],
  ["caffeinate wrapper", "caffeinate -dimsu claude auth login"],
  ["gtimeout wrapper", "gtimeout 5 claude auth logout"],
  ["watch payload", "watch 'claude auth login'"],
  ["script body", 'script -qc "claude auth logout" /dev/null'],
  ["for loop", "for x in 1 2; do claude auth logout; done"],
  ["redirect prefix", "2>/dev/null claude auth login"],
  ["find -exec", "find . -exec claude auth logout \\;"],
  ["variable verb", "claude auth $VERB"],
  ["dynamic auth and verb", "claude $AUTH $VERB"],
  ["dynamic global verb", "claude $VERB"],
  ["dynamic command and verb", "$(echo claude) $VERB"],
  ["brace verb", "claude auth {login,logout}"],
  ["glob verb", "claude auth log*"],
  ["ANSI-C verb", "claude auth $'logout'"],
];
for (const [name, command] of REFUSED) {
  assert(
    claudeAuthVerdictOf(command) !== undefined && isClaudeAuthChange(command),
    `refused: ${name} (${command})`,
  );
}

const ALLOWED: Array<[string, string]> = [
  ["status", "claude auth status"],
  ["version", "claude --version"],
  ["bare", "claude"],
  ["auth help", "claude auth --help"],
  ["grep prose", 'grep "claude auth logout" file'],
  ["issue body", 'gh issue create --body "refuse claude auth login"'],
  ["PR body", "gh pr comment 5 --body 'claude auth logout'"],
  ["echo prose", 'echo "claude auth logout"'],
  ["single-quoted prose", "echo 'claude auth login'"],
  ["single-quoted substitution", "echo '$(claude auth logout)'"],
  ["substitution in prose", 'echo "claude auth $(echo logout)"'],
  ["grep substitution prose", 'grep "claude auth $(echo logout)" file'],
  ["git grep prose", "git log --grep 'claude auth logout'"],
  ["rg prose", "rg -n 'claude auth logout' extension/"],
  ["find echo", "find . -exec echo {} \\;"],
  ["watch status", "watch -n 5 'claude auth status'"],
  ["shell comment", "# comment; claude auth logout"],
  ["quoted heredoc", "cat <<'EOF'\nclaude auth logout\nEOF"],
  ["unquoted heredoc literal", "cat <<EOF\nclaude auth logout\nEOF"],
  ["forge heredoc body", "gh issue create --body-file - <<'EOF'\nclaude auth logout\nEOF"],
  ["env split data heredoc", "env -S cat <<'EOF'\nclaude auth logout\nEOF"],
  ["here-string", "cat <<< 'claude auth logout'"],
  ["bash -c with stdin redirect", "bash -c 'echo hi' </dev/null"],
  ["empty", ""],
];
for (const [name, command] of ALLOWED) {
  assert(
    claudeAuthVerdictOf(command) === undefined && !isClaudeAuthChange(command),
    `allowed: ${name} (${command})`,
  );
}

// The predicate stays Pi-free so it can be reused without loading the extension.
{
  const source = readFileSync(new URL("../src/bash-claude-auth.ts", import.meta.url), "utf8");
  assert(!/@earendil-works/.test(source), "predicate imports no Pi package");
  assert(!/from "\.\/trace\.ts"/.test(source), "predicate imports no trace module");
}

type Handler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;

function directGuard() {
  const handlers: Handler[] = [];
  const fake = {
    on: (name: string, fn: Handler) => {
      if (name === "tool_call") handlers.push(fn);
    },
  } as unknown as ExtensionAPI;
  registerClaudeAuthGuard(fake);
  return handlers;
}

async function runHandlers(
  handlers: Handler[],
  command: unknown,
  toolName = "bash",
): Promise<{ block?: boolean; reason?: string } | undefined> {
  for (const handler of handlers) {
    const result = (await handler({ toolName, input: { command } }, {})) as
      | { block?: boolean; reason?: string }
      | undefined;
    if (result?.block) return result;
  }
  return undefined;
}

// The real hook refuses, names the operator remedy, and ignores non-bash input.
await withEnv({ PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: undefined }, async () => {
  const handlers = directGuard();
  assert(handlers.length === 1, "the guard registers one tool_call hook");
  const blocked = await runHandlers(handlers, "claude auth logout");
  assert(blocked?.block === true, "the hook refuses logout");
  assert(
    typeof blocked?.reason === "string" && /operator/.test(blocked.reason) && /terminal/.test(blocked.reason),
    "the refusal names the operator terminal remedy",
  );
  assert(
    (await runHandlers(handlers, "claude auth status")) === undefined,
    "the hook allows status",
  );
  assert(
    (await runHandlers(handlers, "claude auth logout", "read")) === undefined,
    "only bash tool calls are inspected",
  );
  assert(
    (await runHandlers(handlers, 5)) === undefined,
    "a non-string command reads as empty",
  );
  const throwingInput = {
    get command(): string {
      throw new Error("secret-value");
    },
  };
  let unreadable: { block?: boolean; reason?: string } | undefined;
  try {
    unreadable = (await handlers[0]?.({ toolName: "bash", input: throwingInput }, {})) as
      | { block?: boolean; reason?: string }
      | undefined;
  } catch {
    // The assertion below requires the hook itself to answer, not reject.
  }
  assert(
    unreadable?.block === true && !unreadable.reason?.includes("secret-value"),
    "an unreadable command gets a static refusal without error text",
  );
  assert(CLAUDE_AUTH_REASON.length > 0, "the refusal reason is exported for its contract");
});

// The exact opt-out registers no hook; every other value leaves it armed.
{
  const env = {
    PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: undefined,
    PI_ENSEMBLE_SUBAGENT_MODE: undefined,
    PI_ENSEMBLE_ROLE: undefined,
    PI_ENSEMBLE_TRUST_MODE: undefined,
    PI_ENSEMBLE_SANDBOX_MODE: undefined,
  } as const;
  await withEnv(env, async () => {
    assert(directGuard().length === 1, "opt-out baseline registers the guard");
  });
  await withEnv({ ...env, PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: "1" }, async () => {
    assert(directGuard().length === 0, "PI_ENSEMBLE_ALLOW_CLAUDE_AUTH=1 registers no hook");
  });
  for (const value of ["0", "true", ""]) {
    await withEnv({ ...env, PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: value }, async () => {
      assert(directGuard().length === 1, `opt-out value ${JSON.stringify(value)} leaves the guard armed`);
    });
  }
}

// The capabilities inventory carries the operator switch in its sorted list.
{
  const input = HEADLESS_INPUTS.find((entry) => entry.name === "PI_ENSEMBLE_ALLOW_CLAUDE_AUTH");
  assert(input?.type === "boolean" && input.default === false, "HEADLESS_INPUTS lists the opt-out flag");
  const names = HEADLESS_INPUTS.map((entry) => entry.name);
  const index = names.indexOf("PI_ENSEMBLE_ALLOW_CLAUDE_AUTH");
  assert(
    index >= 0 && names[index + 1] === "PI_ENSEMBLE_ALLOW_DESTRUCTIVE_GIT",
    "the new flag occupies its sorted ALLOW_* slot",
  );
}

// The companion is the sole registration site for a trust/sandbox child. The
// full subagent entry point is the strict/headless child's registration site.
const ENV_BASE = {
  PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: undefined,
  PI_ENSEMBLE_ROLE: undefined,
  PI_ENSEMBLE_SUBAGENT_MODE: undefined,
  PI_ENSEMBLE_TRUST_MODE: undefined,
  PI_ENSEMBLE_SANDBOX_MODE: undefined,
  PI_ENSEMBLE_STRICT_PERMISSIONS: undefined,
  PI_ENSEMBLE_WRITE_ROOT: undefined,
  PI_ENSEMBLE_WRITE_REPO: undefined,
  PI_ENSEMBLE_WRITE_SCRATCH: undefined,
  PI_ENSEMBLE_WRITE_FENCE: undefined,
  PI_ENSEMBLE_CHILD_TMP: undefined,
  PI_ENSEMBLE_FORGE_READ_SOCKET: undefined,
  PI_ENSEMBLE_FORGE_READ_SECRET: undefined,
  PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
  PI_ENSEMBLE_PUBLIC_HYGIENE: "0",
} as const;
const ROLES = [
  "developer",
  "ops",
  "explore",
  "adversarial-developer",
  "code-review-specialist",
  "project-manager",
];
const MODES = [
  {
    name: "trust",
    env: { PI_ENSEMBLE_TRUST_MODE: "1" },
    companion: true,
  },
  {
    name: "sandbox",
    env: { PI_ENSEMBLE_SANDBOX_MODE: "1" },
    companion: true,
  },
  {
    name: "strict",
    env: { PI_ENSEMBLE_SUBAGENT_MODE: "1", PI_ENSEMBLE_STRICT_PERMISSIONS: "1" },
    companion: false,
  },
] as const;

for (const mode of MODES) {
  for (const role of ROLES) {
    await withEnv({ ...ENV_BASE, ...mode.env, PI_ENSEMBLE_ROLE: role }, async () => {
      const fake = makeFakePi();
      if (mode.companion) {
        childGuards(fake as unknown as ExtensionAPI);
      } else {
        const strictFake = Object.assign(fake, {
          getActiveTools: () => [],
          setActiveTools: () => undefined,
        });
        registerSubagentGuard(strictFake as unknown as ExtensionAPI);
      }
      for (const command of ["claude auth logout", "claude auth login"]) {
        const result = (await dispatch(fake, "bash", command)) as
          | { block?: boolean; reason?: string }
          | undefined;
        assert(
          result?.block === true && /operator/.test(result.reason ?? "") && /terminal/.test(result.reason ?? ""),
          `${mode.name}/${role}: the loaded child refuses ${command}`,
        );
      }
    });
  }
}

// Opt-out removes only this guard from the loaded companion, not its siblings.
await withEnv(ENV_BASE, async () => {
  const armed = makeFakePi();
  childGuards(armed as unknown as ExtensionAPI);
  const baseline = armed.handlers.tool_call?.length ?? 0;
  assert(baseline > 0, "the loaded-child baseline has guard hooks");
  await withEnv({ PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: "1" }, async () => {
    const disabled = makeFakePi();
    childGuards(disabled as unknown as ExtensionAPI);
    assert(
      (disabled.handlers.tool_call?.length ?? 0) === baseline - 1,
      "the opt-out removes exactly one loaded hook",
    );
  });
});

// The shared block owns the one registration; the companion does not duplicate it.
{
  const shared = readFileSync(new URL("../src/subagent-guard-guards.ts", import.meta.url), "utf8");
  const companion = readFileSync(new URL("../src/child-guards.ts", import.meta.url), "utf8");
  assert(
    (shared.match(/registerClaudeAuthGuard\(pi\)/g) ?? []).length === 1,
    "the shared block registers the guard exactly once",
  );
  assert(!/registerClaudeAuthGuard\s*\(/.test(companion), "the companion does not register it directly");
}

// The warning and refusal carry labels, never the command or its secret arguments.
await withEnv({ PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: undefined }, async () => {
  const handlers = directGuard();
  const command = 'claude auth logout --token "secret-value"';
  const real = process.stderr.write.bind(process.stderr);
  const lines: string[] = [];
  process.stderr.write = ((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  let blocked: { block?: boolean; reason?: string } | undefined;
  try {
    blocked = await runHandlers(handlers, command);
  } finally {
    process.stderr.write = real;
  }
  const logged = lines.join("");
  assert(logged.includes("claude-auth-guard: BLOCKED") && logged.includes("logout"), "the trace names the verb label");
  assert(!logged.includes("secret-value") && !logged.includes(command), "the trace never echoes command text");
  assert(
    blocked?.reason !== undefined &&
      !blocked.reason.includes(command) &&
      !blocked.reason.includes("secret-value") &&
      !blocked.reason.includes("claude auth"),
    "the refusal never echoes command text",
  );
});

console.log(`\nexit ${exit}`);
process.exit(exit);
