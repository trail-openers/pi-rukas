/** Run one child-written script against the merged and base trees. */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../exec.ts";
import type { VerbContext } from "../headless/verb.ts";
import { insideGitDir, proofCheckEnv } from "../lean-direct-proof-review-checks.ts";
import {
  closeScratch,
  layChecks,
  openScratch,
  readChecks,
  trackedAt,
} from "../lean-direct-proof-review-tree.ts";
import { importEnv } from "../lean-import-env.ts";
import { NO_HOOKS } from "../lean/submodule-reads.ts";
import { fenceText } from "../lean/text-fence.ts";
import { cleanupDriverWorktreeSync } from "../worktree-deletion-audit.ts";
import { type ChildSeams, type ChildSession, dispatchChild } from "./child.ts";
import { proofDeps as deps, layable, trustSetup } from "./deps.ts";
import { saveEvidence } from "./evidence.ts";
import type { Fact, FactState, MergeCheckInput, MergedTree } from "./types.ts";

const RUN_TIMEOUT_MS = 15 * 60_000;
const OUTPUT_MAX = 4 * 1024 * 1024;
type Script = { path: string; checks: Map<string, Buffer>; text: string };
type ScriptRead =
  | { ok: true; script: Script }
  | { ok: false; kind: "invalid" | "none" | "refused"; why: string };
type ScriptRun = { code: number | null; timedOut: boolean; output: string };

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function fact(
  started: number,
  state: FactState,
  why: string,
  detail?: Record<string, unknown>,
): Fact {
  return {
    name: "run",
    state,
    why,
    seconds: (Date.now() - started) / 1000,
    ...(detail === undefined ? {} : { detail }),
  };
}

/**
 * Files whose change leaves nothing to run: documents a host never reads as input (prompts and
 * requirement lists elsewhere do count), and test files, which the full check has just run for real.
 */
function nothingToRun(changed: readonly string[]): boolean {
  const kinds = [
    /^docs\/.+\.(?:md|adoc|png|jpe?g|gif|svg|webp|bmp|avif|tiff?|ico)$/i,
    /^(?:README|CHANGELOG|CONTRIBUTING|SECURITY|LICENSE)(?:\.(?:md|txt|adoc))?$/i,
    /[._](?:test|spec)\.(?:[cm]?[jt]sx?|rs|py|go|sh)$/i,
    /(?:^|\/)(?:tests|__tests__)\/.+\.(?:[cm]?[jt]sx?|rs|py|go)$/i,
  ];
  return changed.every((file) => kinds.some((kind) => kind.test(file)));
}

/** What still counts as a real run when the whole program needs a service that is not here. */
const REACH = [
  "The driver runs your script itself, outside your session. The script gets no credentials and may get no network; a bare repository it creates is a real git remote.",
  "When the whole program needs an outside service that is not here, start at the smallest real entry that reaches the changed code: a subcommand, another option, or a call of the changed function from the built or imported module, with real files, git and processes around it. What is out of reach stays out and is printed; it is never replaced. NONE is right only when no changed line can run without that service.",
].join(" ");

function prompt(ticket: string, diff: string, tree: MergedTree): string {
  return [
    "Write ONE new shell script for a real merge-check run. Your cwd is a scratch clone at the merged commit.",
    `Ticket:\n${fenceText(ticket, 12_000)}`,
    `Range: ${tree.baseSha}..${tree.mergedSha}. Changed paths:\n${fenceText(tree.changed.join("\n"), 8_000)}`,
    `Read the complete diff with git diff ${tree.baseSha}..${tree.mergedSha}. Diff supplied here:\n${fenceText(diff, 30_000)}`,
    "Run the real built program, tool, image or service that the change touches, the way a user or host would, and check what the ticket promises. When it needs an instance or a configuration, let the project's own setup command create it, with values of your own; never write a program that stands in for one of the project's or the host's. Never use a fake, stub or mock path or a project unit test. PATH may name real project tools, but do not put an executable of your own on PATH. Do not edit tracked files.",
    REACH,
    "Print what was observed. Exit non-zero when the behaviour is wrong.",
    "End with exactly one line: RUN: <relative script path> | <what it runs>, or RUN: NONE | <why it cannot be run here>.",
  ].join("\n\n");
}

