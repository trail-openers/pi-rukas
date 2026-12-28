/** Headless merge-check verb: deterministic facts, a verdict, and evidence. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  type FactRunner,
  type MergeCheckDeps,
  type MergeCheckResult,
  runMergeCheck,
} from "../merge-check/check.ts";
import type { CiStatus, MergeCheckCiInput } from "../merge-check/ci.ts";
import { fixRound, priorRound } from "../merge-check/fix.ts";
import { provenReview } from "../merge-check/review.ts";
import { realRun } from "../merge-check/run.ts";
import type { MergeCheckInput } from "../merge-check/types.ts";
import { EXIT } from "./exit-code.ts";
import { type VerbContext, type VerbOutcome, badArguments, parseFlags } from "./verb.ts";

export const MERGE_CHECK_FLAGS = [
  "--base",
  "--head",
  "--pr",
  "--ticket",
  "--ci",
  "--check",
  "--evidence",
  "--fix-round",
  "--recheck",
  "--json",
] as const;

export interface MergeCheckSeams extends Partial<MergeCheckDeps> {
  fix?: typeof fixRound;
  check?: (input: MergeCheckCiInput, deps: MergeCheckDeps) => Promise<MergeCheckResult>;
}

function crash(message: string): VerbOutcome {
  return {
    exitCode: EXIT.crash,
    doc: { subcommand: "merge-check", exitCode: EXIT.crash, error: { code: "crash", message } },
  };
}

/** Parse the verb and inject child facts without making them part of its CLI. */
export async function runMergeCheckVerb(
  argv: readonly string[],
  ctx: VerbContext,
  seams: MergeCheckSeams = {},
): Promise<VerbOutcome> {
  const parsed = parseFlags(argv, {
    bool: ["--json"],
    value: [
      "--base",
      "--head",
      "--pr",
      "--ticket",
      "--ci",
      "--check",
      "--evidence",
      "--fix-round",
      "--recheck",
    ],
  });
  if ("error" in parsed) return badArguments(parsed.error);
  if (parsed.positional.length > 0)
    return badArguments(`unexpected argument "${parsed.positional[0]}"`);
  const base = parsed.value.get("--base");
  const head = parsed.value.get("--head");
  if (base === undefined || head === undefined || base === "" || head === "")
    return badArguments("merge-check needs --base and --head");
  const prText = parsed.value.get("--pr");
  const pr = prText === undefined ? undefined : Number(prText);
  if (pr !== undefined && (!Number.isInteger(pr) || pr <= 0))
    return badArguments(`invalid --pr "${prText}"`);
  const ciText = parsed.value.get("--ci");
  if (ciText !== undefined && !["green", "red", "pending"].includes(ciText))
    return badArguments("--ci must be green, red or pending");
  let ticket = "";
  const ticketFile = parsed.value.get("--ticket");
  if (ticketFile !== undefined) {
    try {
      ticket = await readFile(path.resolve(ctx.repoRoot, ticketFile), "utf8");
    } catch (err) {
      return badArguments(
        `could not read --ticket: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  const evidence = parsed.value.get("--evidence");
  const checkCommand = parsed.value.get("--check");
  const input: MergeCheckCiInput = {
    repoRoot: ctx.repoRoot,
    base,
    head,
    ticket,
    ...(checkCommand === undefined ? {} : { checkCommand }),
    ...(evidence === undefined ? {} : { evidenceDir: path.resolve(ctx.repoRoot, evidence) }),
    ...(pr === undefined ? {} : { pr }),
    ...(ciText === undefined ? {} : { ci: ciText as CiStatus }),
  };
  const fixDir = parsed.value.get("--fix-round");
  const recheckDir = parsed.value.get("--recheck");
  if (fixDir !== undefined && recheckDir !== undefined)
    return badArguments("--fix-round and --recheck are two separate steps");
  if (fixDir !== undefined) {
    try {
      const fix = await (seams.fix ?? fixRound)(input, path.resolve(ctx.repoRoot, fixDir), ctx);
      const exitCode = fix.state === "fixed" ? EXIT.merged : EXIT.handoff;
      ctx.host.sendUserMessage(`merge-check: fix round ${fix.state}`, { deliverAs: "steer" });
      return { exitCode, doc: { subcommand: "merge-check", exitCode, fix } };
    } catch (err) {
      return crash(err instanceof Error ? err.message : String(err));
    }
  }
  if (recheckDir !== undefined) {
    try {
      input.prior = priorRound(path.resolve(ctx.repoRoot, recheckDir));
    } catch (err) {
      return badArguments(`--recheck: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const deps: MergeCheckDeps = {
    run: seams.run ?? ((i: MergeCheckInput, t) => realRun(i, t, ctx)),
    review: seams.review ?? ((i: MergeCheckInput, t) => provenReview(i, t, ctx)),
    makeMergedTree: seams.makeMergedTree,
    personFact: seams.personFact,
    ciFact: seams.ciFact,
    fullFact: seams.fullFact,
    openScratchTree: seams.openScratchTree,
  };
  try {
    const result = await (seams.check ?? runMergeCheck)(input, deps);
    const exitCode =
      result.verdict === "pass" ? EXIT.merged : result.verdict === "no" ? EXIT.handoff : 20;
    const doc = { subcommand: "merge-check", exitCode, ...result };
    ctx.host.sendUserMessage(`merge-check: ${result.verdict} (exit ${exitCode})`, {
      deliverAs: "steer",
    });
    return { exitCode, doc };
  } catch (err) {
    return crash(err instanceof Error ? err.message : String(err));
  }
}
