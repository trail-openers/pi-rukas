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
 * parameter (`RunLean` in `work-lean.ts`), so every "this refusal ran no
 * engine" assertion below injects a spy through the verb's own seam and counts
 * the calls — the same way the verb's own suite drives it.
 */
import { mkdir, rm } from "node:fs/promises";
import { DRIVER_ROUTES } from "../src/headless-driver-command.ts";
import { SUBCOMMANDS } from "../src/headless/cli.ts";
import { registerCommands } from "../src/commands.ts";
import { EXIT } from "../src/headless/exit-code.ts";
import { runWorkLean } from "../src/lean/command.ts";
import { registerWorkLeanCommand } from "../src/lean/command-work-registration.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import { REPO, fakeRun, verbRun } from "./lib/work-lean-verb-fixture.ts";

// #2837 (B1) — the seam the slash command's engine call is made through.
// `runLeanCommand` in `lean/command-work-registration.ts` resolves `runWorkLean` off the module
// namespace at CALL time, so a case installs a spy on the live binding, drives
// a refused argv through the registered handler, and reads `calls` back: a
// refusal that reached the engine would leave a call behind. `REAL_RUN_WORK_LEAN`
// restores the binding when the case is done.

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

/** The engine seam as the headless verb sees it: a spy that records every call.
 * `runWorkLeanVerb` takes its engine as a parameter, so this is the seam the
 * verb's own suite drives — and the one that answers "did this refusal reach the
 * engine?" with a call count rather than with a claim in a comment. */
function spyRunWorkLean(): {
  run: (repoRoot: string, issue: number, opts?: unknown) => Promise<never>;
  calls: { issue: number; opts: unknown }[];
} {
  const calls: { issue: number; opts: unknown }[] = [];
  return {
    calls,
    run: ((_repoRoot: string, issue: number, opts?: unknown) => {
      calls.push({ issue, opts });
      // A spy that reached the engine has already broken its own case, and the
      // answer it gives would be a lie about a run — so it refuses rather than
      // returning a document that could satisfy a weaker assertion.
      return Promise.reject(new Error("the refused argv reached the lean engine"));
    }) as (repoRoot: string, issue: number, opts?: unknown) => Promise<never>,
  };
}

/** The JSON documents one verb run answers with, and its code.
 *
 * The verb owns its document: with no `ctx.print` channel it leaves the document
 * on the outcome rather than writing it, so a case reads the outcome AND the
 * captured stream — whichever of the two the shipped code used. */