/** Read shell words without treating quoted or commented prose as commands. */
function shellWords(text: string): string[] {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: string | undefined;
  let escaped = false;
  let comment = false;
  const flush = () => {
    if (started) words.push(word);
    word = "";
    started = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] ?? "";
    if (comment) {
      if (c === "\n") {
        comment = false;
        flush();
      }
      continue;
    }
    if (escaped) {
      word += c;
      started = true;
      escaped = false;
      continue;
    }
    if (c === "\\" && quote !== "'") {
      escaped = true;
      started = true;
      continue;
    }
    if (quote !== undefined) {
      if (c === quote) quote = undefined;
      else word += c;
      started = true;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      started = true;
      continue;
    }
    if (c === "#" && !started) {
      comment = true;
      continue;
    }
    if (/\s/.test(c) || ";|&<>()".includes(c)) {
      flush();
      continue;
    }
    word += c;
    started = true;
  }
  flush();
  return words;
}

function writesOwnExecutable(text: string): boolean {
  const lines = text.split(/\r?\n/);
  const commands = lines.filter((line) => !/^\s*#/.test(line)).join("\n");
  if (
    /(?:^|[;\n&|])\s*chmod\s+[^\n;|&]*(?:\+[a-z]*x|\b[0-7]*[1-7]\b)/im.test(commands) ||
    /(?:^|[;\n&|])\s*install\s+[^\n;|&]*(?:-m(?:\s|=|\d)|--mode=)/im.test(commands)
  )
    return true;
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i] ?? "";
    if (/^\s*#/.test(header)) continue;
    const marker = /<<-?\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/.exec(header);
    if (marker === null || !/(?:>|\btee\b)/.test(header)) continue;
    const delimiter = marker[1] ?? marker[2] ?? marker[3];
    if (delimiter !== undefined && /^\s*#!\//.test(lines[i + 1] ?? "")) return true;
  }
  return text
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n/)
    .some(
      (line) =>
        !/^\s*#/.test(line) &&
        /(?:^|[;\n&|])\s*(?:printf|echo)\b/.test(line) &&
        (line.includes(">") || /\btee\b/.test(line)) &&
        /#!\//.test(line),
    );
}

function writtenPaths(text: string, scratch: string): Set<string> {
  const paths = new Set<string>();
  const add = (target: string | undefined) => {
    const relative = target === undefined ? undefined : inside(scratch, target);
    if (relative !== undefined) paths.add(relative);
  };
  const redirect = />>?\s*(?:"([^"]+)"|'([^']+)'|([^\s;|&]+))/g;
  for (const match of text.matchAll(redirect)) add(match[1] ?? match[2] ?? match[3]);
  const commands = text
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  const writeCommand = /(?:^|[;\n&|])\s*(tee|install|cp|mv|touch)\s+([^\n;|&]+)/gm;
  for (const match of commands.matchAll(writeCommand)) {
    const args = shellWords(match[2] ?? "");
    const targets =
      match[1] === "tee" || match[1] === "touch"
        ? args.filter((arg) => !arg.startsWith("-"))
        : args.slice(-1);
    targets.forEach(add);
  }
  return paths;
}

function inside(root: string, candidate: string): string | undefined {
  const relative = path.relative(root, path.resolve(root, candidate));
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    return undefined;
  return relative.split(path.sep).join("/");
}

function fakePath(word: string): boolean {
  const bad = new Set(["fake", "stub", "mock"]);
  const parts = word.split(/[\\/]/);
  if (parts.some((part) => bad.has(part.toLowerCase()))) return true;
  return (parts.at(-1) ?? "").split(/[-_.]+/).some((part) => bad.has(part.toLowerCase()));
}

