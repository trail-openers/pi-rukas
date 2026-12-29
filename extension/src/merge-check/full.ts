/** Run the project's full check with the merged/base attribution rule. */
import { execp } from "../exec.ts";
import { loadWorkConfig } from "../lean/config.ts";
import { TIER_TIMEOUT_MS, tierTimeoutMs } from "../lean/tier-minutes.ts";
import { renderRosterCommand } from "../lean/verify-roster-command.ts";
import { runTier } from "../lean/verify-steps.ts";
import type { VerifyExec } from "../lean/verify-types.ts";
import { closeScratchTree, openScratchTree } from "./merge.ts";
import type { Fact, MergeCheckInput, MergedTree } from "./types.ts";

interface Observation {
  code: number | null;
  output: string;
}

interface Attempt extends Observation {
  tree: "merged" | "base";
  attempt: number;
}

export interface FullFactDeps {
  exec?: VerifyExec;
  timeoutMs?: number;
  openScratchTree?: typeof openScratchTree;
}

function text(err: unknown): string {
  if (typeof err !== "object" || err === null) return String(err);
  const e = err as { stdout?: unknown; stderr?: unknown; message?: unknown };
  return [e.stdout, e.stderr, e.message].filter((v) => typeof v === "string").join("\n");
}

function elapsed(start: number): number {
  return Math.round((Date.now() - start) / 100) / 10;
}

const SHELL_SYNTAX = /[;&|`$<>"'\\\n\r]/;

function shellQuote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** Render placeholders with lean's roster renderer, without losing argv or shell quoting. */
function renderCommand(template: string, cwd: string): string {
  if (!template.includes("{dir}") && !template.includes("{report}")) return template;
  const rendered = renderRosterCommand({ roster: template }, cwd);
  if ("reason" in rendered) throw new Error(rendered.reason);
  if (SHELL_SYNTAX.test(template)) {
    // verify.full is a shell tier when it carries shell syntax. The roster
    // renderer still supplies the same report path for this substitution.
    return template.split("{dir}").join(cwd).split("{report}").join(rendered.report);
  }
  return [rendered.bin, ...rendered.args].map(shellQuote).join(" ");
}

async function runOne(
  exec: VerifyExec,
  command: string,
  cwd: string,
  timeoutMs: number,
  tree: "merged" | "base",
  attempt: number,
  attempts: Attempt[],
): Promise<"pass" | "fail" | "infra"> {
  let last: Observation = { code: null, output: "" };
  const wrapped: VerifyExec = async (cmd, opts) => {
    try {
      const result = await exec(cmd, opts);
      last = { code: 0, output: [result.stdout, result.stderr].filter(Boolean).join("\n") };
      return result;
    } catch (err) {
      const e = err as { code?: unknown };
      last = {
        code: typeof e.code === "number" ? e.code : null,
        output: text(err) || String(err),
      };
      throw err;
    }
  };
  try {
    const result = await runTier("full", command, cwd, wrapped, timeoutMs);
    attempts.push({ tree, attempt, ...last });
    return result.kind === "pass" ? "pass" : "fail";
  } catch (err) {
    attempts.push({ tree, attempt, ...last, output: last.output || text(err) || String(err) });
    return "infra";
  }
}

function detail(command: string, attempts: Attempt[]): Record<string, unknown> {
  return {
    command,
    attempts,
    output: attempts.map((a) => `[${a.tree} ${a.attempt}]\n${a.output}`).join("\n"),
  };
}

/** A red merged check is retried once before the base is used for attribution. */
export async function fullFact(
  input: MergeCheckInput,
  tree: MergedTree,
  deps: FullFactDeps = {},
): Promise<Fact> {
  const start = Date.now();
  const attempts: Attempt[] = [];
  let command = "";
  const exec = deps.exec ?? execp;
  let timeoutMs = deps.timeoutMs ?? TIER_TIMEOUT_MS;
  try {
    if (input.checkCommand !== undefined) {
      command = input.checkCommand.trim();
    } else {
      const config = await loadWorkConfig(execp, tree.scratchRepo, tree.baseSha);
      command = (config.verify.full ?? "").trim();
      timeoutMs = deps.timeoutMs ?? tierTimeoutMs(config.verify);
    }
    if (command === "") {
      return {
        name: "full",
        state: "unavailable",
        why: "no full check configured",
        seconds: elapsed(start),
        detail: detail("", attempts),
      };
    }
    const first = await runOne(
      exec,
      renderCommand(command, tree.scratchRepo),
      tree.scratchRepo,
      timeoutMs,
      "merged",
      1,
      attempts,
    );
    if (first === "infra") {
      return {
        name: "full",
        state: "unavailable",
        why: "the full check could not be executed",
        seconds: elapsed(start),
        detail: detail(command, attempts),
      };
    }
    if (first === "pass") {
      return {
        name: "full",
        state: "ok",
        why: "full check passed on the merged tree",
        seconds: elapsed(start),
        detail: detail(command, attempts),
      };
    }
    // A fresh clone: what the first run left behind must not make the second one pass.
    const again = await (deps.openScratchTree ?? openScratchTree)(
      tree,
      "full-retry",
      tree.mergedSha,
      input.repoRoot,
    );
    let second: Awaited<ReturnType<typeof runOne>>;
    try {
      second = await runOne(
        exec,
        renderCommand(command, again.scratchRepo),
        again.scratchRepo,
        timeoutMs,
        "merged",
        2,
        attempts,
      );
    } finally {
      closeScratchTree(again);
    }
    if (second === "infra") {
      return {
        name: "full",
        state: "unavailable",
        why: "the full-check retry could not be executed",
        seconds: elapsed(start),
        detail: detail(command, attempts),
      };
    }
    if (second === "pass") {
      return {
        name: "full",
        state: "ok",
        why: "full check passed on retry",
        seconds: elapsed(start),
        detail: detail(command, attempts),
      };
    }
    const base = await (deps.openScratchTree ?? openScratchTree)(
      tree,
      "full-base",
      tree.baseSha,
      input.repoRoot,
    );
    try {
      const baseResult = await runOne(
        exec,
        renderCommand(command, base.scratchRepo),
        base.scratchRepo,
        timeoutMs,
        "base",
        1,
        attempts,
      );
      const mergedExit = attempts.filter((a) => a.tree === "merged").at(-1)?.code;
      const baseExit = attempts.at(-1)?.code;
      if (baseResult === "infra") {
        return {
          name: "full",
          state: "unavailable",
          why: "the base full check could not be executed",
          seconds: elapsed(start),
          detail: detail(command, attempts),
        };
      }
      if (baseResult === "pass") {
        return {
          name: "full",
          state: "failed",
          why: "full check is red on the merged tree and green on the base",
          seconds: elapsed(start),
          detail: detail(command, attempts),
        };
      }
      if (baseExit === mergedExit) {
        return {
          name: "full",
          state: "unavailable",
          why: "main is red already",
          seconds: elapsed(start),
          detail: detail(command, attempts),
        };
      }
      return {
        name: "full",
        state: "failed",
        why: `full check exit changed from base ${String(baseExit)} to merged ${String(mergedExit)}`,
        seconds: elapsed(start),
        detail: detail(command, attempts),
      };
    } finally {
      closeScratchTree(base);
    }
  } catch (err) {
    return {
      name: "full",
      state: "unavailable",
      why: `could not run the full check: ${err instanceof Error ? err.message : String(err)}`,
      seconds: elapsed(start),
      detail: detail(command, attempts),
    };
  }
}
