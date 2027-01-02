#!/usr/bin/env bun
/**
 * #2932 — the agent-callable start and the `/work` slash command reach ONE engine.
 *
 * The defect: since 1.0 `/work` runs the lean engine, but `start_work_driver`
 * still called the classic driver and its description claimed the `/work`
 * pipeline. A manager session that followed the preamble ran the classic
 * pipeline while the product it ships ran lean, so every cycle number it
 * reported measured the wrong driver.
 *
 * Nothing in the suite could catch that, because no test ever injected a runner
 * into either entry: every work-tool assertion was a regex over source text. So
 * this file drives BOTH entries with one injected `RunLean` spy and compares what
 * each handed the engine — the options derived from the start arguments (the
 * timeout in minutes, and the spec intake when the caller passes one). `headless`
 * and `signal` are exempt as session/job plumbing: the slash handler is only ever
 * reached from a UI session and never stamps its run, while the tool stamps the
 * session's own trust mode.
 *
 * The equality is the mutant's victim: point the tool's call back at the classic
 * driver and the tool arm has no spy call at all, which reddens here.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { clearJobsForTesting } from "../src/async-jobs.ts";
import { registerCommands } from "../src/commands.ts";
import { registerWorkTools } from "../src/work-tool.ts";
import { isPmModeActive } from "../src/pm-mode.ts";
import {
  installSlashRunForTests,
  registerWorkLeanCommand,
} from "../src/lean/command-work-registration.ts";
import { runLean } from "../src/lean/engine.ts";
import type { RunLean } from "../src/lean-tool.ts";
import { makeJobDeliverer, waitForJobReport } from "./plan-test-stubs.ts";

let exit = 0;
function assert(cond: boolean, msg: string, extra?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`, extra === undefined ? "" : JSON.stringify(extra));
    exit = 1;
  }
}

interface Tool {
  name: string;
  parameters: { properties?: Record<string, unknown> };
  execute: (
    ...a: unknown[]
  ) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }>;
}
interface FakeCmd {
  description?: string;
  handler: (args: string, ctx: unknown) => Promise<void>;
}

/** One engine spy shared by BOTH entries: what each passed it, in call order. */
const calls: Array<{ repoRoot: string; issue: number; opts: Record<string, unknown> }> = [];
/** The slash arm settles at once; the tool arm is held so its job stays live. */
let hold: { resolve: (v: never) => void } | undefined;
const spy = ((_root: string, issue: number, opts: Record<string, unknown> = {}) => {
  calls.push({ repoRoot: _root, issue, opts });
  if (opts.signal !== undefined) {
    return new Promise((resolve) => {
      hold = { resolve: resolve as (v: never) => void };
    });
  }
  return Promise.resolve({ summary: "s", result: { state: "landed" } });
}) as unknown as RunLean;

const repo = mkdtempSync(path.join(tmpdir(), "pi-ens-2932-"));
spawnSync("git", ["init", "-q", repo]);
// The slash arm runs in its OWN repo, because the ONLY engine binding the
// registered `/work` handler can resolve is the module's live `runWorkLean` —
// `runLeanCommand` calls it directly, with no parameter seam (unlike the headless
// verb, which takes its engine as an argument). `configureLeanEngineForTests`
// swaps that binding for the same spy the tool arm is given; the scratch root
// keeps the two arms' per-issue locks apart.
const slashRepo = mkdtempSync(path.join(tmpdir(), "pi-ens-2932-slash-"));
spawnSync("git", ["init", "-q", slashRepo]);

const tools: Tool[] = [];
const commands: Record<string, FakeCmd> = {};
const notices: string[] = [];
/** Every set the launch gave `setActiveTools`, so the PM-tool strip is observed, not assumed. */
const activeSets: string[][] = [];
const pi = {
  registerTool: (t: Tool) => void tools.push(t),
  registerCommand: (name: string, opts: FakeCmd) => void (commands[name] = opts),
  on: () => undefined,
  setActiveTools: (names: string[]) => void activeSets.push(names),
  getAllTools: () => [{ name: "read" }, { name: "edit" }, { name: "write" }],
  ...makeJobDeliverer(),
} as never;

