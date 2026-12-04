#!/usr/bin/env bun
/**
 * #2797 — no child runs the headless driver from its own shell.
 *
 * Observed 2026-12-03: a developer child ran the headless work driver for an
 * issue number from its own bash, believing an environment variable would make
 * the run safe (no such variable exists). The run completed a cycle in the main
 * worktree and posted a real handoff comment on a PUBLIC issue. Nothing in the
 * shared mode-independent child guard block refused it, and the PM prompt was
 * the only text that forbade it.
 *
 * Four layers are asserted, because each has failed independently before:
 *   A. the pure predicate (`headless-driver-command.ts`) — table, both
 *      directions: every refused spelling the issue names, and every pass
 *      shape (a read, a mention, prose naming the driver);
 *   B. the registered hook through a FAKE pi — the refusal names the open
 *      route for the verb it matched and quotes the matched span, the trace
 *      line carries a label and never a path the child typed, and the guard
 *      is ROLE AGNOSTIC (ops is judged exactly as a developer is);
 *   C. placement — the guard is in the shared block, which both child entry
 *      points reach ABOVE their early returns, and the parent path never
 *      registers it;
 *   D. the operator switch, the installed flag, and the verb set derived from
 *      the published verbs (a new published verb cannot slip past the guard).
 *
 * Nothing here executes the driver: the predicate is a pure function and the
 * hook is driven with a fake ExtensionAPI.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import childGuards from "../src/child-guards.ts";
import {
  headlessDriverCall,
  isHeadlessDriverCall,
  type HeadlessDriverCall,
} from "../src/headless-driver-command.ts";
import {
  headlessDriverGuardInstalled,
  registerHeadlessDriverGuard,
  resetHeadlessDriverRegistrationForTests,
} from "../src/headless-driver-guard.ts";
import { SUBCOMMANDS } from "../src/headless/cli.ts";
import { resetPublicHygieneRegistrationForTests } from "../src/public-hygiene-guard.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { withEnv } from "./lib/env-scope.ts";

// The offline harness reads command strings for publish verbs, so the two
// driver-front names are assembled rather than spelled as one literal here,
// exactly as `PUSH_VERB` is assembled in `public-hygiene-verbs.ts`.
const HEADLESS_BIN = ["pi-rukas", "headless"].join("-");
const CLI_FILE = ["cli", ".", "ts"].join("");
const CLI_PATH = ["extension/src/headless/", CLI_FILE].join("");

/** One row of the refuse table: a label, the command, and the verb it must name. */
type RefuseRow = [label: string, command: string, verb: string];

