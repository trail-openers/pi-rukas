/**
 * headless/capabilities — the `--capabilities` answer (issue #1306): one
 * versioned JSON object describing what THIS build of pi-rukas-headless
 * supports, so a caller can check before starting a cycle and fail
 * closed on an unknown name instead of discovering a gap mid-run.
 *
 *   pi-rukas-headless --capabilities   (prints the object to stdout, exit 0)
 *
 * It starts no cycle, reads no project repository and makes no network call. The
 * shape is derived from the same live constants the runner itself reads:
 *
 *   - `version`    — package.json `version` (extension/package.json)
 *   - `commit`     — the commit the build was made from (build.ts): the
 *                    image's baked marker, else the install checkout's HEAD,
 *                    else null
 *   - `contracts`  — exit codes (exit-code.ts), the `--json` result schema
 *                    with its `cap` vocabulary (result.ts, caps.ts), NDJSON
 *                    progress with its stable kind subset (ndjson.ts)
 *   - `inputs`     — every `PI_ENSEMBLE_*` env input this build reads, with
 *                    type, default and scope (inputs.ts, #1326)
 *   - `files`      — the `.pi/*` project files a cycle reads (inputs.ts)
 *   - `features`   — named features a caller may depend on
 *   - `resources`  — the host budget and the parallelism limits a cycle
 *                    started now would run with (#1325, resource-budget.ts)
 *
 * The contract-version constants live on the contract modules themselves
 * (exit-code.ts, result.ts, ndjson.ts); this module reads whatever they export.
 */

import path from "node:path";
import { GATE_SEVERITIES } from "../lean/gate-severities.ts";
import { type ResourceReport, resourceReport } from "../resource-budget.ts";
import { strictOptIn } from "../work-cycle-trust.ts";
import { AGENTS_MD_FLAGS } from "./agents-md.ts";
import { ASK_FLAGS } from "./ask.ts";
import { INSTALL_ROOT, readBuildCommit, readBuildVersion } from "./build.ts";
import { capVocabulary } from "./caps.ts";
import { EXIT, EXIT_CODE_VERSION } from "./exit-code.ts";
import { FAILURE_KINDS } from "./failure.ts";
import { HEADLESS_FILES, HEADLESS_INPUTS } from "./inputs.ts";
import { LENS_REVIEW_FLAGS } from "./lens-review.ts";
import { MERGE_AUDIT_FLAGS } from "./merge-audit.ts";
import { MERGE_CHECK_FLAGS } from "./merge-check.ts";
import { NDJSON_STABLE_FIELDS, NDJSON_STABLE_VERSION, NDJSON_VERSION } from "./ndjson.ts";
import { PLAN_FLAGS } from "./plan.ts";
import { RESEARCH_FLAGS } from "./research.ts";
import { RESULT_SCHEMA_VERSION } from "./result.ts";
import { WIKI_FLAGS } from "./wiki.ts";
import { WORK_LEAN_FLAGS } from "./work-lean.ts";
/**
 * The version of the capabilities object itself. Bump on any change to the
 * answer's shape (added/removed top-level fields); the caller's drift test
 * (#1306) reads this and re-derives the answer from the live constants.
 * v2 (#1326): every input with type/default/scope, and `files`.
 * v3 (#2837): `verbs` gained a second verb key and `verbs.work` changed its
 * flag list — `work` publishes the lean flags. A key added to `verbs` is a
 * shape change, not an addition to one
 * field, so the version moves rather than rides the additive rule below.
 * v4 (#2950): the classic driver is deleted — its verb key and its two signal
 * exit codes leave the published set (exit-code contract v2).
 * v5: merge-audit adds its verb key and the unchecked exit code.
 * v6: ask adds its verb key.
 * Additive, no bump (docs/headless.md versioning rule): `resources` (#1325),
 * `contracts.resultSchema.failureKinds` (#1367), the S6 verbs (#1021),
 * `features.issueSpec`, the `wiki` verb (#2456).
 */
export const CAPABILITIES_VERSION = 6 as const;

export { HEADLESS_FILES, HEADLESS_INPUTS } from "./inputs.ts";
export { readBakedCommit, readBuildVersion } from "./build.ts";