function scriptRefusal(text: string, scratch: string): string | undefined {
  const words = shellWords(text);
  if (words.some((word) => /^PATH(?:=|\+=)/.test(word)) && writesOwnExecutable(text))
    return "the script puts an executable of its own on PATH";
  const written = writtenPaths(text, scratch);
  for (const word of words) {
    if (!fakePath(word)) continue;
    const relative = inside(scratch, word);
    if (relative === undefined) continue;
    if (existsSync(path.resolve(scratch, word)) || written.has(relative))
      return "the script names a fake, stub or mock path";
  }
  return undefined;
}

async function readScript(
  reply: string,
  scratch: string,
  source: string,
  tree: MergedTree,
): Promise<ScriptRead> {
  const lines = reply
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("RUN:"));
  if (lines.length !== 1) return { ok: false, kind: "invalid", why: "expected one RUN line" };
  const m = /^RUN: ([^|]+?) \| (.+)$/.exec(lines[0] ?? "");
  if (m === null) return { ok: false, kind: "invalid", why: "unreadable RUN line" };
  const raw = (m[1] ?? "").trim();
  if (raw === "NONE") return { ok: false, kind: "none", why: m[2] ?? "cannot run here" };
  const rel = path
    .normalize(path.isAbsolute(raw) ? path.relative(scratch, raw) : raw)
    .split(path.sep)
    .join("/");
  if (
    path.isAbsolute(rel) ||
    rel === "" ||
    rel === "." ||
    rel === ".." ||
    rel.startsWith("../") ||
    insideGitDir(rel)
  )
    return { ok: false, kind: "refused", why: "the script path leaves the scratch tree" };
  const checks = readChecks(scratch, [rel]);
  const bytes = checks.get(rel);
  if (bytes === undefined)
    return { ok: false, kind: "invalid", why: "the named script is not a readable file" };
  if (await trackedAt(deps, source, [tree.mergedSha, tree.baseSha], rel))
    return { ok: false, kind: "refused", why: "the script is tracked at the merged or base tree" };
  const text = bytes.toString("utf8");
  const refused = scriptRefusal(text, scratch);
  if (refused !== undefined) return { ok: false, kind: "refused", why: refused };
  return { ok: true, script: { path: rel, checks, text } };
}

/** Whether a tree still holds the bytes of `at`, read with the driver's own git dir: the tree's is untrusted. */
async function treeProblem(source: string, cwd: string, at: string): Promise<string | undefined> {
  const own = mkdtempSync(path.join(tmpdir(), "merge-check-index-"));
  const clean = proofCheckEnv();
  try {
    const env = {
      ...clean.env,
      GIT_DIR: path.join(source, ".git"),
      GIT_WORK_TREE: cwd,
      GIT_INDEX_FILE: path.join(own, "index"),
    };
    const git = async (...argv: string[]) =>
      (await execp("git", { argv: [...NO_HOOKS, ...argv], cwd: own, env })).stdout.trim();
    await git("read-tree", at);
    return (await git("diff", "--name-only", "--no-ext-diff", "--ignore-submodules=all")) === ""
      ? undefined
      : "the script edits tracked files";
  } finally {
    clean.dispose();
    cleanupDriverWorktreeSync({ command: "merge-check/run.ts", target: own }, () =>
      rmSync(own, { recursive: true, force: true }),
    );
  }
}

/** Replace a tree a child or its script wrote to by a fresh clone that holds only the script. */
async function freshTree(source: string, dir: string, at: string, script: Script): Promise<void> {
  closeScratch(dir);
  if (!(await openScratch(deps, source, dir, at))) throw new Error("could not open a fresh tree");
  if (!layable(dir, script.path))
    throw new Error("the script's path is not a new file of the tree");
  if (!(await layChecks(deps, source, dir, at, script.checks)))
    throw new Error("could not lay the script on a fresh tree");
}

