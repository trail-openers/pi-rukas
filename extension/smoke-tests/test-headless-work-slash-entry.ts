/**
 * #2837 — the entry each work verb reaches, pinned where it is decided.
 *
 * `work` means lean at EVERY entry point (decision (a)), so the claims below are
 * one contract: the headless verb, the slash command, the refusal of the
 * classic-only flags, and the classic bridge that keeps the old path.
 *
 * Why the slash commands are pinned through registered handlers rather than by
 * running `/work`: Pi's command dispatch lives in the host, and this suite has no
 * Pi. What is testable offline, and what the contract is written in, is that
 * `registerWorkLeanCommand` registers `work` and `work-lean` over the same lean
 * entry with the classic flags refused, and that `registerCommands` keeps the
 * classic driver reachable under `work-classic`. The lean entry itself is a
 * parameter (`LeanRun` in `work-lean.ts`), so the headless half is proven by
 * injecting a run and reading the document back — the same way the verb's own
 * suite drives it.
 */
import { DRIVER_ROUTES } from "../src/headless-driver-command.ts";
import { SUBCOMMANDS } from "../src/headless/cli.ts";
import { registerCommands } from "../src/commands.ts";
import { registerWorkLeanCommand, runWorkLean } from "../src/lean/command.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import { fakeRun, verbRun } from "./lib/work-lean-verb-fixture.ts";

let exit = 0;
function assert(cond: boolean, msg: string, extra?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`, extra === undefined ? "" : JSON.stringify(extra));
    exit = 1;
  }
}

interface FakeCmd {
  description?: string;
  handler: (args: string, ctx: unknown) => Promise<void>;
}
interface FakePi {
  commands: Record<string, FakeCmd>;
  tools: Record<string, unknown>;
  registerCommand: (name: string, opts: FakeCmd) => void;
  registerTool: (t: { name: string }) => void;
  on: (ev: string, h: unknown) => void;
}

/** A Pi surface that records what was registered and what a handler notified. */
function fakePi(): { pi: FakePi; notices: string[] } {
  const notices: string[] = [];
  const pi: FakePi = {
    commands: {},
    tools: {},
    registerCommand: (name, opts) => {
      pi.commands[name] = opts;
    },
    registerTool: (t) => {
      pi.tools[t.name] = t;
    },
    on: () => undefined,
  };
  return { pi, notices };
}

const cmdCtx = (notices: string[]) => ({
  cwd: process.cwd(),
  ui: { notify: (t: string) => notices.push(t) },
  hasUI: true,
  // The classic driver's entry gate: this process is idle, so the handler gets
  // past it and reaches the launch path — which is the point of the case.
  isIdle: () => true,
});

// ── 1. The headless verbs: `work` and `work-lean` ARE the lean verb entry, and
// `work-classic` is a distinct entry that is not it.
assert(
  SUBCOMMANDS.work === runWorkLeanVerb && SUBCOMMANDS["work-lean"] === runWorkLeanVerb,
  "the headless `work` and `work-lean` verbs both dispatch runWorkLeanVerb",
);
assert(
  SUBCOMMANDS["work-classic"] !== runWorkLeanVerb,
  "`work-classic` is not the lean entry — it is the classic path",
);
assert(
  DRIVER_ROUTES["work-classic"] === "start_work_driver",
  "`work-classic` routes to the classic driver tool",
);
assert(
  typeof runWorkLean === "function",
  "runWorkLean is the single lean engine entry both verbs reach",
);

// ── 2. The headless verb reaches the engine: an injected run is CALLED, and the
// document that comes back is the answered document (no `subcommand`, the state
// and summary inside `issues[0]`).
{
  const r = await verbRun(["7"], async () => ({
    summary: "work-lean #7: landed (exit 0)",
    result: fakeRun({ code: 0, state: "landed", steps: [{ key: "k", state: "ready", startedAt: 1, endedAt: 2, outcome: { kind: "ok" } }] }),
  }));
  assert(r.ran, "the headless verb called the lean engine entry");
  assert(r.code === 0, `the verb exits with the engine's code (got ${r.code})`);
  assert(
    r.doc.subcommand === undefined && r.doc.steps === undefined,
    `the answered document carries no top-level subcommand or steps (${Object.keys(r.doc).join(", ")})`,
  );
  const entry = (r.doc.issues as Record<string, unknown>[] | undefined)?.[0];
  assert(
    entry?.state === "landed" && typeof entry?.summary === "string",
    "state and summary live on issues[0] (decision (d))",
  );
}

// ── 3. The slash commands. /work and /work-lean are registered over the lean
// entry; /work refuses each classic-only flag by name and names /work-classic.
{
  const { pi } = fakePi();
  registerWorkLeanCommand(pi as never);
  const lean = pi.commands["work-lean"];
  const work = pi.commands["work"];
  assert(lean !== undefined && work !== undefined, "/work and /work-lean are both registered");
  assert(
    work !== undefined &&
      lean !== undefined &&
      (work.description ?? "").includes("/work-classic") &&
      (lean.description ?? "").includes("lean"),
    "both descriptions name the lean engine, and /work's points the classic flags at /work-classic",
  );

  for (const flag of ["--restart", "--merge", "--allow-protected"]) {
    const seen: string[] = [];
    await work!.handler(`7 ${flag} x`, cmdCtx(seen));
    assert(
      seen.some((m) => m.includes("/work-classic") && m.includes(flag)),
      `/work ${flag} is refused with a message naming /work-classic (got ${JSON.stringify(seen)})`,
    );
  }
  const ok: string[] = [];
  await work!.handler("", cmdCtx(ok));
  assert(
    ok.some((m) => m.includes("usage: /work ")),
    `/work with no issue number asks for one (got ${JSON.stringify(ok)})`,
  );
  assert(
    pi.commands["work-classic"] === undefined,
    "registerWorkLeanCommand does not register /work-classic — commands.ts owns the bridge",
  );
}

// ── 4. /work-classic is registered, and its parser still takes the classic flags.
{
  const { pi, notices } = fakePi();
  registerCommands(pi as never);
  const classic = pi.commands["work-classic"];
  assert(classic !== undefined, "`/work-classic` is a registered slash command");
  assert(
    (classic?.description ?? "").toLowerCase().includes("classic"),
    `its description says it is the classic driver (${JSON.stringify(classic?.description)})`,
  );
  await classic!.handler("7 8 --restart --continue-pr", cmdCtx(notices));
  await new Promise((r) => setTimeout(r, 50));
  assert(
    !notices.some((m) => /unknown argument|usage:/i.test(m)),
    `the classic parser still takes its own flags (notices: ${JSON.stringify(notices.slice(0, 3))})`,
  );
}

process.exit(exit);