registerWorkTools(pi);
registerWorkLeanCommand(pi);
registerCommands(pi);

const tool = tools.find((t) => t.name === "start_work_driver") as Tool;
const cmdCtx = { cwd: slashRepo, ui: { notify: (t: string) => notices.push(t) }, hasUI: true };
const callTool = (params: Record<string, unknown>, hasUI = false) =>
  tool.execute("id", { ...params, run: spy }, undefined, undefined, { cwd: repo, hasUI });
const slash = (args: string) => commands["work"]?.handler?.(args, cmdCtx);

/** A repo holding one issue whose lean state file records a FINISHED run: the engine drives it
 * itself to a terminal state, so its step log earns its stamp — that is the record `restart`
 * supersedes, and the same end-state the sibling lean tool test seeds for its finished row. */
async function mkdtempFinishedRepo(): Promise<string> {
  const dir = mkdtempSync(path.join(tmpdir(), "pi-ens-2932-fin-"));
  spawnSync("git", ["init", "-q", dir]);
  await runLean({
    repoRoot: dir,
    issue: 22,
    handlers: {
      ready: async () => {
        throw new Error("no forge here");
      },
    },
  } as never);
  return dir;
}

try {
  // ── The parameter contract: one positive integer, and no classic parameter.
  const props = Object.keys(tool.parameters.properties ?? {});
  assert(
    props.includes("issue") &&
      !props.includes("issues") &&
      props.includes("restart") &&
      !props.includes("merge") &&
      !props.includes("allowProtected"),
    `the tool takes one \`issue\` plus lean \`restart\`, and the classic parameters left its schema (${props.join(", ")})`,
  );
  assert(
    !props.some((p) => /merge|protect|grant|allow/i.test(p)),
    `no parameter reaches merge or protected-path authority (${props.join(", ")})`,
  );
  assert(
    /lean/i.test(tool.description ?? "") &&
      !/explore → plan → branch → develop/i.test(tool.description ?? ""),
    "the description names the lean engine, not the classic step table",
  );
  assert(
    /autoMerge/i.test(tool.description ?? "") &&
      !/policy judge decides merge authority/i.test(tool.description ?? ""),
    "the description says the land step reads autoMerge, and emits no judge-decides sentence",
  );

  // ── AC1: both entries, one spy, the SAME issue and the same derived options.
  const launch = await callTool({ issue: 7, timeoutMinutes: 42 });
  assert(launch.details.started === true, "the tool launched a run");
  const before = calls.length;
  installSlashRunForTests(spy as RunLean);
  try {
    await slash("7 --timeout 42");
  } finally {
    installSlashRunForTests(undefined);
  }
  assert(calls.length === before + 1, "the slash command reached the engine too", notices);
  // The tool arm's call lands when its job runs, so the two calls are not ordered:
  // each arm is identified by the job's abort signal (plumbing, exempt from the
  // compared set) and read over ALL calls rather than a `before`-bounded slice.
  const slashCall = calls.find((c) => c.opts.signal === undefined && c.issue === 7);
  const toolCall = calls.find((c) => c.opts.signal !== undefined && c.issue === 7);
  assert(
    toolCall !== undefined && slashCall !== undefined,
    "both entries called the ONE injected runner for issue #7",
  );
  assert(
    toolCall?.repoRoot === repo && slashCall?.repoRoot === slashRepo,
    "each arm resolved its own repo root",
  );
  const derived = ({ headless, signal, ...rest }: Record<string, unknown>) => rest;
  const toolOpts = derived(toolCall?.opts ?? {});
  const slashOpts = derived(slashCall?.opts ?? {});
  assert(
    toolCall?.issue === 7 && slashCall?.issue === 7,
    `both entries ran issue #7 (${toolCall?.issue} / ${slashCall?.issue})`,
  );
  assert(
    JSON.stringify(toolOpts) === JSON.stringify(slashOpts) &&
      JSON.stringify(toolOpts) === JSON.stringify({ timeoutMs: 2_520_000 }),
    "the options derived from the start arguments are equal (headless and signal exempt)",
    { tool: toolOpts, slash: slashOpts },
  );
  assert(
    toolCall?.opts.signal !== undefined && slashCall?.opts.signal === undefined,
    "the tool arm carries the job's abort signal; the slash arm has none (plumbing, exempt)",
  );
  hold?.resolve({ summary: "s", result: { state: "landed" } } as never);
  await waitForJobReport(String(launch.details.jobId));

  // ── specIntake travels when the caller passes it, and only for this run.
  const intakeLaunch = await callTool({ issue: 8, specIntake: "derive" });
  assert(
    calls.at(-1)?.issue === 8 && calls.at(-1)?.opts.specIntake === "derive",
    "the tool passes specIntake as a value for its own run",
  );
  hold?.resolve({ summary: "s", result: { state: "landed" } } as never);
  await waitForJobReport(String(intakeLaunch.details.jobId));

  const outputLaunch = await callTool({ issue: 9, requiredOutputs: ["Gate table"] });
  assert(
    calls.at(-1)?.issue === 9 &&
      JSON.stringify(calls.at(-1)?.opts.requiredOutputs) === JSON.stringify(["Gate table"]),
    "the tool passes requiredOutputs as a value for its own run",
  );
  hold?.resolve({ summary: "s", result: { state: "landed" } } as never);
  await waitForJobReport(String(outputLaunch.details.jobId));

  // ── AC3: every removed argument and a queue is refused naming only the lean
  // call form and saying the flag no longer exists.
  // A removed FLAG answers with the shared sentence for that flag; a QUEUE answers
  // with its own sentence, built from what the caller passed, so neither names
  // an option the caller never sent. `restart` is NOT in this table: the lean verb
  // has accepted `--restart` since the lean accept change, so it is a published
  // parameter (its rows are in test-lean-tool.ts).
  // The two forced grants (#408 merge authority, #1090 the protected-path grant)
  // are UNREACHABLE, which is what the next block pins; they are not arguments
  // the caller may type, so they are not in this refusal table either.
  for (const [params, flag] of [
    [{ issue: 7, merge: true }, "--merge"],
    [{ issue: 7, allowProtected: ".github" }, "--allow-protected"],
    [{ issue: 7, continuePr: 12 }, "--continue-pr"],
  ] as const) {
    const before = calls.length;
    const r = await tool.execute("id", { ...params, run: spy }, undefined, undefined, {
      cwd: repo,
      hasUI: false,
    });
    assert(
      r.details.started === false &&
        (r.content[0]?.text ?? "").includes("run /work 7") &&
        (r.content[0]?.text ?? "").includes("no longer exists") &&
        (r.content[0]?.text ?? "").includes(flag) &&
        !(r.content[0]?.text ?? "").includes("work-classic"),
      `refuses ${JSON.stringify(params)} naming the lean call, saying ${flag} no longer exists, and naming no dead verb`,
      r.content[0]?.text,
    );
    assert(calls.length === before, `…and the refusal started no job (${JSON.stringify(params)})`);
  }

  // The queue's own sentence: the operand is the caller's issues, the sentence says
  // one issue per call, and it names NO flag — `--merge` belongs to the flag case, and
  // a caller who passed a queue never passed it.
  {
    const before = calls.length;
    const r = await tool.execute(
      "id",
      { issues: [7, 8], run: spy },
      undefined,
      undefined,
      { cwd: repo, hasUI: false },
    );
    const text = r.content[0]?.text ?? "";
    assert(
      r.details.started === false &&
        text.includes("run /work ") &&
        text.includes("one issue per call") &&
        !text.includes("work-classic"),
      "refuses a queue with its own sentence naming the lean call and no dead verb",
      text,
    );
    assert(
      !text.includes("--merge"),
      "…and the queue refusal names no flag the caller did not send",
      text,
    );
    assert(calls.length === before, "…and the queue refusal started no job");
  }

  // ── `restart` is the lean engine's parameter, not a classic refusal: against a record that
  // finished it launches, and the flag reaches the engine as a VALUE in that run's options.
  {
    const finished = await mkdtempFinishedRepo();
    const r = await tool.execute(
      "id",
      { issue: 22, restart: true, run: spy },
      undefined,
      undefined,
      { cwd: finished, hasUI: false },
    );
    const given = calls.find((c) => c.issue === 22);
    assert(
      r.details.started === true && given?.opts.restart === true && "restart" in given.opts,
      "restart:true launches a fresh attempt for a finished issue and passes the value to the engine",
      { details: r.details, opts: given?.opts, text: r.content[0]?.text },
    );
    hold?.resolve({ summary: "s", result: { state: "landed" } } as never);
    await waitForJobReport(String(r.details.jobId));
    rmSync(finished, { recursive: true, force: true });
  }

  // ── The whole-name rule, both directions. `restartFoo` is not the classic
  // `restart` and `mergeGrant` is not `--merge`: a name that merely CONTAINS a
  // classic word is not a classic argument, and refusing it as one would be
  // prose the caller cannot act on. Neither grant is ever echoed back as given.
  {
    const r = await callTool({ issue: 21, restartFoo: true });
    assert(
      r.details.started === true,
      "a parameter that merely contains a classic word is not refused as one",
      r.content[0]?.text,
    );
    assert(
      !JSON.stringify(r.details).includes("mergeGrant") &&
        !JSON.stringify(r.details).includes("protectedGrant"),
      "canary: neither forced grant is echoed back as granted",
    );
    hold?.resolve({ summary: "s", result: { state: "landed" } } as never);
    await waitForJobReport(String(r.details.jobId));
  }

  // ── A launched run's session is in PM mode, and the write tools are stripped.
  const pmLaunch = await callTool({ issue: 9 }, true);
  assert(isPmModeActive(), "a successful launch leaves the session in PM mode");
  // The mode alone is not the fence: `armPmMode` only sets a flag, and the write
  // tools leave the session through `stripPmTools`' `setActiveTools` call. The stub
  // records what it was given, so a launch that armed the mode and kept `edit` and
  // `write` active reddens here instead of reporting a clean launch.
  const lastSet = activeSets.at(-1);
  assert(
    lastSet !== undefined &&
      !lastSet.includes("edit") &&
      !lastSet.includes("write") &&
      lastSet.includes("read"),
    "the launch set the active tools down to no write tool, read still present",
    activeSets,
  );
  hold?.resolve({ summary: "s", result: { state: "landed" } } as never);
  await waitForJobReport(String(pmLaunch.details.jobId));

  // ── The launched run's state is the lean file, and the classic state tree is
  // never created: this is what distinguishes a lean launch from a classic one
  // on disk. The spy settles the run without writing either file, so the tool
  // start's own report path must name the lean one and no work-state path.
  assert(
    (pmLaunch.content[0]?.text ?? "").includes(".pi/lean-state/") &&
      !(pmLaunch.content[0]?.text ?? "").includes("work-state"),
    "the launch notice names .pi/lean-state/ and no .pi/work-state/ path",
  );
  const { existsSync } = await import("node:fs");
  assert(
    existsSync(path.join(repo, ".pi", "work-state")) === false,
    "no classic .pi/work-state/ directory is created by a tool-launched run",
  );
} finally {
  hold?.resolve({ summary: "s", result: { state: "landed" } } as never);
  clearJobsForTesting();
  rmSync(repo, { recursive: true, force: true });
  rmSync(slashRepo, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);