/** The features a caller may depend on, as named booleans. */
export const HEADLESS_FEATURES = {
  /** #1189 — the result is taken from the driver's in-memory state, not the state file. */
  resultFromMemory: true,
  /** #1238 — a cycle that hits its deadline parks with a handoff (not a kill). */
  cycleDeadline: true,
  /** #1593 — the deadline also bounds the step in flight; the handoff runs in PI_ENSEMBLE_HANDOFF_TIMEOUT_MS after it. */
  cycleDeadlineHandoffAllowance: true,
  /** #1327 — `PI_ENSEMBLE_HANDOFF_CHANNEL=host` hands the handoff to the host via the result. */
  handoffChannel: true,
  /** #1327 — `--restart` overrides the attention gate and clears `needs-human-attention`. */
  restartClearsAttention: true,
  /** #1367 — the result's `failure` gives the reason behind its `cap` as stable fields. */
  failureReason: true,
  /** #1368 — the result's `usage.byRole` sums usage per role, failed dispatches included. */
  usageByRole: true,
  /**
   * The result's `usage` and each `usage.byRole` row carry `toolCalls` and
   * `toolErrors`, and each issue names its `driver` (`classic` | `lean`).
   */
  usageTools: true,
  /** `usage` and each `usage.byRole` row carry `costFromProvider` where Pi (>= 1.5) marks billed cost. */
  usageCostFromProvider: true,
  /**
   * #1468 — `work-lean --continue-pr` continues the issue's open PR; the result's `continuedPr`.
   */
  continuePr: true,
  /** #1471 — `plan --start` / `--resume`: a planning session, one turn per run, filed only on a confirm. */
  planTurns: true,
  /**
   * #1743 — a park is remembered per (issue, cap) whether or not a comment was
   * ever posted, so it works on the host channel too; `handoff.repeat`
   * {count, firstAt, marker} says how many cycles have parked the identical
   * park, and a THIRD identical start is refused (cap `repeat-park`, exit 40)
   * before any step runs. `PI_ENSEMBLE_REPEAT_PARK=0` disables the refusal.
   */
  repeatParkGuard: true,
  /**
   * #1883 / #2837 — `work` (and its identical second key `work-lean`) run the
   * lean engine once and exit with the code its own step log stamped;
   * `--capabilities` lists their flags under `verbs.work.flags` and
   * `verbs["work-lean"].flags`. True for as long as any verb dispatches the lean
   * engine.
   */
  workLeanVerb: true,
  /**
   * `work` reads the comments blob a manifest names (`comments`), adds it to
   * the issue text, and reports it as the result's `comments` and an
   * `issue-comments` progress line.
   */
  issueComments: true,
  /**
   * The comments contract additionally accepts the `host` source — a person's
   * note carried from the host with no comment behind it (`by` "host", the
   * issue's `url`, its text bounded by the 64 KB section cap instead of the
   * 4,000-character per-item cut) — and an `id` of 0 on a `refresh` or `host`
   * item. A host refuses its note on a build without this flag: that build
   * drops such items as malformed, and only the report's `dropped` count shows it.
   */
  commentsHostSource: true,
  /**
   * #1920 slice B — `work-lean`'s success document is the SAME schema the
   * `work` verb writes: `schemaVersion: 5` and one `issues[]` entry with
   * `status`, `cap`, `failure`, `branch`, `prUrl`, `usage` (with `byRole`) and
   * the lean-only typed `prState` (`ready` | `draft` | `none`) and
   * `reviewComplete`, so a host needs no second reader to compare the two
   * engines. `awaiting-human-merge` means `ready` WITH EVERY REVIEW LENS JUDGED ON THE HEAD THE PR NOW
   * STANDS ON: a `ready` PR whose newest `review` step recorded a stop (any lane list), ended
   * on a throw that recorded no verdict at all, does not cover the head the PR now stands
   * on (`machine.ts` re-runs `publish` after the review on TWO routes: a `fixed` review's own
   * `→ verify → publish` re-attests the head its `integrate` pushed, and a CI-fix round
   * publishes a fixer's newer one — so the rule is head IDENTITY, not position: a returned
   * review whose record names its fix wave's head BEHIND a judged round (`rounds` non-empty —
   * with no round on record, the wave names a head no lens is shown to have read) is complete
   * only when the newest decided `publish`'s head IS that wave's head, and a record naming no
   * head of its own push (a plain `done`, or a `fixed` whose `waves` name nothing usable) must
   * sit ahead of every `publish` attempt), or whose
   * log holds no `review` step at all (the machine sends `publish` → `review`, so that
   * review was never dispatched) carries `review-incomplete` and
   * `reviewComplete: false` instead — and the key appears on no document without one of those
   * two caps. THAT is the arm the merge-safety property belongs to: with the switch at `0` the
   * single `awaiting-human-merge` cap is back, `reviewComplete` is not written at all, and the
   * cap says nothing about whether a lens read the head — a host must not read the property
   * above into that build. A build without this feature
   * writes lean's own pre-#1920 document (`state`/`summary`/`steps`/`prUrl`)
   * and has no `prState` to switch on — refuse the image rather than guess.
   */
  workLeanResultSchema: RESULT_SCHEMA_VERSION,
  // #1920 item 2: `work-lean` honours the cycle deadline (`--timeout` and
  // `PI_ENSEMBLE_CYCLE_DEADLINE`) and stops short of it with a result document.
  leanDeadline: true,
  // #1920 item 3: on `PI_ENSEMBLE_HANDOFF_CHANNEL=host` neither reporting step
  // posts and the result carries `handoff.channel: "host"` with the body.
  leanHandoffHost: true,
  // #1920 item 6: `failure.cause` where lean recorded one, classified by the
  // same taxonomy `work` uses (undefined where the run recorded nothing).
  leanFailureCause: true,
  /**
   * The lean run's GATE EVENTS are on the host's document: `issues[].gates` carries the
   * every `verify`/`ci` verdict
   * (`green` | `red` | `error`, the third being an infrastructure throw that attributes
   * nothing), the review's per-round severity counts and fix-wave heads, and what the
   * handback shipped.
   *
   * Every list the projection caps carries a sibling `<name>Total` — the full count before
   * the cut, `null` exactly when its list is `null` — so a cut list is never
   * indistinguishable from a complete one. The cap itself, the list names, and the rule are
   * `docs/headless.md`'s `features.leanGates` row; this flag only says the object exists.
   *
   * A host reads `--capabilities` before it reads a field it may not have: with this flag
   * absent the object is simply not there (a build from before the object existed), and a host
   * that treated its absence as "the run froze nothing" would report a clean contract for
   * a run nobody looked at. Absent means "do not read `gates`", never "gates is empty".
   */
  leanGates: true,
  /**
   * #2362 — on `work-lean`, an explicit `--timeout` outranks `PI_ENSEMBLE_CYCLE_BUDGET_MS`
   * (the caller's word about one run beats the host's exported default); `PI_ENSEMBLE_CYCLE_DEADLINE`
   * still outranks both, and a resume keeps the arm its first round persisted. A FEATURE the
   * build ships, so it is a constant: the roster says what this build can do, and an operator
   * who turns the rule off with `PI_ENSEMBLE_TIMEOUT_FLAG_PRECEDENCE=0` is choosing the
   * pre-#2362 order, not reporting that the build lacks the rule.
   */
  timeoutFlagPrecedence: true,
  /**
   * `work` and `work-lean` read the image manifest's approved spec (and `approvedText`) for
   * check, plan and review. An entry that does not verify stops the run before any work and is
   * never replaced by the bare issue: `work-lean` at `ready`, `work` at handoff with
   * `step-failed:explore`. With `spec.block` 1 the PR body carries one `tehas:spec v1` block,
   * which `work` keeps and re-validates on every driver body rewrite.
   */
  issueSpec: true,
} as const;

