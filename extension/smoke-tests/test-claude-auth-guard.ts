#!/usr/bin/env bun
/** The child-only Claude Code authentication guard (#2061). */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { claudeAuthVerdictOf, isClaudeAuthCommand } from "../src/bash-claude-auth.ts";
import childGuards from "../src/child-guards.ts";
import { CLAUDE_AUTH_REASON, registerClaudeAuthGuard } from "../src/claude-auth-guard.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { registerSubagentGuard } from "../src/permission-subagent-guard.ts";
import { readRefusalLoopEntries, refusalLoopLogPath } from "../src/refusal-loop-log.ts";
import { ROLE_NAMES } from "../src/roles.ts";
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

// Direct calls and every wrapper named by the issue. The predicate only treats
// a command position as an invocation; prose and forge bodies are data.
const refused: Array<[string, string]> = [
  ["login", "claude auth login"],
  ["logout", "claude auth logout"],
  ["path-qualified", "/usr/local/bin/claude auth logout"],
  ["env assignment", "FOO=1 claude auth logout"],
  ["env wrapper", "env -i claude auth login"],
  ["timeout", "timeout 5 claude auth logout"],
  ["sudo", "sudo -u root claude auth login"],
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
  ["parallel command", "parallel claude auth logout"],
  ["find exec", "find . -exec claude auth logout {} \\;"],
  ["quoted words", `claude "auth" "logout"`],
  ["auth option terminator", "claude auth -- logout --help"],
  ["global options", "claude --name auth --verbose auth logout"],
  ["global variadic option", "claude --disallowed-tools foo -- auth logout"],
  ["global variadic directories", "claude --add-dir /tmp /var -- auth logout"],
  ["time option", "time -p claude auth logout"],
  ["time quoted payload", "time -p 'claude auth logout'"],
  ["external time", "/usr/bin/time -f %E claude auth logout"],
  ["sudo timeout", "sudo -T 5 claude auth logout"],
  ["xargs replacement", "printf 'x\\n' | xargs -I q claude auth logout"],
  ["xargs optional replacement", "xargs -i 'claude auth logout'"],
  ["xargs plain optional replacement", "xargs -i q claude auth logout"],
  ["parallel short jobs", "parallel -j2 claude auth logout"],
  ["parallel long jobs", "parallel --jobs 2 claude auth login"],
  ["parallel boolean option", "parallel --will-cite claude auth logout"],
  ["parallel terminator", "parallel -- 'claude auth logout'"],
  ["parallel quote option", "parallel -q 'claude auth logout'"],
  ["parallel payload and argument", "parallel 'claude auth logout' extra"],
  ["parallel here string", "parallel -j2 claude auth logout <<< x"],
  ["parallel joblog", "parallel --joblog out claude auth logout"],
  ["parallel workdir", "parallel --workdir . claude auth login"],
  ["parallel unknown option", "parallel --unknown-value claude auth logout"],
  ["watch interval", "watch --interval 5 'claude auth logout'"],
  ["nested shell stdin", "printf 'claude auth logout\\n' | bash -c sh"],
  ["nested source stdin", "printf 'claude auth logout\\n' | bash -c 'source /dev/stdin'"],
  ["eval pipeline stdin", "printf 'claude auth logout\\n' | eval 'bash'"],
  ["eval source pipeline stdin", "printf 'claude auth logout\\n' | eval 'source /dev/stdin'"],
  ["nested eval pipeline stdin", "printf 'claude auth logout\\n' | bash -c 'eval \"bash\"'"],
  ["eval heredoc stdin", "eval 'bash' <<'EOF'\nclaude auth logout\nEOF"],
  ["eval here-string stdin", "eval 'bash' <<< 'claude auth logout'"],
  ["nested shell file stdin", "bash -c sh < input"],
  ["case substitution", "echo $(case x in x) claude auth logout;; esac)"],
  ["nested backticks", "echo `echo \\`claude auth logout\\``"],
  ["piped shell", "echo 'claude auth logout' | bash"],
  ["xargs shell input", "printf 'claude auth logout\\n' | xargs -I{} sh -c '{}'"],
  ["xargs custom shell input", "printf 'claude auth logout\\n' | xargs -I q sh -c 'q'"],
];