async function runScript(cwd: string, script: string, env: NodeJS.ProcessEnv): Promise<ScriptRun> {
  try {
    const r = await execp("bash", {
      argv: ["--", script],
      cwd,
      env: { ...env, ...importEnv(cwd, { ...process.env, ...env }) },
      timeout: RUN_TIMEOUT_MS,
      killGroup: true,
      maxBuffer: OUTPUT_MAX,
    });
    return { code: 0, timedOut: false, output: `${r.stdout}\n${r.stderr}` };
  } catch (err) {
    const e = err as { code?: unknown; killed?: boolean; stdout?: string; stderr?: string };
    return {
      code: typeof e.code === "number" ? e.code : null,
      timedOut: e.killed === true,
      output: `${e.stdout ?? ""}\n${e.stderr || message(err)}`,
    };
  }
}

function output(run: ScriptRun): string {
  return `exit=${String(run.code)} timedOut=${String(run.timedOut)}\n${run.output}`;
}

type Save = (name: string, data: string | Buffer) => void;

async function openSession(
  input: MergeCheckInput,
  tree: MergedTree,
  scratch: string,
  seams: ChildSeams,
  save: Save,
): Promise<ChildSession> {
  const diff = await execp("git", {
    argv: ["diff", "--no-ext-diff", tree.baseSha, tree.mergedSha],
    cwd: tree.scratchRepo,
  });
  const brief = prompt(input.ticket, `${diff.stdout}\n${diff.stderr}`, tree);
  save("run-prompt.txt", brief);
  return dispatchChild(brief, scratch, input.repoRoot, seams);
}

/** The script of a new session, which is asked again once for an unreadable answer and once after NONE. */
async function firstScript(
  session: ChildSession,
  scratch: string,
  tree: MergedTree,
  save: Save,
): Promise<ScriptRead> {
  const source = tree.scratchRepo;
  save("run-reply.txt", session.result.text ?? "");
  if (!session.result.ok) return { ok: false, kind: "refused", why: "the run child failed" };
  if ((await treeProblem(source, scratch, tree.mergedSha)) !== undefined)
    return { ok: false, kind: "refused", why: "the child edited tracked files" };
  let read = await readScript(session.result.text ?? "", scratch, source, tree);
  if (!read.ok && read.kind === "invalid") {
    const again = await session.continue(
      `Your answer could not be used: ${read.why}. Reply with exactly one line, RUN: <script path> | <what it shows>, or RUN: NONE | <why>.`,
    );
    save("run-reply-2.txt", again.ok ? again.text : JSON.stringify(again));
    if (again.ok) read = await readScript(again.text, scratch, source, tree);
  }
  if (!read.ok && read.kind === "none") {
    const again = await session.continue(
      `You answered that nothing can run here: ${read.why}. ${REACH} Write that script now and reply with its RUN line. If truly no changed line can run, reply RUN: NONE | <which lines, and what each needs>.`,
    );
    save("run-reply-3.txt", again.ok ? again.text : JSON.stringify(again));
    if (again.ok) read = await readScript(again.text, scratch, source, tree);
  }
  return read;
}