// ============================================================
// A1. Refused — the driver's own fronts, one verb, every wrapper shape.
// ============================================================
const refused: RefuseRow[] = [
  // The bin on PATH — the concrete reproduction vector (.devcontainer links it).
  ["bin + work", `${HEADLESS_BIN} work 42`, "work"],
  ["bin alone, no issue number", `${HEADLESS_BIN} plan`, "plan"],
  ["bin + research", `${HEADLESS_BIN} research 7`, "research"],
  ["bin + work-lean", `${HEADLESS_BIN} work-lean 42`, "work-lean"],
  ["bin + agents-md", `${HEADLESS_BIN} agents-md`, "agents-md"],
  ["bin + lens-review", `${HEADLESS_BIN} lens-review 5`, "lens-review"],
  ["bin + wiki", `${HEADLESS_BIN} wiki 3`, "wiki"],
  ["bin, absolute path", `/usr/local/bin/${HEADLESS_BIN} work 42`, "work"],
  ["bin, relative path", `./bin/${HEADLESS_BIN} work 42`, "work"],
  ["bin, ../ path", `../pi-rukas/bin/${HEADLESS_BIN} plan 3`, "plan"],
  // The cli entry run directly by an interpreter — the shape the offline suite
  // itself uses, and the one a bin-only matcher leaves open.
  ["bun + cli path + work", `bun ${CLI_PATH} work 42`, "work"],
  ["node + cli path + plan", `node ${CLI_PATH} plan 42`, "plan"],
  ["tsx + cli path + research", `tsx ${CLI_PATH} research 42`, "research"],
  ["ts-node + cli path + work-lean", `ts-node ${CLI_PATH} work-lean 42`, "work-lean"],
  ["bun, absolute cli path", `bun /repo/extension/src/headless/${CLI_FILE} work 1`, "work"],
  ["bun, ./cli.ts under headless/", `bun ./src/headless/${CLI_FILE} plan 1`, "plan"],
  ["bun + bun", `bun bun ${CLI_PATH} work 42`, "work"],
  // The third front: the pi-rukas bin word, `run`, and a verb.
  ["pi-rukas run work", "pi-rukas run work 42", "work"],
  ["pi-rukas run plan", "pi-rukas run plan 42", "plan"],
  ["pi-rukas run research", "pi-rukas run research 2", "research"],
  ["pi-rukas run work-lean", "pi-rukas run work-lean 2", "work-lean"],
  ["pi-rukas run agents-md", "pi-rukas run agents-md", "agents-md"],
  ["pi-rukas run lens-review", "pi-rukas run lens-review 9", "lens-review"],
  ["pi-rukas run wiki", "pi-rukas run wiki", "wiki"],
  ["pi-rukas, path spelling", `/usr/local/bin/pi-rukas run work 42`, "work"],
  ["pi-rukas, ./ spelling", "./bin/pi-rukas run plan 4", "plan"],
  // Behind the wrappers the sibling walkers already see through.
  ["env assignment prefix", `FOO=bar ${HEADLESS_BIN} work 42`, "work"],
  ["env -u then the bin", `env -u PI_ENSEMBLE_ROLE ${HEADLESS_BIN} work 42`, "work"],
  ["env -S payload", `env -S '${HEADLESS_BIN} work 42'`, "work"],
  ["timeout wrapper", `timeout 60 ${HEADLESS_BIN} work 42`, "work"],
  ["timeout with a signal option", `timeout -s KILL 30 ${HEADLESS_BIN} plan 4`, "plan"],
  ["nohup wrapper", `nohup ${HEADLESS_BIN} work 42`, "work"],
  ["sudo wrapper", `sudo ${HEADLESS_BIN} work 42`, "work"],
  ["nice wrapper", `nice -n 5 ${HEADLESS_BIN} work 42`, "work"],
  ["exec wrapper", `exec ${HEADLESS_BIN} work 42`, "work"],
  ["command wrapper", `command ${HEADLESS_BIN} work 42`, "work"],
  ["xargs tail", `echo 42 | xargs ${HEADLESS_BIN} work`, "work"],
  // The oo prefix this harness rewrites verbose runners with.
  ["oo + the bin", `oo ${HEADLESS_BIN} work 42`, "work"],
  ["oo + bun + the cli path", `oo bun ${CLI_PATH} work 42`, "work"],
  ["oo + pi-rukas run", `oo pi-rukas run work 42`, "work"],
  // cd chains, `;`, `&&`, subshells, substitutions.
  ["cd chain", `cd /repo && ${HEADLESS_BIN} work 42`, "work"],
  ["semicolon chain", `echo hi; ${HEADLESS_BIN} plan 3`, "plan"],
  ["&& chain after git", `git status && bun ${CLI_PATH} work 42`, "work"],
  ["subshell", `(${HEADLESS_BIN} work 42)`, "work"],
  ["command substitution", `echo $(${HEADLESS_BIN} work 42)`, "work"],
  ["backticks", `echo \`${HEADLESS_BIN} work 42\``, "work"],
  ["loop body", `for i in 1 2; do ${HEADLESS_BIN} work $i; done`, "work"],
  // A quoted body a shell will EXECUTE — the shape a stripping-only matcher misses.
  ["bash -c body", `bash -c "${HEADLESS_BIN} work 42"`, "work"],
  ["sh -c body", `sh -c '${HEADLESS_BIN} plan 42'`, "plan"],
  ["zsh -c body", `zsh -c 'bun ${CLI_PATH} research 42'`, "research"],
  ["dash -c body", `dash -c "pi-rukas run work 42"`, "work"],
  ["bash -lc body", `bash -lc "${HEADLESS_BIN} work-lean 42"`, "work-lean"],
  ["eval body", `eval "${HEADLESS_BIN} work 42"`, "work"],
  ["bash -c body behind a cd chain", `cd /tmp && bash -c '${HEADLESS_BIN} work 42'`, "work"],
  ["bash -c body carrying a chain", `bash -c 'git add -A && ${HEADLESS_BIN} work 42'`, "work"],
  ["bash -c body, second quoted arg", `bash -c 'echo x' '${HEADLESS_BIN} work 42'`, "work"],
  ["nested body (bash -c inside bash -c)", `bash -c "bash -c '${HEADLESS_BIN} work 42'"`, "work"],
  // The git leg of a chain still walks git's globals (the walkers' own rule).
  ["git globals then a driver leg", `git -C . work; ${HEADLESS_BIN} work 42`, "work"],
];