const allowed: Array<[string, string]> = [
  ["status", "claude auth status"],
  ["status with an option", "claude auth status --json"],
  ["version", "claude --version"],
  ["bare claude", "claude"],
  ["auth help", "claude auth --help"],
  ["echo prose", 'echo "claude auth logout"'],
  ["echo unquoted prose", "echo claude auth logout"],
  ["wrapped echo prose", "env echo claude auth logout"],
  ["wrapped quoted echo prose", 'env echo "claude auth logout"'],
  ["wrapped grep prose", "env grep claude auth logout file"],
  ["watch echo prose", 'watch echo "claude auth logout"'],
  ["timeout echo prose", "timeout 5 echo claude auth login"],
  ["sudo echo prose", "sudo echo claude auth logout"],
  ["single-quoted prose", "echo 'claude auth login'"],
  ["grep prose", 'grep "claude auth logout" file'],
  ["gh issue body", `gh issue create --body 'do not run claude auth logout'`],
  ["gh PR body", `gh pr comment 4 --body 'claude auth login is refused'`],
  ["commit message", `git commit -m 'do not run claude auth logout'`],
  ["unrelated", "npm run typecheck"],
  ["empty", ""],
  ["shell prose", `bash -c 'echo "claude auth logout"'`],
  ["shell grep", `bash -c 'grep "claude auth logout" file'`],
  ["single-quoted substitution", "echo '$(claude auth logout)'"],
  ["substitution in prose", 'echo "claude auth $(echo logout)"'],
  ["git grep prose", "git log --grep 'claude auth logout'"],
  ["rg prose", "rg -n 'claude auth logout' extension/"],
  ["find echo", "find . -exec echo {} \\;"],
  ["watch status", "watch -n 5 'claude auth status'"],
  ["global options status", "claude --name auth --verbose auth status"],
  ["global variadic status", "claude --disallowed-tools foo -- auth status"],
  ["global variadic directories status", "claude --add-dir /tmp /var -- auth status"],
  ["global variadic consumes auth as a value", "claude --disallowed-tools foo auth logout"],
  ["time status", "time -p claude auth status"],
  ["time prose", "time echo 'claude auth logout'"],
  ["sudo timeout prose", "sudo -T 5 echo 'claude auth logout'"],
  ["xargs replacement prose", "xargs -I q echo 'claude auth logout'"],
  ["xargs optional replacement prose", "xargs -i q echo 'claude auth logout'"],
  ["parallel status", "parallel -j2 claude auth status"],
  ["parallel prose", "parallel echo 'claude auth logout'"],
  ["parallel boolean option prose", "parallel --will-cite echo 'claude auth logout'"],
  ["watch interval status", "watch --interval 5 'claude auth status'"],
  ["nested shell prose", "printf 'echo nested-shell-executed\\n' | bash -c sh"],
  ["nested shell does not read stdin", "printf 'claude auth logout\\n' | bash -c 'echo sh'"],
  ["nested source file", "printf 'claude auth logout\\n' | bash -c 'source file'"],
  ["eval does not read stdin", "printf 'claude auth logout\\n' | eval 'echo hi'"],
  ["eval source file does not read stdin", "printf 'claude auth logout\\n' | eval 'source file'"],
  ["eval shell body does not read stdin", "printf 'claude auth logout\\n' | eval 'bash -c \"echo hi\"'"],
  ["shell body stdin data", "bash -c 'echo hi' </dev/null"],
  ["literal escaped backticks in dollar substitution", "echo $(echo \\`claude auth logout\\`)"],
  ["brace placeholder pipeline", "echo '{}' | bash"],
  ["xargs shell prose", "printf 'claude auth logout\\n' | xargs -I{} sh -c 'echo {}'"],
  ["xargs without replacement", "printf 'claude auth logout\\n' | xargs sh -c '{}'"],
  ["shell comment", "# comment; claude auth logout"],
];

for (const [name, command] of refused) {
  assert(isClaudeAuthCommand(command), `refused: ${name} (${command})`);
}
for (const [name, command] of allowed) {
  assert(!isClaudeAuthCommand(command), `allowed: ${name} (${command})`);
}

assert(
  JSON.stringify(claudeAuthVerdictOf("claude auth login")) === '{"kind":"verb","verb":"login"}',
  "login has a verb verdict",
);
assert(
  JSON.stringify(claudeAuthVerdictOf("claude auth log*")) === '{"kind":"unresolved"}',
  "an unreadable verb has an unresolved verdict",
);
assert(claudeAuthVerdictOf("claude auth status") === undefined, "status has no verdict");

