/**
 * headless/work-answer — the two documents a lean `work` run can end with (#2837).
 *
 * Decision (d): the document a lean run ANSWERS with has exactly the top-level
 * keys the classic document builder writes — `schemaVersion`, `buildCommit`,
 * `buildVersion`, `exitCode`, `issues[]`, plus `resources` when present — and
 * `RESULT_SCHEMA_VERSION` (5), which does not move in this ticket because the
 * bench reads 5 and any other number silently empties every bench field. The
 * verb's own fields move INTO the issue entry: `state` and `summary` ride on
 * `issues[0]`, `subcommand` is dropped and `steps` is not printed at all (the
 * per-step timings stay in `issues[0].steps`, and the full step log stays in
 * `.pi/lean-state/<issue>.json`).
 *
 * The wedge and supervisor-crash documents are NOT built here: they are
 * `ensure-result.ts`'s and `supervise.ts`'s, and keep today's shape including
 * their top-level `error` key (PM resolution). That is why the exact-key-set
 * property is a property of the ANSWERED arm and lives in this module alone.
 *
 * `buildCommit` / `buildVersion` are filled here rather than by
 * `runSubcommand`'s spread because the lean verbs print their own document
 * through the composition's single writer — `runSubcommand` prints nothing for
 * them — and both arms of the same verb must print the same bytes.
 */

import { type ResourceReport, resourceReport } from "../resource-budget.ts";
import { readBuildCommit, readBuildVersion } from "./build.ts";
import { EXIT } from "./exit-code.ts";
import { RESULT_SCHEMA_VERSION } from "./result.ts";

/**
 * The document one refusal for a `work` / `work-lean` run answers with (#2837).
 *
 * `work` publishes the lean contract now, and a host that handed it more than
 * one issue must be pointed at the verb that takes them. Same top-level key set
 * as the answered document, an `error` beside `issues` (the wedge and crash
 * documents carry theirs too — the PM resolution), and the published refusal
 * code, so the supervisor accepts these bytes exactly as it accepts a run's own
 * answer.
 */
export function leanRefusalDocument(message: string): {
  exitCode: number;
  doc: Record<string, unknown>;
} {
  return {
    exitCode: EXIT.refused,
    doc: {
      schemaVersion: RESULT_SCHEMA_VERSION,
      buildCommit: readBuildCommit(),
      buildVersion: readBuildVersion(),
      exitCode: EXIT.refused,
      issues: [],
      error: { code: "bad-arguments", message },
    },
  };
}

/** The two fields a lean run answers with that the classic document has no name for. */
export interface LeanAnswerFields {
  state: string;
  summary: string;
}

/** What one lean run produced, before it is projected (the verb's own fields). */
export interface LeanAnswer {
  /** The code the run stamped (also the process exit code). */
  exitCode: number;
  /** `issues[]` as `work-lean-result.ts` built it: one entry, schema-5 fields. */
  issues: unknown[];
  /** Moved into `issues[0]` (decision (d)). */
  state: string;
  /** Moved into `issues[0]` (decision (d)). */
  summary: string;
}

/**
 * The document a lean `work` / `work-lean` run answers with.
 *
 * The key order is the classic builder's, so a host that string-compares the two
 * engines' documents sees the same prefix. `resources` is additive (the same
 * host-budget report `--json` has always carried) and written last; a host-budget
 * read that throws leaves the key off rather than losing the run's answer, which
 * is the degraded document `ensure-result.ts` already defines.
 */
export function leanAnswerDocument(answer: LeanAnswer): Record<string, unknown> {
  const entry = (answer.issues[0] ?? {}) as Record<string, unknown>;
  const doc: Record<string, unknown> = {
    schemaVersion: RESULT_SCHEMA_VERSION,
    buildCommit: readBuildCommit(),
    buildVersion: readBuildVersion(),
    exitCode: answer.exitCode,
    issues: [{ ...entry, state: answer.state, summary: answer.summary }],
  };
  const resources = resourcesOrUndefined();
  if (resources !== undefined) doc.resources = resources;
  return doc;
}

/** The host budget report, or `undefined` when reading it threw (degraded document). */
function resourcesOrUndefined(): ResourceReport | undefined {
  try {
    return resourceReport();
  } catch {
    return undefined;
  }
}