export async function realRun(
  input: MergeCheckInput,
  tree: MergedTree,
  ctx: VerbContext,
  seams: ChildSeams = {},
): Promise<Fact> {
  const started = Date.now();
  if (nothingToRun(tree.changed))
    return fact(started, "notNeeded", "only documents, images or tests changed");
  const source = tree.scratchRepo;
  const scratch = mkdtempSync(path.join(tmpdir(), "merge-check-run-"));
  let baseScratch: string | undefined;
  let session: ChildSession | undefined;
  let checkEnv: ReturnType<typeof proofCheckEnv> | undefined;
  const save = (name: string, data: string | Buffer) => saveEvidence(input.evidenceDir, name, data);
  try {
    ctx.host.sendUserMessage("merge-check: real run", { deliverAs: "steer" });
    trustSetup(source, input.repoRoot);
    if (!(await openScratch(deps, source, scratch, tree.mergedSha)))
      throw new Error("could not open the merged scratch tree");
    const { path: again, text } = input.prior?.run ?? { path: undefined, text: "" };
    let script: Script;
    if (again !== undefined) {
      if (inside(scratch, again) !== again || insideGitDir(again))
        return fact(started, "unavailable", "the script of the first run has no usable path");
      script = { path: again, text, checks: new Map([[again, Buffer.from(text)]]) };
    } else {
      session = await openSession(input, tree, scratch, seams, save);
      const read = await firstScript(session, scratch, tree, save);
      if (!read.ok) return fact(started, "unavailable", read.why);
      script = read.script;
    }
    save("run-script.sh", script.text);
    checkEnv = proofCheckEnv();
    // A repository the script makes for itself is a real remote; every other transport stays refused.
    checkEnv.env.GIT_ALLOW_PROTOCOL = "file";
    await freshTree(source, scratch, tree.mergedSha, script);
    let merged = await runScript(scratch, script.path, checkEnv.env);
    save("run-merged-1.out", output(merged));
    if ((await treeProblem(source, scratch, tree.mergedSha)) !== undefined)
      return fact(started, "unavailable", "the script edits tracked files");
    if (merged.timedOut || merged.code === null)
      return fact(started, "unavailable", "the merged script did not produce an exit code");
    let corrected = false;
    if (merged.code !== 0 && session !== undefined) {
      const correction = [
        `The merged run exited ${String(merged.code)}. Observed output:\n${fenceText(merged.output, 12_000)}`,
        "Correct your script ONCE. It must still run the real changed behaviour, print observations, and exit non-zero when wrong. Do not edit tracked files or use fake paths. Reply with exactly one RUN line for the corrected script, or RUN: NONE | <why>.",
      ].join("\n\n");
      save("run-correction-prompt.txt", correction);
      const again = await session.continue(correction);
      save("run-correction-reply.txt", again.ok ? again.text : JSON.stringify(again));
      if (!again.ok)
        return fact(
          started,
          "unavailable",
          `the merged script failed and correction failed: ${again.reason}`,
        );
      const read = await readScript(again.text, scratch, source, tree);
      if (!read.ok) {
        if (read.kind === "invalid")
          return fact(
            started,
            "failed",
            `the merged script failed; correction was unreadable: ${read.why}`,
          );
        return fact(started, "unavailable", read.why);
      }
      script = read.script;
      corrected = true;
      save("run-script-corrected.sh", script.text);
      if ((await treeProblem(source, scratch, tree.mergedSha)) !== undefined)
        return fact(started, "unavailable", "the correction edited tracked files");
      await freshTree(source, scratch, tree.mergedSha, script);
      merged = await runScript(scratch, script.path, checkEnv.env);
      save("run-merged-2.out", output(merged));
      if ((await treeProblem(source, scratch, tree.mergedSha)) !== undefined)
        return fact(started, "unavailable", "the corrected script edits tracked files");
      if (merged.timedOut || merged.code === null)
        return fact(started, "unavailable", "the corrected script did not produce an exit code");
    }
    if (merged.code !== 0)
      return fact(started, "failed", `the merged script exited ${String(merged.code)}`, {
        script: script.path,
        corrected,
      });
    baseScratch = `${scratch}-base`;
    await freshTree(source, baseScratch, tree.baseSha, script);
    const base = await runScript(baseScratch, script.path, checkEnv.env);
    save("run-base.out", output(base));
    if ((await treeProblem(source, baseScratch, tree.baseSha)) !== undefined)
      return fact(started, "unavailable", "the script edits tracked files at base");
    if (base.timedOut || base.code === null)
      return fact(started, "unavailable", "the base script did not produce an exit code");
    return fact(started, "ok", "the real run passed on the merged tree", {
      script: script.path,
      corrected,
      onBase: base.code === 0 ? "green" : "red",
    });
  } catch (err) {
    return fact(started, "unavailable", `run could not be established: ${message(err)}`);
  } finally {
    checkEnv?.dispose();
    session?.close();
    closeScratch(scratch);
    if (baseScratch !== undefined) closeScratch(baseScratch);
  }
}
