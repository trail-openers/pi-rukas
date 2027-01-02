/**
 * headless/work-lean-plan — the lean verbs' argv judged, before any tier starts
 * (#2837), split out of `work-lean.ts` so neither file carries two contracts
 * (AGENTS.md §12).
 *
 * This is the one place that says whether a `work` / `work-lean` argv is a RUN or
 * a REFUSAL, and the supervised composition (`lean-run.ts`) calls it BEFORE it
 * spawns a child or arms a wedge timer: a refusal is the run's own answer, and
 * re-spawning a process for argv the parser already rejected — or letting the
 * guarantee project a `not-started`/30 over it — would turn an argument mistake
 * into a crash. `runWorkLeanVerb` calls the same function with the same policy,
 * so the composition and the verb cannot disagree about what the same argv
 * means; the one policy a caller can set (`LeanVerbPolicy`) exists precisely so
 * the composition refuses what it cannot supervise rather than disagreeing.
 */
import { type CallerMerge, takeCallerMerge } from "../lean-caller-merge.ts";
import { takeCallerVerify } from "../lean-caller-verify-args.ts";
import { type CallerVerify, givenFlags } from "../lean-caller-verify.ts";
import { type Unprepared, takeUnprepared } from "../lean-unprepared.ts";
import { MINUTE_MS } from "../lean/deadline.ts";
import { applySpecIntakeFlag } from "../lean/spec-intake-switch.ts";
import { validateRequiredOutputs } from "../required-output-contract.ts";
import type { RequiredOutputItem } from "../required-output-types.ts";
import { netRefProblem } from "../work-driver-net-git.ts";
import { type VerbOutcome, badArguments, parseFlags } from "./verb.ts";
import { leanRefusalDocument } from "./work-answer.ts";
import { USAGE, WORK_LEAN_FLAGS, WORK_LEAN_VALUE_FLAGS } from "./work-lean.ts";

/**
 * The verb's argv judged, before any tier starts (#2837).
 *
 * The supervised composition has to know whether this argv is a RUN or a
 * REFUSAL before it spawns a child or arms a wedge timer: a refusal is the
 * run's own answer, and re-spawning a process for argv the parser already
 * rejected — or letting the guarantee project a `not-started`/30 over it —
 * would turn an argument mistake into a crash. So the judgement is one function
 * the composition calls first and the verb calls through `runWorkLeanVerb`.
 */
export interface LeanVerbPlan {
  /** The single positional issue number, when the argv named one. */
  issue?: number;
  json: boolean;
  timeoutMs?: number;
  merge?: CallerMerge;
  askedUnprepared?: string;
  unprepared?: Unprepared;
  commands?: CallerVerify;
  specIntake?: string;
  requiredOutputs?: readonly RequiredOutputItem[];
  /** `--restart`: a finished record gives way to a new attempt (see `lean/run-opts.ts`). */
  restart?: boolean;
  /**
   * `--base <branch>`: the run stacks on this branch, and its PR opens against it (see
   * `lean/run-opts.ts`). The name is judged here as an argument; whether the remote HOLDS it is a
   * git fact the seed answers, before any step of work.
   */
  base?: string;
  /** `--continue-pr`: adopt the issue's open PR instead of running the engine (see `lean/continue-pr.ts`). */
  continuePr?: boolean;
  /**
   * `--adopt <branch-or-commit>` (#2929): the run adopts an existing head instead of building one
   * (see `lean/adopt.ts`). The PLAN carries the caller's rev verbatim — the entry check resolves
   * it, and a plan that resolved it here would judge git from the parser.
   */
  adopt?: string;
  /** The refusal this argv earns, and nothing else happens when it is set.
   * `undefined` when the argv is a run. */
  refusal?: VerbOutcome;
}

/** How the caller wants the argv judged.
 *
 * `allowEntryFlags` is the entry flags' (`--restart`, `--continue-pr`, `--adopt`) policy:
 * the verb — what a host actually calls — accepts them (#2982). The supervised
 * composition passes `false`: it supervises THE RUN, and none of the three is that
 * run — `--restart` re-enters a finished record, `--continue-pr` never drives
 * the engine, and `--adopt` seeds one from bytes the composition never built — so a composition that supervised them would report a run it never
 * started. A refusal answers with the same plain `badArguments` shape an unknown
 * flag has always had: an unparsable-by-this-caller argument stays
 * distinguishable from every parsed value.
 */