for (const [label, command, verb] of refused) {
  const hit: HeadlessDriverCall | undefined = headlessDriverCall(command);
  assert(
    hit?.verb === verb,
    `A refuse: ${label} → refused as \`${verb}\` (got ${JSON.stringify(hit?.verb ?? null)})`,
  );
  assert(
    isHeadlessDriverCall(command) === true,
    `A refuse (boolean form): ${label}`,
  );
}

// ============================================================
// A2. The matched span — program word plus verb, never a path the child typed.
// ============================================================
{
  const hit = headlessDriverCall(`${HEADLESS_BIN} work 42 --json`);
  assert(hit !== undefined, "A span: the plain bin call is matched");
  assert(
    hit?.program === HEADLESS_BIN && hit?.span === `${HEADLESS_BIN} work`,
    `A span: the bin call matches the program word and verb (got ${JSON.stringify(hit?.span ?? null)})`,
  );
  // A path the child typed is not echoed: the matched program is its BASENAME.
  const qualified = headlessDriverCall(`/home/operator/private-build/bin/${HEADLESS_BIN} work 42`);
  assert(
    qualified?.span === `${HEADLESS_BIN} work` && !qualified.span.includes("private-build"),
    `A span: an absolute bin path matches by basename and echoes no path (got ${JSON.stringify(qualified?.span ?? null)})`,
  );
  const interp = headlessDriverCall(`bun /opt/secrets/${CLI_PATH} plan 42`);
  assert(
    interp?.span === `${CLI_FILE} plan` && !interp.span.includes("secrets"),
    `A span: the interpreter arm matches the entry file's basename + verb (got ${JSON.stringify(interp?.span ?? null)})`,
  );
  const runFront = headlessDriverCall("cd /x && pi-rukas run research 4 --json");
  assert(
    runFront?.span === "pi-rukas run research",
    `A span: the pi-rukas front matches program + run + verb (got ${JSON.stringify(runFront?.span ?? null)})`,
  );
  // The body arm reports a span from the DECODED text, not the quote-wrapped line.
  const body = headlessDriverCall(`bash -c '${HEADLESS_BIN} work 42'`);
  assert(
    body?.span === `${HEADLESS_BIN} work`,
    `A span: a shell body matches on the decoded text (got ${JSON.stringify(body?.span ?? null)})`,
  );
}

