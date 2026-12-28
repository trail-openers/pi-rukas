/** CI fact: caller status or the same forge reader used by lean's ci step. */
import type { Forge } from "../forge-types.ts";
import { ciDeps } from "../lean/ci-deps.ts";
import type { GlForge } from "../lean/ci-forge-gl.ts";
import { NO_CHECKS_REASON, checksRedReason } from "../lean/ci-tier.ts";
import type { HandlerCtx } from "../lean/engine.ts";
import { forgeFor } from "../lean/io.ts";
import type { VerifyExec } from "../lean/verify-types.ts";
import type { Fact, MergeCheckInput, MergedTree } from "./types.ts";

export type CiStatus = "green" | "red" | "pending";
export type MergeCheckCiInput = MergeCheckInput & { pr?: number; ci?: CiStatus };

export interface CiFactDeps {
  exec?: VerifyExec;
  forge?: (repoRoot: string) => Promise<Forge | undefined>;
  /** Test seam for the forge read; production uses checksRedReason. */
  read?: (pr: number, head: string, forge: Forge) => Promise<string | undefined>;
}

function elapsed(start: number): number {
  return Math.round((Date.now() - start) / 100) / 10;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function outputText(err: unknown): string {
  if (typeof err !== "object" || err === null) return String(err);
  const e = err as { stdout?: unknown; stderr?: unknown; message?: unknown };
  return (
    [e.stdout, e.stderr, e.message].filter((v) => typeof v === "string").join("\n") || message(err)
  );
}

function unavailable(reason: string, start: number, detail: Record<string, unknown>): Fact {
  return { name: "ci", state: "unavailable", why: reason, seconds: elapsed(start), detail };
}

/** Read CI for the exact merged head, or record the caller's explicit status. */
export async function ciFact(
  input: MergeCheckCiInput,
  tree: MergedTree,
  deps: CiFactDeps = {},
): Promise<Fact> {
  const start = Date.now();
  const detail: Record<string, unknown> = { headSha: tree.headSha };
  const output: string[] = [];
  if (input.ci !== undefined) {
    const state = input.ci === "green" ? "ok" : input.ci === "red" ? "failed" : "unavailable";
    return {
      name: "ci",
      state,
      why: `caller reported CI ${input.ci}`,
      seconds: elapsed(start),
      detail: { ...detail, source: "caller", status: input.ci, output: `CI ${input.ci}` },
    };
  }
  if (input.pr === undefined) {
    return unavailable("no CI status supplied (use --pr or --ci)", start, {
      ...detail,
      source: "none",
      output: "no CI status supplied",
    });
  }
  try {
    const forge = await (deps.forge ?? forgeFor)(input.repoRoot);
    if (forge === undefined || forge.forge === "unknown") {
      return unavailable("no readable forge for --pr", start, {
        ...detail,
        source: "forge",
        pr: input.pr,
        output: "no readable forge",
      });
    }
    const base = ciDeps();
    const exec: VerifyExec = async (cmd, opts) => {
      try {
        const result = await (deps.exec ?? base.exec)(cmd, opts);
        output.push([result.stdout, result.stderr].filter(Boolean).join("\n"));
        return result;
      } catch (err) {
        output.push(outputText(err));
        throw err;
      }
    };
    const reason =
      deps.read !== undefined
        ? await deps.read(input.pr, tree.headSha, forge)
        : await checksRedReason(
            {
              ...base,
              exec,
              forge: async () => forge,
              waitTimeoutMs: 0,
              sleep: async () => undefined,
            },
            // The poll reads only these two fields; the rest of HandlerCtx is irrelevant here.
            { run: { deadlineMs: undefined }, now: Date.now } as HandlerCtx,
            input.repoRoot,
            input.pr,
            tree.headSha,
            0,
            forge.forge === "gitlab",
            // The GitLab-only methods are not used on the GitHub arm.
            forge as GlForge,
          );
    if (reason === undefined) {
      return {
        name: "ci",
        state: "ok",
        why: `forge checks passed at ${tree.headSha.slice(0, 12)}`,
        seconds: elapsed(start),
        detail: {
          ...detail,
          source: "forge",
          pr: input.pr,
          output: output.join("\n") || "checks passed",
        },
      };
    }
    const missing =
      reason === NO_CHECKS_REASON ||
      /not the verified head|still pending|could not be read|unreadable|no full head/i.test(reason);
    return {
      name: "ci",
      state: missing ? "unavailable" : "failed",
      why: reason,
      seconds: elapsed(start),
      detail: { ...detail, source: "forge", pr: input.pr, output: output.join("\n") || reason },
    };
  } catch (err) {
    return unavailable(`could not read forge CI: ${message(err)}`, start, {
      ...detail,
      source: "forge",
      pr: input.pr,
      output: output.join("\n") || message(err),
    });
  }
}