async function runVerbEntry(
  argv: string[],
  run: (repoRoot: string, issue: number, opts?: unknown) => Promise<never>,
): Promise<{ code: number; docs: string[] }> {
  const out: string[] = [];
  const real = process.stdout.write;
  process.stdout.write = ((chunk: unknown) => {
    out.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    const answered = await runWorkLeanVerb(argv, { repoRoot: REPO, host: verbHost() }, run);
    return {
      code: answered.exitCode,
      docs: out
        .join("")
        .split("\n")
        .filter((l) => l.trim().startsWith("{"))
        .concat(answered.doc === undefined ? [] : [JSON.stringify(answered.doc)]),
    };
  } finally {
    process.stdout.write = real;
  }
}

/** A host that records what the verb told it, and never throws from the chat channel. */
function verbHost() {
  return { sendUserMessage: () => undefined, emit: () => undefined };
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
  // #2932 — the classic bridge names no tool: the agent-callable start runs lean,
  // so the refusal for a child's `work-classic` call says the route names nothing.
  DRIVER_ROUTES["work-classic"] === "",
  "`work-classic` names no agent-callable tool (the classic driver is operator-typed only)",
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
    // (a) THE SLASH COMMAND, judged on its own tokens: a token that merely
    // CONTAINS a classic word is not that flag — `--restart-foo` is an unknown
    // argument, and the substring form of this judgement (`args.includes(flag)`)
    // refused both alike and sent the operator to `/work-classic` for a token the
    // classic parser refuses too.
    const seen: string[] = [];
    await work!.handler(`7 ${flag} x`, cmdCtx(seen));
    assert(
      seen.some((m) => m.includes("/work-classic") && m.includes(flag)),
      `/work ${flag} is refused with a message naming /work-classic (got ${JSON.stringify(seen)})`,
    );
    assert(
      !seen.some((m) => m.includes("is not a /work argument")),
      `/work 7 ${flag} is refused as the classic flag itself, not as an unknown token (got ${JSON.stringify(seen)})`,
    );
    // (b) THE HEADLESS VERB. The engine seam is injected through the verb's own
    // parameter, so "this refusal ran no engine" is a call count and not a claim:
    // a refusal that reached the engine would leave a call behind (and the spy
    // rejects, so it could not be satisfied by a document either).
    const spy = spyRunWorkLean();
    const r = await runVerbEntry(["7", flag, "x"], spy.run);
    assert(
      spy.calls.length === 0,
      `the headless verb ran no engine for ${flag} (it is not a lean flag at all)`,
      spy.calls,
    );
    assert(
      r.code === EXIT.refused && String(r.docs[0]).includes("bad-arguments"),
      `the headless verb refuses ${flag} at exit 40 with bad-arguments (got ${r.code} / ${JSON.stringify(r.docs)})`,
    );
  }

  // TOKENS, not substrings. `--restart-foo` is not `--restart`: the lean parser
  // has no such flag, so the honest answer is the unknown-argument refusal, and
  // the classic driver refuses that token too — sending the operator to
  // `/work-classic` for it would be prose that cannot be honoured. The substring
  // form of this judgement (`args.includes(flag)`) refused both alike. It also
  // refused `5 --merge-notes.md` and any other word that merely CONTAINED a
  // classic name, which is the same defect wearing a different word.
  for (const token of ["--restart-foo", "5x --merge-notes.md", "--allow-protectedx"]) {
    const spy = spyRunWorkLean();
    const seen: string[] = [];
    await work!.handler(token, cmdCtx(seen));
    const first = token.split(/\s+/)[0] as string;
    assert(
      seen.some((m) => m.includes(`${first} is not a /work argument`)),
      `/work ${token} is judged token by token, so the unknown word is named as itself (got ${JSON.stringify(seen)})`,
    );
    assert(
      !seen.some((m) => m.includes(" belongs to the classic driver")),
      `/work ${token} is not refused as a classic flag it merely contains (got ${JSON.stringify(seen)})`,
    );
    assert(spy.calls.length === 0, `/work ${token} called no engine`, spy.calls);
  }

  // The positive side of the same token pass: `--timeout <minutes>` is still the
  // flag the verb publishes, so its value is not itself judged as an argument,
  // and the run keeps its own answer rather than an invented refusal. The engine
  // runs for real here (a scratch root, so it hands back at `ready`), which is
  // what makes "not refused" an observation and not an absence.
  {
    const seen: string[] = [];
    // A scratch root, so the run's own state file is nobody else's: a record an
    // earlier case left behind would turn this into a load failure and the case
    // would be observing a stale file rather than the flag's effect.
    const repo = `/tmp/pi-rukas-slash-timeout-${process.pid}`;
    await mkdir(repo, { recursive: true });
    const realCwd = process.cwd();
    try {
      process.chdir(repo);
      await work!.handler("7 --timeout 5", cmdCtx(seen));
    } finally {
      process.chdir(realCwd);
      await rm(repo, { recursive: true, force: true });
    }
    assert(
      !seen.some((m) => m.includes("is not a /work argument") || m.includes("usage:")),
      `/work 7 --timeout 5 is not refused — its minutes are the flag's value, not a stray token (got ${JSON.stringify(seen)})`,
    );
    assert(
      seen.some((m) => m.startsWith("work-lean #7:")),
      `/work 7 --timeout 5 ran and reported its own result (got ${JSON.stringify(seen)})`,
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