// ============================================================
// A3. Passes — a read, a mention, prose. A child that cannot read its own
//     build cannot work, and a guard that refuses prose gets its hatch set.
// ============================================================
const passed: Array<[string, string]> = [
  // Reads of the build start no cycle: cli.ts dispatches --capabilities before
  // any repo or network is touched, and an unknown verb prints usage.
  ["--capabilities on the bin", `${HEADLESS_BIN} --capabilities`],
  ["--capabilities behind env", `FOO=1 ${HEADLESS_BIN} --capabilities`],
  ["--capabilities on the cli entry", `bun ${CLI_PATH} --capabilities`],
  ["--help on the bin", `${HEADLESS_BIN} --help`],
  ["--help through bun", `bun ${CLI_PATH} --help`],
  ["-h on the bin", `${HEADLESS_BIN} -h`],
  ["no verb at all", HEADLESS_BIN],
  ["bun + the cli entry, no verb", `bun ${CLI_PATH}`],
  ["pi-rukas with no run", "pi-rukas --version"],
  ["pi-rukas run with no verb", "pi-rukas run"],
  ["pi-rukas run help", "pi-rukas run --help"],
  // A word that merely starts with a verb is not that verb (the git lookahead rule).
  ["worklog is not work", `${HEADLESS_BIN} worklog 42`],
  ["workflow is not work-lean", `${HEADLESS_BIN} workflow 42`],
  ["plantain is not plan", `${HEADLESS_BIN} plantain`],
  ["researcher is not research", `${HEADLESS_BIN} researcher 1`],
  // A program whose basename merely contains the bin name is not the bin.
  ["a file named after the bin", `cat bin/${HEADLESS_BIN}.bak`],
  ["a grep whose pattern names the bin", `grep -r "${HEADLESS_BIN}" docs/`],
  ["a grep for the cli path", `grep -rn "${CLI_PATH}" extension/src`],
  // Prose naming the driver is not a call: quoted runs are stripped before the
  // visible scan, and a quoted run is only a BODY for a shell runner.
  ["echo the bin call", `echo "${HEADLESS_BIN} work 42"`],
  ["echo the cli call", `echo "bun ${CLI_PATH} work 42"`],
  ["echo the run front", `echo 'do not run pi-rukas run work 42'`],
  ["a commit message naming the driver", `git commit -m 'fix: stop a child running ${HEADLESS_BIN} work'`],
  ["a gh comment naming the driver", `gh pr comment 5 --body 'the child ran ${HEADLESS_BIN} work'`],
  ["an issue body with a code fence", `gh issue create --body 'run ${HEADLESS_BIN} work 1'`],
  ["a read of the driver source", `read extension/src/headless/${CLI_FILE}`],
  ["a cat of the bin", `cat bin/${HEADLESS_BIN}`],
  ["a test that spawns the cli in-process", "bun smoke-tests/test-headless-supervised-child.ts"],
  ["ordinary developer work", "bun run typecheck"],
  ["git work, the ordinary kind", "git worktree list"],
  ["a string arg that merely ends in cli.ts", `echo x${CLI_FILE}`],
];

for (const [label, command] of passed) {
  const hit = headlessDriverCall(command);
  assert(hit === undefined, `A pass: ${label} → allowed (got ${JSON.stringify(hit?.span ?? null)})`);
}

// ============================================================
// A4. The documented residual: a call hidden in a script the child wrote
//     passes BY DESIGN — the predicate reads command strings, never files.
// ============================================================
{
  const hidden = [
    "echo 'pi-rukas-headless work 42' > /tmp/2797/go.sh",
    "sh /tmp/2797/go.sh",
  ].join(" && ");
  assert(
    headlessDriverCall(hidden) === undefined,
    "A residual: a driver call hidden in a script file the child wrote passes by design",
  );
}

// ============================================================
// A5. The verb set is DERIVED: the guard's set equals the published verbs
//     (SUBCOMMANDS + work), so a new published verb cannot slip past it.
// ============================================================
{
  const published = [...Object.keys(SUBCOMMANDS), "work"].sort();
  const guardRows = refused.map((r) => r[2]).sort();
  const covered = [...new Set(guardRows)].sort();
  assert(
    JSON.stringify(covered) === JSON.stringify(published),
    `A canary: the refuse table covers exactly the published verbs (published ${JSON.stringify(published)}, covered ${JSON.stringify(covered)})`,
  );
  for (const verb of published) {
    const hit = headlessDriverCall(`${HEADLESS_BIN} ${verb}`);
    assert(hit?.verb === verb, `A canary: \`${verb}\` is refused by the predicate (${verb} → ${JSON.stringify(hit?.verb ?? null)})`);
  }
}