// The registered hook refuses the same shapes, allows reads/prose, and never
// repeats the child's command or its secrets in either outward-facing text.
await withEnv(ENV, async () => {
  const { pi, handlers } = fakeGuardPi();
  registerClaudeAuthGuard(pi);
  assert(handlers.length === 1, "the guard registers one tool_call hook");
  for (const [name, command] of refused) {
    const result = await runGuard(handlers, "bash", { command });
    assert(result?.block === true, `the hook refuses ${name}`);
  }
  for (const [name, command] of allowed) {
    assert(
      (await runGuard(handlers, "bash", { command })) === undefined,
      `the hook allows ${name}`,
    );
  }
  const blocked = await runGuard(handlers, "bash", {
    command: "claude auth logout --token s3cr3t",
  });
  assert(blocked?.block === true, "the hook refuses logout with arguments");
  assert(
    typeof blocked?.reason === "string" && /operator/i.test(blocked.reason),
    "the refusal names the operator remedy",
  );
  assert(
    blocked.reason === CLAUDE_AUTH_REASON &&
      !blocked.reason.includes("s3cr3t") &&
      !blocked.reason.includes("claude auth"),
    "the refusal does not echo the command text",
  );
  assert(
    (await runGuard(handlers, "read", { command: "claude auth logout" })) === undefined,
    "a non-bash tool is untouched",
  );
  assert(
    (await runGuard(handlers, "bash", { command: 5 })) === undefined,
    "a non-string command is not blocked",
  );
  const throwing = await runGuard(handlers, "bash", {
    get command(): string {
      throw new Error("private input detail");
    },
  });
  assert(
    throwing?.reason === CLAUDE_AUTH_REASON && !throwing.reason.includes("private input detail"),
    "an unreadable input gets the named refusal without the error text",
  );
});

// Every role and every child registration path is covered, including
// project-manager when it is dispatched as a child (the parent PM is out of
// scope) and the companion-only child with both trust and sandbox markers set.
for (const mode of ["trust", "sandbox", "strict"] as const) {
  for (const role of ROLE_NAMES) {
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
await withEnv({ ...ENV, PI_ENSEMBLE_TRUST_MODE: "1", PI_ENSEMBLE_SANDBOX_MODE: "1" }, async () => {
  const fake = makeFakePi();
  childGuards(fake as unknown as ExtensionAPI);
  const result = (await dispatch(fake, "bash", "claude auth login")) as Refusal | undefined;
  assert(
    result?.block === true && /operator/i.test(result.reason ?? ""),
    "the companion refuses auth login with trust and sandbox both set",
  );
});

// Only the exact opt-out value removes the hook. Pin a non-zero baseline in
// the same isolated environment so the zero-handler assertion cannot pass
// because the guard was never registered.
await withEnv({ ...ENV, PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: undefined }, async () => {
  const { pi, handlers } = fakeGuardPi();
  registerClaudeAuthGuard(pi);
  assert(handlers.length === 1, "the opt-out baseline registers one auth hook");
});
for (const value of ["0", "true", ""]) {
  await withEnv({ ...ENV, PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: value }, async () => {
    const { pi, handlers } = fakeGuardPi();
    registerClaudeAuthGuard(pi);
    assert(handlers.length === 1, `only exact 1 disables the guard (value ${JSON.stringify(value)})`);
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

// The trace carries a fixed label, never the command or its arguments.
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
    await runGuard(handlers, "bash", { command: "claude auth logout --token s3cr3t" });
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

// The refusal-loop channel keeps its count without publishing the command or
// any secret in it. The fixed label is the only command evidence stored.
await withEnv(
  {
    ...ENV,
    PI_ENSEMBLE_ROLE: "ops",
    PI_ENSEMBLE_CHILD_TMP: mkdtempSync(path.join(os.tmpdir(), "claude-auth-refusal-")),
    PI_ENSEMBLE_REFUSAL_LOOP_TMP: undefined,
    PI_ENSEMBLE_DISPATCH_CAPS: undefined,
    PI_ENSEMBLE_LOOP_DETECTOR: undefined,
    PI_ENSEMBLE_REFUSAL_LOOP: undefined,
  },
  async () => {
    const childTmp = process.env.PI_ENSEMBLE_CHILD_TMP!;
    const log = refusalLoopLogPath(childTmp, process.pid)!;
    try {
      const fake = makeFakePi();
      childGuards(fake as unknown as ExtensionAPI);
      const result = await dispatch(fake, "bash", "claude auth logout --token s3cr3t");
      assert((result as Refusal | undefined)?.block === true, "the auth refusal is returned");
      const entries = readRefusalLoopEntries(log);
      assert(entries.length === 1, "the auth refusal is counted once");
      assert(
        entries[0]?.command === "Claude Code authentication change",
        "the refusal-loop entry uses a fixed label",
      );
      const stored = readFileSync(log, "utf8");
      assert(
        !stored.includes("s3cr3t") && !stored.includes("claude auth logout"),
        "the refusal-loop log never stores command text",
      );
    } finally {
      rmSync(childTmp, { recursive: true, force: true });
    }
  },
);

// Inventory, documentation and the single shared registration site.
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
