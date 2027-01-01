#!/usr/bin/env bun
/** The child-only Claude Code authentication guard (#2061). */

import { readFileSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { claudeAuthVerdictOf, isClaudeAuthCommand } from "../src/bash-claude-auth.ts";
import childGuards from "../src/child-guards.ts";
import { CLAUDE_AUTH_REASON, registerClaudeAuthGuard } from "../src/claude-auth-guard.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { bashCommandOf } from "../src/memory-write-guard.ts";
import { registerSubagentGuard } from "../src/permission-subagent-guard.ts";
import { SUBAGENT_ROLE_NAMES } from "../src/roles.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";
import { dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

const ENV = {
  PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: undefined,
  PI_ENSEMBLE_ROLE: "developer",
  PI_ENSEMBLE_SUBAGENT_MODE: undefined,
  PI_ENSEMBLE_TRUST_MODE: undefined,
  PI_ENSEMBLE_SANDBOX_MODE: undefined,
  PI_ENSEMBLE_STRICT_PERMISSIONS: undefined,
  PI_ENSEMBLE_PERM_SOCKET: undefined,
  PI_ENSEMBLE_WRITE_ROOT: undefined,
  PI_ENSEMBLE_WRITE_REPO: undefined,
  PI_ENSEMBLE_WRITE_SCRATCH: undefined,
  PI_ENSEMBLE_WRITE_FENCE: undefined,
  PI_ENSEMBLE_CHILD_TMP: undefined,
  PI_ENSEMBLE_FORGE_READ_SOCKET: undefined,
  PI_ENSEMBLE_FORGE_READ_SECRET: undefined,
  PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
  PI_ENSEMBLE_PUBLIC_HYGIENE: undefined,
  PI_ENSEMBLE_PUBLIC_DENYLIST: undefined,
} as const;

type Handler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;
type Refusal = { block?: boolean; reason?: string };

function fakeGuardPi() {
  const handlers: Handler[] = [];
  const pi = {
    on(name: string, fn: Handler) {
      if (name === "tool_call") handlers.push(fn);
    },
  } as unknown as ExtensionAPI;
  return { pi, handlers };
}

async function runGuard(
  handlers: Handler[],
  toolName: string,
  input: unknown,
): Promise<Refusal | undefined> {
  for (const handler of handlers) {
    const result = (await handler({ toolName, input }, {})) as Refusal | undefined;
    if (result?.block) return result;
  }
  return undefined;
}

// ── 1. Refused shapes: direct calls, wrappers, active substitutions and chains.
const refused: Array<[string, string]> = [
  ["login", "claude auth login"],
  ["logout", "claude auth logout"],
  ["path-qualified", "/usr/local/bin/claude auth logout"],
  ["env assignment", "FOO=1 claude auth logout"],
  ["env wrapper", "env -i claude auth login"],
  ["timeout", "timeout 5 claude auth logout"],
  ["sudo", "sudo -u root claude auth login"],
  ["nohup", "nohup claude auth logout"],
  ["bash -c", `bash -c "claude auth logout"`],
  ["sh -lc", `sh -lc 'claude auth login'`],
  ["eval", `eval "claude auth logout"`],
  ["command substitution", "echo $(claude auth logout)"],
  ["backticks", "echo `claude auth login`"],
  ["substitution in double quotes", 'echo "$(claude auth logout)"'],
  ["semicolon chain", "echo ok; claude auth logout"],
  ["and chain", "true && claude auth login"],
  ["subshell", "(claude auth logout)"],
  ["brace group", "{ claude auth login; }"],
  ["env split payload", "env -S 'claude auth logout'"],
  ["env long split payload", "env --split-string='claude auth logout'"],
  ["env split attached", `env -S"claude auth login"`],
  ["env unset before split", `env --unset HOME -S 'claude "auth" "logout"'`],
  ["coproc", "coproc claude auth logout"],
  ["coproc named", "coproc NAME claude auth login"],
  ["coproc nested", `bash -c 'coproc claude auth logout'`],
  ["auth option terminator", "claude auth -- logout --help"],
  ["timeout option", "timeout -s KILL 5 claude auth login"],
  ["xargs wrapper", "xargs claude auth logout"],
  ["nice wrapper", "nice -n 5 claude auth login"],
  ["stdbuf wrapper", "stdbuf -oL claude auth logout"],
  ["setsid wrapper", "setsid claude auth login"],
  ["doas wrapper", "doas -u root claude auth logout"],
  ["caffeinate wrapper", "caffeinate -dimsu claude auth login"],
  ["gtimeout wrapper", "gtimeout 5 claude auth logout"],
  ["redirect prefix", ">out claude auth login"],
  ["for loop", "for x in a; do claude auth logout; done"],
  ["watch payload", "watch 'claude auth login'"],
  ["find exec", "find . -exec claude auth logout {} \\;"],
  ["shell body with stdin redirect", `bash -c "claude auth logout" < input`],
  ["unreadable variable verb", "V=logout; claude auth $V"],
  ["unreadable brace verb", "claude auth {login,logout}"],
  ["unreadable glob verb", "claude auth log*"],
  ["unreadable substitution verb", "claude auth $(printf logout)"],
  ["unknown verb", "claude auth frobnicate"],
  ["quoted words", `claude "auth" "logout"`],
  ["sudo long option", "sudo --user root claude auth logout"],
  ["sudo close-from", "sudo --close-from 3 claude auth logout"],
  ["sudo chroot", "sudo --chroot / claude auth logout"],
  ["sudo short root", "sudo -R / claude auth logout"],
  ["sudo command timeout", "sudo -T 5 claude auth logout"],
  ["sudo host", "sudo -h host claude auth logout"],
  ["sudo env split", `sudo --user root env -S 'claude auth logout'`],
  ["timeout long option", "timeout --signal KILL 5 claude auth login"],
  ["env long option", "env --unset HOME claude auth logout"],
  ["env argv0", "env -a foo claude auth logout"],
  ["nice long option", "nice --adjustment 10 claude auth login"],
  ["stdbuf long option", "stdbuf --output L claude auth logout"],
  ["watch long option", "watch --interval 5 'claude auth login'"],
  ["watch optional value", "watch -q 'claude auth logout'"],
  ["watch long optional value", "watch --equexit 'claude auth login'"],
  ["watch optional then interval", "watch -q -n 5 'claude auth logout'"],
  ["xargs optional replacement", "xargs -i 'claude auth logout'"],
  ["xargs plain optional replacement", "xargs -i q claude auth logout"],
  ["xargs long option", "xargs --max-args 1 claude auth logout"],
  ["busybox wrapper", "busybox claude auth logout"],
  ["strace wrapper", "strace -f claude auth logout"],
  ["busybox option value", "busybox --config /tmp/x claude auth logout"],
  ["dynamic bash body", `CMD='claude auth logout'; bash -c "$CMD"`],
  ["substitution in nested body", `bash -c "claude auth $(echo logout)"`],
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
  ["heredoc substitution", "cat <<EOF\n$(claude auth logout)\nEOF"],
  ["backtick substitution in verb", "claude auth `echo logout`"],
  ["substitution before auth", "claude $(echo auth) logout"],
  ["substitution as command", "$(echo claude) auth logout"],
  ["xargs plain replacement", "printf 'x\\n' | xargs -I q claude auth logout"],
  ["script body", 'script -qc "claude auth logout" /dev/null'],
  ["dynamic auth and verb", "claude $AUTH $VERB"],
  ["dynamic global verb", "claude $VERB"],
  ["dynamic command and verb", "$(echo claude) $VERB"],
  ["ANSI-C verb", "claude auth $'logout'"],
  ["shell body after option terminator", `bash -c -- 'claude auth logout'`],
  ["parallel direct", "parallel claude auth logout"],
  ["parallel joblog", "parallel --joblog out claude auth logout"],
  ["parallel workdir", "parallel --workdir . claude auth login"],
  ["parallel timeout", "parallel --timeout 5 claude auth logout"],
  ["parallel unknown option", "parallel --unknown-value claude auth logout"],
  ["su command", "su -c 'claude auth logout'"],
  ["su user command", "su root -c 'claude auth login'"],
  ["runuser command", "runuser -u root -c 'claude auth logout'"],
  ["runuser direct", "runuser -u root claude auth login"],
  ["runuser direct after user", "runuser root claude auth logout"],
  ["session command", "su --session-command 'claude auth logout'"],
  ["piped output duplication", "echo 'claude auth logout' | bash >&1"],
  ["piped input duplication", "echo 'claude auth logout' | bash <&0"],
  ["heredoc input duplication", "bash <&0 <<'EOF'\nclaude auth logout\nEOF"],
  ["parameter expansion body", `bash -c '\${x:-claude auth logout}'`],
  ["assigned shell body", `bash -c 'x="claude auth logout"; bash -c "$x"'`],
  ["assigned eval body", `bash -c 'x="claude auth logout"; eval "$x"'`],
  ["assigned command", `bash -c 'x="claude auth logout"; $x'`],
  ["assigned top-level command", `x='claude auth logout'; $x`],
  ["unterminated quote", "bash -c 'claude auth logout"],
  ["unterminated double quote", 'claude auth logout "foo'],
  ["two auth verbs", "claude auth status && claude auth logout"],
  ["second auth verb", "claude auth login; claude auth status"],
  ["brace-expanded command", "{claude,echo} auth logout"],
  ["case substitution", "echo $(case x in x) claude auth logout;; esac)"],
  ["case fallthrough substitution", "echo $(case x in x) echo ok;& y) claude auth logout;; esac)"],
  ["global options", "claude --name auth --verbose auth logout"],
  ["xargs shell input", "printf 'claude auth logout\\n' | xargs -I{} sh -c '{}'"],
  ["xargs custom shell input", "printf 'claude auth logout\\n' | xargs -I q sh -c 'q'"],
  ["nested backticks", "echo `echo \\`claude auth logout\\``"],
];
for (const [name, command] of refused) {
  assert(isClaudeAuthCommand(command), `refused: ${name} (${command})`);
}

// ── 2. Allowed shapes: reads, prose and commands that merely mention auth.
const allowed: Array<[string, string]> = [
  ["status", "claude auth status"],
  ["status with an option", "claude auth status --json"],
  ["global option value", "claude --name auth --verbose"],
  ["global options status", "claude --name auth --verbose auth status"],
  ["version", "claude --version"],
  ["bare claude", "claude"],
  ["auth help", "claude auth --help"],
  ["echo prose", 'echo "claude auth logout"'],
  ["echo unquoted prose", "echo claude auth logout"],
  ["watch optional value prose", "watch -q 'echo hi'"],
  ["single-quoted prose", "echo 'claude auth login'"],
  ["grep prose", 'grep "claude auth logout" file'],
  ["gh issue body", `gh issue create --body 'do not run claude auth logout'`],
  ["gh PR body", `gh pr comment 4 --body 'claude auth login is refused'`],
  ["commit message", `git commit -m 'do not run claude auth logout'`],
  ["unrelated", "npm run typecheck"],
  ["empty", ""],
  ["shell prose", `bash -c 'echo "claude auth logout"'`],
  ["shell grep", `bash -c 'grep "claude auth logout" file'`],
  ["attached stdout redirect", "claude auth status >/dev/null"],
  ["shell body attached stdout redirect", `bash -c 'claude auth status'>/dev/null`],
  ["shell body separate stdin redirect", `bash -c 'claude auth status' < input`],
  ["status with benign substitution", "claude auth status $(printf ok)"],
  ["single-quoted substitution", "echo '$(claude auth logout)'"],
  ["literal escaped backticks in dollar substitution", "echo $(echo \\`claude auth logout\\`)"],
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
  ["here-string data", "cat <<< 'claude auth logout'"],
  ["bash stdin data", "bash -c 'echo hi' </dev/null"],
  ["parallel prose", "parallel echo 'claude auth logout'"],
  ["parallel boolean option prose", "parallel --will-cite echo 'claude auth logout'"],
  ["closed stdin", "bash <&-"],
  ["brace placeholder pipeline", "echo '{}' | bash"],
  ["benign xargs shell input", "printf 'echo ok\\n' | xargs -I{} sh -c '{}'"],
  ["xargs shell prose", "printf 'claude auth logout\\n' | xargs -I{} sh -c 'echo {}'"],
  ["xargs without replacement", "printf 'claude auth logout\\n' | xargs sh -c '{}'"],
  ["brace prose", "echo '{claude auth logout}'"],
  ["busybox prose", "busybox echo 'claude auth logout'"],
];
for (const [name, command] of allowed) {
  assert(!isClaudeAuthCommand(command), `allowed: ${name} (${command})`);
}

// ── 3. Verdict labels and non-string input handling.
assert(
  JSON.stringify(claudeAuthVerdictOf("claude auth login")) === '{"kind":"verb","verb":"login"}',
  "login has a verb verdict",
);
assert(
  JSON.stringify(claudeAuthVerdictOf("claude auth log*")) === '{"kind":"unresolved"}',
  "an unreadable verb has an unresolved verdict",
);
assert(claudeAuthVerdictOf("claude auth status") === undefined, "status has no verdict");
assert(bashCommandOf({ command: 5 }) === "", "a numeric command reads as empty");
assert(bashCommandOf({ command: ["claude"] }) === "", "an array command reads as empty");
assert(bashCommandOf(undefined) === "", "a missing input reads as empty");

// Deep nesting is bounded, and an unreadable body fails closed rather than
// becoming a route around the auth guard.
{
  const nest = (inner: string, count: number): string => {
    let command = inner;
    for (let i = 0; i < count; i++) command = `find . -exec ${command} {} \\;`;
    return command;
  };
  for (const count of [1, 3, 4, 12, 100]) {
    const started = Date.now();
    assert(isClaudeAuthCommand(nest("claude auth logout", count)), `deep refusal at ${count}`);
    assert(Date.now() - started < 5_000, `deep refusal terminates at ${count}`);
  }
  for (const count of [12, 100]) {
    const benign = nest("echo ok", count);
    const started = Date.now();
    assert(!isClaudeAuthCommand(benign), `deep benign nesting stays allowed at ${count}`);
    assert(Date.now() - started < 5_000, `deep benign nesting terminates at ${count}`);
  }
}

// ── 4. The registered hook: refusal, allowed calls and fail-closed input faults.
await withEnv(ENV, async () => {
  const { pi, handlers } = fakeGuardPi();
  registerClaudeAuthGuard(pi);
  assert(handlers.length === 1, "the guard registers one tool_call hook");
  const blocked = await runGuard(handlers, "bash", {
    command: "claude auth logout --token s3cr3t",
  });
  assert(blocked?.block === true, "the hook refuses logout");
  assert(
    typeof blocked?.reason === "string" && /operator/i.test(blocked.reason),
    "the refusal names the operator remedy",
  );
  assert(
    !blocked?.reason?.includes("s3cr3t") &&
      !blocked?.reason?.includes("claude auth") &&
      blocked.reason === CLAUDE_AUTH_REASON,
    "the refusal does not echo the command text",
  );
  assert(
    (await runGuard(handlers, "bash", { command: "claude auth status" })) === undefined,
    "the hook allows status",
  );
  assert(
    (await runGuard(handlers, "read", { command: "claude auth logout" })) === undefined,
    "a non-bash tool is untouched",
  );
  assert(
    (await runGuard(handlers, "bash", { command: 5 })) === undefined,
    "a non-string command is not blocked",
  );
  const hookRefused = refused.filter(([name]) =>
    [
      "bash -c",
      "env wrapper",
      "timeout",
      "sudo",
      "command substitution",
      "semicolon chain",
      "and chain",
    ].includes(name),
  );
  assert(hookRefused.length === 7, "the hook matrix covers every required wrapper");
  for (const [name, command] of hookRefused) {
    assert(
      (await runGuard(handlers, "bash", { command }))?.block === true,
      `the hook refuses the wrapped form: ${name}`,
    );
  }
  const hookAllowed = allowed.filter(([name]) =>
    ["status", "version", "grep prose", "gh issue body", "gh PR body"].includes(name),
  );
  assert(hookAllowed.length === 5, "the hook matrix covers every required allowed form");
  for (const [name, command] of hookAllowed) {
    assert(
      (await runGuard(handlers, "bash", { command })) === undefined,
      `the hook allows the prose/read form: ${name}`,
    );
  }
  const throwing = await runGuard(handlers, "bash", {
    get command(): string {
      throw new Error("private input detail");
    },
  });
  assert(throwing?.block === true, "an unreadable input is refused");
  assert(
    throwing?.reason === CLAUDE_AUTH_REASON && !throwing.reason.includes("private input detail"),
    "the unreadable refusal is named without echoing the error",
  );
});

// ── 5. Every child role, in trust, sandbox and strict registration paths.
for (const mode of ["trust", "sandbox", "strict"] as const) {
  for (const role of SUBAGENT_ROLE_NAMES) {
    await withEnv(
      {
        ...ENV,
        PI_ENSEMBLE_ROLE: role,
        PI_ENSEMBLE_SUBAGENT_MODE: mode === "strict" ? "1" : undefined,
        PI_ENSEMBLE_TRUST_MODE: mode === "trust" ? "1" : undefined,
        PI_ENSEMBLE_SANDBOX_MODE: mode === "sandbox" ? "1" : undefined,
        PI_ENSEMBLE_STRICT_PERMISSIONS: mode === "strict" ? "1" : undefined,
      },
      async () => {
        const fake = makeFakePi();
        if (mode === "strict") registerSubagentGuard(fake as unknown as ExtensionAPI);
        else childGuards(fake as unknown as ExtensionAPI);
        for (const command of ["claude auth login", "claude auth logout"]) {
          const result = (await dispatch(fake, "bash", command)) as Refusal | undefined;
          assert(
            result?.block === true && /operator/i.test(result.reason ?? ""),
            `${mode}/${role}: the shared child guard refuses ${command}`,
          );
        }
      },
    );
  }
}

// ── 5b. Trust and sandbox can both be stamped on one companion-only child.
await withEnv({ ...ENV, PI_ENSEMBLE_TRUST_MODE: "1", PI_ENSEMBLE_SANDBOX_MODE: "1" }, async () => {
  const fake = makeFakePi();
  childGuards(fake as unknown as ExtensionAPI);
  const result = (await dispatch(fake, "bash", "claude auth login")) as Refusal | undefined;
  assert(
    result?.block === true && /operator/i.test(result.reason ?? ""),
    "the companion refuses auth login with trust and sandbox both set",
  );
});

// ── 6. The exact opt-out value registers no hook and removes only this guard.
await withEnv(ENV, async () => {
  const { pi, handlers } = fakeGuardPi();
  registerClaudeAuthGuard(pi);
  assert(handlers.length === 1, "the guard is armed with the variable unset");
});
for (const value of ["0", "true", ""]) {
  await withEnv({ ...ENV, PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: value }, async () => {
    const { pi, handlers } = fakeGuardPi();
    registerClaudeAuthGuard(pi);
    assert(
      handlers.length === 1,
      `only exact 1 disables the guard (value ${JSON.stringify(value)})`,
    );
  });
}
await withEnv({ ...ENV, PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: "1" }, async () => {
  const { pi, handlers } = fakeGuardPi();
  registerClaudeAuthGuard(pi);
  assert(handlers.length === 0, "PI_ENSEMBLE_ALLOW_CLAUDE_AUTH=1 registers no hook");
  const companion = makeFakePi();
  childGuards(companion as unknown as ExtensionAPI);
  const result = await dispatch(companion, "bash", "claude auth logout");
  assert(result === undefined, "the opt-out removes the auth refusal from the companion");
});

// ── 7. The trace carries a label, never the command or its arguments.
await withEnv(ENV, async () => {
  const { pi, handlers } = fakeGuardPi();
  registerClaudeAuthGuard(pi);
  const real = process.stderr.write.bind(process.stderr);
  const lines: string[] = [];
  process.stderr.write = ((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    await runGuard(handlers, "bash", {
      command: "claude auth logout --token s3cr3t",
    });
  } finally {
    process.stderr.write = real;
  }
  const logged = lines.join("");
  assert(logged.includes("claude-auth-guard") && logged.includes("WARN"), "the refusal is traced");
  assert(logged.includes("logout"), "the trace carries the fixed verb label");
  assert(
    !logged.includes("s3cr3t") && !logged.includes("claude auth logout"),
    "the trace never echoes command text",
  );
});

// ── 8. The input inventory and operator documentation carry the hatch.
{
  const entry = HEADLESS_INPUTS.find((item) => item.name === "PI_ENSEMBLE_ALLOW_CLAUDE_AUTH");
  assert(entry?.type === "boolean" && entry.default === false, "HEADLESS_INPUTS lists the hatch");
  const docs = readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "docs", "configuration.md"),
    "utf8",
  );
  assert(docs.includes("PI_ENSEMBLE_ALLOW_CLAUDE_AUTH"), "configuration.md documents the hatch");
  const src = path.resolve(import.meta.dirname, "..", "src");
  const shared = readFileSync(path.join(src, "subagent-guard-guards.ts"), "utf8");
  assert(
    (shared.match(/registerClaudeAuthGuard\(pi\)/g) ?? []).length === 1,
    "the shared child block registers the guard exactly once",
  );
  for (const file of ["parent-guards.ts", "permission-guard.ts", "child-guards.ts"]) {
    assert(
      !readFileSync(path.join(src, file), "utf8").includes("registerClaudeAuthGuard"),
      `${file} does not register the child-only guard directly`,
    );
  }
}

console.log(`\nexit ${exit}`);
process.exit(exit);