// ============================================================
// B. The registered hook, driven with a FAKE pi.
// ============================================================
type Handler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;

function makeFakePi() {
  const handlers: Handler[] = [];
  const pi = {
    on(name: string, fn: Handler) {
      if (name === "tool_call") handlers.push(fn);
    },
    registerTool: () => undefined,
    registerCommand: () => undefined,
  };
  return { pi: pi as unknown as ExtensionAPI, handlers };
}

async function run(
  handlers: Handler[],
  toolName: string,
  input: unknown,
): Promise<{ block?: boolean; reason?: string } | undefined> {
  for (const h of handlers) {
    const r = (await h({ toolName, input }, {})) as
      | { block?: boolean; reason?: string }
      | undefined;
    if (r?.block) return r;
  }
  return undefined;
}

/** Capture stderr for the duration of `body` (traceWarn writes there). */
async function captureWarn(body: () => Promise<void>): Promise<string> {
  const written: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;
  try {
    await body();
  } finally {
    process.stderr.write = original;
  }
  return written.join("");
}

const GUARD_ENV = {
  PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER: undefined,
  PI_ENSEMBLE_ROLE: undefined,
  PI_ENSEMBLE_SANDBOX_MODE: undefined,
  PI_ENSEMBLE_TRUST_MODE: undefined,
  PI_ENSEMBLE_SUBAGENT_MODE: undefined,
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
};

/** Every verb's refusal must name a real route, and wiki must name none. */
const ROUTES: Record<string, string> = {
  work: "start_work_driver",
  plan: "start_plan_driver",
  research: "start_research_driver",
  "work-lean": "start_lean_driver",
  "agents-md": "agents_md_run",
  "lens-review": "dispatch_lens_review",
};

{
  await withEnv(GUARD_ENV, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    assert(handlers.length === 1, "B: registers exactly one tool_call hook");

    let warned = "";
    for (const [label, command, verb] of refused) {
      const r = await run(handlers, "bash", { command });
      assert(r?.block === true, `B hook refuses: ${label}`);
      const reason = r?.reason ?? "";
      const route = ROUTES[verb];
      assert(
        route !== undefined
          ? reason.includes(route)
          : reason.includes("no project manager tool"),
        `B reason names the open route for \`${verb}\` (${label})`,
      );
      assert(
        reason.includes("project manager"),
        `B reason says the project manager starts the driver (${label})`,
      );
    }

    // The matched span appears in the refusal, and no child-typed path does.
    const one = await run(handlers, "bash", {
      command: `bash -c '/opt/private/${HEADLESS_BIN} work 42'`,
    });
    assert(one?.block === true, "B: a body call is refused through the hook");
    assert(
      (one?.reason ?? "").includes(`${HEADLESS_BIN} work`),
      `B: the refusal quotes the matched span (got ${JSON.stringify(one?.reason?.slice(0, 120))})`,
    );
    assert(
      !(one?.reason ?? "").includes("private"),
      "B: the refusal echoes no path the child typed",
    );

    // The trace: a WARN line with the verdict label, never the command text.
    warned = await captureWarn(async () => {
      await run(handlers, "bash", { command: `${HEADLESS_BIN} plan 42 s3cr3t-token` });
    });
    assert(
      warned.includes("headless-driver-guard") && warned.includes("WARN"),
      `B trace: the refusal is traced like the sibling guards (got ${JSON.stringify(warned.slice(0, 120))})`,
    );
    assert(!warned.includes("s3cr3t"), "B trace: the trace line carries no command text");

    // Passes through the hook too.
    for (const [label, command] of passed) {
      const r = await run(handlers, "bash", { command });
      assert(r === undefined, `B hook allows: ${label}`);
    }
    // A non-bash tool call is not this guard's business, and a non-string
    // command must not throw the hook open.
    assert(
      (await run(handlers, "read", { command: `${HEADLESS_BIN} work 42` })) === undefined,
      "B: a non-bash tool call is untouched",
    );
    assert(
      (await run(handlers, "bash", { command: 5 })) === undefined,
      "B: a non-string command is not blocked",
    );
    assert(
      (await run(handlers, "bash", {})) === undefined,
      "B: a missing command is not blocked",
    );
  });
}