export interface Capabilities {
  schemaVersion: typeof CAPABILITIES_VERSION;
  version: string;
  commit: string | null;
  contracts: {
    exitCodes: { version: number; values: typeof EXIT };
    resultSchema: {
      version: number;
      caps: ReturnType<typeof capVocabulary>;
      failureKinds: typeof FAILURE_KINDS;
      /**
       * The severities `gates.review` counts may be keyed by — the vocabulary a host
       * branches on, published beside the schema whose record it lands on rather than
       * left to be inferred from one run's JSON. A build without `features.leanGates`
       * publishes nothing that uses it; a build with it publishes no fifth word.
       */
      gateSeverities: readonly string[];
    };
    ndjson: {
      version: number;
      stable: { version: number; kinds: typeof NDJSON_STABLE_FIELDS };
    };
  };
  verbs: {
    work: { flags: (typeof WORK_LEAN_FLAGS)[number][] };
    plan: { flags: (typeof PLAN_FLAGS)[number][] };
    ask: { flags: (typeof ASK_FLAGS)[number][] };
    research: { flags: (typeof RESEARCH_FLAGS)[number][] };
    "agents-md": { flags: (typeof AGENTS_MD_FLAGS)[number][] };
    "lens-review": { flags: (typeof LENS_REVIEW_FLAGS)[number][] };
    "merge-audit": { flags: (typeof MERGE_AUDIT_FLAGS)[number][] };
    "merge-check": { flags: (typeof MERGE_CHECK_FLAGS)[number][] };
    "work-lean": { flags: (typeof WORK_LEAN_FLAGS)[number][] };
    wiki: { flags: (typeof WIKI_FLAGS)[number][] };
  };
  inputs: typeof HEADLESS_INPUTS;
  files: typeof HEADLESS_FILES;
  features: typeof HEADLESS_FEATURES;
  /** #1325 — read from this host when the answer is built. */
  resources: ResourceReport;
  /** #1666 — the permission mode this run's /work cycles run their children under. */
  permissions: PermissionsReport;
}