export interface LeanVerbPolicy {
  /** Default true: the caller is the verb (or a test driving it) and the entry flags are its own. */
  allowEntryFlags?: boolean;
}

export function planLeanVerb(argv: readonly string[], policy?: LeanVerbPolicy): LeanVerbPlan {
  const p = parseFlags(argv, {
    bool: [...WORK_LEAN_FLAGS],
    value: [...WORK_LEAN_VALUE_FLAGS],
  });
  const merge = takeCallerMerge(argv, "error" in p ? undefined : p.value.get("--merge"));
  if ("error" in p) return { json: false, refusal: badArguments(p.error) };
  // A caller that does not speak the entry flags meets them as the unknown
  // argument they are for it — the same plain refusal, the same words, so the
  // judgement never depends on which roster happened to be in force.
  if (policy?.allowEntryFlags === false) {
    // #2929 — `--adopt` joins the entry flags: the composition supervises THE RUN, and an adoption
    // is the run's bytes decided before it — the same plain refusal shape as any unknown argument.
    for (const flag of ["--restart", "--continue-pr", "--adopt"] as const)
      if (p.bool.has(flag) || (flag === "--adopt" && p.value.has(flag)))
        return {
          json: false,
          refusal: badArguments(`unknown argument "${flag}"`),
        };
  }
  if (p.positional.length === 0 || !p.positional.every((t) => /^\d+$/.test(t))) {
    return { json: false, refusal: badArguments(USAGE) };
  }
  // #2837 decision (i) — one issue per lean run. `work` means lean now, and the
  // lean engine has no multi-issue grouping; the verb that takes several issues
  // is named in the refusal so a host is never left without the path it asked for.
  if (p.positional.length > 1) {
    return {
      json: p.bool.has("--json"),
      refusal: leanRefusalDocument(
        `work runs one issue; ${p.positional.length} were given — run the lean engine once per issue`,
      ),
    };
  }
  const issue = Number.parseInt(p.positional[0] as string, 10);
  if (!Number.isInteger(issue) || issue <= 0) {
    return { json: p.bool.has("--json"), refusal: badArguments(USAGE) };
  }
  // `--timeout <minutes>` means the same number to both engines, so it is
  // refused with the same words `work`'s parser uses and reaches the engine as
  // minutes × 60 000 — the same `timeoutMs` `runHeadless` gets.
  let timeoutMs: number | undefined;
  const rawTimeout = p.value.get("--timeout");
  if (rawTimeout !== undefined) {
    const minutes = Number(rawTimeout);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      return {
        json: p.bool.has("--json"),
        refusal: badArguments("--timeout needs minutes > 0"),
      };
    }
    timeoutMs = minutes * MINUTE_MS;
  }
  // `--base <branch>` is judged as an ARGUMENT here — a name git will not take as a ref is the
  // same kind of mistake as a non-positive `--timeout`, and refusing it now costs no network.
  // Whether the remote HOLDS the branch is decided later, by the seed, before any step of work.
  const base = p.value.get("--base");
  if (base !== undefined) {
    const problem = netRefProblem(base);
    if (problem !== undefined)
      return {
        json: p.bool.has("--json"),
        refusal: badArguments(`--base: ${problem}`),
      };
  }
  // Before anything starts, and before the next flag writes to the environment.
  if ("error" in merge) return { json: p.bool.has("--json"), refusal: badArguments(merge.error) };
  const asked = p.value.get("--unprepared");
  const unprepared = takeUnprepared(argv, asked);
  if ("error" in unprepared)
    return {
      json: p.bool.has("--json"),
      refusal: badArguments(unprepared.error),
    };
  const commands = takeCallerVerify(argv, p.value);
  if ("error" in commands)
    return {
      json: p.bool.has("--json"),
      refusal: badArguments(commands.error),
    };
  let requiredOutputs: readonly RequiredOutputItem[] | undefined;
  const rawRequiredOutputs = p.value.get("--required-outputs");
  if (rawRequiredOutputs !== undefined) {
    try {
      requiredOutputs = validateRequiredOutputs(JSON.parse(rawRequiredOutputs));
    } catch (err) {
      return {
        json: p.bool.has("--json"),
        refusal: badArguments(
          `--required-outputs: ${err instanceof Error ? err.message : String(err)}`,
        ),
      };
    }
  }
  // `--spec-intake <mode>` overrides both the env and the committed
  // `lean.specIntake` for THIS run: it is the host's word on whether a prose
  // ticket may be derived into a contract, and a host driving one issue at a
  // time should not have to edit the repo's config or the shared env to say it.
  // Written as late as it can be (see `applySpecIntakeFlag`) because `process.env`
  // is process-wide and a stale value would arm the next run in this host.
  const intakeRefusal = applySpecIntakeFlag(p.value.get("--spec-intake"));
  if (intakeRefusal !== undefined)
    return { json: p.bool.has("--json"), refusal: badArguments(intakeRefusal) };
  // The USAGE line renders the two entry flags as alternatives; asking for both is
  // an argument mistake, refused by the parser like any other, not two paths racing.
  if (p.bool.has("--restart") && p.bool.has("--continue-pr"))
    return {
      json: p.bool.has("--json"),
      refusal: badArguments("--restart and --continue-pr are exclusive; pick one"),
    };
  // `--adopt <branch-or-commit>` (#2929): the rev the caller named is kept verbatim — the entry
  // check (`lean/adopt.ts`) resolves it against the clone and refuses it there, because judging a
  // rev is a git read and the parser is the one place that must not do git before a run exists.
  // An empty value is an argument mistake here, where every other empty flag's is too.
  const adopt = p.value.get("--adopt");
  if (adopt !== undefined && adopt.trim() === "")
    return {
      json: p.bool.has("--json"),
      refusal: badArguments("--adopt needs a branch or commit"),
    };
  // `--restart` re-enters a finished record and `--adopt` seeds a new one from existing bytes; a
  // record cannot be both superseded and seeded in one entry, so the two are refused together the
  // way the USAGE line renders them: as alternatives.
  if (p.bool.has("--restart") && adopt !== undefined)
    return {
      json: p.bool.has("--json"),
      refusal: badArguments("--restart and --adopt are exclusive; pick one"),
    };
  if (p.bool.has("--continue-pr") && adopt !== undefined)
    return {
      json: p.bool.has("--json"),
      refusal: badArguments("--continue-pr and --adopt are exclusive; pick one"),
    };
  // The caller commands steer the BUILD — they give `direct`'s gate the test commands the base
  // commit does not state — and an adoption has no build: the head it adopts is the head the CI
  // tier runs. The combination is an argument mistake, refused like the other exclusions.
  if (adopt !== undefined && Object.keys(commands.value ?? {}).length > 0)
    return {
      json: p.bool.has("--json"),
      refusal: badArguments(
        `${givenFlags(commands.value).join(", ")} refused with --adopt: an adoption builds no head, so no caller command steers anything`,
      ),
    };
  // `--unprepared draft` runs a repository with no verify settings as a draft that verified
  // nothing, and it strips the gate config from every later step of the run. An adoption has no
  // such repository to draft and no build to excuse: the head it adopts is judged by the gate the
  // run itself executes, and a drafted adoption would certify a gate its steps never ran. Refused
  // like the other build-steering flags.
  if (adopt !== undefined && p.value.has("--unprepared"))
    return {
      json: p.bool.has("--json"),
      refusal: badArguments("--unprepared and --adopt are exclusive; an adoption drafts nothing"),
    };
  return {
    issue,
    json: p.bool.has("--json"),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(merge.value === undefined ? {} : { merge: merge.value }),
    ...(asked === undefined ? {} : { askedUnprepared: asked }),
    ...(unprepared.value === undefined ? {} : { unprepared: unprepared.value }),
    ...(commands.value === undefined ? {} : { commands: commands.value }),
    ...(p.value.get("--spec-intake") === undefined
      ? {}
      : { specIntake: p.value.get("--spec-intake") }),
    ...(requiredOutputs === undefined ? {} : { requiredOutputs }),
    ...(p.bool.has("--restart") ? { restart: true } : {}),
    ...(p.bool.has("--continue-pr") ? { continuePr: true } : {}),
    ...(adopt === undefined ? {} : { adopt }),
    ...(base === undefined ? {} : { base }),
  };
}