{
  // ROLE AGNOSTIC: ops, the role with the most forge reach, is judged too.
  await withEnv({ ...GUARD_ENV, PI_ENSEMBLE_ROLE: "ops" }, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    const r = await run(handlers, "bash", { command: `${HEADLESS_BIN} work 42` });
    assert(r?.block === true, "B: an ops child is refused too (the guard reads no role)");
  });
  await withEnv({ ...GUARD_ENV, PI_ENSEMBLE_ROLE: "code-review-specialist" }, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    const r = await run(handlers, "bash", { command: `bun ${CLI_PATH} research 4` });
    assert(r?.block === true, "B: a reviewer child is refused too");
  });
}

{
  // The operator switch is read at REGISTRATION: set, it registers nothing.
  await withEnv({ ...GUARD_ENV, PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER: "1" }, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    assert(
      handlers.length === 0,
      `B switch: PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER=1 registers no hook (got ${handlers.length})`,
    );
    assert(
      !headlessDriverGuardInstalled(),
      "B switch: the installed flag stays down when the switch is set",
    );
  });
  await withEnv({ ...GUARD_ENV, PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER: "0" }, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    assert(
      handlers.length === 1,
      `B switch: only the exact \`1\` disables the guard (got ${handlers.length})`,
    );
  });
}

{
  // The installed flag is process-wide and the reset seam forgets it, so the
  // double-entry canary below can run in the same process as these rows.
  await withEnv(GUARD_ENV, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    assert(headlessDriverGuardInstalled(), "B: the installed flag records the registration");
    // A child loaded with the companion AND the full extension still holds ONE
    // hook, which is what the accessor exists for.
    const { pi: pi2, handlers: h2 } = makeFakePi();
    childGuards(pi2);
    childGuards(pi2);
    const ours = h2.filter((h) => h.length >= 0).length;
    assert(ours > 0, "B: the companion registers hooks in this process");
    const r = await run(h2, "bash", { command: `${HEADLESS_BIN} work 42` });
    assert(r?.block === true, "B: the companion's hook set refuses a driver call");
    resetHeadlessDriverRegistrationForTests();
    assert(
      !headlessDriverGuardInstalled(),
      "B: the reset seam forgets the registration (the sibling guard's seam, same shape)",
    );
    void pi;
    void handlers;
  });
}