/** #1666 — the mode a headless /work cycle's children run under. */
export interface PermissionsReport {
  /** `trust` (interactive-equivalent, the default) or `strict` (PI_ENSEMBLE_STRICT_PERMISSIONS=1). */
  workCycles: "trust" | "strict";
}

/** Read at answer time, so a run reports the mode it actually uses (the spawn path's predicate). */
export function permissionsReport(): PermissionsReport {
  return { workCycles: strictOptIn() ? "strict" : "trust" };
}

/**
 * Build the full capabilities object. No network and no driver; the only
 * process it may start is one `git rev-parse` in pi-rukas's own install root
 * (build.ts), never in the project. `installRoot` is a test seam.
 */
export function buildCapabilities(installRoot: string = INSTALL_ROOT): Capabilities {
  return {
    schemaVersion: CAPABILITIES_VERSION,
    version: readBuildVersion(path.join(installRoot, "extension", "package.json")),
    commit: readBuildCommit(installRoot),
    contracts: {
      exitCodes: { version: EXIT_CODE_VERSION, values: EXIT },
      resultSchema: {
        version: RESULT_SCHEMA_VERSION,
        caps: capVocabulary(),
        failureKinds: FAILURE_KINDS,
        gateSeverities: [...GATE_SEVERITIES],
      },
      ndjson: {
        version: NDJSON_VERSION,
        stable: { version: NDJSON_STABLE_VERSION, kinds: NDJSON_STABLE_FIELDS },
      },
    },
    verbs: {
      work: { flags: [...WORK_LEAN_FLAGS] },
      plan: { flags: [...PLAN_FLAGS] },
      ask: { flags: [...ASK_FLAGS] },
      research: { flags: [...RESEARCH_FLAGS] },
      "agents-md": { flags: [...AGENTS_MD_FLAGS] },
      "lens-review": { flags: [...LENS_REVIEW_FLAGS] },
      "merge-audit": { flags: [...MERGE_AUDIT_FLAGS] },
      "merge-check": { flags: [...MERGE_CHECK_FLAGS] },
      "work-lean": { flags: [...WORK_LEAN_FLAGS] },
      wiki: { flags: [...WIKI_FLAGS] },
    },
    inputs: HEADLESS_INPUTS,
    files: HEADLESS_FILES,
    features: HEADLESS_FEATURES,
    resources: resourceReport(),
    permissions: permissionsReport(),
  };
}