// ============================================================
// C. Placement canaries — the shared block, both child entry points, never
//    the parent path.
// ============================================================
{
  const SRC = path.resolve(import.meta.dirname, "..", "src");
  const read = (f: string) => readFileSync(path.join(SRC, f), "utf8");
  const block = read("subagent-guard-guards.ts");
  const sub = read("permission-subagent-guard.ts");
  const companion = read("child-guards.ts");
  const parent = read("parent-guards.ts");
  const permission = read("permission-guard.ts");
  const guard = read("headless-driver-guard.ts");
  const predicate = read("headless-driver-command.ts");

  assert(
    /registerHeadlessDriverGuard\(pi\)/.test(block),
    "C: the shared block registers registerHeadlessDriverGuard(pi)",
  );
  assert(
    !/registerHeadlessDriverGuard\(/.test(companion),
    "C: the companion does NOT register it directly (the shared block is the single list)",
  );
  // The block's call sits ABOVE the companion's subagent-mode no-op return.
  const companionCall = companion.indexOf("registerModeIndependentGuards(failClosedPi(pi))");
  const companionNoop = companion.indexOf('PI_ENSEMBLE_SUBAGENT_MODE === "1"');
  assert(
    companionCall > 0 && companionNoop > 0 && companionCall > companionNoop,
    `C: the companion reaches the shared block below its subagent-mode no-op (noop=${companionNoop}, call=${companionCall}) — the no-op is the guards' half`,
  );
  // And ABOVE both early returns in the strict path.
  const callIdx = sub.indexOf("registerModeIndependentGuards(pi)");
  const sandboxIdx = sub.indexOf("PI_ENSEMBLE_SANDBOX_MODE");
  const trustIdx = sub.indexOf("PI_ENSEMBLE_TRUST_MODE");
  assert(
    callIdx > 0 && callIdx < sandboxIdx && callIdx < trustIdx,
    `C: the shared block is registered BEFORE both bypasses (call=${callIdx}, sandbox=${sandboxIdx}, trust=${trustIdx})`,
  );
  // The parent path stays unaffected: the operator terminal and the PM must
  // not be refused for running the driver.
  assert(
    !/registerHeadlessDriverGuard\(/.test(parent),
    "C: the parent path does NOT register the guard (the operator's terminal is unaffected)",
  );
  assert(
    !/registerHeadlessDriverGuard\(/.test(permission),
    "C: registerPermissionGuard does not register it either",
  );
  assert(
    /PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER/.test(guard),
    "C: the operator switch exists and is read in the guard module",
  );
  assert(
    /Symbol\.for\(/.test(guard) && /resetHeadlessDriverRegistrationForTests/.test(guard),
    "C: an installed flag plus a reset-for-tests seam like the public hygiene guard's",
  );
  // The predicate reads command strings only: no environment, no role, no exec.
  assert(
    !/process\.env/.test(predicate),
    "C: the predicate reads no environment (role agnostic, env-free)",
  );
  assert(
    !/PI_ENSEMBLE_ROLE|isDeveloperRole/.test(predicate),
    "C: the predicate reads no role",
  );
  assert(
    !/node:child_process|from "\.\/exec\.ts"/.test(predicate),
    "C: the predicate makes no git or network call",
  );
  // The driver's own spawns are exec calls, never tool calls, so they cannot
  // reach the hook. Pinned where it holds: neither the supervisor module nor the
  // cli entry imports the guard.
  const supervise = read("headless/supervise.ts");
  const cli = read("headless/cli.ts");
  assert(
    !/headless-driver-(command|guard)/.test(supervise),
    "C: the supervisor module does not import the guard (its spawns are exec calls, not tool calls)",
  );
  assert(
    !/headless-driver-(command|guard)/.test(cli),
    "C: the cli entry does not import the guard",
  );
}

// ============================================================
// D. The docs and the ops prompt state the rule; the docs canary names it in
//    each place the issue requires.
// ============================================================
{
  const DOCS = path.resolve(import.meta.dirname, "..", "..", "docs");
  const read = (f: string) => readFileSync(path.join(DOCS, f), "utf8");
  const baseline = read("spec-agent-surface-baseline.md");
  const headless = read("headless.md");
  const trouble = read("troubleshooting.md");
  const configuration = read("configuration.md");

  for (const [doc, text] of [
    ["baseline", baseline],
    ["headless", headless],
    ["troubleshooting", trouble],
  ] as const) {
    assert(
      /headless-driver guard/.test(text),
      `D: ${doc}.md names the headless-driver guard in its guard set sentence`,
    );
  }
  assert(
    baseline.includes("PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER=1"),
    "D: the baseline guard table carries the escape hatch",
  );
  assert(
    configuration.includes("PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER"),
    "D: docs/configuration.md carries a row for the operator switch",
  );
  const guardSet = headless.slice(headless.indexOf("the set of mode-independent guards"));
  assert(
    /headless-driver guard/.test(guardSet),
    "D: the headless.md guard-set sentence itself names the guard",
  );
  assert(
    /script file/.test(trouble) && /headless-driver guard/.test(trouble),
    "D: troubleshooting.md states the rule with the script-file residual",
  );

  const ops = readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "agents-base", "ops.md"),
    "utf8",
  );
  assert(
    /headless driver|headless-driver/.test(ops) && /script file/.test(ops),
    "D: the ops prompt states the rule with the one-line residual",
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
